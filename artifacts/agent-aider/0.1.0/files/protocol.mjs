export const ID = 'agent-aider'
export const VERSION = '0.1.0'
export const AGENT_ID = 'aider'
const LABEL = 'Aider'
const ERROR_PREFIX = 'AIDER'
const FORMAT = 'yaml'
const CONFIG_LOCATION = '~/.aider.conf.yml'
const MODEL_PREFIX = 'openai/'
const BASE_FIELD = 'openai-api-base'
const KEY_FIELD = 'openai-api-key'
const EXTRA_FIELDS = { 'show-model-warnings': false }
const RESTORE_POLICY = 'restore-original-values'
export const ACTIVATION = 'restart-required'
export const HOST_CONTRACT = 'ofm-' + AGENT_ID + '-configuration/1'
export const PERMISSION = AGENT_ID + '.configure'
const MANAGED_KEYS = ['model', BASE_FIELD, KEY_FIELD, ...Object.keys(EXTRA_FIELDS)]
export const credentialBindings = Object.freeze([Object.freeze({ target: 'configuration', name: KEY_FIELD, secret: 'gatewayKey', prefix: '' })])
const accountSchema = { type: 'object', properties: { packageId: { type: 'string' }, providerId: { type: 'string' }, accountId: { type: 'string' } }, required: ['packageId', 'providerId', 'accountId'], additionalProperties: false }
export const inputSchema = { anyOf: [
  { type: 'null' },
  { type: 'object', properties: {
    requestId: { type: 'string', minLength: 1 },
    action: { enum: ['connect', 'restore', 'status'] },
    selectedModel: { type: 'string', minLength: 1, maxLength: 512 },
    accountRef: accountSchema,
  }, required: ['action'], additionalProperties: false },
] }
export const descriptor = Object.freeze({
  id: AGENT_ID, name: LABEL,
  description: 'Plan ' + LABEL + ' gateway configuration. Applying or restoring local settings requires an authorized native configuration port; no coding or dictation engine is bundled.',
  tools: Object.freeze([]), hooks: Object.freeze([]),
  permissions: Object.freeze([PERMISSION]), sessionEvents: true, inputSchema,
})
export const copy = value => structuredClone(value)
export function fail(code) { throw Object.assign(new Error(code), { code }) }
export const errorCode = suffix => ERROR_PREFIX + '_' + suffix
const record = value => value !== null && typeof value === 'object' && !Array.isArray(value) && Object.prototype.toString.call(value) === '[object Object]'
const owns = (value, key) => Object.hasOwn(value, key)
const localId = value => typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(value)
const clean = (value, max) => typeof value === 'string' && value.length > 0 && value.length <= max && value === value.trim() && !/[\u0000-\u001f\u007f]/.test(value)
function exact(value, keys, code) {
  if (!record(value) || Object.keys(value).some(key => !keys.includes(key))) fail(code)
}
export function abortCheck(signal) { if (signal?.aborted) fail('CANCELLED') }
export async function waitFor(value, signal) {
  const pending = Promise.resolve(value)
  pending.catch(() => {})
  abortCheck(signal)
  if (!signal) return pending
  let cancel
  try {
    return await Promise.race([pending, new Promise((_resolve, reject) => {
      cancel = () => reject(Object.assign(new Error('CANCELLED'), { code: 'CANCELLED' }))
      signal.addEventListener('abort', cancel, { once: true })
      if (signal.aborted) cancel()
    })])
  } finally { if (cancel) signal.removeEventListener('abort', cancel) }
}
function accountOf(value) {
  const code = errorCode('ACCOUNT_SCOPE')
  exact(value, ['packageId', 'providerId', 'accountId'], code)
  if (!['packageId', 'providerId', 'accountId'].every(key => localId(value[key]))) fail(code)
  return copy(value)
}
export function checkScope(supplied, trusted) {
  const owner = trusted == null ? null : accountOf(trusted)
  if (supplied !== undefined) {
    const requested = accountOf(supplied)
    if (!owner || ['packageId', 'providerId', 'accountId'].some(key => requested[key] !== owner[key])) fail(errorCode('ACCOUNT_SCOPE'))
  }
  return owner
}
export function checkInput(value, { requireRequest = false, accountRef } = {}) {
  const code = errorCode('INPUT_INVALID')
  exact(value, ['requestId', 'action', 'selectedModel', 'accountRef'], code)
  if (!['connect', 'restore', 'status'].includes(value.action)) fail(code)
  if ((requireRequest || owns(value, 'requestId')) && !localId(value.requestId)) fail(code)
  if (value.action === 'connect') {
    if (!clean(value.selectedModel, 512) || !/^[A-Za-z0-9][A-Za-z0-9._:/@+\-]*$/.test(value.selectedModel)) fail(code)
  } else if (owns(value, 'selectedModel')) fail(code)
  checkScope(value.accountRef, accountRef)
  return copy(value)
}
export function configurationPlan(input, context = {}) {
  const checked = checkInput(input, context)
  return {
    action: checked.action, targetId: AGENT_ID, format: FORMAT, configLocation: CONFIG_LOCATION,
    managedKeys: [...MANAGED_KEYS], restorePolicy: RESTORE_POLICY,
    set: checked.action === 'connect' ? { model: MODEL_PREFIX + checked.selectedModel, ...EXTRA_FIELDS } : {},
  }
}
export function gatewayOf(value) {
  const code = errorCode('GATEWAY_INVALID')
  exact(value, ['baseUrl', 'credentialRef'], code)
  if (!clean(value.baseUrl, 2048) || !localId(value.credentialRef)) fail(code)
  let parsed
  try { parsed = new URL(value.baseUrl) } catch { fail(code) }
  if (parsed.username || parsed.password || parsed.search || parsed.hash || !/^\/v1\/?$/.test(parsed.pathname)) fail(code)
  const loopback = ['localhost', '127.0.0.1', '[::1]'].includes(parsed.hostname)
  if (parsed.protocol !== 'https:' && !(parsed.protocol === 'http:' && loopback)) fail(code)
  return { baseUrl: parsed.origin + '/v1', credentialRef: value.credentialRef }
}
export function prepareRequest(input, context = {}) {
  abortCheck(context.signal)
  const checked = checkInput(input, { requireRequest: true, accountRef: context.accountRef })
  const body = configurationPlan(checked, { accountRef: context.accountRef })
  const gateway = checked.action === 'connect' ? gatewayOf(context.gateway) : null
  if (gateway) body.set[BASE_FIELD] = gateway.baseUrl
  return {
    requestId: checked.requestId, transport: 'host', url: 'ofm-host://' + AGENT_ID + '/configuration',
    method: checked.action === 'status' ? 'GET' : 'PATCH', body,
    responseProtocol: HOST_CONTRACT, credentialRef: gateway?.credentialRef ?? null,
  }
}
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
