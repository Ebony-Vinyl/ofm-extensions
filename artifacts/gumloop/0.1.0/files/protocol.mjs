export const PACKAGE_ID = 'gumloop'
export const VERSION = '0.1.0'
export const SOURCE_VERSION = '0.1.2'
export const SOURCE_COMMIT = 'd065859462647722214164d5112279815d70d0c5'
export const API_ORIGIN = 'https://api.gumloop.com'
export const CHAT_ORIGIN = 'https://ws.gumloop.com'
export const API_MODELS_PATH = '/api/v1/models'
export const CHAT_PATH = '/api/v1/chat/completions'
export const RESPONSE_PROTOCOL = 'openai-chat'

const clone = value => structuredClone(value)
const fail = code => { throw Object.assign(new Error(code), { code }) }
const record = value => value !== null && typeof value === 'object' && !Array.isArray(value)
const safeId = value => typeof value === 'string' && value.length > 0 && value.length <= 256 && /^[A-Za-z0-9][A-Za-z0-9._/:+-]*$/.test(value)
const SOURCE = Object.freeze({
  version: SOURCE_VERSION,
  source: `Static source review of @magpie-community/opencode-gumloop-auth at ${SOURCE_COMMIT}; live behavior NOT_RUN`,
  verifiedAt: null,
  evidenceRef: 'source-review.json',
})

// These wire aliases are frozen from the pinned source package. Unlisted
// catalog ids pass through unchanged because Gumloop itself owns that route.
export const MODEL_ROUTES = Object.freeze({
  'glm-5.3': 'accounts/fireworks/models/glm-5p3',
  'glm-5.3-flash': 'z-ai/glm-5.3-flash',
  'kimi-k3': 'accounts/fireworks/routers/kimi-k3-us',
  'deepseek-v4.1-flash': 'accounts/fireworks/models/deepseek-v4p1-flash',
  'gemma-4-26b-a4b-it': 'google/gemma-4-26b-a4b-it',
  'muse-spark-1.3': 'meta/muse-spark-1.3',
  'muse-wonder-1.0': 'meta/muse-wonder-1.0',
  'minimax-m3': 'accounts/fireworks/models/minimax-m3',
  'minimax-m3.1-flash': 'minimax/minimax-m3.1-flash',
})

export const modelWireId = id => MODEL_ROUTES[id] ?? id
export const isModelAvailable = id => modelWireId(id) !== 'accounts/fireworks/models/minimax-m3'

export const authMethod = Object.freeze({
  id: 'api-key',
  label: 'Gumloop API key and user ID',
  kind: 'api-key',
  inputSchema: {
    type: 'object',
    properties: {
      apiKey: { type: 'string', minLength: 1, maxLength: 65536 },
      userId: { type: 'string', minLength: 1, maxLength: 256 },
      email: { type: 'string', maxLength: 320 },
    },
    required: ['apiKey', 'userId'],
    additionalProperties: false,
  },
  resumable: false,
  scopes: ['network'],
})

export const providerDescriptor = Object.freeze({
  id: PACKAGE_ID,
  name: 'Gumloop',
  operationKinds: ['chat'],
  authMethods: [authMethod],
  actions: [],
  models: [],
  requiredCapabilities: ['private-provider-services'],
  evidence: {
    version: SOURCE_VERSION,
    source: `Pinned source review at magpie-community/plugins@${SOURCE_COMMIT}; behavior NOT_RUN`,
    verifiedAt: null,
    evidenceRef: 'source-review.json',
  },
  extensions: {
    sourcePackage: '@magpie-community/opencode-gumloop-auth',
    dynamicModelCatalog: 'GET api.gumloop.com/api/v1/models',
    usageState: 'unknown; Gumloop source documents no account balance endpoint',
    liveBehavior: 'NOT_RUN',
  },
})

function usableModel(row) {
  if (!record(row) || !safeId(row.value)) return false
  const capabilities = Array.isArray(row.metadata?.capabilities) ? row.metadata.capabilities : []
  return row.status === 'active' && row.restricted !== true && row.is_classifier_model !== true &&
    row.is_image_generation !== true && row.is_voice !== true && row.is_transcription !== true &&
    row.value !== 'gumloop-chew' && capabilities.includes('functions') && isModelAvailable(row.value)
}

