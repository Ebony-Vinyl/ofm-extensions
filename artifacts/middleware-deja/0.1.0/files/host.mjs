import { sha256 } from './protocol.mjs'
import { ID, VERSION, SERVICE_CONTRACT, HOOKS, CREDENTIAL_BINDINGS, descriptor, models, usage, validateOptions, normalizeProjectRoot, prepareRequest, responseEvents, fail, record, checkAbort, latestUser, messageText, hasSecret, hasForeignContext, buildReference, appendReference } from './protocol.mjs'

const hash = value => sha256(JSON.stringify(value))

async function waitFor(promise, signal) {
  checkAbort(signal)
  if (!signal) return promise
  let cancel
  const aborted = new Promise((_, reject) => {
    cancel = () => reject(Object.assign(new Error('CANCELLED'), { code: 'CANCELLED' }))
    signal.addEventListener('abort', cancel, { once: true })
  })
  try { return await Promise.race([promise, aborted]) } finally { signal.removeEventListener('abort', cancel) }
}

// The host resolves the approved logical helper ID; this package never spawns
// a shell, probes PATH, reads an index or discovers credentials on disk.
export function createDejaHostServices(ports = {}) {
  if (typeof ports.runHelper !== 'function') fail('DEJA_HELPER_PORT_UNAVAILABLE')
  const projectRoot = normalizeProjectRoot(ports.projectRoot), options = validateOptions(ports.config), active = new Set()
  let closed = false
  async function invoke(input, { signal } = {}) {
    if (closed) fail('DEJA_HOST_CLOSED')
    checkAbort(signal)
    const prepared = prepareRequest(input, options)
    if (normalizeProjectRoot(input.projectRoot) !== projectRoot) fail('DEJA_PROJECT_SCOPE_MISMATCH')
    const controller = new AbortController(); active.add(controller)
    const forward = () => controller.abort()
    signal?.addEventListener('abort', forward, { once: true })
    let timer, cancel
    try {
      const aborted = new Promise((_, reject) => { cancel = () => reject(Object.assign(new Error('CANCELLED'), { code: 'CANCELLED' })); controller.signal.addEventListener('abort', cancel, { once: true }) })
      const timeout = new Promise((_, reject) => { timer = setTimeout(() => { reject(Object.assign(new Error('DEJA_TIMEOUT'), { code: 'DEJA_TIMEOUT' })); controller.abort() }, options.requestTimeoutMs) })
      return await Promise.race([Promise.resolve().then(() => { checkAbort(controller.signal); return ports.runHelper(prepared, { signal: controller.signal }) }), aborted, timeout])
    } catch (error) {
      if (signal?.aborted || closed || error?.code === 'CANCELLED') fail('CANCELLED')
      fail(error?.code === 'DEJA_TIMEOUT' ? 'DEJA_TIMEOUT' : 'DEJA_HELPER_FAILED')
    } finally { clearTimeout(timer); signal?.removeEventListener('abort', forward); controller.signal.removeEventListener('abort', cancel); active.delete(controller) }
  }
  return Object.freeze({
    adapter: Object.freeze({ id: ID, version: VERSION, descriptor, models, prepareRequest: input => prepareRequest(input, options), responseEvents, usage }),
    requestProfiles: Object.freeze({}),
    helperProfiles: Object.freeze({ recall: Object.freeze({ helperId: 'deja', args: Object.freeze(['hook-prompt', '--plain']), stdinProtocol: 'deja-hook-prompt/1', maxOutputBytes: 1048576 }) }),
    credentialBindings: CREDENTIAL_BINDINGS,
    providerDescriptor: null,
    services: Object.freeze({ deja: Object.freeze({ contract: SERVICE_CONTRACT, invoke }) }),
    integrationStatus: Object.freeze({ kind: 'enhancement', bridge: SERVICE_CONTRACT, realUpstream: 'NOT_RUN', productionWiring: 'NOT_CONNECTED', helperRuntime: 'HOST_APPROVAL_REQUIRED' }),
    async close() { closed = true; for (const controller of active) controller.abort(); active.clear() },
  })
}

export function createDejaHandlers({ config = {}, service, origin, projectRoot = '', agent = '' } = {}) {
  const options = validateOptions(config), sessions = new Map()
  const root = projectRoot ? normalizeProjectRoot(projectRoot) : ''
  const allowed = () => root && (origin === 'local' || (origin === 'remote' && options.recallRemote)) && !options.skipAgents.includes(String(agent).trim().toLowerCase()) && service?.contract === SERVICE_CONTRACT && typeof service.invoke === 'function'
  const keyOf = (index, text) => hash([index, text])
  async function recall(event, context) {
    if (!allowed()) return { payload: event.payload }
    const latest = latestUser(event.payload)
    if (!latest || latest.text.trim().length < 4 || hasSecret(latest.text) || hasForeignContext(event.payload) || typeof event.sessionId !== 'string' || !event.sessionId) return { payload: event.payload }
    const scope = hash([root, origin, agent, event.sessionId])
    let decisions = sessions.get(scope)
    if (!decisions) { decisions = new Map(); sessions.set(scope, decisions) }
    while (sessions.size > 128) sessions.delete(sessions.keys().next().value)
    const key = keyOf(latest.index, latest.text)
    if (!decisions.has(key)) {
      const pending = (async () => {
        try {
          const response = await service.invoke({ requestId: 'recall-' + hash([event.eventId, key]).slice(0, 24), prompt: latest.text.slice(0, 16000), sessionId: event.sessionId, projectRoot: root }, { signal: context.signal })
          const events = [...responseEvents(response, { signal: context.signal })]
          if (events.some(row => row.type === 'error')) return ''
          return buildReference(events.find(row => row.type === 'context')?.text ?? '', options.maxBytes)
        } catch (error) {
          if (context.signal?.aborted || error?.code === 'CANCELLED') throw Object.assign(new Error('CANCELLED'), { code: 'CANCELLED' })
          return ''
        }
      })()
      decisions.set(key, pending)
      pending.catch(() => { if (decisions.get(key) === pending) decisions.delete(key) })
      while (decisions.size > 128) decisions.delete(decisions.keys().next().value)
    }
    let output = event.payload
    for (let index = 0; index <= latest.index; index++) {
      const row = event.payload[index]
      if (row?.role !== 'user') continue
      const kept = decisions.get(keyOf(index, messageText(row)))
      if (kept) output = appendReference(output, index, await waitFor(kept, context.signal))
      checkAbort(context.signal)
    }
    if (sessions.get(scope) !== decisions) return { payload: event.payload }
    return { payload: output }
  }
  return Object.freeze(Object.fromEntries(HOOKS.map(row => [row.id, Object.freeze({ event: row.event, async handle(event, context = {}) {
    checkAbort(context.signal)
    if (!record(event) || event.type !== row.event) fail('DEJA_EVENT_INVALID')
    if (row.event === 'session-end') { sessions.delete(hash([root, origin, agent, event.sessionId])); return { payload: event.payload } }
    return recall(event, context)
  } })])))
}
