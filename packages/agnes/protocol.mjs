export const PACKAGE_ID = 'agnes'
export const CN_ID = 'agnes-cn'
export const PROVIDER_IDS = [PACKAGE_ID, CN_ID]
export const VERSION = '0.1.1'
export const API = 'https://apihub.agnes-ai.com'
export const PLATFORM = 'https://platform-backend.agnes-ai.com'
export const LOGIN = 'https://platform.agnes-ai.com/login?redirect=%2Fsettings%2FapiKeys'
// Agnes's China site (plugins#1858): accounts of its own at platform.agnes-ai.cn,
// models at api.agnes-ai.cn. Its console has no /user/subscription, so it is a
// provider of its own served by an API key; the international browser sign-in
// and plan endpoints are not assumed to exist there.
export const CN_API = 'https://api.agnes-ai.cn'
export const CN_PLATFORM = 'https://platform.agnes-ai.cn'
export const SOURCE = Object.freeze({ version: '0.1.9', source: 'MIT magpie-community/plugins@545c080afdd20d38bc42181e1708f13b64064b82/packages/agnes; static protocol review; live NOT_RUN', verifiedAt: null, evidenceRef: 'source-review.json' })
export const fail = code => { throw Object.assign(new Error(code), { code }) }
// SDK values are JSON; the native VM deliberately has no structuredClone global.
export const clone = value => value === undefined ? undefined : JSON.parse(JSON.stringify(value))
export const record = value => value !== null && typeof value === 'object' && !Array.isArray(value)
export function scope(ref) {
  if (!record(ref) || ref.packageId !== PACKAGE_ID || !PROVIDER_IDS.includes(ref.providerId) || !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(ref.accountId ?? '')) fail('AGNES_ACCOUNT_SCOPE_INVALID')
  return JSON.stringify([ref.packageId, ref.providerId, ref.accountId])
}
// The China console's own sign-in token (localStorage.token, a JWT) is never
// an API key: pasted as one it is never sent anywhere.
export const CONSOLE_TOKEN = /^eyJ[\w-]*\.[\w-]+\.[\w-]*$/
export const NOT_A_KEY = "That is the console's sign-in token (localStorage.token), not an API key: create a key on platform.agnes-ai.cn's API key page (settings/apiKeys) and sign in with it"
export const isConsoleToken = value => typeof value === 'string' && CONSOLE_TOKEN.test(value)
const schema = { type: 'object', properties: { apiKey: { type: 'string', minLength: 1, maxLength: 65536 }, keyProfile: { type: 'string', enum: ['plan', 'default', 'enterprise'] }, consoleToken: { type: 'string', maxLength: 65536 } }, required: ['apiKey'], additionalProperties: false }
export const authMethods = [
  ...['plan', 'default', 'enterprise'].map(profile => ({ id: `browser-${profile}`, label: `Agnes browser sign-in (${profile} key)`, kind: 'browser', inputSchema: { type: 'object', properties: {}, additionalProperties: false }, resumable: false, expiresInMs: 300000 })),
  { id: 'api-key', label: 'Agnes API key with optional console token', kind: 'api-key', inputSchema: schema, resumable: false },
]
export const cnAuthMethods = [{ id: 'api-key', label: 'Agnes China site API key', kind: 'api-key', inputSchema: { type: 'object', properties: { apiKey: { type: 'string', minLength: 1, maxLength: 65536 } }, required: ['apiKey'], additionalProperties: false }, resumable: false }]
export const providerDescriptor = { id: PACKAGE_ID, name: 'Agnes', operationKinds: ['chat'], authMethods, actions: [], models: [], requiredCapabilities: ['private-provider-services'], evidence: SOURCE, extensions: { liveBehavior: 'NOT_RUN', models: 'account GET /v1/models; no static fallback', usage: 'Token Plan, Agent Plan, personal/enterprise balance' } }
export const cnProviderDescriptor = { id: CN_ID, name: 'Agnes China site', regions: ['cn'], operationKinds: ['chat'], authMethods: cnAuthMethods, actions: [], models: [], requiredCapabilities: ['private-provider-services'], evidence: SOURCE, extensions: { liveBehavior: 'NOT_RUN', models: 'account GET /v1/models; no static fallback', usage: 'New API billing subscription/usage; balance only when both answer' } }
const capacity = n => Number.isSafeInteger(n) && n > 0 ? n : null
export function parseModels(payload, accountRef) {
  scope(accountRef)
  if (!Array.isArray(payload?.data) || payload.data.some(row => typeof row?.id !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._/:+-]{0,255}$/.test(row.id))) fail('AGNES_CATALOG_INVALID')
  const seen = new Set()
  const prefix = accountRef.providerId === CN_ID ? 'agnes-cn/' : 'agnes/'
  return payload.data.filter(row => {
    if (/^agnes-(image|video)-/i.test(row.id) || ['agnes-2.0-flash', 'agnes-2.5-pro-alpha'].includes(row.id.toLowerCase()) || seen.has(row.id)) return false
    seen.add(row.id); return true
  }).map(row => ({ id: `${prefix}${row.id}`, upstreamId: row.id, name: typeof row.name === 'string' ? row.name.slice(0, 200) : row.id, providerId: accountRef.providerId, accountRef: clone(accountRef), wire: 'openai-chat', operationKinds: ['chat'], contextWindow: capacity(row.context_window), maxOutput: capacity(row.max_output_tokens), tools: true, source: clone(SOURCE) }))
}
const number = value => typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null
const timestamp = value => { if (typeof value !== 'string' || !value.trim()) return null; const text = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?$/.test(value) ? value + 'Z' : value; const time = Date.parse(text); return Number.isFinite(time) ? time : null }
function window(id, unit, used, limit, remaining, resetsAt = null, currency = null) {
  return { id, state: [used, limit, remaining].some(n => n !== null) ? 'known' : 'unknown', unit, used, limit, remaining, resetsAt, currency }
}
// New API's unlimited key reads as this many units on its billing endpoint.
const UNLIMITED = 100000000
// keyRead says the key's two billing routes both answered just now, each with
// its own figure and no error, so the key requests send works: "renewed" takes
// off a lapse marked before (a request's 401). New API can answer 200 with an
// error body, so none of those is a read: they still say "kept".
export function cnKeyRead({ subscription, used } = {}) {
  const read = (body, field) => record(body) && !body.error && number(body[field]) !== null
  return read(subscription, 'hard_limit_usd') && read(used, 'total_usage')
}
// The key's remaining amount: hard_limit_usd (remaining plus used) less
// total_usage (in hundredths). The routes name no currency, so none is shown.
// An unlimited key, or anything missing or odd, gives null.
export function cnBalance({ subscription, used } = {}) {
  const total = number(subscription?.hard_limit_usd), spent = number(used?.total_usage)
  if (total === null || spent === null || total >= UNLIMITED) return null
  return Math.max(0, total - spent / 100)
}
export function parseCnUsage(data = {}, accountRef, fetchedAt) {
  scope(accountRef)
  const remaining = cnBalance(data)
  const windows = remaining === null ? [] : [window('balance', 'currency', null, null, remaining)]
  return { accountRef: clone(accountRef), fetchedAt, state: windows.length ? 'known' : 'unknown', windows, plan: 'API key', credits: null, calls: null, extensions: { signIn: cnKeyRead(data) ? 'renewed' : 'kept' } }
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
  const providerId = request.accountRef.providerId
  const input = request.input
  if (!record(input) || !Array.isArray(input.messages) || !input.messages.length) fail('AGNES_MESSAGES_REQUIRED')
  if (Object.keys(input).some(k => !fields.has(k))) fail('AGNES_PARAMETER_UNVERIFIED')
  const own = providerId === CN_ID ? 'agnes-cn/' : 'agnes/'
  const other = providerId === CN_ID ? 'agnes/' : 'agnes-cn/'
  const rawModel = String(request.modelId ?? input.model ?? '')
  if (rawModel.startsWith(other)) fail('AGNES_MODEL_MISMATCH')
  const model = rawModel.startsWith(own) ? rawModel.slice(own.length) : rawModel
  if (!/^[A-Za-z0-9][A-Za-z0-9._/:+-]{0,255}$/.test(model)) fail('AGNES_MODEL_REQUIRED')
  const rawInput = input.model === undefined ? undefined : String(input.model)
  if (rawInput !== undefined && (rawInput.startsWith(other) || (rawInput.startsWith(own) ? rawInput.slice(own.length) : rawInput) !== model)) fail('AGNES_MODEL_MISMATCH')
  const ref = request.extensions?.ofmCredentialRef
  if (typeof ref?.id !== 'string' || !ref.id || !Number.isSafeInteger(ref.revision) || ref.revision < 1) fail('AGNES_CREDENTIAL_REFERENCE_REQUIRED')
  return { requestId: request.requestId, transport: input.stream === true ? 'sse' : 'http', url: `${providerId === CN_ID ? CN_API : API}/v1/chat/completions`, method: 'POST', headers: { 'content-type': 'application/json', accept: input.stream === true ? 'text/event-stream' : 'application/json' }, body: { ...clone(input), model }, credentialRef: clone(ref), responseProtocol: 'openai-chat' }
}
