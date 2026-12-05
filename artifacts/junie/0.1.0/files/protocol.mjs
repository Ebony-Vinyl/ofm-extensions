import { ID, VERSION, clone, fail, quantity, validateRequest, responsesFromChat, nativeResponses, snapshot, windowOf, streamEvents } from './runtime.mjs'
export { ID, VERSION }
export const ORIGIN = 'https://ingrazzio-cloud-prod.labs.jb.gg', CHAT_PATH = '/v1/responses'
const evidence = { version: '0.3.0', source: 'Static review of magpie-junie-auth@0.3.0 index.mjs and lib/direct.mjs; live entitlement NOT_RUN', verifiedAt: null, evidenceRef: 'source.json' }
export const models = [{ id: 'junie/junie-lite', upstreamId: 'gpt-6-luna', providerId: ID, name: 'Junie Lite (GPT-6 Luna)', wire: 'openai-responses', operationKinds: ['chat', 'responses'], contextWindow: null, maxOutput: null, tools: false, inputModalities: ['text'], outputModalities: ['text'], source: clone(evidence) }]
export const descriptor = {
  id: ID, name: 'JetBrains Junie', operationKinds: ['chat', 'responses'], models: clone(models), evidence: clone(evidence), requiredCapabilities: [],
  authMethods: [
    { id: 'browser', label: 'JetBrains browser PKCE (host entropy required)', kind: 'oauth-pkce', resumable: false, inputSchema: { type: 'object', properties: {}, additionalProperties: false } },
    { id: 'refresh-token', label: 'Paste JetBrains OAuth refresh token', kind: 'manual', resumable: false, inputSchema: { type: 'object', properties: { refreshToken: { type: 'string', format: 'password', minLength: 1 } }, required: ['refreshToken'], additionalProperties: false } },
    { id: 'token', label: 'Paste Junie ID token or perm-* key', kind: 'api-key', resumable: false, inputSchema: { type: 'object', properties: { accessToken: { type: 'string', format: 'password', minLength: 1 } }, required: ['accessToken'], additionalProperties: false } },
  ],
  extensions: { realUpstream: 'NOT_RUN', productionRegistration: 'NOT_RUN', freeLicense: 'X-Forced-License-Free: 2', upstreamModel: 'gpt-6-luna', usage: 'auth/test balance only; no used percentage', pkce: 'requires injected cryptographic randomBytes plus host loopback ports; never reads CLI/DPAPI/Keychain', supportedSubset: 'text only; no client tools or CLI bridge' },
}
export function prepareRequest(request, context = {}) {
  const chat = request?.kind === 'chat'
  const fields = chat ? ['messages', 'model', 'stream', 'max_tokens', 'max_completion_tokens', 'reasoning_effort', 'parallel_tool_calls', 'n'] : ['input', 'model', 'instructions', 'stream', 'max_output_tokens', 'reasoning', 'text', 'store', 'parallel_tool_calls']
  const credentialRef = validateRequest(request, context, fields, ['chat', 'responses'])
  if (!['junie-lite', 'junie/junie-lite', 'gpt-6-luna', 'junie/gpt-6-luna'].includes(request.modelId)) fail('MODEL_UNSUPPORTED')
  if (request.input.model && !['junie-lite', 'junie/junie-lite', 'gpt-6-luna'].includes(request.input.model)) fail('MODEL_MISMATCH')
  if (request.protocol && ![request.kind, chat ? 'openai-chat' : 'openai-responses'].includes(request.protocol)) fail('PROTOCOL_MISMATCH')
  const input = request.input
  const body = chat ? responsesFromChat(input.messages) : nativeResponses(input)
  if (chat && (input.max_tokens || input.max_completion_tokens)) body.max_output_tokens = input.max_tokens ?? input.max_completion_tokens
  const effort = chat ? input.reasoning_effort ?? 'low' : body.reasoning?.effort ?? 'low'
  if (!['none', 'minimal', 'low', 'medium', 'high', 'xhigh'].includes(effort)) fail('INPUT_INVALID')
  if (body.reasoning && Object.keys(body.reasoning).some(key => key !== 'effort')) fail('INPUT_INVALID')
  if (input.parallel_tool_calls !== undefined && typeof input.parallel_tool_calls !== 'boolean') fail('INPUT_INVALID')
  if (input.parallel_tool_calls !== undefined) body.parallel_tool_calls = input.parallel_tool_calls
  if (effort === 'none') delete body.reasoning
  else body.reasoning = { effort }
  return { requestId: request.requestId, transport: 'sse', url: ORIGIN + CHAT_PATH, method: 'POST', body: { ...body, model: 'gpt-6-luna', stream: true, store: false, prompt_cache_retention: '24h', text: input.text ?? { format: { type: 'text' } } }, responseProtocol: 'openai-responses', credentialRef }
}
export function usageFromPayload(payload, accountRef, at = null) {
  const remaining = quantity(payload?.balanceLeft)
  const windows = remaining === null ? [] : [windowOf('balance', typeof payload.balanceUnit === 'string' ? payload.balanceUnit : 'credits', null, null, remaining)]
  const result = snapshot(accountRef, windows, at, typeof payload?.licenseType === 'string' ? payload.licenseType : null)
  result.extensions = { active: typeof payload?.active === 'boolean' ? payload.active : null, allowanceUsed: null }
  return result
}
export const responseEvents = (source, options) => streamEvents(source, { ...options, format: 'responses' })
