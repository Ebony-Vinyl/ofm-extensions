import { settings } from './data.mjs'
import { ssePayloads, checkAbort as abortCheck, streamFailure } from './stream.mjs'

export const PACKAGE_ID = settings.id
export const VERSION = '0.1.1'
export const PREFIX = settings.prefix
export const RESPONSE_PROTOCOL = settings.responseProtocol
export const clone = value => structuredClone(value)
export const record = value => value !== null && typeof value === 'object' && !Array.isArray(value)
export const fail = suffix => { throw streamFailure(PREFIX, suffix) }
export const checkAbort = signal => abortCheck(signal, PREFIX)
export const safeText = value => typeof value === 'string' && value.length > 0 && value.length <= 65536 && !/[\u0000-\u0020\u007f]/.test(value)
export const localId = value => typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(value)
const evidence = { version: settings.sourceVersion, source: `Static review of ${settings.sourcePackage}@${settings.sourceVersion}; live entitlement NOT_RUN`, verifiedAt: null, evidenceRef: 'source.json' }
export function modelDescriptor(providerId, upstreamId) {
  return { id: `${providerId}/${upstreamId}`, name: upstreamId, providerId, upstreamId, wire: RESPONSE_PROTOCOL,
    operationKinds: ['chat'], contextWindow: null, maxOutput: null, inputModalities: ['text'], outputModalities: ['text'], tools: false, source: clone(evidence) }
}
export const descriptors = settings.providers.map(provider => ({
  id: provider.id, name: provider.name, operationKinds: ['chat'], authMethods: [clone(settings.authMethod)],
  models: provider.models.map(id => modelDescriptor(provider.id, id)), requiredCapabilities: [], evidence: clone(evidence),
  extensions: { liveBehavior: 'NOT_RUN', usage: 'unknown', textOnly: true, hostIntegrationStatus: 'CANDIDATE_REGISTRATION_AVAILABLE; production NOT_RUN' },
}))
export function accountKey(ref) {
  if (!record(ref) || ref.packageId !== PACKAGE_ID || !settings.providers.some(row => row.id === ref.providerId) || !localId(ref.accountId)) fail('ACCOUNT_SCOPE')
  return JSON.stringify([ref.packageId, ref.providerId, ref.accountId])
}
export function scoped(input, context, providerId) {
  if (!context?.accountRef || !input?.accountRef || accountKey(input.accountRef) !== accountKey(context.accountRef) || providerId && context.accountRef.providerId !== providerId) fail('ACCOUNT_SCOPE')
  checkAbort(context.signal)
  return context.accountRef
}
export function listModels(input, context, providerId) {
  const ref = scoped(input, context, providerId), descriptor = descriptors.find(row => row.id === ref.providerId)
  return descriptor.models.map(row => ({ ...clone(row), accountRef: clone(ref) }))
}
export function unknownUsage(accountRef) {
  accountKey(accountRef)
  return { accountRef: clone(accountRef), fetchedAt: null, state: 'unknown',
    windows: [{ id: 'unknown', state: 'unknown', unit: 'tokens', used: null, limit: null, remaining: null, resetsAt: null }],
    plan: null, credits: null, calls: null }
}
export function readUsage(input, context, providerId) { return unknownUsage(scoped(input, context, providerId)) }
const count = value => Number.isSafeInteger(value) && value >= 0 ? value : null
export function parseTokenUsage(raw) {
  return { inputTokens: count(raw?.prompt_tokens ?? raw?.inputTokens), outputTokens: count(raw?.completion_tokens ?? raw?.outputTokens), totalTokens: count(raw?.total_tokens ?? raw?.totalTokens) }
}
export function tokenUsage(raw, accountRef) {
  const tokens = parseTokenUsage(raw), result = unknownUsage(accountRef)
  result.extensions = { tokens }
  return result
}
export function errorOf(error) {
  const status = error?.status, raw = String(error?.code ?? error?.type ?? '')
  let suffix = 'UPSTREAM_ERROR', retryable = false
  if (/40104/.test(raw)) suffix = 'SIGNATURE_INVALID'
  else if (/40109|40110/.test(raw)) suffix = 'ACCOUNT_DISABLED'
  else if (/401|403|AccessDenied|UnrecognizedClient|ExpiredToken|Unauthorized/.test(raw) || [401, 403].includes(status)) suffix = 'AUTH_REQUIRED'
  else if (/402|4029|quota|LimitExceeded/i.test(raw) || status === 402) suffix = 'QUOTA'
  else if (/429|Throttl/i.test(raw) || status === 429) { suffix = 'RATE_LIMIT'; retryable = true }
  else if (/^5\d\d$/.test(raw) || status >= 500) { suffix = 'UPSTREAM_UNAVAILABLE'; retryable = true }
  else if (raw.startsWith(PREFIX + '_')) return { code: raw, message: raw, stage: 'execute', retryable: false }
  const code = `${PREFIX}_${suffix}`
  return { code, message: code, stage: 'execute', retryable }
}
function textContent(value) {
  if (typeof value === 'string') return value
  if (Array.isArray(value) && value.length && value.every(part => record(part) && part.type === 'text' && typeof part.text === 'string' && Object.keys(part).every(key => ['type', 'text'].includes(key)))) return value.map(part => part.text).join('\n')
  fail('TEXT_ONLY')
}
export function validatedChat(request, context, authorizedCatalogue) {
  if (!record(request) || !localId(request.requestId) || request.kind !== 'chat') fail('REQUEST_INVALID')
  const allowedRequest = ['requestId', 'kind', 'accountRef', 'modelId', 'sessionId', 'turnId', 'input', 'extensions', 'protocol', 'timeoutMs']
  if (Object.keys(request).some(key => !allowedRequest.includes(key))) fail('REQUEST_INVALID')
  if (request.sessionId !== undefined && !localId(request.sessionId) || request.turnId !== undefined && !localId(request.turnId)) fail('REQUEST_INVALID')
  if (request.timeoutMs !== undefined && (!Number.isSafeInteger(request.timeoutMs) || request.timeoutMs < 1 || request.timeoutMs > 600000)) fail('REQUEST_INVALID')
  const ref = scoped(request, context)
  if (request.protocol !== undefined && !['chat', 'openai-chat'].includes(request.protocol)) fail('PROTOCOL_UNSUPPORTED')
  if (!record(request.extensions) || Object.keys(request.extensions).some(key => key !== 'ofmCredentialRef')) fail('EXTENSION_DENIED')
  const credentialRef = request.extensions.ofmCredentialRef
  if (!record(credentialRef) || !localId(credentialRef.id) || !Number.isSafeInteger(credentialRef.revision) || credentialRef.revision < 1 || Object.keys(credentialRef).some(key => !['id', 'revision'].includes(key))) fail('CREDENTIAL_REF')
  if (context.credentialRef && (context.credentialRef.id !== credentialRef.id || context.credentialRef.revision !== credentialRef.revision)) fail('CREDENTIAL_REF')
  if (!record(request.input)) fail('CHAT_BODY_INVALID')
  const allowed = ['model', 'messages', 'stream', 'stream_options', 'max_tokens', 'max_completion_tokens', 'temperature', 'top_p', 'stop', 'reasoning_effort', 'thinking', 'enable_thinking', 'tools', 'tool_choice', 'n']
  if (Object.keys(request.input).some(key => !allowed.includes(key))) fail('PARAMETER_DENIED')
  const body = clone(request.input), modelId = request.modelId ?? body.model
  if (typeof modelId !== 'string' || body.model && body.model !== modelId) fail('MODEL_MISMATCH')
  const descriptor = descriptors.find(row => row.id === ref.providerId)
  const model = (authorizedCatalogue ?? descriptor.models).find(row => row.providerId === ref.providerId && (row.id === modelId || row.upstreamId === modelId))
  if (!model) fail('MODEL_UNSUPPORTED')
  if (!Array.isArray(body.messages) || !body.messages.length || body.messages.length > 1000) fail('MESSAGES_INVALID')
  body.messages = body.messages.map(message => {
    if (!record(message) || !['system', 'developer', 'user', 'assistant'].includes(message.role) || Object.keys(message).some(key => !['role', 'content'].includes(key))) fail('MESSAGE_INVALID')
    return { role: message.role, content: textContent(message.content) }
  })
  if (!body.messages.some(row => row.role === 'user' && row.content.trim())) fail('MESSAGES_INVALID')
  if (body.tools !== undefined && (!Array.isArray(body.tools) || body.tools.length) || body.tool_choice !== undefined && !['auto', 'none'].includes(body.tool_choice)) fail('TOOLS_UNSUPPORTED')
  if (body.n !== undefined && body.n !== 1 || body.stream !== undefined && typeof body.stream !== 'boolean') fail('PARAMETER_INVALID')
  if (body.stream_options !== undefined && (!record(body.stream_options) || Object.keys(body.stream_options).some(key => key !== 'include_usage') || typeof body.stream_options.include_usage !== 'boolean')) fail('PARAMETER_INVALID')
  for (const key of ['max_tokens', 'max_completion_tokens']) if (body[key] !== undefined && (!Number.isSafeInteger(body[key]) || body[key] < 1)) fail('PARAMETER_INVALID')
  if (body.temperature !== undefined && (typeof body.temperature !== 'number' || !Number.isFinite(body.temperature) || body.temperature < 0 || body.temperature > 2)) fail('PARAMETER_INVALID')
  if (body.top_p !== undefined && (typeof body.top_p !== 'number' || !Number.isFinite(body.top_p) || body.top_p <= 0 || body.top_p > 1)) fail('PARAMETER_INVALID')
  if (body.stop !== undefined && !(typeof body.stop === 'string' || Array.isArray(body.stop) && body.stop.length > 0 && body.stop.length <= 4 && body.stop.every(value => typeof value === 'string'))) fail('PARAMETER_INVALID')
  delete body.tools; delete body.tool_choice; delete body.n
  body.model = model.upstreamId; body.stream = true
  if (new TextEncoder().encode(JSON.stringify(body)).length > 262144) fail('REQUEST_TOO_LARGE')
  return { ref, body, model, credentialRef: clone(credentialRef) }
}
export function prepareRequest(request, context, authorizedCatalogue) {
  const { ref, body, credentialRef } = validatedChat(request, context, authorizedCatalogue)
  const provider = settings.providers.find(row => row.id === ref.providerId)
  if (body.max_tokens !== undefined) { body.max_completion_tokens ??= body.max_tokens; delete body.max_tokens }
  if (body.enable_thinking !== undefined && typeof body.enable_thinking !== 'boolean') fail('PARAMETER_INVALID')
  if (body.thinking !== undefined && (!record(body.thinking) || Object.keys(body.thinking).some(key => key !== 'type') || !['enabled', 'disabled', 'auto'].includes(body.thinking.type))) fail('PARAMETER_INVALID')
  if (body.reasoning_effort !== undefined && !['none', 'minimal', 'off', 'disable', 'disabled', 'low', 'medium', 'high', 'max'].includes(body.reasoning_effort)) fail('PARAMETER_INVALID')
  if (body.model === 'auto' || /^x?spark/.test(body.model)) {
    if (body.reasoning_effort !== undefined) body.thinking ??= { type: ['none', 'minimal', 'off', 'disable', 'disabled'].includes(body.reasoning_effort) ? 'disabled' : 'enabled' }
    if (body.enable_thinking !== undefined) body.thinking ??= { type: body.enable_thinking ? 'enabled' : 'disabled' }
    delete body.reasoning_effort; delete body.enable_thinking
  } else {
    delete body.thinking
    if (body.reasoning_effort !== undefined && !['high', 'max'].includes(body.reasoning_effort)) fail('PARAMETER_INVALID')
  }
  return { requestId: request.requestId, transport: 'http', url: provider.origin + provider.path, method: 'POST',
    headers: { accept: 'text/event-stream', 'content-type': 'application/json' }, body, responseProtocol: RESPONSE_PROTOCOL, credentialRef }
}
export async function* responseEvents(source, { signal, accountRef } = {}) {
  let finish, done = false
  for await (const frame of ssePayloads(source, { signal, prefix: PREFIX })) {
    checkAbort(signal)
    if (frame.data === '[DONE]') { if (done) fail('DUPLICATE_FINISH'); if (!finish) fail('STREAM_TRUNCATED'); done = true; continue }
    let raw; try { raw = JSON.parse(frame.data) } catch { fail('RESPONSE_INVALID') }
    if (!record(raw)) fail('RESPONSE_INVALID')
    if (raw.error || frame.event === 'error' || raw.code && ![0, '0', 200, '200'].includes(raw.code)) {
      yield { type: 'error', error: errorOf(raw.error ?? raw) }; return
    }
    if (done) fail('EVENT_ORDER')
    if (raw.usage) yield { type: 'usage', usage: tokenUsage(raw.usage, accountRef) }
    if (!Array.isArray(raw.choices)) { if (raw.usage) continue; fail('RESPONSE_INVALID') }
    if (raw.choices.length > 1) fail('MULTIPLE_CHOICES_UNSUPPORTED')
    for (const choice of raw.choices) {
      if (choice.index !== undefined && choice.index !== 0 || !record(choice.delta)) fail('RESPONSE_INVALID')
      const delta = choice.delta
      if (delta.tool_calls?.length || delta.function_call) fail('TOOLS_UNSUPPORTED')
      if (delta.content !== undefined && delta.content !== null && typeof delta.content !== 'string') fail('RESPONSE_INVALID')
      if (delta.reasoning_content !== undefined && typeof delta.reasoning_content !== 'string') fail('RESPONSE_INVALID')
      if (finish && (delta.content || delta.reasoning_content)) fail('EVENT_ORDER')
      if (delta.reasoning_content) yield { type: 'reasoning', payload: { text: delta.reasoning_content, index: 0 } }
      if (delta.content) yield { type: 'text', payload: { text: delta.content, index: 0 } }
      if (choice.finish_reason != null) {
        if (finish) fail('DUPLICATE_FINISH')
        if (!['stop', 'length', 'content_filter'].includes(choice.finish_reason)) fail('FINISH_REASON_UNSUPPORTED')
        finish = choice.finish_reason
      }
    }
  }
  checkAbort(signal)
  if (!finish) fail('STREAM_TRUNCATED')
  yield { type: 'finish', reason: finish }
}