/** Convert only the observed Gumloop catalog shape. Unknown capacity remains null. */
export function parseModels(payload, accountRef) {
  if (!record(accountRef) || accountRef.packageId !== PACKAGE_ID || typeof accountRef.providerId !== 'string' ||
      typeof accountRef.accountId !== 'string' || !Array.isArray(payload?.model_groups)) fail('GUMLOOP_MODEL_CATALOG_INVALID')
  const models = []
  const seen = new Set()
  for (const group of payload.model_groups) {
    for (const row of Array.isArray(group?.options) ? group.options : []) {
      if (!usableModel(row) || seen.has(row.value)) continue
      const metadata = record(row.metadata) ? row.metadata : {}
      const capabilities = Array.isArray(metadata.capabilities) ? metadata.capabilities : []
      const shortContext = Number(metadata.short_context_window)
      const context = Number(metadata.context_window)
      const contextWindow = Number.isSafeInteger(shortContext) && shortContext > 0 ? shortContext
        : Number.isSafeInteger(context) && context > 0 ? context : null
      seen.add(row.value)
      models.push({
        id: `${PACKAGE_ID}/${row.value}`,
        name: typeof row.label === 'string' && row.label.trim() ? row.label.trim().slice(0, 200) : row.value,
        providerId: accountRef.providerId,
        accountRef: clone(accountRef),
        upstreamId: row.value,
        operationKinds: ['chat'],
        contextWindow,
        maxOutput: null,
        inputModalities: capabilities.includes('vision') ? ['text', 'image'] : ['text'],
        outputModalities: ['text'],
        tools: true,
        source: clone(SOURCE),
        extensions: { gumloop: { reasoning: capabilities.includes('reasoning') || /^claude-(opus|fable)/.test(row.value) } },
      })
    }
  }
  if (models.length === 0) fail('GUMLOOP_NO_USABLE_MODELS')
  return models
}

function accountKey(ref) {
  if (!record(ref) || ref.packageId !== PACKAGE_ID || typeof ref.providerId !== 'string' || typeof ref.accountId !== 'string' ||
      !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(ref.accountId)) fail('GUMLOOP_ACCOUNT_SCOPE_MISMATCH')
  return JSON.stringify([ref.packageId, ref.providerId, ref.accountId])
}

