import { Worker } from 'node:worker_threads'
import { onEvent, onResponse } from './engine.mjs'
import { record, fail, optionsOf, boundedJson, requestKey } from './protocol.mjs'

export function createModelMapHostServices({ configuration = {}, settings, clock = () => Date.now(), workerTimeoutMs = 400 } = {}) {
  if (!Number.isSafeInteger(workerTimeoutMs) || workerTimeoutMs < 25 || workerTimeoutMs > 2000) fail('MODEL_MAP_WORKER_BUDGET_INVALID')
  let live = optionsOf(configuration), revision = 0, saveTail = Promise.resolve(), closed = false
  const active = new Map(), states = new Map(), reservations = new Map()
  const expire = () => { const now = clock(); for (const [key, value] of states) if (now - value.at > 3600000) states.delete(key) }
  async function transformRequest(body, ctx = {}) {
    if (closed) fail('MODEL_MAP_CLOSED')
    if (ctx.signal?.aborted) fail('CANCELLED')
    if (!record(body) || typeof body.model !== 'string' || !body.model || body.model.length > 2048 || !Object.keys(live).length) return { body, state: {} }
    try { boundedJson(body) } catch { return { body, state: {} } }
    if (active.size >= 16) return { body, state: {} }
    const options = structuredClone(live)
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
      const timer = setTimeout(() => finish({ body, state: {} }), workerTimeoutMs); timer.unref?.()
      ctx.signal?.addEventListener('abort', cancel, { once: true }); if (ctx.signal?.aborted) { cancel(); return }
      worker.once('error', () => finish({ body, state: {} })); worker.once('exit', () => finish({ body, state: {} }))
      worker.once('message', value => {
        if (!value?.ok || !record(value.body)) { finish({ body, state: {} }); return }
        try { boundedJson(value.body) } catch { finish({ body, state: {} }); return }
        if (typeof value.body.model !== 'string' || !value.body.model || value.body.model.length > 2048 || /[\u0000-\u001f\u007f]/.test(value.body.model)) { finish({ body, state: {} }); return }
        finish({ body: value.body, state: value.state.asked ? { asked: value.state.asked, keep: options.keep_upstream_name === true } : {} })
      })
      worker.postMessage({ body, options })
    })
  }
  function restore(value, state, { stream = false, status = 200 } = {}) {
    if (!state?.asked || state.keep || !record(value) || !stream && status >= 400) return value
    try { boundedJson(value) } catch { return value }
    const copy = structuredClone(value), context = { state: { asked: state.asked }, options: { keep_upstream_name: state.keep }, status }
    return (stream ? onEvent(copy, context) : onResponse(copy, context)) ?? copy
  }
  async function handle(event, ctx = {}) {
    if (ctx.hostDerived !== true) return { payload: event?.payload }
    const key = requestKey(ctx)
    if (ctx.phase === 'cleanup') { if (key) { states.delete(key); reservations.delete(key) }; return { payload: event?.payload } }
    if (ctx.signal?.aborted) { if (key) states.delete(key); fail('CANCELLED') }
    if (closed) fail('MODEL_MAP_CLOSED')
    expire()
    if (event?.type === 'messages') {
      const payload = event.payload, nested = record(payload?.request) ? 'request' : record(payload?.body) ? 'body' : null
      const body = nested ? payload[nested] : payload
      // A trustworthy request id is necessary for reply restoration. Duplicates
      // do not replace another in-flight request's private state.
      if (!key || reservations.has(key) || states.has(key) || states.size + reservations.size >= 1024) return { payload }
      const reservation = {}; reservations.set(key, reservation)
      try {
        const result = await transformRequest(body, ctx)
        if (reservations.get(key) !== reservation) return { payload }
        if (result.state.asked) states.set(key, { ...result.state, at: clock() })
        return { payload: nested ? { ...payload, [nested]: result.body } : result.body }
      } finally { if (reservations.get(key) === reservation) reservations.delete(key) }
    }
    if (event?.type !== 'response' || !key) return { payload: event?.payload }
    const state = states.get(key), payload = event.payload
    if (!state) return { payload }
    if (ctx.phase === 'stream' && record(payload?.executeEvent)) {
      const executeEvent = payload.executeEvent
      if (executeEvent.requestId !== ctx.requestId) return { payload }
      const next = { ...executeEvent }
      if (record(next.payload)) next.payload = restore(next.payload, state, { stream: true })
      if (record(next.result?.output)) next.result = { ...next.result, output: restore(next.result.output, state) }
      return { payload: { ...payload, executeEvent: next } }
    }
    const status = Number.isInteger(ctx.status) ? ctx.status : ctx.success === false ? 500 : 200
    return { payload: record(payload?.response) ? { ...payload, response: restore(payload.response, state, { status }) } : restore(payload, state, { status }) }
  }
  async function rpc({ pageId, method, input = {} }, ctx = {}) {
    if (ctx.owner !== true || pageId !== 'settings') fail('MODEL_MAP_PAGE_SCOPE_DENIED')
    if (ctx.signal?.aborted) fail('CANCELLED')
    if (method === 'settings.load') return { revision, options: structuredClone(live) }
    if (method === 'settings.validate') { optionsOf(input.options); return { valid: true } }
    if (method === 'settings.preview') {
      if (typeof input.model !== 'string' || !input.model || input.model.length > 2048) fail('MODEL_MAP_PREVIEW_INVALID')
      const result = await transformRequest({ model: input.model }, { signal: ctx.signal })
      return { asked: input.model, target: result.body.model, replyModel: result.state.asked && !result.state.keep ? result.state.asked : result.body.model, routing: 'target must be a visible allowed model in the same provider' }
    }
    if (method !== 'settings.save') fail('MODEL_MAP_PAGE_METHOD_DENIED')
    const previous = saveTail; let release; saveTail = new Promise(resolve => { release = resolve }); await previous
    try {
      if (!record(input) || Object.keys(input).some(key => !['expectedRevision', 'options'].includes(key)) || !Number.isSafeInteger(input.expectedRevision) || input.expectedRevision < 0) fail('MODEL_MAP_SETTINGS_INVALID')
      const next = optionsOf(input.options)
      if (typeof settings?.compareAndSwap !== 'function') fail('MODEL_MAP_SETTINGS_PORT_UNAVAILABLE')
      const saved = await settings.compareAndSwap(input.expectedRevision, next)
      if (!Number.isSafeInteger(saved?.revision) || saved.revision <= revision) fail('MODEL_MAP_SETTINGS_INVALID')
      live = next; revision = saved.revision
      return { saved: true, revision }
    } finally { release() }
  }
  return { services: { hooks: { handle }, pages: { rpc } }, middleware: { transformRequest, restore }, async initialize() {
    if (typeof settings?.read === 'function') {
      const saved = await settings.read()
      if (!Number.isSafeInteger(saved?.revision) || saved.revision < 0) fail('MODEL_MAP_SETTINGS_INVALID')
      const restored = saved.value == null ? live : optionsOf(saved.value); live = restored; revision = saved.revision
    }
  }, async close() { closed = true; states.clear(); reservations.clear(); const workers = [...active.keys()]; for (const cancel of active.values()) cancel(); await Promise.allSettled(workers.map(worker => worker.terminate())); active.clear() } }
}
