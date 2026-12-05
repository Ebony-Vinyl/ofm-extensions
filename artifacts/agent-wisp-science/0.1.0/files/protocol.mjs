export const ID = 'agent-wisp-science'
export const VERSION = '0.1.0'
export const AGENT_ID = 'wisp-science'
export const HOST_CONTRACT = 'wisp-science-configuration/1'
export const PERMISSION = 'wisp-science.configure'
export const TARGET = '~/.config/wisp-science/magpie.json'
export const credentialBindings = Object.freeze([Object.freeze({ target: 'configuration', name: 'apiKey', secret: 'gatewayKey', prefix: '' })])
const accountSchema = { type: 'object', properties: { packageId: { type: 'string' }, providerId: { type: 'string' }, accountId: { type: 'string' } }, required: ['packageId', 'providerId', 'accountId'], additionalProperties: false }
export const inputSchema = { anyOf: [{ type: 'null' }, { type: 'object', properties: { action: { enum: ['connect', 'disconnect'] }, requestId: { type: 'string', minLength: 1, maxLength: 128 }, accountRef: accountSchema, model: { type: 'object', properties: { id: { type: 'string', minLength: 1, maxLength: 512 }, context: {}, output: {}, efforts: { type: 'array', maxItems: 128 } }, required: ['id'], additionalProperties: false } }, required: ['action', 'requestId'], additionalProperties: false }] }
export const descriptor = Object.freeze({ id: AGENT_ID, name: 'Wisp Science', description: 'Preview Wisp Science gateway configuration and conversation-scoped reasoning options. Matching application builds and an authorized native configuration port are required; restart after connection changes.', tools: [], hooks: [], permissions: [PERMISSION], sessionEvents: true, inputSchema })
export const copy = value => structuredClone(value)
export function fail(code) { throw Object.assign(new Error(code), { code }) }
const isObject = value => value !== null && typeof value === 'object' && !Array.isArray(value)
const token = value => typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9._:@+-]{0,127}$/.test(value)
const modelName = value => typeof value === 'string' && value.length > 0 && value.length <= 512 && value === value.trim() && !/[\u0000-\u001f\u007f]/.test(value)
function only(value, names, code) { if (!isObject(value) || Object.keys(value).some(name => !names.includes(name))) fail(code) }
export function abortCheck(signal) { if (signal?.aborted) fail('CANCELLED') }
export async function waitFor(value, signal) {
  const work = Promise.resolve(value); work.catch(() => {})
  abortCheck(signal)
  if (!signal) return work
  let onAbort
  try {
    return await Promise.race([work, new Promise((_resolve, reject) => {
      onAbort = () => reject(Object.assign(new Error('CANCELLED'), { code: 'CANCELLED' }))
      signal.addEventListener('abort', onAbort, { once: true }); if (signal.aborted) onAbort()
    })])
  } finally { if (onAbort) signal.removeEventListener('abort', onAbort) }
}
export function accountOf(input, context = {}) {
  const code = 'WISP_SCIENCE_ACCOUNT_SCOPE', names = ['packageId', 'providerId', 'accountId']
  only(context.accountRef, names, code)
  if (!names.every(name => token(context.accountRef[name]))) fail(code)
  if (input?.accountRef !== undefined) {
    only(input.accountRef, names, code)
    if (!names.every(name => input.accountRef[name] === context.accountRef[name])) fail(code)
  }
  return copy(context.accountRef)
}
export function checkInput(input) {
  const code = 'WISP_SCIENCE_INPUT_INVALID'
  only(input, ['requestId', 'action', 'model', 'accountRef'], code)
  if (!token(input.requestId) || !['connect', 'disconnect'].includes(input.action)) fail(code)
  if (input.action === 'connect') {
    only(input.model, ['id', 'context', 'output', 'efforts'], code)
    if (!modelName(input.model.id)) fail(code)
    if (input.model.efforts !== undefined && (!Array.isArray(input.model.efforts) || input.model.efforts.length > 128)) fail(code)
  } else if (Object.hasOwn(input, 'model')) fail(code)
  return input
}
const positive32 = value => Number.isInteger(value) && value > 0 && value <= 0xffffffff ? value : null
function scienceFacts(model) {
  const info = { id: model.id }
  if (positive32(model.context) !== null) info.context = model.context
  if (positive32(model.output) !== null) info.output = model.output
  const efforts = Array.isArray(model.efforts) ? model.efforts.filter(level => typeof level === 'string' && /^[a-z][a-z0-9_-]{0,31}$/.test(level)) : []
  if (efforts.length) info.efforts = efforts
  return Object.keys(info).length > 1 ? info : null
}
/** Pure projection: a conversation's selection must not become a global setting. */
export function conversationSettings(selectedModel, snapshot, selection) {
  const current = snapshot?.id === selectedModel ? scienceFacts(snapshot) : null
  const availableEfforts = current?.efforts ?? []
  let effort = null
  for (const candidate of [selection, 'medium', 'high', availableEfforts[0]]) {
    if (availableEfforts.includes(candidate)) { effort = candidate; break }
  }
  return { contextCapacity: current?.context ?? null, outputLimit: current?.output ?? null, availableEfforts: [...availableEfforts], effort, selectionScope: 'conversation' }
}
function approvedGateway(value) {
  const code = 'WISP_SCIENCE_GATEWAY_INVALID'
  only(value, ['baseUrl', 'credentialRef'], code)
  if (!token(value.credentialRef) || typeof value.baseUrl !== 'string' || value.baseUrl.length > 2048 || /[\s\u0000-\u001f]/.test(value.baseUrl)) fail(code)
  let endpoint
  try { endpoint = new URL(value.baseUrl) } catch { fail(code) }
  if (!['http:', 'https:'].includes(endpoint.protocol) || endpoint.username || endpoint.password || endpoint.search || endpoint.hash || !/^\/v1\/?$/.test(endpoint.pathname)) fail(code)
  return { baseURL: endpoint.origin + '/v1', credentialRef: value.credentialRef }
}
export function prepareRequest(input, context = {}) {
  abortCheck(context.signal); checkInput(input); accountOf(input, context)
  const patch = { action: input.action, target: TARGET, managedKeys: ['baseURL', 'apiKey', 'model', 'modelInfo'], set: {}, remove: [], restore: input.action === 'disconnect', restartRequired: true }
  let credentialRef = null
  if (!patch.restore) {
    const endpoint = approvedGateway(context.gateway), snapshot = scienceFacts(input.model)
    patch.set.baseURL = endpoint.baseURL; patch.set.model = input.model.id
    if (snapshot !== null) patch.set.modelInfo = snapshot; else patch.remove = ['modelInfo']
    credentialRef = endpoint.credentialRef
  }
  return { requestId: input.requestId, transport: 'host', url: 'ofm-host://wisp-science/configuration', method: 'PATCH', body: patch, responseProtocol: HOST_CONTRACT, credentialRef }
}
export async function onSessionEvent(event, context = {}) {
  abortCheck(context.signal)
  if (!isObject(event) || !token(event.sessionId) || !modelName(event.type) || !Object.hasOwn(event, 'payload')) fail('WISP_SCIENCE_EVENT_INVALID')
  if (event.accountRef !== undefined) accountOf(event, context)
  if (event.type === 'session-end') return { agentId: AGENT_ID, status: 'observed', disconnect: false }
  if (event.type !== 'session-start') return { agentId: AGENT_ID, status: 'ignored', event: event.type }
  if (event.payload?.input == null) return { agentId: AGENT_ID, status: 'needs-input', applied: false }
  const input = checkInput(event.payload.input); accountOf(input, context)
  const modelInfo = input.action === 'connect' ? scienceFacts(input.model) : null
  return { agentId: AGENT_ID, status: 'host-required', applied: false, action: input.action, target: TARGET, requiredPort: HOST_CONTRACT, restartRequired: true, modelInfo, conversation: conversationSettings(input.model?.id, modelInfo) }
}
export const modelsOf = () => []
export const usageOf = () => ({ state: 'unknown', used: null, limit: null, remaining: null, unit: null })
const codes = new Set(['CANCELLED', ...['ACCOUNT_SCOPE', 'INPUT_INVALID', 'GATEWAY_INVALID', 'RESPONSE_INVALID', 'CONCURRENT_EDIT', 'RECOVERY_CONFLICT', 'NOT_INSTALLED', 'PERMISSION_DENIED', 'CLOSED', 'BUSY', 'HOST_FAILED'].map(name => 'WISP_SCIENCE_' + name)])
export const safeCode = error => codes.has(error?.code) ? error.code : 'WISP_SCIENCE_HOST_FAILED'
export function receiptOf(receipt, expected) {
  const code = 'WISP_SCIENCE_RESPONSE_INVALID'
  only(receipt, ['action', 'revision'], code)
  if (!token(receipt.revision) || !['connect', 'disconnect'].includes(receipt.action) || expected !== undefined && expected !== receipt.action) fail(code)
  return { action: receipt.action, revision: receipt.revision, restartRequired: true }
}
/** Native configuration receipts only: the application declares no token stream. */
export async function* responseEvents(source, { signal } = {}) {
  yield { type: 'start' }
  let cursor
  try {
    const stream = await waitFor(source, signal)
    cursor = stream?.[Symbol.asyncIterator]?.() ?? (typeof stream === 'string' ? null : stream?.[Symbol.iterator]?.())
    if (!cursor) fail('WISP_SCIENCE_RESPONSE_INVALID')
    let completed = null, pendingText = '', pieces = 0
    const decoder = new TextDecoder('utf-8', { fatal: true })
    const consume = value => {
      if (value?.type === 'error') fail(safeCode(value))
      only(value, ['type', 'action', 'revision'], 'WISP_SCIENCE_RESPONSE_INVALID')
      if (value.type !== 'finish' || completed) fail('WISP_SCIENCE_RESPONSE_INVALID')
      completed = receiptOf({ action: value.action, revision: value.revision })
    }
    const line = text => {
      if (!text.trim()) return
      let frame
      try { frame = JSON.parse(text) } catch { fail('WISP_SCIENCE_RESPONSE_INVALID') }
      consume(frame)
    }
    while (true) {
      abortCheck(signal)
      const item = await waitFor(cursor.next(), signal)
      if (item.done) break
      if (++pieces > 1024) fail('WISP_SCIENCE_RESPONSE_INVALID')
      const bytes = ArrayBuffer.isView(item.value)
      if (!bytes && typeof item.value !== 'string') {
        if ((pendingText + decoder.decode()).trim()) fail('WISP_SCIENCE_RESPONSE_INVALID')
        pendingText = ''; consume(item.value); continue
      }
      pendingText += bytes ? decoder.decode(item.value, { stream: true }) : decoder.decode() + item.value
      if (pendingText.length > 65536) fail('WISP_SCIENCE_RESPONSE_INVALID')
      for (let position; (position = pendingText.indexOf('\n')) >= 0;) {
        line(pendingText.slice(0, position)); pendingText = pendingText.slice(position + 1)
      }
    }
    line(pendingText + decoder.decode()); abortCheck(signal)
    if (!completed) fail('WISP_SCIENCE_RESPONSE_INVALID')
    yield { type: 'finish', ...completed }
  } catch (error) {
    const code = signal?.aborted ? 'CANCELLED' : error instanceof TypeError ? 'WISP_SCIENCE_RESPONSE_INVALID' : safeCode(error)
    if (code === 'CANCELLED') yield { type: 'cancelled', code }
    else yield { type: 'error', error: { code, message: code } }
  } finally {
    if (cursor?.return) { try { Promise.resolve(cursor.return()).catch(() => {}) } catch { /* primary result is retained */ } }
  }
}
