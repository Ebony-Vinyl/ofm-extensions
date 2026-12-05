import { fail, object, result, safeError } from './guard.mjs'
export function createScopedHost({ page, prepare, dispatch, timeoutMs = 30000 }) {
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 300000) fail('PAGE_INPUT_INVALID')
  let closed = false
  const active = new Set()
  async function rpc(envelope, context = {}) {
    if (context.owner !== true || envelope?.pageId !== page.id) fail('PAGE_SCOPE_DENIED')
    if (closed) fail('PAGE_CLOSED')
    if (context.signal?.aborted) fail('CANCELLED')
    object(envelope, ['pageId', 'method', 'input'])
    if (!page.rpcMethods.includes(envelope.method)) fail('PAGE_METHOD_DENIED')
    const input = prepare(envelope.method, envelope.input)
    if (active.size >= 16) fail('PAGE_BUSY')
    const controller = new AbortController()
    let rejectStop, timer
    const stopped = new Promise((_, reject) => { rejectStop = reject })
    const stop = code => { rejectStop(safeErrorFor(code)); controller.abort() }
    const abort = () => stop('CANCELLED')
    const entry = { stop }; active.add(entry)
    context.signal?.addEventListener('abort', abort, { once: true })
    const ctx = { signal: controller.signal, alive() { if (closed) fail('PAGE_CLOSED'); if (controller.signal.aborted || context.signal?.aborted) fail('CANCELLED') } }
    timer = setTimeout(() => stop('PAGE_TIMEOUT'), timeoutMs)
    try {
      const value = await Promise.race([Promise.resolve().then(() => { ctx.alive(); return dispatch(envelope.method, input, ctx) }), stopped])
      ctx.alive(); return result(value)
    } catch (error) { throw safeError(error) }
    finally { clearTimeout(timer); active.delete(entry); context.signal?.removeEventListener('abort', abort) }
  }
  return { services: { pages: { rpc } }, integrationStatus: { product: 'NOT_CONNECTED', transport: 'OWNER_SCOPED_RPC' }, async close() { if (closed) return; closed = true; for (const entry of active) entry.stop('PAGE_CLOSED') } }
}
function safeErrorFor(code) { try { fail(code) } catch (error) { return error } }
