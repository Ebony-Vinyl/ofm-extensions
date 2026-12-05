import { PAGE_ID, PERIODS, DEFAULTS, record, fail, preferencesOf, snapshotOf } from './protocol.mjs'

// The application supplies an owner-scoped read model. This package never opens
// the usage ledger, credential store, gateway or another extension's directory.
export function createUsageTreeHostServices({ usageReadModel, settings, timeoutMs = 12000 } = {}) {
  let closed = false, saveTail = Promise.resolve()
  const pending = new Set()
  async function preferences() {
    if (typeof settings?.read !== 'function') return { revision: 0, preferences: { ...DEFAULTS }, persistent: false }
    let saved
    try { saved = await settings.read() } catch { fail('USAGE_PREFERENCES_READ_FAILED') }
    if (!Number.isSafeInteger(saved?.revision) || saved.revision < 0) fail('USAGE_PREFERENCES_INVALID')
    return { revision: saved.revision, preferences: preferencesOf(saved.value ?? {}), persistent: typeof settings.compareAndSwap === 'function' }
  }
  async function query(input, ctx) {
    if (!record(input) || Object.keys(input).some(key => key !== 'period') || !PERIODS.includes(input.period)) fail('USAGE_QUERY_INVALID')
    if (typeof usageReadModel?.query !== 'function') fail('USAGE_READ_MODEL_UNAVAILABLE')
    if (pending.size >= 16) fail('USAGE_BUSY')
    const controller = new AbortController(), abort = () => controller.abort()
    ctx.signal?.addEventListener('abort', abort, { once: true })
    pending.add(controller)
    let timer, cancelled
    const stop = new Promise((_, reject) => {
      cancelled = () => reject(new Error(closed ? 'USAGE_CLOSED' : 'CANCELLED'))
      controller.signal.addEventListener('abort', cancelled, { once: true })
      if (ctx.signal?.aborted || closed) abort()
      timer = setTimeout(() => { reject(new Error('USAGE_TIMEOUT')); abort() }, timeoutMs)
      timer.unref?.()
    })
    try {
      const raw = await Promise.race([Promise.resolve().then(() => {
        if (controller.signal.aborted) fail('CANCELLED')
        return usageReadModel.query({ period: input.period }, { signal: controller.signal })
      }), stop])
      if (closed || controller.signal.aborted) fail(closed ? 'USAGE_CLOSED' : 'CANCELLED')
      const result = snapshotOf(raw, input.period)
      if (Buffer.byteLength(JSON.stringify(result)) > 2 * 1024 * 1024) fail('USAGE_RESULT_TOO_LARGE')
      return result
    } catch (error) {
      if (closed) fail('USAGE_CLOSED')
      if (ctx.signal?.aborted) fail('CANCELLED')
      if (/^(?:USAGE_(?:TIMEOUT|RESULT_INVALID|RESULT_TOO_LARGE)|CANCELLED)$/.test(error?.message)) throw error
      fail('USAGE_READ_FAILED')
    } finally {
      clearTimeout(timer)
      pending.delete(controller)
      ctx.signal?.removeEventListener('abort', abort)
      controller.signal.removeEventListener('abort', cancelled)
    }
  }
  async function rpc({ pageId, method, input = {} }, ctx = {}) {
    if (ctx.owner !== true || pageId !== PAGE_ID) fail('USAGE_PAGE_SCOPE_DENIED')
    if (closed) fail('USAGE_CLOSED')
    if (ctx.signal?.aborted) fail('CANCELLED')
    if (method === 'usage.query') return query(input, ctx)
    if (method === 'preferences.load') {
      if (!record(input) || Object.keys(input).length) fail('USAGE_QUERY_INVALID')
      return preferences()
    }
    if (method === 'preferences.save') {
      if (!record(input) || Object.keys(input).some(key => !['expectedRevision', 'preferences'].includes(key)) || !Number.isSafeInteger(input.expectedRevision) || input.expectedRevision < 0) fail('USAGE_PREFERENCES_INVALID')
      const value = preferencesOf(input.preferences)
      if (typeof settings?.compareAndSwap !== 'function') fail('USAGE_PREFERENCES_UNAVAILABLE')
      const previous = saveTail
      let release
      saveTail = new Promise(resolve => { release = resolve })
      await previous
      try {
        if (closed) fail('USAGE_CLOSED')
        if (ctx.signal?.aborted) fail('CANCELLED')
        const saved = await settings.compareAndSwap(input.expectedRevision, value)
        if (!Number.isSafeInteger(saved?.revision) || saved.revision <= input.expectedRevision) fail('USAGE_PREFERENCES_INVALID')
        return { revision: saved.revision, preferences: value, persistent: true }
      } catch (error) {
        if (['USAGE_CLOSED', 'CANCELLED', 'USAGE_PREFERENCES_INVALID'].includes(error?.message)) throw error
        fail('USAGE_PREFERENCES_CONFLICT')
      } finally { release() }
    }
    fail('USAGE_PAGE_METHOD_DENIED')
  }
  return { services: { pages: { rpc } }, async close() { closed = true; for (const controller of pending) controller.abort() } }
}
