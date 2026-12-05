import { PAGE, fail, record, prepareRequest, libraryOf, summaryOf, usageOf, responseEvents } from './protocol.mjs'

// The owner explicitly imports JSON through RPC. settings stores only this
// package's imported documents; never scans a home directory or private logs.
export function createContextHostServices({ settings, timeoutMs = 10000 } = {}) {
  if (typeof settings?.read !== 'function' || typeof settings.compareAndSwap !== 'function') fail('CONTEXT_SETTINGS_REQUIRED')
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 60000) fail('CONTEXT_TIMEOUT_INVALID')
  let closed = false
  const pending = new Set()
  async function operation(method, input, signal) {
    const saved = await settings.read({ signal })
    if (closed || signal.aborted) fail(closed ? 'CONTEXT_CLOSED' : 'CANCELLED')
    if (!record(saved) || !Number.isSafeInteger(saved.revision) || saved.revision < 0) fail('CONTEXT_RESPONSE_INVALID')
    let library
    try { library = libraryOf(saved.value) } catch { fail('CONTEXT_RESPONSE_INVALID') }
    if (method === 'sessions.list') return { revision: saved.revision, sessions: library.sessions.map(summaryOf) }
    const selected = library.sessions.find(row => row.id === input.sessionId)
    if (method === 'sessions.read') {
      if (!selected) fail('CONTEXT_NOT_FOUND')
      return { revision: saved.revision, session: selected, usage: usageOf(selected) }
    }
    if (saved.revision !== input.expectedRevision) fail('CONTEXT_CONFLICT')
    let next
    if (method === 'sessions.remove') {
      if (!selected) fail('CONTEXT_NOT_FOUND')
      next = { sessions: library.sessions.filter(row => row.id !== input.sessionId) }
    } else {
      next = { sessions: [...library.sessions.filter(row => row.id !== input.document.id), input.document] }
    }
    try { next = libraryOf(next) } catch { fail('CONTEXT_LIBRARY_LIMIT') }
    if (closed || signal.aborted) fail(closed ? 'CONTEXT_CLOSED' : 'CANCELLED')
    let committed
    try { committed = await settings.compareAndSwap(input.expectedRevision, next, { signal }) }
    catch { fail('CONTEXT_CONFLICT') }
    if (!record(committed) || committed.revision !== input.expectedRevision + 1) fail('CONTEXT_RESPONSE_INVALID')
    return method === 'sessions.import' ? { revision: committed.revision, session: input.document, usage: usageOf(input.document) }
      : { revision: committed.revision, removed: input.sessionId }
  }
  async function rpc({ pageId, method, input = {} } = {}, context = {}) {
    if (pageId !== PAGE.id || context.owner !== true) fail('CONTEXT_SCOPE_DENIED')
    if (closed) fail('CONTEXT_CLOSED')
    if (context.signal?.aborted) fail('CANCELLED')
    const plan = prepareRequest(method, input, context)
    if (pending.size >= 16) fail('CONTEXT_BUSY')
    const controller = new AbortController()
    let timer, stop
    const failure = new Promise((_, reject) => { stop = code => { reject(new Error(code)); controller.abort() } })
    const abort = () => stop('CANCELLED')
    context.signal?.addEventListener('abort', abort, { once: true })
    const entry = { stop }; pending.add(entry)
    timer = setTimeout(() => stop('CONTEXT_TIMEOUT'), timeoutMs)
    async function* replies() {
      try {
        const value = await Promise.race([Promise.resolve().then(() => {
          if (controller.signal.aborted) fail('CANCELLED')
          return operation(plan.method, plan.input, controller.signal)
        }), failure])
        if (closed || context.signal?.aborted) fail(closed ? 'CONTEXT_CLOSED' : 'CANCELLED')
        if (new TextEncoder().encode(JSON.stringify(value)).length > 600000) fail('CONTEXT_RESPONSE_INVALID')
        yield { type: 'result', value }; yield { type: 'finish' }
      } catch (error) {
        const known = ['CONTEXT_CLOSED', 'CONTEXT_TIMEOUT', 'CONTEXT_RESPONSE_INVALID', 'CONTEXT_CONFLICT', 'CONTEXT_NOT_FOUND', 'CONTEXT_LIBRARY_LIMIT', 'CANCELLED']
        yield { type: 'error', code: known.includes(error?.message) ? error.message : 'CONTEXT_READ_FAILED' }
      }
    }
    try {
      let result
      for await (const reply of responseEvents(replies())) {
        if (reply.type === 'error') fail(reply.code)
        if (reply.type === 'result') result = reply.value
      }
      return result
    } finally {
      clearTimeout(timer); pending.delete(entry)
      context.signal?.removeEventListener('abort', abort)
    }
  }
  return {
    adapter: { contract: 'ofm-context-library/1' }, requestProfiles: {}, credentialBindings: [], providerDescriptor: null,
    services: { pages: { rpc } },
    integrationStatus: { imports: 'READY', settings: 'HOST_PORT', automaticCollectors: 'NOT_READY' },
    async close() { closed = true; for (const entry of pending) entry.stop('CONTEXT_CLOSED') }
  }
}
