export const ID = 'agent-citebox'
export const VERSION = '0.1.0'
export const AGENT_ID = 'citebox'
export const HOST_CONTRACT = 'citebox-configuration/1'
export const PERMISSION = 'citebox.configure'
export const TARGET = '~/.config/citebox/magpie.json'
export const credentialBindings = Object.freeze([Object.freeze({ target: 'configuration', name: 'apiKey', secret: 'gatewayKey', prefix: '' })])
export const inputSchema = { anyOf: [{ type: 'null' }, { type: 'object', properties: { action: { enum: ['connect', 'disconnect'] }, requestId: { type: 'string', minLength: 1, maxLength: 128 }, accountRef: { type: 'object', properties: { packageId: { type: 'string' }, providerId: { type: 'string' }, accountId: { type: 'string' } }, required: ['packageId', 'providerId', 'accountId'], additionalProperties: false }, model: { type: 'object', properties: { id: { type: 'string', minLength: 1, maxLength: 512 }, context: {}, output: {}, efforts: { type: 'array', maxItems: 128 } }, required: ['id'], additionalProperties: false } }, required: ['action', 'requestId'], additionalProperties: false }] }
export const descriptor = Object.freeze({ id: AGENT_ID, name: 'CiteBox', description: 'Plan CiteBox gateway configuration and application-level reasoning preferences. Matching CiteBox builds read changes before the next operation; native file integration is required.', tools: [], hooks: [], permissions: [PERMISSION], sessionEvents: true, inputSchema })
export const copy = value => structuredClone(value)
export function fail(code) { throw Object.assign(new Error(code), { code }) }
const identifier = value => typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9._:@+-]{0,127}$/.test(value)
const object = value => value !== null && typeof value === 'object' && !Array.isArray(value)
function fields(value, allowed, code) { if (!object(value) || Object.keys(value).some(name => !allowed.includes(name))) fail(code) }
const validModelId = value => typeof value === 'string' && value.length > 0 && value.length <= 512 && value === value.trim() && !/[\u0000-\u001f\u007f]/.test(value)
export function abortCheck(signal) { if (signal?.aborted) fail('CANCELLED') }
export async function waitFor(value, signal) {
  const work = Promise.resolve(value); work.catch(() => {})
  abortCheck(signal)
  if (!signal) return work
  let cancel
  try { return await Promise.race([work, new Promise((_resolve, reject) => {
    cancel = () => reject(Object.assign(new Error('CANCELLED'), { code: 'CANCELLED' }))
    signal.addEventListener('abort', cancel, { once: true }); if (signal.aborted) cancel()
  })]) } finally { if (cancel) signal.removeEventListener('abort', cancel) }
}
export function accountOf(input, context) {
  const keys = ['packageId', 'providerId', 'accountId'], code = 'CITEBOX_ACCOUNT_SCOPE', ref = context?.accountRef
  fields(ref, keys, code)
  if (!keys.every(key => identifier(ref[key]))) fail(code)
  if (input?.accountRef !== undefined) { fields(input.accountRef, keys, code); if (!keys.every(key => input.accountRef[key] === ref[key])) fail(code) }
  return copy(ref)
}
export function checkInput(input) {
  const code = 'CITEBOX_INPUT_INVALID'
  fields(input, ['action', 'requestId', 'model', 'accountRef'], code)
  if (!identifier(input.requestId)) fail(code)
  switch (input.action) {
    case 'disconnect': if (Object.hasOwn(input, 'model')) fail(code); break
    case 'connect':
      fields(input.model, ['id', 'context', 'output', 'efforts'], code)
      if (!validModelId(input.model.id) || input.model.efforts !== undefined && (!Array.isArray(input.model.efforts) || input.model.efforts.length > 128)) fail(code)
      break
    default: fail(code)
  }
  return input
}
const capacity = value => Number.isInteger(value) && value >= 1 && value <= 4294967295 ? value : null
function knownFacts(model) {
  const result = { id: model.id }
  const context = capacity(model.context), output = capacity(model.output)
  if (context !== null) result.context = context
  if (output !== null) result.output = output
  if (Array.isArray(model.efforts)) {
    const efforts = model.efforts.filter(level => typeof level === 'string' && /^[a-z][a-z0-9_-]{0,31}$/.test(level))
    if (efforts.length > 0) result.efforts = efforts
  }
  return Object.keys(result).length === 1 ? null : result
}
/** No personal model settings are modified; CiteBox owns this independent preference. */
export function citationPreferences(modelId, snapshot, selection) {
  const facts = snapshot?.id === modelId ? knownFacts(snapshot) : null
  const efforts = facts?.efforts ?? []
  const preferred = efforts.includes('medium') ? 'medium' : efforts.includes('high') ? 'high' : efforts[0] ?? null
  return { outputLimit: facts?.output ?? null, efforts: [...efforts], selectedEffort: efforts.includes(selection) ? selection : preferred, selectionScope: 'application-settings' }
}
function connectionValues(model, gateway) {
  const code = 'CITEBOX_GATEWAY_INVALID'
  fields(gateway, ['baseUrl', 'credentialRef'], code)
  if (!identifier(gateway.credentialRef) || typeof gateway.baseUrl !== 'string' || gateway.baseUrl.length > 2048 || /\s/.test(gateway.baseUrl)) fail(code)
  let parsed; try { parsed = new URL(gateway.baseUrl) } catch { fail(code) }
  if (!['http:', 'https:'].includes(parsed.protocol) || parsed.username || parsed.password || parsed.search || parsed.hash || !/^\/v1\/?$/.test(parsed.pathname) || /[\u0000-\u001f]/.test(gateway.baseUrl)) fail(code)
  const set = { baseURL: parsed.origin + '/v1', model: model.id }, modelInfo = knownFacts(model)
  if (modelInfo) set.modelInfo = modelInfo
  return { set, remove: modelInfo ? [] : ['modelInfo'], credentialRef: gateway.credentialRef }
}
export function prepareRequest(input, context = {}) {
  abortCheck(context.signal); checkInput(input); accountOf(input, context)
  const plan = input.action === 'connect' ? connectionValues(input.model, context.gateway) : { set: {}, remove: [], credentialRef: null }
  return { requestId: input.requestId, transport: 'host', url: 'ofm-host://citebox/configuration', method: 'PATCH', body: { action: input.action, target: TARGET, managedKeys: ['baseURL', 'apiKey', 'model', 'modelInfo'], set: plan.set, remove: plan.remove, restore: input.action === 'disconnect', takesEffect: 'next-operation' }, responseProtocol: HOST_CONTRACT, credentialRef: plan.credentialRef }
}
export async function onSessionEvent(event, context = {}) {
  abortCheck(context.signal)
  if (!object(event) || !identifier(event.sessionId) || !validModelId(event.type) || !Object.hasOwn(event, 'payload')) fail('CITEBOX_EVENT_INVALID')
  if (event.accountRef !== undefined) accountOf(event, context)
  if (event.type === 'session-end') return { agentId: AGENT_ID, status: 'observed', disconnect: false }
  if (event.type !== 'session-start') return { agentId: AGENT_ID, status: 'ignored', event: event.type }
  if (event.payload?.input == null) return { agentId: AGENT_ID, status: 'needs-input', applied: false }
  const command = checkInput(event.payload.input); accountOf(command, context)
  const modelInfo = command.action === 'connect' ? knownFacts(command.model) : null
  return { agentId: AGENT_ID, status: 'host-required', applied: false, action: command.action, target: TARGET, requiredPort: HOST_CONTRACT, takesEffect: 'next-operation', modelInfo, preferences: citationPreferences(command.model?.id, modelInfo) }
}
export const modelsOf = () => []
export const usageOf = () => ({ state: 'unknown', used: null, limit: null, remaining: null, unit: null })
const publicCodes = new Set(['CANCELLED', ...['ACCOUNT_SCOPE', 'INPUT_INVALID', 'GATEWAY_INVALID', 'RESPONSE_INVALID', 'PERMISSION_DENIED', 'CONCURRENT_EDIT', 'RECOVERY_CONFLICT', 'NOT_INSTALLED', 'CLOSED', 'BUSY', 'HOST_FAILED'].map(code => 'CITEBOX_' + code)])
export const safeCode = error => publicCodes.has(error?.code) ? error.code : 'CITEBOX_HOST_FAILED'
export function receiptOf(receipt, action) {
  const code = 'CITEBOX_RESPONSE_INVALID'
  fields(receipt, ['action', 'revision'], code)
  if (!['connect', 'disconnect'].includes(receipt.action) || !identifier(receipt.revision) || action !== undefined && receipt.action !== action) fail(code)
  return { action: receipt.action, revision: receipt.revision, takesEffect: 'next-operation' }
}
/** Bounded native receipt stream, not an API or token stream supplied by CiteBox. */
export async function* responseEvents(source, { signal } = {}) {
  yield { type: 'start' }
  let iterator
  try {
    const stream = await waitFor(source, signal)
    iterator = stream?.[Symbol.asyncIterator]?.() ?? (typeof stream !== 'string' ? stream?.[Symbol.iterator]?.() : null)
    if (!iterator) fail('CITEBOX_RESPONSE_INVALID')
    const decoder = new TextDecoder('utf-8', { fatal: true }); let pending = '', completion = null, chunks = 0
    const accept = frame => {
      if (frame?.type === 'error') fail(safeCode(frame))
      fields(frame, ['type', 'action', 'revision'], 'CITEBOX_RESPONSE_INVALID')
      if (frame.type !== 'finish' || completion !== null) fail('CITEBOX_RESPONSE_INVALID')
      completion = receiptOf({ action: frame.action, revision: frame.revision })
    }
    const parse = line => { let frame; try { frame = JSON.parse(line) } catch { fail('CITEBOX_RESPONSE_INVALID') }; accept(frame) }
    while (true) {
      abortCheck(signal); const part = await waitFor(iterator.next(), signal)
      if (part.done) break
      if (++chunks > 1024) fail('CITEBOX_RESPONSE_INVALID')
      if (typeof part.value === 'string' || ArrayBuffer.isView(part.value)) {
        pending += typeof part.value === 'string' ? decoder.decode() + part.value : decoder.decode(part.value, { stream: true })
        if (pending.length > 65536) fail('CITEBOX_RESPONSE_INVALID')
        const lines = pending.split('\n'); pending = lines.pop()
        for (const line of lines) if (line.trim()) parse(line)
      } else {
        if ((pending + decoder.decode()).trim()) fail('CITEBOX_RESPONSE_INVALID')
        pending = ''; accept(part.value)
      }
    }
    pending += decoder.decode(); if (pending.trim()) parse(pending)
    abortCheck(signal)
    if (completion === null) fail('CITEBOX_RESPONSE_INVALID')
    yield { type: 'finish', ...completion }
  } catch (error) {
    const code = signal?.aborted ? 'CANCELLED' : error instanceof TypeError ? 'CITEBOX_RESPONSE_INVALID' : safeCode(error)
    yield code === 'CANCELLED' ? { type: 'cancelled', code } : { type: 'error', error: { code, message: code } }
  } finally {
    if (iterator?.return) { try { Promise.resolve(iterator.return()).catch(() => {}) } catch { /* no private cleanup error escapes */ } }
  }
}
