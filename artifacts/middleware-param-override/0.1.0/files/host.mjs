import { Worker } from 'node:worker_threads'
import { record, fail, optionsOf, boundedJson, contextOf } from './protocol.mjs'

export function createParamOverrideHostServices({ configuration = {}, settings, workerTimeoutMs = 400 } = {}) {
  if (!Number.isSafeInteger(workerTimeoutMs) || workerTimeoutMs < 25 || workerTimeoutMs > 2000) fail('PARAM_WORKER_BUDGET_INVALID')
  let live = optionsOf(configuration), revision = 0, saveTail = Promise.resolve(), closed = false
  const active = new Map()
  async function transformRequest(body, ctx = {}) {
    if (closed) fail('PARAM_CLOSED')
    if (ctx.signal?.aborted) fail('CANCELLED')
    if (!record(body) || !Object.keys(live).length) return { body }
    try { boundedJson(body) } catch { return { body } }
    if (active.size >= 16) return { body }
    const options = structuredClone(live), context = contextOf(ctx, body)
    return new Promise((resolve, reject) => {
      const worker = new Worker(new URL('./worker.mjs', import.meta.url), { resourceLimits: { maxOldGenerationSizeMb: 64, maxYoungGenerationSizeMb: 8, stackSizeMb: 2 } })
      let done = false
      const finish = (value, error) => {
        if (done) return; done = true
        clearTimeout(timer); ctx.signal?.removeEventListener('abort', cancel); active.delete(worker); worker.terminate().catch(() => {})
        error ? reject(error) : resolve(value)
      }
      const cancel = () => finish(null, Object.assign(new Error('CANCELLED'), { code: 'CANCELLED' }))
      active.set(worker, cancel)
      const timer = setTimeout(() => finish({ body }), workerTimeoutMs); timer.unref?.()
      ctx.signal?.addEventListener('abort', cancel, { once: true }); if (ctx.signal?.aborted) { cancel(); return }
      worker.once('error', () => finish({ body })); worker.once('exit', () => finish({ body }))
      worker.once('message', value => {
        if (!value?.ok || !record(value.body)) { finish({ body }); return }
        try { boundedJson(value.body) } catch { finish({ body }); return }
        finish({ body: value.body, ...(value.rejection ? { rejection: value.rejection } : {}) })
      })
      worker.postMessage({ body, options, context })
    })
  }
  async function handle(event, ctx = {}) {
    if (ctx.signal?.aborted) fail('CANCELLED')
    if (event?.type !== 'messages' || ctx.hostDerived !== true) return { payload: event?.payload }
    const payload = event.payload, nested = record(payload?.request) ? 'request' : record(payload?.body) ? 'body' : null
    const result = await transformRequest(nested ? payload[nested] : payload, ctx)
    if (result.rejection) {
      const rejection = { status: result.rejection.status, message: result.rejection.message.replace(/[\u0000-\u001f\u007f]/g, ' ').slice(0, 1024) || 'Request rejected by parameter rules' }
      if (typeof ctx.reject === 'function') ctx.reject(rejection)
      return { payload, cancel: true }
    }
    return { payload: nested ? { ...payload, [nested]: result.body } : result.body }
  }
  async function rpc({ pageId, method, input = {} }, ctx = {}) {
    if (ctx.owner !== true || pageId !== 'settings') fail('PARAM_PAGE_SCOPE_DENIED')
    if (ctx.signal?.aborted) fail('CANCELLED')
    if (method === 'settings.load') return { revision, options: structuredClone(live) }
    if (method === 'settings.validate') { optionsOf(input.options); return { valid: true } }
    if (method === 'settings.preview') {
      const body = boundedJson(input.body, 128 * 1024)
      if (!record(body)) fail('PARAM_PREVIEW_INVALID')
      return transformRequest(body, { protocol: input.protocol ?? 'chat', model: body.model, agent: 'preview', signal: ctx.signal })
    }
    if (method !== 'settings.save') fail('PARAM_PAGE_METHOD_DENIED')
    const previous = saveTail; let release; saveTail = new Promise(resolve => { release = resolve }); await previous
    try {
      if (!record(input) || Object.keys(input).some(key => !['expectedRevision', 'options'].includes(key)) || !Number.isSafeInteger(input.expectedRevision) || input.expectedRevision < 0) fail('PARAM_SETTINGS_INVALID')
      const next = optionsOf(input.options)
      if (typeof settings?.compareAndSwap !== 'function') fail('PARAM_SETTINGS_PORT_UNAVAILABLE')
      const saved = await settings.compareAndSwap(input.expectedRevision, next)
      if (!Number.isSafeInteger(saved?.revision) || saved.revision <= revision) fail('PARAM_SETTINGS_INVALID')
      live = next; revision = saved.revision
      return { saved: true, revision }
    } finally { release() }
  }
  return { services: { hooks: { handle }, pages: { rpc } }, middleware: { transformRequest }, async initialize() {
    if (typeof settings?.read === 'function') {
      const saved = await settings.read()
      if (!Number.isSafeInteger(saved?.revision) || saved.revision < 0) fail('PARAM_SETTINGS_INVALID')
      const restored = saved.value == null ? live : optionsOf(saved.value); live = restored; revision = saved.revision
    }
  }, async close() { closed = true; const workers = [...active.keys()]; for (const cancel of active.values()) cancel(); await Promise.allSettled(workers.map(worker => worker.terminate())); active.clear() } }
}