function selectModel(request) {
  const value = request.modelId ?? request.input?.model
  if (!safeId(value)) fail('GUMLOOP_MODEL_REQUIRED')
  if (request.modelId !== undefined && request.input?.model !== undefined) {
    const left = String(request.modelId).replace(/^gumloop\//, '')
    const right = String(request.input.model).replace(/^gumloop\//, '')
    if (left !== right) fail('GUMLOOP_MODEL_MISMATCH')
  }
  const id = value.startsWith(`${PACKAGE_ID}/`) ? value.slice(PACKAGE_ID.length + 1) : value
  if (!isModelAvailable(id)) fail('GUMLOOP_MODEL_UNAVAILABLE')
  return id
}

const CHAT_FIELDS = new Set([
  'model', 'messages', 'stream', 'stream_options', 'tools', 'tool_choice', 'parallel_tool_calls',
  'temperature', 'top_p', 'max_tokens', 'max_completion_tokens', 'reasoning', 'reasoning_effort',
  'stop', 'frequency_penalty', 'presence_penalty', 'seed', 'response_format', 'user', 'logprobs',
  'top_logprobs', 'n',
])

function hasNonemptyInstruction(messages) {
  return messages.some(message => {
    if (message?.role !== 'system' && message?.role !== 'developer') return false
    const content = message.content
    if (typeof content === 'string') return content.trim().length > 0
    return Array.isArray(content) && content.some(part => typeof part?.text === 'string' && part.text.trim().length > 0)
  })
}

function hasInstructionRole(message) {
  return message?.role === 'system' || message?.role === 'developer'
}

function hasNonemptyContent(message) {
  const content = message?.content
  if (typeof content === 'string') return content.trim().length > 0
  return Array.isArray(content) && content.some(part => typeof part?.text === 'string' && part.text.trim().length > 0)
}

/** Apply only request rewrites present in the pinned integration. */
export function normalizeChatBody(input, { modelId } = {}) {
  if (!record(input) || !Array.isArray(input.messages) || input.messages.length === 0) fail('GUMLOOP_MESSAGES_REQUIRED')
  for (const key of Object.keys(input)) if (!CHAT_FIELDS.has(key)) fail('GUMLOOP_PARAMETER_UNVERIFIED')
  if (input.n !== undefined && input.n !== 1) fail('GUMLOOP_MULTIPLE_CHOICES_UNSUPPORTED')
  const body = clone(input)
  const model = modelId ?? selectModel({ input })
  body.model = modelWireId(model)
  if (/^(meta\/muse-|minimax\/minimax-m3\.1-flash$)/.test(body.model)) {
    body.messages = body.messages.filter(message => !hasInstructionRole(message) || hasNonemptyContent(message))
    if (!hasNonemptyInstruction(body.messages)) body.messages.unshift({ role: 'system', content: 'You are a helpful assistant.' })
  }
  if (body.stream === true) {
    body.stream_options = { ...(record(body.stream_options) ? body.stream_options : {}), include_usage: true }
  } else {
    delete body.stream_options
  }
  if (body.max_completion_tokens !== undefined) {
    if (body.max_tokens === undefined) body.max_tokens = body.max_completion_tokens
    delete body.max_completion_tokens
  }
  if (typeof body.reasoning_effort === 'string') {
    if (!record(body.reasoning)) body.reasoning = { effort: body.reasoning_effort }
    delete body.reasoning_effort
  }
  return body
}

/** Create an allowlisted request; credentials are attached by the trusted host. */
export function prepareChat(request, context) {
  if (!record(request) || request.kind !== 'chat' || typeof request.requestId !== 'string' ||
      !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(request.requestId)) fail('GUMLOOP_REQUEST_INVALID')
  const ref = request.accountRef
  if (accountKey(ref) !== accountKey(context?.accountRef)) fail('GUMLOOP_ACCOUNT_SCOPE_MISMATCH')
  if (request.protocol !== undefined && !['chat', 'openai-chat'].includes(request.protocol)) fail('GUMLOOP_PROTOCOL_UNSUPPORTED')
  const input = request.input
  if (!record(input)) fail('GUMLOOP_CHAT_BODY_REQUIRED')
  const modelId = selectModel(request)
  const credentialRef = request.extensions?.ofmCredentialRef
  if (!record(credentialRef) || typeof credentialRef.id !== 'string' || !credentialRef.id || !Number.isSafeInteger(credentialRef.revision) || credentialRef.revision < 1) fail('GUMLOOP_CREDENTIAL_REFERENCE_REQUIRED')
  if (context?.signal?.aborted) fail('GUMLOOP_CANCELLED')
  const body = normalizeChatBody(input, { modelId })
  return {
    requestId: request.requestId,
    transport: body.stream === true ? 'sse' : 'http',
    url: `${CHAT_ORIGIN}${CHAT_PATH}`,
    method: 'POST',
    headers: { accept: body.stream === true ? 'text/event-stream' : 'application/json', 'content-type': 'application/json' },
    body,
    credentialRef: clone(credentialRef),
    responseProtocol: RESPONSE_PROTOCOL,
  }
}

export function unknownUsage(accountRef, fetchedAt = null) {
  accountKey(accountRef)
  return {
    accountRef: clone(accountRef), fetchedAt, state: 'unknown',
    windows: [{ id: 'credits', state: 'unknown', unit: 'credits', currency: null, used: null, limit: null, remaining: null, resetsAt: null }],
    plan: null, credits: null, calls: null,
    extensions: { gumloop: { balanceEndpoint: 'NOT_DOCUMENTED', sourceEstimate: 'NOT_IMPLEMENTED' } },
  }
}

export function classifyChatFailure(status, diagnostic) {
  if (status === 402) return 'GUMLOOP_CHAT_REFUSED'
  if (status !== 403) return 'GUMLOOP_CHAT_FAILED'
  const error = diagnostic?.error
  const code = error?.code ?? error?.type ?? diagnostic?.code ?? (typeof error === 'string' ? error : '')
  return code === 'credit_limit_exceeded' ? 'GUMLOOP_CREDITS_EXHAUSTED' : 'GUMLOOP_CHAT_REFUSED'
}
