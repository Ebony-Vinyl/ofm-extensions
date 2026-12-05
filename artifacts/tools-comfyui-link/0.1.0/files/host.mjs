import {
  ID, VERSION, RESPONSE_LIMIT, TIMEOUT_MS, fail, normalizeOptions, listConnections,
  connectionFor, requestHeaders, toolPlan, parsePayload, assertResultFits,
} from './protocol.mjs'

const errorFor = code => Object.assign(new Error(code), { code })
const responseErrors = new Set([
  'COMFYUI_REDIRECT_DENIED', 'COMFYUI_RESPONSE_TOO_LARGE', 'COMFYUI_RESPONSE_INVALID',
  'COMFYUI_HTTP_ERROR', 'COMFYUI_IMAGE_REQUIRED', 'COMFYUI_PAYLOAD_INVALID',
  'COMFYUI_RESULT_TOO_LARGE', 'COMFYUI_CONFIGURATION_PORT_REQUIRED', 'COMFYUI_TOKEN_INVALID',
])
function quietly(action) {
  try { Promise.resolve(action()).catch(() => {}) } catch {}
}
function discard(response) {
  if (typeof response?.body?.cancel === 'function') quietly(() => response.body.cancel())
  else if (typeof response?.body?.return === 'function') quietly(() => response.body.return())
}
function header(response, name) {
  if (typeof response.headers?.get === 'function') return response.headers.get(name) ?? ''
  const key = Object.keys(response.headers ?? {}).find(key => key.toLowerCase() === name)
  const value = key === undefined ? '' : response.headers[key]
  return typeof value === 'string' ? value : ''
}
function waitFor(promise, signal) {
  return new Promise((resolve, reject) => {
    const aborted = () => { cleanup(); reject(signal.reason) }
    const cleanup = () => signal.removeEventListener('abort', aborted)
    signal.addEventListener('abort', aborted, { once: true })
    Promise.resolve(promise).then(value => { cleanup(); resolve(value) }, error => { cleanup(); reject(error) })
    if (signal.aborted) aborted()
  })
}
function callScope(context, active) {
  const controller = new AbortController(), listeners = []
  const abort = code => { if (!controller.signal.aborted) controller.abort(errorFor(code)) }
  for (const signal of [context.abort, context.signal]) {
    if (!signal) continue
    if (typeof signal.addEventListener !== 'function' || typeof signal.removeEventListener !== 'function') fail('COMFYUI_INPUT_INVALID')
    const listener = () => abort('CANCELLED')
    signal.addEventListener('abort', listener, { once: true })
    listeners.push([signal, listener])
    if (signal.aborted) listener()
  }
  // Listener fan-in has AbortSignal.any semantics without needing that global in the VM.
  const timer = setTimeout(() => abort('COMFYUI_TIMEOUT'), TIMEOUT_MS)
  active.add(controller)
  return {
    signal: controller.signal,
    finish() {
      clearTimeout(timer)
      for (const [signal, listener] of listeners) signal.removeEventListener('abort', listener)
      active.delete(controller)
    },
  }
}
async function readBody(response, signal) {
  if (Number(header(response, 'content-length')) > RESPONSE_LIMIT) { discard(response); fail('COMFYUI_RESPONSE_TOO_LARGE') }
  const body = response.body
  if (!body) return new Uint8Array()
  let reader, iterator, complete = false
  const chunks = []
  let size = 0
  try {
    if (typeof body.getReader === 'function') reader = body.getReader()
    else if (typeof body[Symbol.asyncIterator] === 'function') iterator = body[Symbol.asyncIterator]()
    else fail('COMFYUI_RESPONSE_INVALID')
    for (;;) {
      if (signal.aborted) throw signal.reason
      const row = await waitFor(reader ? reader.read() : iterator.next(), signal)
      if (row.done) { complete = true; break }
      const value = row.value
      if (Object.prototype.toString.call(value) !== '[object Uint8Array]') fail('COMFYUI_RESPONSE_INVALID')
      size += value.byteLength
      if (size > RESPONSE_LIMIT) fail('COMFYUI_RESPONSE_TOO_LARGE')
      chunks.push(new Uint8Array(value).slice())
    }
    const bytes = new Uint8Array(size)
    let offset = 0
    for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength }
    return bytes
  } finally {
    if (!complete) {
      if (reader) quietly(() => reader.cancel())
      else if (typeof iterator?.return === 'function') quietly(() => iterator.return())
      else discard(response)
    }
    if (reader) { try { reader.releaseLock() } catch {} }
  }
}

