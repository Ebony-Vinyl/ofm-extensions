export const PACKAGE_ID = 'v0'
export const VERSION = '0.1.0'
export const SOURCE_VERSION = '0.1.0'
export const SOURCE_COMMIT = 'd065859462647722214164d5112279815d70d0c5'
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
    usage: 'unknown',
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
