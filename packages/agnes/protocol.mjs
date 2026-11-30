export const PACKAGE_ID = 'agnes'
export const VERSION = '0.1.0'
export const API = 'https://apihub.agnes-ai.com'
export const PLATFORM = 'https://platform-backend.agnes-ai.com'
export const LOGIN = 'https://platform.agnes-ai.com/login?redirect=%2Fsettings%2FapiKeys'
export const SOURCE = Object.freeze({ version: '0.1.1', source: 'MIT magpie-community/plugins@d065859462647722214164d5112279815d70d0c5/packages/agnes; static protocol review; live NOT_RUN', verifiedAt: null, evidenceRef: 'source-review.json' })
export const fail = code => { throw Object.assign(new Error(code), { code }) }
// SDK values are JSON; the native VM deliberately has no structuredClone global.
export const clone = value => value === undefined ? undefined : JSON.parse(JSON.stringify(value))
export const record = value => value !== null && typeof value === 'object' && !Array.isArray(value)
export function scope(ref) {
  if (!record(ref) || ref.packageId !== PACKAGE_ID || ref.providerId !== PACKAGE_ID || !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(ref.accountId ?? '')) fail('AGNES_ACCOUNT_SCOPE_INVALID')
  return JSON.stringify([ref.packageId, ref.providerId, ref.accountId])
}
const schema = { type: 'object', properties: { apiKey: { type: 'string', minLength: 1, maxLength: 65536 }, keyProfile: { type: 'string', enum: ['plan', 'default', 'enterprise'] }, consoleToken: { type: 'string', maxLength: 65536 } }, required: ['apiKey'], additionalProperties: false }
export const authMethods = [
  ...['plan', 'default', 'enterprise'].map(profile => ({ id: `browser-${profile}`, label: `Agnes browser sign-in (${profile} key)`, kind: 'browser', inputSchema: { type: 'object', properties: {}, additionalProperties: false }, resumable: false, expiresInMs: 300000 })),
  { id: 'api-key', label: 'Agnes API key with optional console token', kind: 'api-key', inputSchema: schema, resumable: false },
]
export const providerDescriptor = { id: PACKAGE_ID, name: 'Agnes', operationKinds: ['chat'], authMethods, actions: [], models: [], requiredCapabilities: ['private-provider-services'], evidence: SOURCE, extensions: { liveBehavior: 'NOT_RUN', models: 'account GET /v1/models; no static fallback', usage: 'Token Plan, Agent Plan, personal/enterprise balance' } }
const capacity = n => Number.isSafeInteger(n) && n > 0 ? n : null
export function parseModels(payload, accountRef, normalizeModels) {
  scope(accountRef)
  const validId = id => typeof id === 'string' && /^[A-Za-z0-9][A-Za-z0-9._/:+-]{0,255}$/.test(id)
  if (!Array.isArray(payload?.data) || payload.data.length > 0 && !payload.data.some(row => validId(row?.id))) fail('AGNES_CATALOG_INVALID')
  if (typeof normalizeModels !== 'function') fail('AGNES_MODEL_NORMALIZER_REQUIRED')
  const blankNames = new Map(), candidates = []
  for (const row of payload.data) {
    const id = row?.id
    if (!validId(id) || `agnes/${id}`.length > 256) continue
    if (/^agnes-(image|video)-/i.test(id) || ['agnes-2.0-flash', 'agnes-2.5-pro-alpha'].includes(id.toLowerCase())) continue
    const name = typeof row.name === 'string' ? row.name.slice(0, 200) : id
    if (!blankNames.has(id)) blankNames.set(id, name)
    candidates.push({ id: `agnes/${id}`, upstreamId: id, name, providerId: PACKAGE_ID, accountRef: clone(accountRef), wire: 'openai-chat', operationKinds: ['chat'], contextWindow: capacity(row.context_window), maxOutput: capacity(row.max_output_tokens), tools: true, source: clone(SOURCE) })
  }
  const models = normalizeModels(candidates, { providerId: PACKAGE_ID, accountRef, operationKinds: ['chat'], source: SOURCE })
  for (const model of models) if (typeof blankNames.get(model.upstreamId) === 'string' && !blankNames.get(model.upstreamId).trim()) model.name = blankNames.get(model.upstreamId)
  return models
}
const number = value => typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null
const timestamp = value => { if (typeof value !== 'string' || !value.trim()) return null; const text = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?$/.test(value) ? value + 'Z' : value; const time = Date.parse(text); return Number.isFinite(time) ? time : null }
function window(id, unit, used, limit, remaining, resetsAt = null, currency = null) {
  return { id, state: [used, limit, remaining].some(n => n !== null) ? 'known' : 'unknown', unit, used, limit, remaining, resetsAt, currency }
}
export function parseUsage({ legacy, agent, credits, balance } = {}, accountRef, fetchedAt) {
  scope(accountRef); const windows = []
  for (const [kind, period, unit] of [['text_generation', 'windowed', 'requests'], ['text_generation', 'weekly', 'requests'], ['image_generation', 'daily', 'images'], ['video_generation', 'daily', 'seconds']]) {
    const raw = legacy?.usage?.[kind]?.[period]; if (!record(raw)) continue
    const used = number(raw.used), limit = number(raw.limit)
    windows.push(window(`${kind}-${period}`, unit, used, limit, used !== null && limit !== null ? Math.max(0, limit - used) : null, timestamp(raw.reset_at)))
  }
  if (agent && credits) {
    const quota = number(credits.plan_quota_credits) ?? number(agent.monthly_credits), remaining = number(credits.plan_balance_credits)
    if (quota !== null || remaining !== null) windows.push(window('agent-monthly', 'credits', quota !== null && remaining !== null ? Math.max(0, quota - remaining) : null, quota, remaining, timestamp(agent.current_period_end)))
    const used = number(credits.window_used_credits), limit = number(credits.window_limit_credits)
    if (used !== null || limit !== null) windows.push(window('agent-window', 'credits', used, limit, used !== null && limit !== null ? Math.max(0, limit - used) : null))
    if (number(credits.pack_balance_credits) !== null) windows.push(window('purchased', 'credits', null, null, number(credits.pack_balance_credits)))
  }
  const minor = number(balance?.available_total_minor) ?? number(balance?.total_minor)
  if (minor !== null) windows.push(window('balance', 'currency', null, null, minor / 100, null, typeof balance.currency === 'string' ? balance.currency.toUpperCase() : 'USD'))
  return { accountRef: clone(accountRef), fetchedAt, state: windows.some(w => w.state === 'known') ? 'known' : 'unknown', windows, plan: [agent?.tier_name ?? agent?.tier_code, legacy?.plan_name].filter(x => typeof x === 'string' && x).join(' + ') || null, credits: number(credits?.plan_balance_credits), calls: null }
}
const fields = new Set(['model', 'messages', 'stream', 'stream_options', 'tools', 'tool_choice', 'parallel_tool_calls', 'temperature', 'top_p', 'max_tokens', 'max_completion_tokens', 'reasoning_effort', 'stop', 'frequency_penalty', 'presence_penalty', 'seed', 'response_format', 'user', 'logprobs', 'top_logprobs', 'n'])
export function prepareChat(request, context) {
  if (!record(request) || request.kind !== 'chat' || !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(request.requestId ?? '')) fail('AGNES_REQUEST_INVALID')
  if (scope(request.accountRef) !== scope(context?.accountRef)) fail('AGNES_ACCOUNT_SCOPE_MISMATCH')
  if (context?.signal?.aborted) fail('AGNES_CANCELLED')
  if (request.protocol !== undefined && !['chat', 'openai-chat'].includes(request.protocol)) fail('AGNES_PROTOCOL_UNSUPPORTED')
  const input = request.input
  if (!record(input) || !Array.isArray(input.messages) || !input.messages.length) fail('AGNES_MESSAGES_REQUIRED')
  if (Object.keys(input).some(k => !fields.has(k))) fail('AGNES_PARAMETER_UNVERIFIED')
  const model = String(request.modelId ?? input.model ?? '').replace(/^agnes\//, '')
  if (!/^[A-Za-z0-9][A-Za-z0-9._/:+-]{0,255}$/.test(model)) fail('AGNES_MODEL_REQUIRED')
  if (input.model !== undefined && String(input.model).replace(/^agnes\//, '') !== model) fail('AGNES_MODEL_MISMATCH')
  const ref = request.extensions?.ofmCredentialRef
  if (typeof ref?.id !== 'string' || !ref.id || !Number.isSafeInteger(ref.revision) || ref.revision < 1) fail('AGNES_CREDENTIAL_REFERENCE_REQUIRED')
  return { requestId: request.requestId, transport: input.stream === true ? 'sse' : 'http', url: `${API}/v1/chat/completions`, method: 'POST', headers: { 'content-type': 'application/json', accept: input.stream === true ? 'text/event-stream' : 'application/json' }, body: { ...clone(input), model }, credentialRef: clone(ref), responseProtocol: 'openai-chat' }
}