// fetch is a trusted, permission-enforcing host port, never a sandbox global.
// configurationPort.readToken resolves only configured token_env names; no ambient lookup occurs here.
export function createComfyUILinkHostServices({ configuration = {}, configurationPort, fetch: fetchPort, transport = {} } = {}) {
  let send = fetchPort ?? transport.fetch
  if (typeof send !== 'function') fail('COMFYUI_TRANSPORT_REQUIRED')
  let connections = normalizeOptions(configuration), configPort = configurationPort, closed = false
  const active = new Set(), requestProfiles = {}, credentialBindings = []
  let sequence = 0
  for (const [id] of Object.entries(connections)) {
    let saved
    try { saved = connectionFor(connections, id) } catch { continue }
    const origin = new URL(saved.server).origin
    for (const method of ['GET', 'POST']) requestProfiles[`comfyui.${sequence}.${method.toLowerCase()}`] = { origin, method }
    if (saved.tokenName) credentialBindings.push({ target: 'header', name: 'Authorization', secret: saved.tokenName, prefix: 'Bearer ' })
    sequence++
  }
  async function call({ toolId, input }, context = {}) {
    if (closed) fail('COMFYUI_CLOSED')
    if (context.abort?.aborted || context.signal?.aborted) fail('CANCELLED')
    const plan = toolPlan(toolId, input)
    if (plan.local) {
      const result = listConnections(connections)
      assertResultFits(result)
      return result
    }
    const saved = connectionFor(connections, input.connection)
    const scope = callScope(context, active)
    let dispatched = false
    try {
      if (scope.signal.aborted) throw scope.signal.reason
      let token
      if (saved.tokenName) {
        if (typeof configPort?.readToken !== 'function') fail('COMFYUI_CONFIGURATION_PORT_REQUIRED')
        token = await waitFor(configPort.readToken(saved.tokenName, { signal: scope.signal }), scope.signal)
      }
      const headers = requestHeaders(saved, token, plan.method === 'POST')
      if (plan.image) headers.Accept = 'image/*'
      if (scope.signal.aborted) throw scope.signal.reason
      const init = { method: plan.method, headers, redirect: 'manual', signal: scope.signal }
      if (plan.body !== undefined) init.body = plan.body
      dispatched = true
      // A late response from an uncooperative port is still disposed after cancellation.
      const pending = Promise.resolve(send(saved.server + plan.path, init)).then(response => {
        if (scope.signal.aborted) { discard(response); throw scope.signal.reason }
        return response
      })
      const response = await waitFor(pending, scope.signal)
      if (response?.redirected || response?.status >= 300 && response.status < 400) { discard(response); fail('COMFYUI_REDIRECT_DENIED') }
      if (!Number.isInteger(response?.status) || response.status < 100 || response.status > 599) { discard(response); fail('COMFYUI_RESPONSE_INVALID') }
      const bytes = await readBody(response, scope.signal)
      if (scope.signal.aborted) throw scope.signal.reason
      if (response.status < 200 || response.status >= 300) fail('COMFYUI_HTTP_ERROR')
      const result = parsePayload(toolId, bytes, header(response, 'content-type'))
      assertResultFits(result)
      return result
    } catch (error) {
      const code = scope.signal.aborted ? scope.signal.reason.code : responseErrors.has(error?.code) ? error.code : 'COMFYUI_UPSTREAM_FAILED'
      if (dispatched && plan.method === 'POST') throw Object.assign(new Error(`提交未确认，重试前先查 ComfyUI 队列/历史。Submission was not confirmed; check queue/history before retrying. ${code}`), { code: 'COMFYUI_SUBMISSION_UNCONFIRMED' })
      throw errorFor(code)
    } finally { scope.finish() }
  }
  return {
    adapter: null, requestProfiles, credentialBindings, providerDescriptor: null,
    services: { tools: { call } },
    integrationStatus: { packageId: ID, version: VERSION, kind: 'tool', state: 'ready' },
    async close() {
      if (closed) return
      closed = true
      for (const controller of active) controller.abort(errorFor('COMFYUI_CLOSED'))
      active.clear()
      connections = null; configPort = null; send = null
      for (const key of Object.keys(requestProfiles)) delete requestProfiles[key]
      credentialBindings.length = 0
    },
  }
}
