import { utf8Bytes, base64Encode, base64Decode, uint16, uint32, joinBytes } from './codec.mjs'

export const PACKAGE_ID = 'aws-quick'
export const VERSION = '0.1.0'
export const RESPONSE_PROTOCOL = 'aws-quick-eventstream/1'
export const TENANT_ORIGIN = 'https://cell001.dp.appintegrations.us-east-1.prod.plato.ai.aws.dev'
export const WS_ORIGIN = TENANT_ORIGIN.replace('https:', 'wss:')
export const WS_PATH = '/streaming/quickwork-chat-bidirectional-stream'
export const OIDC_ORIGIN = 'https://oidc.us-east-1.amazonaws.com'
export const SURFACE = 'QUICK_WORK_DESKTOP_WINDOWS'
export const APP_VERSION = '1.2.4660'
export const MAX_UPLINK_BYTES = 60 * 1024
const MAX_DOWNLINK_BYTES = 32 * 1024 * 1024
const freeze = value => { if (value && typeof value === 'object') { Object.values(value).forEach(freeze); Object.freeze(value) } return value }
export const clone = value => structuredClone(value)
export const record = value => value !== null && typeof value === 'object' && !Array.isArray(value)
export const safeId = value => typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(value)
export function fail(code) { throw Object.assign(new Error(code), { name: 'AwsQuickError', code }) }
export function checkSignal(signal) { if (signal?.aborted) fail('AWS_QUICK_CANCELLED') }
const evidence = { version: '0.1.14', source: 'Static review of locked magpie-aws-quick@0.1.14; no live upstream validation', verifiedAt: null, evidenceRef: 'source.json' }
const sessionProperties = {
  provider: { type: 'string', enum: ['social', 'aidp'] },
  idToken: { type: 'string', minLength: 1 }, actorArn: { type: 'string', minLength: 1 },
  awsAccountId: { type: 'string', pattern: '^[0-9]{12}$' }, outpostId: { type: 'string', minLength: 36, maxLength: 36 },
  expiresAt: { type: 'integer', minimum: 1 }, refreshToken: { type: 'string', minLength: 1 },
  clientId: { type: 'string', minLength: 1 }, clientSecret: { type: 'string' },
}
export const models = freeze(['fast', 'balanced', 'smart', 'advanced'].map(mode => ({
  id: `${PACKAGE_ID}/${mode}`, name: `Amazon Quick ${mode[0].toUpperCase() + mode.slice(1)}`,
  providerId: PACKAGE_ID, upstreamId: mode, wire: RESPONSE_PROTOCOL, operationKinds: ['chat'],
  contextWindow: null, maxOutput: null, inputModalities: ['text'], outputModalities: ['text'], tools: false, source: evidence,
})))
export const providerDescriptor = freeze({
  id: PACKAGE_ID, name: 'Amazon Quick', operationKinds: ['chat'],
  authMethods: [{ id: 'session-import', label: 'Import an authorized Quick social/AIDP session', kind: 'manual',
    inputSchema: { type: 'object', properties: sessionProperties, required: ['idToken', 'actorArn', 'awsAccountId', 'outpostId', 'expiresAt'], additionalProperties: false }, resumable: false }],
  models, requiredCapabilities: [], evidence, extensions: {
    authentication: 'OIDC session token; social/AIDP only, not enterprise IAM/SigV4',
    responseProtocol: RESPONSE_PROTOCOL, usage: 'tenant entitlements in minutes; per-turn token telemetry when supplied',
    hostIntegrationStatus: 'CANDIDATE; requires credential-bound WebSocket host port',
    liveBehavior: 'NOT_RUN', threadPolicy: 'fresh cloud thread per request; caller transcript sent explicitly',
    limitations: 'Reviewed production social cell in us-east-1 only. No local credential scraping, desktop helper, client tools or image uploads.',
  },
})

