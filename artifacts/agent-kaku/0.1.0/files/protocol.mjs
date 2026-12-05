import { copy, fail, errorCode, record, exact, owns, localId, clean, checkScope, abortCheck, waitFor } from './common.mjs'
import { ID, VERSION, AGENT_ID, LABEL, ACTIVATION, HOST_CONTRACT, PERMISSION, inputSchema, configurationPlan } from './mapping.mjs'
export * from './common.mjs'
export * from './mapping.mjs'
export const descriptor = Object.freeze({ id: AGENT_ID, name: LABEL, description: 'Plan ' + LABEL + ' external application configuration. Applying or restoring settings requires an authorized native configuration port; no conversation or tool execution protocol is bundled.', tools: Object.freeze([]), hooks: Object.freeze([]), permissions: Object.freeze([PERMISSION]), sessionEvents: true, inputSchema })
export const modelsOf = () => []
export const usageOf = () => ({ state: 'unknown', used: null, limit: null, remaining: null, source: 'not-provided' })
export async function onSessionEvent(event, context = {}) {
  abortCheck(context.signal)
  const code = errorCode('EVENT_INVALID')
  if (!record(event) || !localId(event.sessionId) || !clean(event.type, 64) || !owns(event, 'payload')) fail(code)
  checkScope(event.accountRef, context.accountRef)
  if (event.type === 'session-start') {
    if (!record(event.payload) || !owns(event.payload, 'input')) fail(code)
    if (event.payload.input === null) return { agentId: AGENT_ID, status: 'needs-input', applied: false }
    return {
      agentId: AGENT_ID, status: 'host-required', applied: false, requiredPort: HOST_CONTRACT,
      activation: ACTIVATION, plan: configurationPlan(event.payload.input, { accountRef: context.accountRef }),
    }
  }
  if (event.type === 'session-end') return { agentId: AGENT_ID, status: 'observed', disconnect: false }
  return { agentId: AGENT_ID, status: 'ignored', event: event.type }
}
export function receiptOf(value) {
  const code = errorCode('RESPONSE_INVALID')
  exact(value, ['action', 'state', 'revision', 'changed'], code)
  if (!['connect', 'restore', 'status'].includes(value.action) || !['connected', 'disconnected'].includes(value.state)) fail(code)
  if (!localId(value.revision) || typeof value.changed !== 'boolean') fail(code)
  if (value.action === 'connect' && value.state !== 'connected' || value.action === 'restore' && value.state !== 'disconnected' || value.action === 'status' && value.changed) fail(code)
  return copy(value)
}
const safeSuffixes = ['PERMISSION_DENIED', 'ACCOUNT_SCOPE', 'INPUT_INVALID', 'GATEWAY_INVALID', 'RESPONSE_INVALID', 'RESPONSE_INCOMPLETE', 'CONCURRENT_EDIT', 'RECOVERY_CONFLICT', 'NOT_INSTALLED', 'CLOSED', 'BUSY']
export function safeCode(error) {
  if (error?.code === 'CANCELLED') return 'CANCELLED'
  return safeSuffixes.some(suffix => errorCode(suffix) === error?.code) ? error.code : errorCode('HOST_FAILED')
}
/** Host configuration receipt records, not model tokens or upstream HTTP events. */
export async function* responseEvents(source, { signal } = {}) {
  let iterator, seenReceipt = false, finished = false, exhausted = false
  yield { type: 'start' }
  try {
    abortCheck(signal)
    iterator = source?.[Symbol.asyncIterator]?.() ?? source?.[Symbol.iterator]?.()
    if (!iterator || typeof iterator.next !== 'function') fail(errorCode('RESPONSE_INVALID'))
    while (true) {
      abortCheck(signal)
      const next = await waitFor(iterator.next(), signal)
      if (!record(next) || typeof next.done !== 'boolean') fail(errorCode('RESPONSE_INVALID'))
      if (next.done) { exhausted = true; break }
      const packet = next.value
      if (!record(packet) || finished) fail(errorCode('RESPONSE_INVALID'))
      if (packet.type === 'error') fail(safeCode({ code: packet.code }))
      if (packet.type === 'receipt') {
        exact(packet, ['type', 'receipt'], errorCode('RESPONSE_INVALID'))
        if (seenReceipt) fail(errorCode('RESPONSE_INVALID'))
        const receipt = receiptOf(packet.receipt); seenReceipt = true
        yield { type: 'configuration', receipt }
      } else if (packet.type === 'finish') {
        exact(packet, ['type'], errorCode('RESPONSE_INVALID')); finished = true
      } else fail(errorCode('RESPONSE_INVALID'))
    }
    abortCheck(signal)
    if (!seenReceipt || !finished) fail(errorCode('RESPONSE_INCOMPLETE'))
    yield { type: 'finish' }
  } catch (error) {
    const code = signal?.aborted ? 'CANCELLED' : safeCode(error)
    if (code === 'CANCELLED') yield { type: 'cancelled', code }
    else yield { type: 'error', error: { code, message: code } }
  } finally {
    if (!exhausted && typeof iterator?.return === 'function') {
      try { Promise.resolve(iterator.return()).catch(() => {}) } catch {}
    }
  }
}
