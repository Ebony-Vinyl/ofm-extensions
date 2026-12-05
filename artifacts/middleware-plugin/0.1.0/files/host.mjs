import { sha256 } from './protocol.mjs'
import { ID, VERSION, SERVICE_CONTRACT, HOOKS, CREDENTIAL_BINDINGS, descriptor, models, usage, validateOptions, prepareRequest, responseEvents, fail, record, checkAbort, latestUser, hasSecret, buildReference, appendReference } from './protocol.mjs'

const hash = value => sha256(JSON.stringify(value))

// A trusted host implements request(prepared, { credentialBindings, signal }).
// It binds credentials from its vault and enforces DNS/redirect/network policy.
export function createOpenVikingHostServices(ports = {}) {
  if (typeof ports.request !== 'function') fail('OPENVIKING_TRANSPORT_PORT_UNAVAILABLE')
  const options = validateOptions(ports.config), active = new Set()
  let closed = false
  if (options.serverUrl) {
    const url = new URL(options.serverUrl)
    if (!['localhost', '127.0.0.1', '[::1]'].includes(url.hostname) && !ports.approvedOrigins?.includes(url.origin)) fail('OPENVIKING_ORIGIN_NOT_APPROVED')
  }
  async function request(input, { signal } = {}) {
    if (closed) fail('OPENVIKING_HOST_CLOSED')
    checkAbort(signal)
    const prepared = prepareRequest(input, options), controller = new AbortController()
    if (input.operation !== 'recall' && !options.capture) fail('OPENVIKING_CAPTURE_DISABLED')
    if (input.operation === 'recall' && !options.recall) fail('OPENVIKING_RECALL_DISABLED')
    active.add(controller)
    const forward = () => controller.abort()
    signal?.addEventListener('abort', forward, { once: true })
    let timer, cancel
    try {
      const aborted = new Promise((_, reject) => { cancel = () => reject(Object.assign(new Error('CANCELLED'), { code: 'CANCELLED' })); controller.signal.addEventListener('abort', cancel, { once: true }) })
      const timeout = new Promise((_, reject) => { timer = setTimeout(() => { reject(Object.assign(new Error('OPENVIKING_TIMEOUT'), { code: 'OPENVIKING_TIMEOUT' })); controller.abort() }, options.requestTimeoutMs) })
      return await Promise.race([Promise.resolve().then(() => { checkAbort(controller.signal); return ports.request(prepared, { credentialBindings: CREDENTIAL_BINDINGS, signal: controller.signal }) }), aborted, timeout])
    } catch (error) {
      if (signal?.aborted || closed || error?.code === 'CANCELLED') fail('CANCELLED')
      fail(error?.code === 'OPENVIKING_TIMEOUT' ? 'OPENVIKING_TIMEOUT' : 'OPENVIKING_UNAVAILABLE')
    } finally { clearTimeout(timer); signal?.removeEventListener('abort', forward); controller.signal.removeEventListener('abort', cancel); active.delete(controller) }
  }
  const origin = options.serverUrl ? new URL(options.serverUrl).origin : null
  const prefix = options.serverUrl ? new URL(options.serverUrl).pathname.replace(/\/$/, '') : ''
  return Object.freeze({
    adapter: Object.freeze({ id: ID, version: VERSION, descriptor, models, prepareRequest: input => prepareRequest(input, options), responseEvents, usage }),
    requestProfiles: Object.freeze(origin ? { recall: { origin, path: prefix + '/api/v1/search/search', method: 'POST' }, sessions: { origin, path: prefix + '/api/v1/sessions', method: 'POST' } } : {}),
    credentialBindings: CREDENTIAL_BINDINGS,
    providerDescriptor: null,
    services: Object.freeze({ openViking: Object.freeze({ contract: SERVICE_CONTRACT, request }) }),
    integrationStatus: Object.freeze({ kind: 'enhancement', bridge: SERVICE_CONTRACT, realUpstream: 'NOT_RUN', productionWiring: 'NOT_CONNECTED', dynamicSessionRoutes: 'validated-by-prepareRequest' }),
    async close() { closed = true; for (const controller of active) controller.abort(); active.clear() },
  })
}