export function accountKey(ref) {
  if (!record(ref) || ref.packageId !== PACKAGE_ID || ref.providerId !== PACKAGE_ID || !safeId(ref.accountId) || Object.keys(ref).some(key => !['packageId', 'providerId', 'accountId'].includes(key))) fail('AWS_QUICK_ACCOUNT_SCOPE')
  return JSON.stringify([ref.packageId, ref.providerId, ref.accountId])
}
export function scopedAccount(input, context) {
  if (!context?.accountRef || accountKey(input?.accountRef) !== accountKey(context.accountRef)) fail('AWS_QUICK_ACCOUNT_SCOPE')
  return context.accountRef
}
export function credentialReference(value) {
  if (!record(value) || !safeId(value.id) || !Number.isSafeInteger(value.revision) || value.revision < 1 || Object.keys(value).some(key => !['id', 'revision'].includes(key))) fail('AWS_QUICK_CREDENTIAL_REF')
  return clone(value)
}
function textOf(content) {
  if (typeof content === 'string') return content
  if (Array.isArray(content) && content.length && content.every(part => record(part) && part.type === 'text' && typeof part.text === 'string' && Object.keys(part).every(key => ['type', 'text'].includes(key)))) return content.map(part => part.text).join('\n')
  fail('AWS_QUICK_TEXT_ONLY')
}
function inputBody(input, modelId) {
  if (!record(input)) fail('AWS_QUICK_REQUEST_INVALID')
  for (const key of Object.keys(input)) if (!['model', 'messages', 'stream', 'tools', 'tool_choice'].includes(key)) fail('AWS_QUICK_PARAMETER_DENIED')
  if (input.stream !== undefined && typeof input.stream !== 'boolean') fail('AWS_QUICK_PARAMETER_DENIED')
  if (input.tools !== undefined && (!Array.isArray(input.tools) || input.tools.length) || input.tool_choice !== undefined && input.tool_choice !== 'none') fail('AWS_QUICK_CLIENT_TOOLS_UNSUPPORTED')
  const candidate = modelId ?? input.model
  if (typeof candidate !== 'string' || input.model !== undefined && input.model !== candidate) fail('AWS_QUICK_MODEL_UNSUPPORTED')
  const mode = candidate.startsWith(PACKAGE_ID + '/') ? candidate.slice(PACKAGE_ID.length + 1) : candidate
  if (!models.some(model => model.upstreamId === mode)) fail('AWS_QUICK_MODEL_UNSUPPORTED')
  if (!Array.isArray(input.messages) || !input.messages.length || input.messages.length > 1000) fail('AWS_QUICK_MESSAGES_INVALID')
  const instructions = [], transcript = []
  for (const row of input.messages) {
    if (!record(row) || !['system', 'developer', 'assistant', 'user'].includes(row.role) || Object.keys(row).some(key => !['role', 'content'].includes(key))) fail('AWS_QUICK_MESSAGES_INVALID')
    const content = textOf(row.content)
    if (['system', 'developer'].includes(row.role)) instructions.push(content)
    else transcript.push({ role: row.role, content })
  }
  if (!transcript.some(row => row.role === 'user' && row.content.trim()) || transcript.at(-1)?.role !== 'user') fail('AWS_QUICK_MESSAGES_INVALID')
  const body = { text: transcript.length === 1 ? transcript[0].content : JSON.stringify(transcript), agent_mode: mode, user_timezone: 'UTC', user_locale: 'en-US', web_search_enabled: false }
  if (instructions.length) body.custom_prompt = instructions.join('\n\n')
  encodeInputEvent({ type: 'user_message', payload: { ...body, thread_id: '0'.repeat(36), message_id: '0'.repeat(36) } })
  return body
}
export function prepareRequest(request, context) {
  if (!record(request) || request.kind !== 'chat' || !safeId(request.requestId) || Object.keys(request).some(key => !['requestId', 'accountRef', 'kind', 'modelId', 'sessionId', 'turnId', 'timeoutMs', 'input', 'protocol', 'extensions'].includes(key))) fail('AWS_QUICK_REQUEST_INVALID')
  scopedAccount(request, context); checkSignal(context?.signal)
  if (request.protocol !== undefined && !['chat', 'openai-chat'].includes(request.protocol)) fail('AWS_QUICK_REQUEST_INVALID')
  if (request.timeoutMs !== undefined && (!Number.isSafeInteger(request.timeoutMs) || request.timeoutMs < 1 || request.timeoutMs > 600000)) fail('AWS_QUICK_REQUEST_INVALID')
  if (!record(request.extensions) || Object.keys(request.extensions).some(key => key !== 'ofmCredentialRef')) fail('AWS_QUICK_EXTENSION_DENIED')
  const ref = credentialReference(request.extensions.ofmCredentialRef)
  if (context?.credentialRef) { const bound = credentialReference(context.credentialRef); if (bound.id !== ref.id || bound.revision !== ref.revision) fail('AWS_QUICK_CREDENTIAL_REF') }
  return { requestId: request.requestId, transport: 'websocket', url: `${WS_ORIGIN}${WS_PATH}?surfaceType=${SURFACE}&channel=prod`, method: 'GET', body: inputBody(request.input, request.modelId), responseProtocol: RESPONSE_PROTOCOL, credentialRef: ref }
}
export function encodeInputEvent(event) {
  if (!record(event) || typeof event.type !== 'string' || !record(event.payload)) fail('AWS_QUICK_EVENT_INVALID')
  const wire = utf8Bytes(JSON.stringify({ eventType: 'rawInputEvent', payload: { payload: base64Encode(utf8Bytes(JSON.stringify(event))) } }))
  if (wire.length > MAX_UPLINK_BYTES) fail('AWS_QUICK_FRAME_TOO_LARGE')
  return wire
}

