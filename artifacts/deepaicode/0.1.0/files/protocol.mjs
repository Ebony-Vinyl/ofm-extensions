import { decodeEvents } from './stream.mjs'
export { sha256Hex, machineFingerprint } from './digest.mjs'

export const PACKAGE_ID = 'deepaicode'
export const PROVIDER_ID = 'deepaicode'
export const VERSION = '0.1.0'
export const ORIGIN = 'https://api.deepai.org'
export const clone = value => structuredClone(value)
export const record = value => value !== null && typeof value === 'object' && !Array.isArray(value)
export const fail = code => { throw Object.assign(new Error(code), { code }) }
export const checkAbort = signal => { if (signal?.aborted) fail('DEEPAICODE_CANCELLED') }
const safeId = value => typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(value)
const capacity = value => Number.isSafeInteger(value) && value > 0 && value <= 10000000 ? value : null
const source = { version: '0.2.7', source: 'npm:magpie-deepaicode@0.2.7; constants.mjs 2026-11-23 snapshot; no OFM live validation', verifiedAt: null, evidenceRef: 'source.json' }
const snapshot = [
  ['glm-5.3-flash', 131072], ['deepseek-v4.1-flash', 131072], ['mimo-2.6-flash', 131072], ['qwen-3.8-flash', 128000],
  ['minimax-m3.1-flash', 131072], ['muse-ember', 131072], ['solar-mini-4', 131072], ['gpt-6-luna', 128000],
  ['mimo-2.6-pro', 131072], ['glyph-cluster', 131072, 256000], ['deepai-cyber', 131072], ['minimax-m3', 131000],
  ['gpt-6.1-sol', 128000], ['gemini-4-argon', 131072], ['glm-5.3', 131072], ['kimi-k3', 131072], ['kimi-k3.1-pro', 131072],
  ['gpt-6.1-terra', 128000], ['muse-spark-1.3', 131072], ['gemini-4-hydrogen', 131072], ['gemini-4-carbon', 131072],
  ['claude-sonnet-5-5', 64000], ['claude-opus-5-5', 64000], ['muse-wonder', 131072], ['qwen-3.8-max-prime', 131072], ['claude-fable-5-2', 64000], ['gpt-6-astra', 128000],
]
function model(id, context, output, kind, accountRef) {
  return { id: PROVIDER_ID + '/' + id, upstreamId: id, providerId: PROVIDER_ID, name: id, wire: kind === 'responses' ? 'openai-responses' : 'openai-chat', operationKinds: [kind], contextWindow: capacity(context), maxOutput: capacity(output), inputModalities: ['text'], outputModalities: ['text'], tools: false, pricing: null, source: clone(source), ...(accountRef ? { accountRef: clone(accountRef) } : {}) }
}
export const models = snapshot.map(([id, output, context = 320000]) => model(id, context, output, id === 'gpt-6-astra' ? 'responses' : 'chat'))
export const descriptor = {
  id: PROVIDER_ID, name: 'DeepAI Code', operationKinds: ['chat', 'responses'],
  authMethods: [{ id: 'api-key', label: 'Explicit DeepAI Code API key', kind: 'api-key', resumable: false, inputSchema: { type: 'object', properties: { key: { type: 'string', minLength: 1, format: 'password' } }, required: ['key'], additionalProperties: false } }],
  models, actions: [], requiredCapabilities: [], evidence: clone(source),
  extensions: { realUpstream: 'NOT_RUN', productionRegistration: 'NOT_RUN', deviceIdentity: 'required trusted host port; same real device across accounts', laneVersion: 'explicit host policy, default 4', media: 'text-only subset', tools: 'not implemented', usage: 'Theos balance/granted; ten minute account/revision scoped cache' },
}
export function accountKey(ref) {
  if (!record(ref) || ref.packageId !== PACKAGE_ID || ref.providerId !== PROVIDER_ID || !safeId(ref.accountId)) fail('DEEPAICODE_ACCOUNT_SCOPE')
  return JSON.stringify([ref.packageId, ref.providerId, ref.accountId])
}
export function scoped(input, context) {
  const key = accountKey(context?.accountRef)
  if (input?.accountRef && accountKey(input.accountRef) !== key) fail('DEEPAICODE_ACCOUNT_MISMATCH')
  return context.accountRef
}
export function credentialReference(request, context) {
  const ref = context?.credentialRef ?? request?.extensions?.ofmCredentialRef
  if (!record(ref) || !safeId(ref.id) || !Number.isSafeInteger(ref.revision) || ref.revision < 1) fail('DEEPAICODE_CREDENTIAL_REF_REQUIRED')
  if (context?.credentialRef && request?.extensions?.ofmCredentialRef && JSON.stringify(context.credentialRef) !== JSON.stringify(request.extensions.ofmCredentialRef)) fail('DEEPAICODE_CREDENTIAL_REF_MISMATCH')
  return clone(ref)
}
const envelopeKeys = new Set(['requestId', 'accountRef', 'kind', 'modelId', 'sessionId', 'turnId', 'timeoutMs', 'input', 'protocol', 'extensions'])
const chatKeys = new Set(['model', 'messages', 'stream', 'temperature', 'top_p', 'max_tokens', 'max_completion_tokens', 'stop', 'n', 'seed', 'prompt_cache_key'])
const responseKeys = new Set(['model', 'input', 'instructions', 'stream', 'max_output_tokens', 'temperature', 'top_p', 'prompt_cache_key'])
const textContent = value => typeof value === 'string' || Array.isArray(value) && value.length > 0 && value.every(part => record(part) && Object.keys(part).every(key => ['type', 'text'].includes(key)) && ['text', 'input_text', 'output_text'].includes(part.type) && typeof part.text === 'string')
function validateMessages(value) {
  if (!Array.isArray(value) || !value.length || value.length > 10000) fail('DEEPAICODE_INPUT_INVALID')
  for (const row of value) if (!record(row) || Object.keys(row).some(key => !['role', 'content'].includes(key)) || !['system', 'developer', 'user', 'assistant'].includes(row.role) || !textContent(row.content)) fail('DEEPAICODE_INPUT_INVALID')
}
export function prepareRequest(request, context) {
  if (!record(request) || !safeId(request.requestId)) fail('DEEPAICODE_REQUEST_INVALID')
  if (Object.keys(request).some(key => !envelopeKeys.has(key))) fail('DEEPAICODE_PARAMETER_DENIED')
  accountKey(request.accountRef); scoped(request, context); checkAbort(context?.signal)
  if (!['chat', 'responses'].includes(request.kind)) fail('DEEPAICODE_OPERATION_UNSUPPORTED')
  const wire = request.kind === 'chat' ? 'openai-chat' : 'openai-responses'
  if (request.protocol !== undefined && ![request.kind, wire].includes(request.protocol)) fail('DEEPAICODE_PROTOCOL_UNSUPPORTED')
  if (!record(request.input)) fail('DEEPAICODE_INPUT_INVALID')
  const keys = request.kind === 'chat' ? chatKeys : responseKeys
  if (Object.keys(request.input).some(key => !keys.has(key))) fail('DEEPAICODE_PARAMETER_DENIED')
  const body = clone(request.input), raw = request.modelId ?? body.model
  if (typeof raw !== 'string') fail('DEEPAICODE_MODEL_INVALID')
  const id = raw.startsWith(PROVIDER_ID + '/') ? raw.slice(PROVIDER_ID.length + 1) : raw
  if (!safeId(id)) fail('DEEPAICODE_MODEL_INVALID')
  if (body.model !== undefined && ![id, PROVIDER_ID + '/' + id].includes(body.model)) fail('DEEPAICODE_MODEL_MISMATCH')
  const known = models.find(row => row.upstreamId === id)
  if (known && !known.operationKinds.includes(request.kind)) fail('DEEPAICODE_MODEL_PROTOCOL_MISMATCH')
  if (request.kind === 'chat') {
    validateMessages(body.messages)
    if (!['system', 'developer'].includes(body.messages[0].role)) body.messages.unshift({ role: 'system', content: 'You are an OFM coding assistant.' })
  } else {
    if (typeof body.input === 'string') { if (!body.input.trim()) fail('DEEPAICODE_INPUT_INVALID') } else validateMessages(body.input)
    if (body.instructions !== undefined && typeof body.instructions !== 'string') fail('DEEPAICODE_INPUT_INVALID')
    if (!body.instructions?.trim()) body.instructions = 'You are an OFM coding assistant.'
  }
  if (body.stream !== undefined && typeof body.stream !== 'boolean') fail('DEEPAICODE_INPUT_INVALID')
  for (const key of ['temperature', 'top_p']) if (body[key] !== undefined && (typeof body[key] !== 'number' || !Number.isFinite(body[key]) || body[key] < 0 || body[key] > (key === 'top_p' ? 1 : 2))) fail('DEEPAICODE_INPUT_INVALID')
  for (const key of ['max_tokens', 'max_completion_tokens', 'max_output_tokens']) if (body[key] !== undefined && (!Number.isSafeInteger(body[key]) || body[key] < 1)) fail('DEEPAICODE_INPUT_INVALID')
  if (body.n !== undefined && body.n !== 1 || body.seed !== undefined && !Number.isSafeInteger(body.seed)) fail('DEEPAICODE_INPUT_INVALID')
  if (body.stop !== undefined && !(typeof body.stop === 'string' || Array.isArray(body.stop) && body.stop.every(item => typeof item === 'string'))) fail('DEEPAICODE_INPUT_INVALID')
  if (body.prompt_cache_key !== undefined && !safeId(body.prompt_cache_key)) fail('DEEPAICODE_INPUT_INVALID')
  if (request.sessionId !== undefined) {
    if (!safeId(request.sessionId)) fail('DEEPAICODE_INPUT_INVALID')
    body.prompt_cache_key ??= request.sessionId
  }
  body.model = id; body.stream = true
  if (new TextEncoder().encode(JSON.stringify(body)).byteLength > 4194304) fail('DEEPAICODE_INPUT_TOO_LARGE')
  return { requestId: request.requestId, transport: 'sse', url: ORIGIN + '/deepai_code/' + (request.kind === 'chat' ? 'chat/completions' : 'responses'), method: 'POST', body, responseProtocol: wire, credentialRef: credentialReference(request, context) }
}
export function errorOf(error, stage = 'request') {
  const word = error?.error?.code ?? error?.detail?.code ?? error?.code, status = Number(error?.status ?? error?.statusCode)
  let code
  if (word === 'email_unverified') code = 'DEEPAICODE_EMAIL_UNVERIFIED'
  else if (word === 'lane_version_unsupported' || status === 426) code = 'DEEPAICODE_LANE_UNSUPPORTED'
  else if (word === 'session_busy' || status === 409) code = 'DEEPAICODE_SESSION_BUSY'
  else if (status === 401 || word === 'REDIRECT_LIMIT' || [301, 302, 303, 307, 308].includes(status) || ['invalid_api_key', 'unauthorized'].includes(word)) code = 'DEEPAICODE_AUTH_REJECTED'
  else if (status === 429) code = 'DEEPAICODE_RATE_LIMITED'
  else if (typeof word === 'string' && /^DEEPAICODE_[A-Z_]+$/.test(word)) code = word
  else if ([400, 403, 404, 422].includes(status)) code = 'DEEPAICODE_REQUEST_REJECTED'
  else code = 'DEEPAICODE_UPSTREAM_ERROR'
  return { code, message: code, stage, retryable: ['DEEPAICODE_UPSTREAM_ERROR', 'DEEPAICODE_SESSION_BUSY', 'DEEPAICODE_RATE_LIMITED'].includes(code) }
}
export function modelsFromCatalog(payload, accountRef) {
  accountKey(accountRef)
  if (payload?.error) fail(errorOf(payload.error).code)
  if (!Array.isArray(payload?.models) || payload.models.length > 2000) fail('DEEPAICODE_CATALOG_INVALID')
  const seen = new Set(), result = []
  for (const row of payload.models) {
    if (!safeId(row?.id) || seen.has(row.id) || row.api !== undefined && !['openai-chat', 'openai-chat-completions', 'openai-responses'].includes(row.api)) continue
    seen.add(row.id)
    result.push(model(row.id, row.contextWindow, row.maxTokens, row.api === 'openai-responses' ? 'responses' : 'chat', accountRef))
  }
  if (!result.length) fail('DEEPAICODE_CATALOG_EMPTY')
  return result
}
const numeric = value => (typeof value === 'number' || typeof value === 'string' && value.trim()) && Number.isFinite(Number(value)) && Number(value) >= 0 ? Number(value) : null
const resetTime = value => { const parsed = typeof value === 'string' ? Date.parse(value) : NaN; return Number.isSafeInteger(parsed) && parsed >= 0 ? parsed : null }
export function usageFromAllowance(payload, _summary, accountRef, at = null) {
  accountKey(accountRef)
  if (payload?.error) fail(errorOf(payload.error).code)
  const remaining = numeric(payload?.balance), limit = numeric(payload?.granted)
  const used = remaining !== null && limit !== null && limit >= remaining ? limit - remaining : null
  const known = remaining !== null || limit !== null
  return {
    accountRef: clone(accountRef), fetchedAt: Number.isSafeInteger(at) && at >= 0 ? at : null, state: known ? 'known' : 'unknown',
    windows: [{ id: 'daily-theos', unit: 'theos', state: known ? 'known' : 'unknown', used, limit, remaining, resetsAt: resetTime(payload?.refresh_at) }],
    plan: null, credits: null, calls: null,
  }
}
export function tokenUsage(payload, accountRef) {
  const windows = [['input_tokens', payload.prompt_tokens ?? payload.input_tokens], ['output_tokens', payload.completion_tokens ?? payload.output_tokens]].map(([id, value]) => {
    const used = numeric(value)
    return { id, unit: 'tokens', state: used === null ? 'unknown' : 'known', used, limit: null, remaining: null, resetsAt: null }
  })
  return { accountRef: clone(accountRef), fetchedAt: null, state: windows.some(row => row.state === 'known') ? 'known' : 'unknown', windows, plan: null, credits: null, calls: null }
}
export function responseEvents(source, options) {
  return decodeEvents(source, { ...options, prefix: 'DEEPAICODE', providerId: PROVIDER_ID, usage: counters => tokenUsage(counters, options.request.accountRef), classify: errorOf })
}
