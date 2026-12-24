export const PACKAGE_ID = 'v0'
export const VERSION = '0.1.4'
export const SOURCE_VERSION = '0.1.4'
export const SOURCE_COMMIT = '545c080afdd20d38bc42181e1708f13b64064b82'
export const BASE = 'https://api.v0.dev/v1'
export const RESPONSE_PROTOCOL = 'v0-private-chat/1'

const modelNames = Object.freeze({
  'v0-mini': 'v0 Mini',
  'v0-pro': 'v0 Pro',
  'v0-max': 'v0 Max',
  'v0-max-fast': 'v0 Max Fast',
})
const source = Object.freeze({
  version: SOURCE_VERSION,
  source: `Static review of @magpie-community/opencode-v0-auth at ${SOURCE_COMMIT}; live entitlement unknown`,
  verifiedAt: null,
  evidenceRef: 'source-review.json',
})
const authMethods = Object.freeze([{
  id: 'api-key',
  label: 'v0 Platform API key',
  kind: 'api-key',
  inputSchema: {
    type: 'object',
    properties: { key: { type: 'string', minLength: 1 } },
    required: ['key'],
    additionalProperties: false,
  },
  resumable: false,
}])

export const models = Object.freeze(Object.entries(modelNames).map(([id, name]) => Object.freeze({
  id: `${PACKAGE_ID}/${id}`,
  name,
  providerId: PACKAGE_ID,
  upstreamId: id,
  wire: RESPONSE_PROTOCOL,
  operationKinds: ['chat'],
  contextWindow: null,
  maxOutput: null,
  inputModalities: ['text'],
  outputModalities: ['text'],
  tools: false,
  source,
})))

export const providerDescriptor = Object.freeze({
  id: PACKAGE_ID,
  name: 'Vercel v0',
  operationKinds: ['chat'],
  authMethods,
  models,
  requiredCapabilities: [],
  evidence: {
    version: SOURCE_VERSION,
    source: `Static review of @magpie-community/opencode-v0-auth at magpie-community/plugins@${SOURCE_COMMIT}; live behavior NOT_RUN`,
    verifiedAt: null,
    evidenceRef: 'source-review.json',
  },
  extensions: {
    hostIntegrationStatus: 'CANDIDATE_REGISTRATION_AVAILABLE; production registration NOT_RUN',
    requestedHostContract: 'ofm-provider-api/3 plus artifact-bound candidate-host registration',
    upstreamEndpoint: `${BASE}/chats`,
    responseProtocol: RESPONSE_PROTOCOL,
    clientStreaming: 'synthetic-after-upstream-completion',
    usage: 'GET /v1/user/billing monthly and Gift credits; live NOT_RUN',
    dataMigration: 'none; no previous OFM v0 package or v0-owned account schema exists in this candidate',
    liveBehavior: 'NOT_RUN',
  },
})

export class V0Error extends Error {
  constructor(code) { super(code); this.name = 'V0Error'; this.code = code }
}

const fail = code => { throw new V0Error(code) }
const isRecord = value => value !== null && typeof value === 'object' && !Array.isArray(value)
const isSafeId = value => typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(value)

export function accountKey(accountRef) {
  if (!isRecord(accountRef) || accountRef.packageId !== PACKAGE_ID || accountRef.providerId !== PACKAGE_ID || !isSafeId(accountRef.accountId)) {
    fail('V0_ACCOUNT_SCOPE_MISMATCH')
  }
  return JSON.stringify([accountRef.packageId, accountRef.providerId, accountRef.accountId])
}

function modelName(input) {
  const candidate = input.modelId ?? input.input?.model
  if (typeof candidate !== 'string' || !candidate || candidate.length > 256) fail('V0_MODEL_REQUIRED')
  if (input.modelId && input.input?.model && input.modelId !== input.input.model) fail('V0_MODEL_MISMATCH')
  const id = candidate.startsWith(`${PACKAGE_ID}/`) ? candidate.slice(PACKAGE_ID.length + 1) : candidate
  if (!Object.hasOwn(modelNames, id)) fail('V0_MODEL_UNSUPPORTED')
  return id
}

function plainText(content) {
  if (typeof content === 'string') return content
  if (Array.isArray(content) && content.length > 0 && content.every(part => isRecord(part) && part.type === 'text' && typeof part.text === 'string')) {
    return content.map(part => part.text).join('\n')
  }
  return undefined
}

