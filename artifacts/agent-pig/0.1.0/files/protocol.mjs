import { AGENT_ID, NAME, TARGETS, MANAGED, CREDENTIAL_NAME, ACTIVATION, makeChanges } from './target.mjs'

export { AGENT_ID }
export const ID = 'agent-' + AGENT_ID
export const VERSION = '0.1.0'
export const HOST_CONTRACT = 'ofm-' + AGENT_ID + '-configuration/1'
export const PERMISSION = AGENT_ID + '.configure'
export const copy = value => structuredClone(value)
export const errorCode = suffix => AGENT_ID.replaceAll('-', '_').toUpperCase() + '_' + suffix
export function fail(code) { throw Object.assign(new Error(code), { code }) }
const object = value => value !== null && typeof value === 'object' && !Array.isArray(value) && Object.prototype.toString.call(value) === '[object Object]'
const own = (value, key) => Object.hasOwn(value, key)
const localId = value => typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(value)
const clean = (value, max) => typeof value === 'string' && value.length > 0 && value.length <= max && value.trim() === value && !/[\u0000-\u001f\u007f]/.test(value)
const modelId = value => clean(value, 512) && /^[A-Za-z0-9][A-Za-z0-9._:/@+\-]*$/.test(value)
function exact(value, allowed, code) {
  if (!object(value) || Object.keys(value).some(key => !allowed.includes(key))) fail(code)
}
export function abortCheck(signal) { if (signal?.aborted) fail('CANCELLED') }
export async function waitFor(value, signal) {
  const pending = Promise.resolve(value)
  pending.catch(() => {})
  abortCheck(signal)
  if (!signal) return pending
  let listener
  try {
    return await Promise.race([pending, new Promise((_resolve, reject) => {
      listener = () => reject(Object.assign(new Error('CANCELLED'), { code: 'CANCELLED' }))
      signal.addEventListener('abort', listener, { once: true })
      if (signal.aborted) listener()
    })])
  } finally { if (listener) signal.removeEventListener('abort', listener) }
}
function accountOf(value) {
  const code = errorCode('ACCOUNT_SCOPE')
  exact(value, ['packageId', 'providerId', 'accountId'], code)
  if (!['packageId', 'providerId', 'accountId'].every(key => localId(value[key]))) fail(code)
  return copy(value)
}
export function checkScope(requested, trusted) {
  const owner = trusted == null ? null : accountOf(trusted)
  if (requested !== undefined) {
    const account = accountOf(requested)
    if (!owner || ['packageId', 'providerId', 'accountId'].some(key => owner[key] !== account[key])) fail(errorCode('ACCOUNT_SCOPE'))
  }
  return owner
}
const accountSchema = { type: 'object', properties: { packageId: { type: 'string' }, providerId: { type: 'string' }, accountId: { type: 'string' } }, required: ['packageId', 'providerId', 'accountId'], additionalProperties: false }
export const inputSchema = { anyOf: [{ type: 'null' }, {
  type: 'object', properties: {
    action: { enum: ['connect', 'restore', 'status'] },
    requestId: { type: 'string', minLength: 1, maxLength: 128 },
    selectedModel: { type: 'string', minLength: 1, maxLength: 512 },
    accountRef: accountSchema,
  }, required: ['action'], additionalProperties: false,
}] }
export const descriptor = Object.freeze({
  id: AGENT_ID, name: NAME,
  description: 'Plan ' + NAME + ' gateway settings; native configuration writes need an authorized host port. No chat engine, tools or application runtime is bundled.',
  tools: Object.freeze([]), hooks: Object.freeze([]), permissions: Object.freeze([PERMISSION]), sessionEvents: true, inputSchema,
})
export const credentialBindings = Object.freeze([Object.freeze({ target: 'configuration', name: CREDENTIAL_NAME, secret: 'gatewayKey', prefix: '' })])
export function checkInput(value, { requireRequest = false, accountRef } = {}) {
  const code = errorCode('INPUT_INVALID')
  exact(value, ['action', 'requestId', 'selectedModel', 'accountRef'], code)
  if (!['connect', 'restore', 'status'].includes(value.action)) fail(code)
  if ((requireRequest || own(value, 'requestId')) && !localId(value.requestId)) fail(code)
  if (value.action === 'connect' ? !modelId(value.selectedModel) : own(value, 'selectedModel')) fail(code)
  checkScope(value.accountRef, accountRef)
  return copy(value)
}
/** Only metadata explicitly supplied by the trusted host is available. */
export function modelsOf(context = {}) {
  if (context.models === undefined) return []
  const code = errorCode('MODELS_INVALID'), models = context.models, seen = new Set()
  if (!Array.isArray(models) || models.length > 512) fail(code)
  for (const model of models) {
    exact(model, ['id', 'name', 'context', 'output', 'images', 'efforts'], code)
    if (!modelId(model.id) || seen.has(model.id)) fail(code)
    seen.add(model.id)
    if (model.name !== undefined && !clean(model.name, 128)) fail(code)
    for (const key of ['context', 'output']) if (model[key] != null && (!Number.isSafeInteger(model[key]) || model[key] <= 0)) fail(code)
    if (model.images !== undefined && typeof model.images !== 'boolean') fail(code)
    if (model.efforts !== undefined && (!Array.isArray(model.efforts) || model.efforts.length > 7 || new Set(model.efforts).size !== model.efforts.length || !model.efforts.every(effort => ['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'].includes(effort)))) fail(code)
  }
  return copy(models)
}
export function configurationPlan(input, context = {}, baseUrl) {
  const checked = checkInput(input, { accountRef: context.accountRef })
  let changes = []
  if (checked.action === 'connect') {
    const supplied = modelsOf(context)
    const catalog = context.models === undefined ? [{ id: checked.selectedModel }] : supplied
    const selected = catalog.find(model => model.id === checked.selectedModel)
    if (!selected) fail(errorCode('MODELS_INVALID'))
    changes = makeChanges(selected, catalog, baseUrl)
  }
  return { action: checked.action, targetId: AGENT_ID, targets: copy(TARGETS), managed: copy(MANAGED), restorePolicy: 'restore-original-managed-values', activation: ACTIVATION, changes }
}
export function gatewayOf(value) {
  const code = errorCode('GATEWAY_INVALID')
  exact(value, ['baseUrl', 'credentialRef'], code)
  if (!clean(value.baseUrl, 2048) || !localId(value.credentialRef)) fail(code)
  let url
  try { url = new URL(value.baseUrl) } catch { fail(code) }
  if (url.username || url.password || url.search || url.hash || !/^\/v1\/?$/.test(url.pathname)) fail(code)
  const loopback = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && loopback)) fail(code)
  return { baseUrl: url.origin + '/v1', credentialRef: value.credentialRef }
}
export function prepareRequest(input, context = {}) {
  abortCheck(context.signal)
  const checked = checkInput(input, { requireRequest: true, accountRef: context.accountRef })
  const gateway = checked.action === 'connect' ? gatewayOf(context.gateway) : null
  return {
    requestId: checked.requestId, transport: 'host', url: 'ofm-host://' + AGENT_ID + '/configuration',
    method: checked.action === 'status' ? 'GET' : 'PATCH',
    body: configurationPlan(checked, context, gateway?.baseUrl), responseProtocol: HOST_CONTRACT, credentialRef: gateway?.credentialRef ?? null,
  }
}
export const usageOf = () => ({ state: 'unknown', used: null, limit: null, remaining: null, source: 'not-provided' })
export async function onSessionEvent(event, context = {}) {
  abortCheck(context.signal)
  const code = errorCode('EVENT_INVALID')
  exact(event, ['eventId', 'sessionId', 'turnId', 'toolId', 'type', 'occurredAt', 'accountRef', 'payload'], code)
  if (!localId(event.eventId) || !localId(event.sessionId) || !clean(event.type, 64) || !Number.isSafeInteger(event.occurredAt) || event.occurredAt < 0 || !own(event, 'payload')) fail(code)
  for (const key of ['turnId', 'toolId']) if (event[key] !== undefined && !localId(event[key])) fail(code)
  checkScope(event.accountRef, context.accountRef)
  if (event.type === 'session-start') {
    if (!object(event.payload) || !own(event.payload, 'input')) fail(code)
    if (event.payload.input === null) return { agentId: AGENT_ID, status: 'needs-input', applied: false }
    return { agentId: AGENT_ID, status: 'host-required', applied: false, requiredPort: HOST_CONTRACT, plan: configurationPlan(event.payload.input, { accountRef: context.accountRef }) }
  }
  if (event.type === 'session-end') return { agentId: AGENT_ID, status: 'observed', disconnect: false }
  return { agentId: AGENT_ID, status: 'ignored', event: event.type }
}
export function receiptOf(value) {
  const code = errorCode('RESPONSE_INVALID')
  exact(value, ['action', 'state', 'revision', 'changed'], code)
  if (!['connect', 'restore', 'status'].includes(value.action) || !['connected', 'disconnected'].includes(value.state) || !localId(value.revision) || typeof value.changed !== 'boolean') fail(code)
  if (value.action === 'connect' && value.state !== 'connected' || value.action === 'restore' && value.state !== 'disconnected' || value.action === 'status' && value.changed) fail(code)
  return copy(value)
}
const safeErrors = ['PERMISSION_DENIED', 'ACCOUNT_SCOPE', 'INPUT_INVALID', 'MODELS_INVALID', 'GATEWAY_INVALID', 'RESPONSE_INVALID', 'RESPONSE_INCOMPLETE', 'CONCURRENT_EDIT', 'RECOVERY_CONFLICT', 'NOT_INSTALLED', 'CLOSED', 'BUSY']
export function safeCode(error) {
  if (error?.code === 'CANCELLED') return 'CANCELLED'
  return safeErrors.some(suffix => error?.code === errorCode(suffix)) ? error.code : errorCode('HOST_FAILED')
}
/** Structured native receipts only: not an HTTP/model streaming protocol. */
export async function* responseEvents(source, { signal } = {}) {
  let iterator, received = false, finished = false, exhausted = false
  yield { type: 'start' }
  try {
    abortCheck(signal)
    iterator = source?.[Symbol.asyncIterator]?.() ?? source?.[Symbol.iterator]?.()
    if (!iterator || typeof iterator.next !== 'function') fail(errorCode('RESPONSE_INVALID'))
    for (;;) {
      abortCheck(signal)
      const next = await waitFor(iterator.next(), signal)
      if (!object(next) || typeof next.done !== 'boolean') fail(errorCode('RESPONSE_INVALID'))
      if (next.done) { exhausted = true; break }
      const packet = next.value
      if (!object(packet) || finished) fail(errorCode('RESPONSE_INVALID'))
      if (packet.type === 'error') fail(safeCode({ code: packet.code }))
      if (packet.type === 'receipt') {
        exact(packet, ['type', 'receipt'], errorCode('RESPONSE_INVALID'))
        if (received) fail(errorCode('RESPONSE_INVALID'))
        const receipt = receiptOf(packet.receipt); received = true
        yield { type: 'configuration', receipt }
      } else if (packet.type === 'finish') {
        exact(packet, ['type'], errorCode('RESPONSE_INVALID')); finished = true
      } else fail(errorCode('RESPONSE_INVALID'))
    }
    abortCheck(signal)
    if (!received || !finished) fail(errorCode('RESPONSE_INCOMPLETE'))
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
