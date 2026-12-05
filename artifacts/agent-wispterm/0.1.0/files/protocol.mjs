export const ID = 'agent-wispterm'
export const VERSION = '0.1.0'
export const AGENT_ID = 'wispterm'
export const HOST_CONTRACT = 'wispterm-configuration/1'
export const PERMISSION = 'wispterm.configure'
export const TARGET = '~/.config/wispterm/magpie.json'
export const credentialBindings = Object.freeze([Object.freeze({ target: 'configuration', name: 'apiKey', secret: 'gatewayKey', prefix: '' })])
const accountSchema = { type: 'object', properties: { packageId: { type: 'string' }, providerId: { type: 'string' }, accountId: { type: 'string' } }, required: ['packageId', 'providerId', 'accountId'], additionalProperties: false }
export const inputSchema = { anyOf: [{ type: 'null' }, { type: 'object', properties: { action: { enum: ['connect', 'disconnect'] }, requestId: { type: 'string', minLength: 1, maxLength: 128 }, accountRef: accountSchema, model: { type: 'object', properties: { id: { type: 'string', minLength: 1, maxLength: 512 }, context: {}, output: {}, efforts: { type: 'array', maxItems: 128 } }, required: ['id'], additionalProperties: false } }, required: ['action', 'requestId'], additionalProperties: false }] }
export const descriptor = Object.freeze({ id: AGENT_ID, name: 'WispTerm', description: 'Preview WispTerm gateway configuration and terminal model defaults. Native authorized configuration writes and restart are required; no terminal tools are declared upstream.', tools: [], hooks: [], permissions: [PERMISSION], sessionEvents: true, inputSchema })
export const copy = value => structuredClone(value)
export function fail(code) { throw Object.assign(new Error(code), { code }) }
const record = value => value !== null && typeof value === 'object' && !Array.isArray(value)
const local = value => typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9._:@+-]{0,127}$/.test(value)
const text = value => typeof value === 'string' && value.length > 0 && value.length <= 512 && value === value.trim() && !/[\u0000-\u001f\u007f]/.test(value)
function exact(value, keys, code) { if (!record(value) || Object.keys(value).some(key => !keys.includes(key))) fail(code) }
export function abortCheck(signal) { if (signal?.aborted) fail('CANCELLED') }
export async function waitFor(value, signal) {
  const pending = Promise.resolve(value); pending.catch(() => {})
  abortCheck(signal)
  if (!signal) return pending
  let cancel
  try {
    return await Promise.race([pending, new Promise((_resolve, reject) => {
      cancel = () => reject(Object.assign(new Error('CANCELLED'), { code: 'CANCELLED' }))
      signal.addEventListener('abort', cancel, { once: true }); if (signal.aborted) cancel()
    })])
  } finally { if (cancel) signal.removeEventListener('abort', cancel) }
}
export function accountOf(input, context) {
  const code = 'WISPTERM_ACCOUNT_SCOPE', account = context?.accountRef
  exact(account, ['packageId', 'providerId', 'accountId'], code)
  if (!['packageId', 'providerId', 'accountId'].every(key => local(account[key]))) fail(code)
  if (input?.accountRef !== undefined) {
    exact(input.accountRef, ['packageId', 'providerId', 'accountId'], code)
    if (!['packageId', 'providerId', 'accountId'].every(key => input.accountRef[key] === account[key])) fail(code)
  }
  return copy(account)
}
export function checkInput(input) {
  const code = 'WISPTERM_INPUT_INVALID'
  exact(input, ['action', 'requestId', 'model', 'accountRef'], code)
  if (!local(input.requestId) || !['connect', 'disconnect'].includes(input.action)) fail(code)
  if (input.action === 'disconnect') { if (Object.hasOwn(input, 'model')) fail(code); return input }
  exact(input.model, ['id', 'context', 'output', 'efforts'], code)
  if (!text(input.model.id) || input.model.efforts !== undefined && (!Array.isArray(input.model.efforts) || input.model.efforts.length > 128)) fail(code)
  return input
}
const limit = value => Number.isInteger(value) && value > 0 && value <= 0xffffffff ? value : null
export function modelFacts(model) {
  const facts = { id: model.id }
  for (const key of ['context', 'output']) if (limit(model[key]) !== null) facts[key] = model[key]
  const levels = Array.isArray(model.efforts) ? model.efforts.filter(item => typeof item === 'string' && /^[a-z][a-z0-9_-]{0,31}$/.test(item)) : []
  if (levels.length) facts.efforts = levels
  return Object.keys(facts).length > 1 ? facts : null
}
/** A view of the matching terminal build's documented defaults, not a model capability claim. */
export function terminalSettings(settings = {}) {
  const facts = settings.modelInfo?.id === settings.model ? modelFacts(settings.modelInfo) : null
  const overrides = {}
  for (const key of ['thinking', 'reasoningEffort', 'maxTokens', 'protocol', 'stream', 'agent', 'systemPrompt', 'vision']) if (Object.hasOwn(settings, key)) overrides[key] = copy(settings[key])
  return { contextCapacity: facts?.context ?? null, outputLimit: limit(settings.maxTokens) ?? facts?.output ?? 8192, reasoningEffort: facts?.efforts?.includes(settings.reasoningEffort) ? settings.reasoningEffort : 'auto', visionRequested: settings.vision !== false, overrides }
}
function gatewayOf(gateway) {
  const code = 'WISPTERM_GATEWAY_INVALID'
  exact(gateway, ['baseUrl', 'credentialRef'], code)
  if (typeof gateway.baseUrl !== 'string' || gateway.baseUrl.length > 2048 || /[\s\u0000-\u001f]/.test(gateway.baseUrl) || !local(gateway.credentialRef)) fail(code)
  let url; try { url = new URL(gateway.baseUrl) } catch { fail(code) }
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash || !/^\/v1\/?$/.test(url.pathname)) fail(code)
  return { baseUrl: url.origin + '/v1', credentialRef: gateway.credentialRef }
}
export function prepareRequest(input, context = {}) {
  abortCheck(context.signal); checkInput(input); accountOf(input, context)
  const body = { action: input.action, target: TARGET, managedKeys: ['baseURL', 'apiKey', 'model', 'modelInfo'], set: {}, remove: [], restore: input.action === 'disconnect', restartRequired: true }
  let credentialRef = null
  if (input.action === 'connect') {
    const gateway = gatewayOf(context.gateway), facts = modelFacts(input.model)
    body.set = { baseURL: gateway.baseUrl, model: input.model.id }
    if (facts) body.set.modelInfo = facts; else body.remove.push('modelInfo')
    credentialRef = gateway.credentialRef
  }
  return { requestId: input.requestId, transport: 'host', url: 'ofm-host://wispterm/configuration', method: 'PATCH', body, responseProtocol: HOST_CONTRACT, credentialRef }
}
export async function onSessionEvent(event, context = {}) {
  abortCheck(context.signal)
  if (!record(event) || !local(event.sessionId) || !text(event.type) || !Object.hasOwn(event, 'payload')) fail('WISPTERM_EVENT_INVALID')
  if (event.accountRef !== undefined) accountOf(event, context)
  if (event.type === 'session-end') return { agentId: AGENT_ID, status: 'observed', disconnect: false }
  if (event.type !== 'session-start') return { agentId: AGENT_ID, status: 'ignored', event: event.type }
  if (event.payload?.input == null) return { agentId: AGENT_ID, status: 'needs-input', applied: false }
  const input = checkInput(event.payload.input); accountOf(input, context)
  return { agentId: AGENT_ID, status: 'host-required', applied: false, action: input.action, target: TARGET, requiredPort: HOST_CONTRACT, restartRequired: true, modelInfo: input.action === 'connect' ? modelFacts(input.model) : null }
}
export const modelsOf = () => []
export const usageOf = () => ({ state: 'unknown', used: null, limit: null, remaining: null, unit: null })
const errors = new Set(['CANCELLED', ...['ACCOUNT_SCOPE', 'INPUT_INVALID', 'GATEWAY_INVALID', 'RESPONSE_INVALID', 'CONCURRENT_EDIT', 'RECOVERY_CONFLICT', 'NOT_INSTALLED', 'PERMISSION_DENIED', 'CLOSED', 'BUSY', 'HOST_FAILED'].map(suffix => 'WISPTERM_' + suffix)])
export const safeCode = error => errors.has(error?.code) ? error.code : 'WISPTERM_HOST_FAILED'
export function receiptOf(value, expectedAction) {
  const code = 'WISPTERM_RESPONSE_INVALID'
  exact(value, ['action', 'revision'], code)
  if (!['connect', 'disconnect'].includes(value.action) || !local(value.revision) || expectedAction !== undefined && value.action !== expectedAction) fail(code)
  return { action: value.action, revision: value.revision, restartRequired: true }
}
/** Host-only receipt framing. These are not WispTerm token or tool events. */
async function* framesFrom(source, signal) {
  const resolved = await waitFor(source, signal)
  const iterator = resolved?.[Symbol.asyncIterator]?.() ?? (typeof resolved !== 'string' ? resolved?.[Symbol.iterator]?.() : null)
  if (!iterator) fail('WISPTERM_RESPONSE_INVALID')
  const decoder = new TextDecoder('utf-8', { fatal: true }); let text = '', count = 0
  try {
    while (true) {
      abortCheck(signal); const next = await waitFor(iterator.next(), signal)
      if (next.done) break
      if (++count > 1024) fail('WISPTERM_RESPONSE_INVALID')
      const chunk = next.value
      if (typeof chunk === 'string' || ArrayBuffer.isView(chunk)) {
        text += typeof chunk === 'string' ? decoder.decode() + chunk : decoder.decode(chunk, { stream: true })
        if (text.length > 65536) fail('WISPTERM_RESPONSE_INVALID')
        let end
        while ((end = text.indexOf('\n')) >= 0) {
          const line = text.slice(0, end).trim(); text = text.slice(end + 1)
          if (line) { try { yield JSON.parse(line) } catch { fail('WISPTERM_RESPONSE_INVALID') } }
        }
      } else {
        if ((text + decoder.decode()).trim()) fail('WISPTERM_RESPONSE_INVALID')
        text = ''; yield chunk
      }
    }
    text += decoder.decode()
    if (text.trim()) { try { yield JSON.parse(text) } catch { fail('WISPTERM_RESPONSE_INVALID') } }
  } finally { if (iterator.return) { try { Promise.resolve(iterator.return()).catch(() => {}) } catch { /* preserve primary outcome */ } } }
}
export async function* responseEvents(source, { signal } = {}) {
  yield { type: 'start' }
  try {
    let finished = null
    for await (const frame of framesFrom(source, signal)) {
      if (frame?.type === 'error') fail(safeCode(frame))
      exact(frame, ['type', 'action', 'revision'], 'WISPTERM_RESPONSE_INVALID')
      if (frame.type !== 'finish' || finished !== null) fail('WISPTERM_RESPONSE_INVALID')
      const { type: _type, ...receipt } = frame; finished = receiptOf(receipt)
    }
    abortCheck(signal)
    if (!finished) fail('WISPTERM_RESPONSE_INVALID')
    yield { type: 'finish', ...finished }
  } catch (error) {
    const code = signal?.aborted ? 'CANCELLED' : error instanceof SyntaxError || error instanceof TypeError ? 'WISPTERM_RESPONSE_INVALID' : safeCode(error)
    if (code === 'CANCELLED') yield { type: 'cancelled', code }
    else yield { type: 'error', error: { code, message: code } }
  }
}