function transcript(messages) {
  if (!Array.isArray(messages) || messages.length === 0) fail('V0_MESSAGES_REQUIRED')
  const rows = messages.map(message => {
    if (!isRecord(message) || !['system', 'developer', 'user', 'assistant'].includes(message.role)) fail('V0_ROLE_UNSUPPORTED')
    if (message.tool_calls?.length || message.function_call) fail('V0_CLIENT_TOOLS_UNSUPPORTED')
    if (Object.keys(message).some(key => !['role', 'content'].includes(key))) fail('V0_MESSAGE_FIELD_UNVERIFIED')
    const content = plainText(message.content)
    if (content === undefined) fail('V0_TEXT_ONLY')
    return { role: message.role, content }
  })
  if (!rows.some(row => row.role === 'user' && row.content.trim())) fail('V0_USER_MESSAGE_REQUIRED')
  return rows.length === 1 ? rows[0].content : JSON.stringify(rows)
}

function validateChatBody(body) {
  if (!isRecord(body)) fail('V0_CHAT_BODY_REQUIRED')
  const supportedFields = new Set(['model', 'messages', 'stream', 'n', 'tool_choice', 'tools', 'functions', 'function_call', 'temperature', 'top_p', 'max_tokens', 'max_completion_tokens', 'stop', 'seed', 'response_format'])
  for (const key of Object.keys(body)) if (!supportedFields.has(key)) fail(`V0_PARAMETER_UNVERIFIED:${key}`)
  if (body.n !== undefined && body.n !== 1) fail('V0_MULTIPLE_CHOICES_UNSUPPORTED')
  if (body.tool_choice !== undefined && !['none', 'auto'].includes(body.tool_choice)) fail('V0_CLIENT_TOOLS_UNSUPPORTED')
  if (body.tools !== undefined && (!Array.isArray(body.tools) || body.tools.length > 0)) fail('V0_CLIENT_TOOLS_UNSUPPORTED')
  if (body.functions !== undefined && (!Array.isArray(body.functions) || body.functions.length > 0) || body.function_call) fail('V0_CLIENT_TOOLS_UNSUPPORTED')
  for (const key of ['temperature', 'top_p', 'max_tokens', 'max_completion_tokens', 'stop', 'seed', 'response_format']) {
    if (body[key] !== undefined && body[key] !== null) fail(`V0_PARAMETER_UNVERIFIED:${key}`)
  }
  if (body.stream !== undefined && typeof body.stream !== 'boolean') fail('V0_STREAM_FLAG_INVALID')
}

export function prepareChat(request, call) {
  if (!isRecord(request) || request.kind !== 'chat' || !isSafeId(request.requestId)) fail('V0_REQUEST_INVALID')
  const accountRef = request.accountRef
  const key = accountKey(accountRef)
  if (!call?.accountRef || accountKey(call.accountRef) !== key) fail('V0_ACCOUNT_SCOPE_MISMATCH')
  if (request.protocol !== undefined && !['chat', 'openai-chat'].includes(request.protocol)) fail('V0_PROTOCOL_UNSUPPORTED')
  if (!isRecord(request.input)) fail('V0_CHAT_BODY_REQUIRED')
  validateChatBody(request.input)

  const credentialRef = request.extensions?.ofmCredentialRef
  if (!isRecord(credentialRef) || typeof credentialRef.id !== 'string' || !credentialRef.id || !Number.isSafeInteger(credentialRef.revision) || credentialRef.revision < 1) {
    fail('V0_CREDENTIAL_REFERENCE_REQUIRED')
  }
  if (call.signal?.aborted) fail('V0_CANCELLED')
  const modelId = modelName(request)
  const message = transcript(request.input.messages)

  return {
    requestId: request.requestId,
    transport: 'http',
    url: `${BASE}/chats`,
    method: 'POST',
    headers: { accept: 'application/json', 'content-type': 'application/json' },
    body: { privacy: 'private', modelConfiguration: { modelId }, message },
    credentialRef: structuredClone(credentialRef),
    responseProtocol: RESPONSE_PROTOCOL,
  }
}

export function decodeChatResponse(payload) {
  if (!isRecord(payload) || typeof payload.id !== 'string' || !payload.id.trim() || !Array.isArray(payload.messages)) fail('V0_RESPONSE_INVALID')
  const answer = payload.messages.findLast(message => message?.role === 'assistant')
  if (!isRecord(answer) || typeof answer.content !== 'string' || !answer.content.trim()) fail('V0_RESPONSE_EMPTY')
  if (!['stop', 'length'].includes(answer.finishReason)) fail('V0_FINISH_REASON_UNVERIFIED')
  return Object.freeze({ chatId: payload.id, text: answer.content, finishReason: answer.finishReason, usage: null })
}

