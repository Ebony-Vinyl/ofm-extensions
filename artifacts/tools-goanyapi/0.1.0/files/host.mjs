import { ID, VERSION, API, MCP, TOOLS, CATALOG, fail, record, parseCatalog, validateInput, queryFor, safeJson } from './protocol.mjs'

export function createGoAnyAPIHostServices({ configuration = {}, credentialPort, request, transport = {} } = {}) {
  let closed = false, send = request ?? transport.request, catalog = structuredClone(CATALOG), key = configuration.apiKey
  const active = new Set()
  function wait(promise, signal) {
    return new Promise((resolve, reject) => {
      const aborted = () => { cleanup(); reject(signal.reason) }
      const cleanup = () => signal.removeEventListener('abort', aborted)
      signal.addEventListener('abort', aborted, { once: true })
      Promise.resolve(promise).then(value => { cleanup(); resolve(value) }, error => { cleanup(); reject(error) })
      if (signal.aborted) aborted()
    })
  }
  async function responseFor(request, signal) {
    if (typeof send !== 'function') fail('GOANYAPI_TRANSPORT_REQUIRED')
    const response = await wait(Promise.resolve().then(() => send(request, { signal, timeoutMs: 48000, maxResponseBytes: 8 * 1024 * 1024, maxRedirects: 0, retry: { maxAttempts: 1 } })), signal)
    if (signal.aborted) throw signal.reason
    if (!Number.isInteger(response?.status) || typeof response.text !== 'string' || new TextEncoder().encode(response.text).length > 8 * 1024 * 1024) fail('GOANYAPI_RESPONSE_INVALID')
    if (response.redirected || response.status >= 300 && response.status < 400) fail('GOANYAPI_REDIRECT_DENIED')
    if (response.status < 200 || response.status >= 300) throw Object.assign(new Error('GOANYAPI_HTTP_ERROR'), { code: 'GOANYAPI_HTTP_ERROR', status: response.status })
    return response
  }
  function json(text) { try { const result = JSON.parse(text); safeJson(result); return result } catch { fail('GOANYAPI_RESPONSE_INVALID') } }
  async function discover(signal) {
    try {
      const response = await responseFor({ method: 'GET', url: API + '/api/v1/mcp/catalog', headers: { accept: 'application/json' } }, signal)
      catalog = parseCatalog(json(response.text))
    } catch (error) {
      if (signal.aborted) throw signal.reason
      if (error?.code === 'GOANYAPI_TRANSPORT_REQUIRED') throw error
      // Last valid snapshot is retained, not replaced by a failed read.
    }
    return structuredClone(catalog)
  }
  async function token(signal) {
    const auth = typeof key === 'string' && key.trim() ? { token: key.trim() } : typeof credentialPort?.token === 'function' ? await wait(credentialPort.token({ signal }), signal) : null
    if (!record(auth) || typeof auth.token !== 'string' || !auth.token || /[\u0000-\u001f\u007f]/.test(auth.token)) fail('GOANYAPI_CREDENTIAL_REQUIRED')
    return auth
  }
  async function invoke(definition, input, signal) {
    validateInput(definition.inputSchema, input)
    let auth = await token(signal)
    const headers = auth => ({ authorization: 'Bearer ' + auth.token, accept: 'application/json', 'user-agent': 'ofm-goanyapi/0.1.0' })
    if (!auth.oauth) {
      const query = queryFor(input)
      return json((await responseFor({ method: 'GET', url: API + definition.path + (query ? '?' + query : ''), headers: headers(auth) }, signal)).text)
    }
    async function mcp(auth) {
      const response = await responseFor({ method: 'POST', url: MCP + '/mcp', headers: { ...headers(auth), accept: 'application/json, text/event-stream', 'content-type': 'application/json', 'MCP-Protocol-Version': '2025-11-25' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: definition.mcpName, arguments: input } }) }, signal)
      let message
      const type = Object.entries(response.headers ?? {}).find(([key]) => key.toLowerCase() === 'content-type')?.[1] ?? ''
      if (String(type).includes('text/event-stream')) {
        for (const event of response.text.replace(/\r\n/g, '\n').split('\n\n')) {
          const data = event.split('\n').filter(line => line.startsWith('data:')).map(line => line.slice(5).replace(/^ /, '')).join('\n')
          if (!data.trim()) continue
          let parsed
          try { parsed = JSON.parse(data) } catch { continue }
          if (parsed.id === 1) message = parsed
        }
      } else message = json(response.text)
      if (!record(message) || message.jsonrpc !== '2.0' || message.id !== 1 || message.error || !Object.hasOwn(message, 'result')) fail('GOANYAPI_MCP_RESPONSE_INVALID')
      safeJson(message.result)
      if (!record(message.result) || message.result.isError === true) fail('GOANYAPI_MCP_TOOL_FAILED')
      return message.result
    }
    try { return await mcp(auth) } catch (error) {
      if (error?.status !== 401 || typeof credentialPort?.renew !== 'function') throw error
      auth = await wait(credentialPort.renew({ signal }), signal)
      if (!record(auth) || typeof auth.token !== 'string' || !auth.token || /[\u0000-\u001f\u007f]/.test(auth.token)) fail('GOANYAPI_CREDENTIAL_REQUIRED')
      return mcp(auth)
    }
  }
  async function call({ toolId, input }, context = {}) {
    if (closed) fail('GOANYAPI_CLOSED')
    const descriptor = TOOLS.find(tool => tool.id === toolId)
    if (!descriptor) fail('GOANYAPI_TOOL_UNKNOWN')
    validateInput(descriptor.inputSchema, input)
    const controller = new AbortController(), listeners = []
    for (const signal of [context.signal, context.abort]) if (signal) {
      const listener = () => controller.abort(Object.assign(new Error('CANCELLED'), { code: 'CANCELLED' }))
      signal.addEventListener('abort', listener, { once: true }); listeners.push([signal, listener]); if (signal.aborted) listener()
    }
    const signal = controller.signal, timer = setTimeout(() => controller.abort(Object.assign(new Error('GOANYAPI_TIMEOUT'), { code: 'GOANYAPI_TIMEOUT' })), 48000)
    active.add(controller)
    try {
      if (signal.aborted) throw signal.reason
      if (toolId === 'catalog') return (await discover(signal)).map(def => ({ name: def.mcpName, description: def.description, inputSchema: def.inputSchema }))
      if (toolId === 'call_dynamic') {
        const definition = (await discover(signal)).find(row => row.mcpName === input.name)
        if (!definition) fail('GOANYAPI_TOOL_UNPUBLISHED')
        return await invoke(definition, input.arguments, signal)
      }
      return await invoke(CATALOG.find(row => row.mcpName === 'goanyapi_' + toolId), input, signal)
    } catch (error) {
      if (signal.aborted) throw signal.reason
      fail(/^GOANYAPI_/.test(error?.code ?? '') ? error.code : 'GOANYAPI_UPSTREAM_FAILED')
    } finally { clearTimeout(timer); active.delete(controller); for (const [signal, listener] of listeners) signal.removeEventListener('abort', listener) }
  }
  return { adapter: null, providerDescriptor: null, credentialBindings: [], requestProfiles: { catalog: { origin: API, method: 'GET' }, api: { origin: API, method: 'GET' }, mcp: { origin: MCP, method: 'POST' } }, services: { tools: { call } }, integrationStatus: { packageId: ID, version: VERSION, kind: 'tool', state: 'ready' }, async close() { closed = true; for (const controller of active) controller.abort(Object.assign(new Error('GOANYAPI_CLOSED'), { code: 'GOANYAPI_CLOSED' })); active.clear(); catalog = []; key = null; send = null } }
}
