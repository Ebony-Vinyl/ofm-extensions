import { PREFIX, prepareRequest, responseEvents, scoped, errorOf, fail, checkAbort } from './protocol.mjs'
import { abortable } from './stream.mjs'

export function createExecution({ prepare = prepareRequest, readMethods = {}, admit = () => () => {}, observe = () => {} } = {}) {
  let closed = false
  const controllers = new Set()
  const open = signal => { if (closed) fail('HOST_CLOSED'); checkAbort(signal) }
  function lease(signal) {
    open(signal)
    const controller = new AbortController(), abort = () => controller.abort()
    signal?.addEventListener('abort', abort, { once: true }); controllers.add(controller)
    if (signal?.aborted) abort()
    return { signal: controller.signal, release() { signal?.removeEventListener('abort', abort); controllers.delete(controller) } }
  }
  async function run(signal, operation) {
    const active = lease(signal)
    try { const value = await abortable(operation(active.signal), active.signal, PREFIX); open(active.signal); return value }
    finally { active.release() }
  }
  async function* execute(request, context) {
    let stream, active, releaseSlot, sequence = 0, pendingFinish
    const event = value => ({ requestId: request.requestId, sequence: sequence++, ...value })
    try {
      scoped(request, context); active = lease(context.signal)
      const current = { ...context, signal: active.signal }, plan = prepare(request, current)
      releaseSlot = admit(context.accountRef)
      yield event({ type: 'start', payload: { providerId: context.accountRef.providerId } })
      if (typeof context.transport?.requestStream !== 'function') fail('STREAM_PORT_REQUIRED')
      stream = await abortable(context.transport.requestStream(plan, { signal: active.signal, retry: { maxAttempts: 1 }, timeoutMs: request.timeoutMs ?? 600000 }), active.signal, PREFIX)
      if (!stream || !stream.completion) fail('TRANSPORT_COMPLETION_REQUIRED')
      const completion = Promise.resolve(stream.completion).then(() => null, error => error)
      for await (const value of responseEvents(stream.body, { signal: active.signal, accountRef: context.accountRef })) {
        if (value.type === 'finish') pendingFinish = value
        else { if (value.type === 'error') observe(value.error, context.accountRef); yield event(value) }
      }
      if (pendingFinish) {
        const failure = await abortable(completion, active.signal, PREFIX)
        if (failure) throw failure
        checkAbort(active.signal); observe(null, context.accountRef); yield event(pendingFinish)
      }
    } catch (error) {
      if (!sequence) yield event({ type: 'start', payload: {} })
      if (context.signal?.aborted || active?.signal.aborted || error.code === `${PREFIX}_CANCELLED`) yield event({ type: 'cancelled', reason: `${PREFIX}_CANCELLED` })
      else { const safe = errorOf(error); observe(safe, context.accountRef); yield event({ type: 'error', error: safe }) }
    } finally {
      try { await stream?.cancel?.() } catch {}
      releaseSlot?.(); active?.release()
    }
  }
  return { open, run, services: { execute, read: { methods: readMethods } },
    async close() { closed = true; for (const controller of controllers) controller.abort() } }
}