function crc(bytes) {
  let sum = 0xffffffff
  for (const byte of bytes) { sum ^= byte; for (let bit = 0; bit < 8; bit++) sum = sum & 1 ? (sum >>> 1) ^ 0xedb88320 : sum >>> 1 }
  return (sum ^ 0xffffffff) >>> 0
}
const utf8 = new TextDecoder('utf-8', { fatal: true })
function readHeaders(bytes) {
  const values = Object.create(null); let offset = 0
  const requireBytes = size => { if (offset + size > bytes.length) fail('AWS_QUICK_EVENTSTREAM_INVALID') }
  while (offset < bytes.length) {
    requireBytes(1); const size = bytes[offset++]; if (!size) fail('AWS_QUICK_EVENTSTREAM_INVALID')
    requireBytes(size + 1); const name = utf8.decode(bytes.subarray(offset, offset + size)); offset += size
    if (Object.hasOwn(values, name)) fail('AWS_QUICK_EVENTSTREAM_INVALID')
    const kind = bytes[offset++]; let value
    if (kind === 0 || kind === 1) value = kind === 0
    else if ([2, 3, 4, 5, 8, 9].includes(kind)) { const count = ({ 2: 1, 3: 2, 4: 4, 5: 8, 8: 8, 9: 16 })[kind]; requireBytes(count); value = null; offset += count }
    else if (kind === 6 || kind === 7) { requireBytes(2); const count = uint16(bytes, offset); offset += 2; requireBytes(count); value = kind === 7 ? utf8.decode(bytes.subarray(offset, offset + count)) : null; offset += count }
    else fail('AWS_QUICK_EVENTSTREAM_INVALID')
    values[name] = value
  }
  return values
}
function decodeFrame(bytes, headerSize) {
  try {
    const headers = readHeaders(bytes.subarray(12, 12 + headerSize))
    if (['error', 'exception'].includes(headers[':message-type'])) return { type: 'error', payload: { code: headers[':error-code'] ?? headers[':exception-type'] ?? 'upstream' } }
    if (headers[':message-type'] !== 'event' || headers[':event-type'] !== 'rawOutputEvent') return null
    const wrapper = JSON.parse(utf8.decode(bytes.subarray(12 + headerSize, -4))), encoded = wrapper?.payload
    if (typeof encoded !== 'string' || !encoded.length || encoded.length % 4 || !/^[A-Za-z0-9+/]*={0,2}$/.test(encoded)) fail('AWS_QUICK_EVENTSTREAM_INVALID')
    const event = JSON.parse(utf8.decode(base64Decode(encoded)))
    if (!record(event) || typeof event.type !== 'string') fail('AWS_QUICK_EVENTSTREAM_INVALID')
    return event
  } catch { fail('AWS_QUICK_EVENTSTREAM_INVALID') }
}
async function interruptibleNext(iterator, signal) {
  checkSignal(signal)
  let listener
  try {
    const cancelled = new Promise((_, reject) => { listener = () => reject(Object.assign(new Error('AWS_QUICK_CANCELLED'), { code: 'AWS_QUICK_CANCELLED' })); signal?.addEventListener('abort', listener, { once: true }); if (signal?.aborted) listener() })
    return await Promise.race([iterator.next(), cancelled])
  } finally { signal?.removeEventListener('abort', listener) }
}
async function* decodedEvents(source, signal) {
  const iterator = source?.[Symbol.asyncIterator]?.() ?? source?.[Symbol.iterator]?.()
  if (!iterator) fail('AWS_QUICK_EVENTSTREAM_INVALID')
  let pending = new Uint8Array(0)
  try {
    for (;;) {
      const step = await interruptibleNext(iterator, signal)
      if (step.done) break
      const raw = step.value
      if (!ArrayBuffer.isView(raw) && !(raw instanceof ArrayBuffer)) fail('AWS_QUICK_EVENTSTREAM_INVALID')
      const bytes = ArrayBuffer.isView(raw) ? new Uint8Array(raw.buffer, raw.byteOffset, raw.byteLength) : new Uint8Array(raw)
      pending = pending.length ? joinBytes(pending, bytes) : bytes
      while (pending.length >= 12) {
        const length = uint32(pending, 0), headerSize = uint32(pending, 4)
        if (length < 16 || headerSize > length - 16 || length > MAX_DOWNLINK_BYTES) fail('AWS_QUICK_EVENTSTREAM_INVALID')
        if (crc(pending.subarray(0, 8)) !== uint32(pending, 8)) fail('AWS_QUICK_EVENTSTREAM_CRC')
        if (pending.length < length) break
        const whole = pending.subarray(0, length); pending = pending.subarray(length)
        if (crc(whole.subarray(0, -4)) !== uint32(whole, whole.length - 4)) fail('AWS_QUICK_EVENTSTREAM_CRC')
        const event = decodeFrame(whole, headerSize); if (event) yield event
      }
      if (pending.length > MAX_DOWNLINK_BYTES) fail('AWS_QUICK_EVENTSTREAM_INVALID')
    }
    if (pending.length) fail('AWS_QUICK_EVENTSTREAM_TRUNCATED')
  } finally {
    // A hostile/silent iterator must not hold cancellation hostage to return().
    try { Promise.resolve(iterator.return?.()).catch(() => {}) } catch {}
  }
}
export function errorOf(event) {
  const payload = record(event?.payload) ? event.payload : {}, hint = [event?.code, payload.code, payload.error_type, payload.errorType, payload.failure_type, payload.failureType, payload.reason, payload.error, payload.type].filter(value => typeof value === 'string').join(' ')
  let code = event?.type === 'guardrail_blocked' ? 'AWS_QUICK_GUARDRAIL' : event?.type === 'stream_truncated' ? 'AWS_QUICK_STREAM_TRUNCATED' : 'AWS_QUICK_UPSTREAM'
  if (/usage_limit|quota|LimitExceededException/i.test(hint)) code = 'AWS_QUICK_QUOTA'
  else if (/unauthori[sz]ed|accessdenied|expiredtoken|invalidtoken/i.test(hint)) code = 'AWS_QUICK_AUTH_EXPIRED'
  else if (/throttl|toomanyrequests/i.test(hint)) code = 'AWS_QUICK_THROTTLED'
  return { code, message: code, stage: 'request', retryable: code === 'AWS_QUICK_THROTTLED' }
}
const count = value => Number.isSafeInteger(value) && value >= 0 ? value : null
const amount = value => typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null
export function parseTurnUsage(payload = {}) {
  return { inputTokens: count(payload.input_tokens), outputTokens: count(payload.output_tokens), cacheReadTokens: count(payload.cache_read_tokens), cacheWriteTokens: count(payload.cache_write_tokens), totalTokens: count(payload.total_tokens), costUsd: amount(payload.cost_usd) }
}
export async function* responseEvents(source, { signal, threadId } = {}) {
  let emitted = '', sawText = false, finished = false
  for await (const event of decodedEvents(source, signal)) {
    checkSignal(signal)
    const payload = record(event.payload) ? event.payload : {}, eventThread = event.thread_id || payload.thread_id
    if (threadId && eventThread && eventThread !== threadId) continue
    if (finished) {
      if (event.type === 'message_complete' || event.type === 'stream_ended') fail('AWS_QUICK_DUPLICATE_FINISH')
      if (!['status', 'keepalive', 'turn_usage'].includes(event.type)) fail('AWS_QUICK_EVENT_AFTER_FINISH')
      continue
    }
    if (['session_established', 'connected'].includes(event.type)) { yield { type: 'session-ready' }; continue }
    if (['error', 'guardrail_blocked', 'stream_truncated'].includes(event.type)) { yield { type: 'error', error: errorOf(event) }; return }
    if (event.type === 'turn_aborted') { yield { type: 'cancelled', reason: 'AWS_QUICK_CANCELLED' }; return }
    if (event.type === 'message_start') emitted = ''
    if (event.type === 'text_delta') {
      if (typeof payload.delta !== 'string') fail('AWS_QUICK_EVENTSTREAM_INVALID')
      emitted += payload.delta
      if (payload.delta) { sawText = true; yield { type: 'text', payload: { text: payload.delta, index: 0 } } }
    }
    if (event.type === 'thinking_delta' && typeof payload.delta === 'string' && payload.delta) yield { type: 'reasoning', payload: { text: payload.delta, index: 0 } }
    if (event.type === 'turn_usage') yield { type: 'token-usage', tokens: parseTurnUsage(payload) }
    if (['text_complete', 'message_complete'].includes(event.type) && typeof payload.text === 'string') {
      if (!payload.text.startsWith(emitted)) fail('AWS_QUICK_EVENTSTREAM_INVALID')
      const tail = payload.text.slice(emitted.length); emitted = payload.text
      if (tail) { sawText = true; yield { type: 'text', payload: { text: tail, index: 0 } } }
    }
    if (event.type === 'message_complete' && payload.continuation_expected === true) emitted = ''
    else if (event.type === 'message_complete' || event.type === 'stream_ended') {
      if (!sawText) fail('AWS_QUICK_RESPONSE_EMPTY')
      finished = true; yield { type: 'finish', reason: 'stop' }
    }
  }
  checkSignal(signal); if (!finished) fail('AWS_QUICK_STREAM_TRUNCATED')
}
function unknownWindow(id, unit) { return { id, state: 'unknown', unit, used: null, limit: null, remaining: null, resetsAt: null } }
export function tokenUsageSnapshot(tokens, accountRef, fetchedAt) {
  accountKey(accountRef)
  const windows = ['inputTokens', 'outputTokens', 'cacheReadTokens', 'cacheWriteTokens', 'totalTokens'].map(id => ({ ...unknownWindow(id, 'tokens'), ...(tokens[id] === null ? {} : { state: 'known', used: tokens[id] }) }))
  return { accountRef: clone(accountRef), fetchedAt, state: windows.some(row => row.state === 'known') ? 'known' : 'unknown', windows, plan: null, credits: null, calls: null, extensions: { tokens: clone(tokens), scope: 'turn' } }
}
export function parseEntitlements(response, accountRef, fetchedAt) {
  accountKey(accountRef)
  let data = response?.eventResponse?.getAvailableEntitlementUnitsResponse ?? response
  if (typeof data === 'string') { try { data = JSON.parse(data) } catch { fail('AWS_QUICK_USAGE_INVALID') } }
  const rows = Array.isArray(data?.entitlements) ? data.entitlements : []
  const windows = rows.slice(0, 100).map((row, index) => {
    const remaining = amount(row?.numMinsAvailable), limit = amount(row?.numMinsProvisioned)
    if (remaining === null && limit === null) return unknownWindow(`entitlement-${index}`, 'minutes')
    return { ...unknownWindow(`entitlement-${index}`, 'minutes'), state: 'known', remaining, limit, used: remaining !== null && limit !== null && remaining <= limit ? limit - remaining : null }
  })
  if (!windows.length) windows.push(unknownWindow('entitlements', 'minutes'))
  const subscription = data?.subscriptionMetadata?.subscriptionType
  return { accountRef: clone(accountRef), fetchedAt, state: windows.some(row => row.state === 'known') ? 'known' : 'unknown', windows, plan: typeof subscription === 'string' && /^[A-Za-z0-9 _-]{1,100}$/.test(subscription) ? subscription : null, credits: null, calls: null }
}
