import { ID, VERSION, ORIGIN, fail, toolPlan, parseResult } from './protocol.mjs'

export function createSpecStreamHostServices({ configuration = {}, request, transport = {} } = {}) {
  let closed = false, send = request ?? transport.request
  const active = new Set()
  async function call({ toolId, input }, context = {}) {
    if (closed) fail('SPECSTREAM_CLOSED')
    const plan = toolPlan(toolId, input)
    const key = configuration.apiKey
    if (typeof key !== 'string' || !key.trim() || /[\u0000-\u001f\u007f]/.test(key)) fail('SPECSTREAM_CREDENTIAL_REQUIRED')
    if (typeof send !== 'function') fail('SPECSTREAM_TRANSPORT_REQUIRED')
    const controller = new AbortController(), listeners = []
    const abort = code => controller.abort(Object.assign(new Error(code), { code }))
    for (const signal of [context.signal, context.abort]) if (signal) {
      const listener = () => abort('CANCELLED')
      signal.addEventListener('abort', listener, { once: true }); listeners.push([signal, listener])
      if (signal.aborted) listener()
    }
    active.add(controller)
    const timer = setTimeout(() => abort('SPECSTREAM_TIMEOUT'), 30000)
    try {
      if (controller.signal.aborted) throw controller.signal.reason
      const headers = { authorization: `Bearer ${key.trim()}`, accept: 'application/json' }
      if (plan.body !== undefined) headers['content-type'] = 'application/json'
      const response = await new Promise((resolve, reject) => {
        const onAbort = () => reject(controller.signal.reason)
        controller.signal.addEventListener('abort', onAbort, { once: true })
        Promise.resolve().then(() => send({ ...plan, headers }, { signal: controller.signal, timeoutMs: 30000, maxResponseBytes: 8 * 1024 * 1024, maxRedirects: 0, retry: { maxAttempts: 1 } })).then(resolve, reject).finally(() => controller.signal.removeEventListener('abort', onAbort))
        if (controller.signal.aborted) onAbort()
      })
      if (controller.signal.aborted) throw controller.signal.reason
      return parseResult(toolId, response)
    } catch (error) {
      if (controller.signal.aborted) throw controller.signal.reason
      fail(/^SPECSTREAM_/.test(error?.code ?? '') ? error.code : 'SPECSTREAM_UPSTREAM_FAILED')
    } finally {
      clearTimeout(timer); active.delete(controller)
      for (const [signal, listener] of listeners) signal.removeEventListener('abort', listener)
    }
  }
  return {
    adapter: null, requestProfiles: { search: { origin: ORIGIN, method: 'GET' }, extract: { origin: ORIGIN, method: 'POST' } }, credentialBindings: [], providerDescriptor: null,
    services: { tools: { call } }, integrationStatus: { packageId: ID, version: VERSION, kind: 'tool', state: 'ready' },
    async close() { closed = true; for (const controller of active) controller.abort(Object.assign(new Error('SPECSTREAM_CLOSED'), { code: 'SPECSTREAM_CLOSED' })); active.clear(); send = null },
  }
}
