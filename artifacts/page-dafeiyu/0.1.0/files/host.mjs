import { PAGE, fail, record, prepareRequest, preferencesOf, guideOf, responseEvents } from './protocol.mjs'

// settings is private to this package and owner: read({signal}) -> {revision,value};
// compareAndSwap(revision,value,{signal}) -> {revision}. No local files or secrets.
export function createDafeiyuHostServices({ settings, timeoutMs = 10000 } = {}) {
  if (typeof settings?.read !== 'function' || typeof settings.compareAndSwap !== 'function') fail('DAFEIYU_SETTINGS_REQUIRED')
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 60000) fail('DAFEIYU_TIMEOUT_INVALID')
  let closed = false
  const pending = new Set()
  async function operation(method, input, signal) {
    if (method === 'guide.read') return guideOf()
    if (method === 'preferences.load') {
      const saved = await settings.read({ signal })
      if (!record(saved) || !Number.isSafeInteger(saved.revision) || saved.revision < 0) fail('DAFEIYU_RESPONSE_INVALID')
      return { revision: saved.revision, preferences: preferencesOf(saved.value ?? {}) }
    }
    const saved = await settings.compareAndSwap(input.expectedRevision, input.preferences, { signal })
    if (!record(saved) || saved.revision !== input.expectedRevision + 1) fail('DAFEIYU_RESPONSE_INVALID')
    return { revision: saved.revision, preferences: input.preferences }
  }
  async function rpc({ pageId, method, input = {} } = {}, context = {}) {
    if (pageId !== PAGE.id || context.owner !== true) fail('DAFEIYU_SCOPE_DENIED')
    if (closed) fail('DAFEIYU_CLOSED')
    if (context.signal?.aborted) fail('CANCELLED')
    const plan = prepareRequest(method, input, context)
    if (pending.size >= 16) fail('DAFEIYU_BUSY')
    const controller = new AbortController()
    let timer, stop
    const failure = new Promise((_, reject) => { stop = code => { reject(new Error(code)); controller.abort() } })
    const abort = () => stop('CANCELLED')
    context.signal?.addEventListener('abort', abort, { once: true })
    const entry = { stop }; pending.add(entry)
    timer = setTimeout(() => stop('DAFEIYU_TIMEOUT'), timeoutMs)
    async function* replies() {
      try {
        const value = await Promise.race([Promise.resolve().then(() => {
          if (controller.signal.aborted) fail('CANCELLED')
          return operation(plan.method, plan.input, controller.signal)
        }), failure])
        if (closed) fail('DAFEIYU_CLOSED')
        if (context.signal?.aborted) fail('CANCELLED')
        if (new TextEncoder().encode(JSON.stringify(value)).length > 65536) fail('DAFEIYU_RESPONSE_INVALID')
        yield { type: 'result', value }; yield { type: 'finish' }
      } catch (error) {
        const known = ['DAFEIYU_CLOSED', 'DAFEIYU_TIMEOUT', 'DAFEIYU_RESPONSE_INVALID', 'CANCELLED']
        yield { type: 'error', code: known.includes(error?.message) ? error.message : method === 'preferences.save' ? 'DAFEIYU_CONFLICT' : 'DAFEIYU_READ_FAILED' }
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
    adapter: { contract: 'ofm-dafeiyu-guide/1' }, requestProfiles: {}, credentialBindings: [], providerDescriptor: null,
    services: { pages: { rpc } },
    integrationStatus: { guide: 'READY', settings: 'HOST_PORT', desktopApp: 'NOT_RUN', ofmCompatibility: 'UNVERIFIED' },
    async close() { closed = true; for (const entry of pending) entry.stop('DAFEIYU_CLOSED') }
  }
}