export function createOpenVikingHandlers({ config = {}, service, origin } = {}) {
  const options = validateOptions(config), sessions = new Map()
  const ready = () => options.serverUrl && origin === 'local' && service?.contract === SERVICE_CONTRACT && typeof service.request === 'function'
  const find = event => sessions.get(event.sessionId)?.get(event.turnId)
  const remember = (event, text) => {
    if (!options.capture || !event.sessionId || !event.turnId || hasSecret(text) || text.length > 32000) return
    let turns = sessions.get(event.sessionId)
    if (!turns) { turns = new Map(); sessions.set(event.sessionId, turns) }
    if (!turns.has(event.turnId)) turns.set(event.turnId, { user: text, assistant: '', attempted: false })
    while (turns.size > 64) turns.delete(turns.keys().next().value)
    while (sessions.size > 128) sessions.delete(sessions.keys().next().value)
  }
  async function call(input, signal) {
    const events = [...responseEvents(await service.request(input, { signal }), { signal })]
    const error = events.find(row => row.type === 'error')
    if (error) fail(error.code)
    return events.find(row => row.type === 'context')?.text ?? ''
  }
  async function recall(event, { signal }) {
    const latest = latestUser(event.payload)
    if (!latest || hasSecret(latest.text) || latest.text.includes('<openviking-reference')) return { payload: event.payload }
    remember(event, latest.text)
    if (!options.recall) return { payload: event.payload }
    const text = await call({ requestId: 'recall-' + hash(event.eventId).slice(0, 24), operation: 'recall', query: latest.text.slice(0, 16000) }, signal)
    return { payload: appendReference(event.payload, latest.index, buildReference(text, options.maxBytes)) }
  }
  async function captureResponse(event) {
    const state = find(event), message = event.payload?.message
    if (state && !state.attempted && record(message) && message.role === 'assistant' && typeof message.content === 'string') {
      state.assistant = message.content.length <= 32000 && !hasSecret(message.content) ? message.content : ''
    }
    return { payload: event.payload }
  }
  async function captureEnd(event, { signal }) {
    const state = find(event)
    if (!state || !state.assistant || state.attempted || event.payload?.state !== 'succeeded') return { payload: event.payload }
    state.attempted = true
    const key = hash([event.sessionId, event.turnId]), sessionId = 'ofm-' + key
    const submit = async (suffix, operation, extra = {}) => {
      if (find(event) !== state) fail('CANCELLED')
      return call({ requestId: suffix + '-' + key.slice(0, 24), operation, sessionId, ...extra }, signal)
    }
    await submit('create', 'create-session')
    await submit('user', 'add-message', { message: { role: 'user', content: state.user } })
    await submit('assistant', 'add-message', { message: { role: 'assistant', content: state.assistant } })
    await submit('commit', 'commit')
    return { payload: event.payload }
  }
  const callbacks = { recall, 'capture-response': captureResponse, 'capture-turn-end': captureEnd, 'capture-session-end': async event => { sessions.delete(event.sessionId); return { payload: event.payload } } }
  return Object.freeze(Object.fromEntries(HOOKS.map(row => [row.id, Object.freeze({ event: row.event, async handle(event, context = {}) {
    checkAbort(context.signal)
    if (!record(event) || event.type !== row.event) fail('OPENVIKING_EVENT_INVALID')
    if (row.event === 'session-end') return callbacks[row.id](event, context)
    if (!ready()) return { payload: event.payload }
    try { return await callbacks[row.id](event, context) } catch (error) { if (context.signal?.aborted || error?.code === 'CANCELLED') fail('CANCELLED'); return { payload: event.payload } }
  } })])))
}