export function responseEvents(payload) {
  const response = decodeChatResponse(payload)
  return [
    { type: 'text', payload: { text: response.text, index: 0 } },
    { type: 'finish', reason: response.finishReason },
  ]
}

const dollars = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' })
const formatUSD = value => dollars.format(value)
function billingAmount(value) {
  if (typeof value !== 'number' && (typeof value !== 'string' || !value.trim())) fail('V0_BILLING_AMOUNT_MISSING')
  const number = Number(value)
  if (!Number.isFinite(number) || number < 0) fail('V0_BILLING_AMOUNT_INVALID')
  return number
}
function billingDate(value) {
  const timestamp = billingAmount(value)
  const date = new Date(timestamp < 100000000000 ? timestamp * 1000 : timestamp)
  if (!Number.isFinite(date.getTime())) fail('V0_BILLING_DATE_INVALID')
  return date.toISOString()
}

// usageFromBilling reads v0's GET /v1/user/billing into the API3 UsageSnapshot: the monthly balance and reset, plus the separate Gift balance and earliest reported expiration (#1969), with the Gift total counting only unexpired grants (#1978).
export function usageFromBilling(billing, accountRef, at = 0) {
  if (!isRecord(billing)) fail('V0_BILLING_INVALID')
  const token = billing.billingType === 'token', legacy = billing.billingType === 'legacy'
  if (!token && !legacy) fail('V0_BILLING_TYPE_UNKNOWN')
  const data = isRecord(billing.data) ? billing.data : {}
  const remaining = billingAmount(token ? data.balance?.remaining : data.remaining), total = billingAmount(token ? data.balance?.total : data.limit)
  if (remaining > total) fail('V0_BILLING_INVALID')
  const reset = token ? data.billingCycle?.end == null ? null : Date.parse(billingDate(data.billingCycle.end)) : data.reset == null ? null : Date.parse(billingDate(data.reset))
  const windows = [{ id: token ? 'monthly' : 'legacy', state: 'known', unit: token ? 'currency' : 'credits', ...(token ? { currency: 'USD' } : {}), used: total > 0 ? Math.max(0, total - remaining) : null, limit: total, remaining, resetsAt: Number.isFinite(reset) ? reset : null }]
  const windowApplicability = { [windows[0].id]: { aside: true, label: token ? 'Monthly credits' : 'Legacy allowance' } }
  let gift = null
  if (token && isRecord(data.onDemand)) {
    gift = billingAmount(data.onDemand.balance)
    const blocks = Array.isArray(data.onDemand.blocks) ? data.onDemand.blocks : []
    let original = 0, expiry = null, expiringBalance = 0
    for (const block of blocks) {
      if (!isRecord(block)) continue
      const expiresAt = block.expirationDate == null ? null : billingDate(block.expirationDate)
      if (expiresAt && Date.parse(expiresAt) <= at) continue
      original += billingAmount(block.originalBalance)
      if (!expiresAt) continue
      const current = billingAmount(block.currentBalance)
      if (current === 0) continue
      if (!expiry || expiresAt < expiry) { expiry = expiresAt; expiringBalance = current } else if (expiresAt === expiry) expiringBalance += current
    }
    const showTotal = original > 0 && (gift <= original || formatUSD(gift) === formatUSD(original))
    windows.push({ id: 'gift', state: 'known', unit: 'currency', currency: 'USD', used: showTotal ? Math.max(0, original - gift) : null, limit: showTotal ? original : null, remaining: gift, resetsAt: expiry ? Date.parse(expiry) : null })
    windowApplicability.gift = { aside: true, label: 'Gift credits', ...(expiry ? { runsOutAt: Date.parse(expiry), runsOut: expiringBalance } : {}) }
  }
  return { accountRef: structuredClone(accountRef), fetchedAt: at, state: 'known', windows, plan: 'Vercel v0', credits: null, calls: null, extensions: { billingType: billing.billingType, windowApplicability } }
}

// billingFailure says the billing read failed without showing a zero balance. Only the HTTP status is repeated, never the upstream body.
export function billingFailure(accountRef, status, at = 0) {
  const code = Number.isInteger(status) && status >= 100 && status <= 599 ? status : 0
  return { accountRef: structuredClone(accountRef), fetchedAt: at, state: 'error', windows: [], plan: 'Vercel v0', credits: null, calls: null, error: { code: 'V0_BILLING_UNAVAILABLE', message: code ? `v0 billing HTTP ${code}` : 'Unable to read v0 billing', stage: 'usage', retryable: code === 0 || code === 408 || code === 429 || code >= 500, ...(code ? { details: { status: code } } : {}) }, extensions: { billingType: null } }
}
