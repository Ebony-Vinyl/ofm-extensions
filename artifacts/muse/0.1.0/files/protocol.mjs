import { ID, VERSION, clone, fail, positive, quantity, validateRequest, responsesFromChat, nativeResponses, snapshot, windowOf, streamEvents } from './runtime.mjs'
export { ID, VERSION }
export const ORIGIN = 'https://api.meta.ai', CHAT_PATH = '/v1/responses'
const evidence = { version: '0.1.14', source: 'Static review of magpie-muse-auth@0.1.14; live entitlement NOT_RUN', verifiedAt: null, evidenceRef: 'source.json' }
const seeds = [
  ['muse-wonder-1.0', 'Muse Wonder 1.0'], ['muse-wonder-full-1.0', 'Muse Wonder Full 1.0'],
  ['muse-spark-1.3', 'Muse Spark 1.3'], ['muse-spark-1.2', 'Muse Spark 1.2'], ['muse-spark-1.1', 'Muse Spark 1.1'],
]
export const models = seeds.flatMap(([id, name]) => (id === 'muse-spark-1.1' ? [[id, name]] : [[id, name], [id + '-contributor', name + ' (Contributor)']])).map(([id, name]) => ({
  id: `${ID}/${id}`, upstreamId: id, providerId: ID, name, wire: 'openai-responses', operationKinds: ['chat', 'responses'],
  contextWindow: null, maxOutput: null, tools: false, inputModalities: ['text'], outputModalities: ['text'], source: clone(evidence),
}))
export const descriptor = {
  id: ID, name: 'Muse (Meta)', operationKinds: ['chat', 'responses'], models: clone(models), requiredCapabilities: [], evidence: clone(evidence),
  authMethods: [
    { id: 'device', label: 'Meta Muse device-code OAuth', kind: 'device-code', resumable: true, expiresInMs: 900000, inputSchema: { type: 'object', properties: {}, additionalProperties: false } },
    { id: 'dca-token', label: 'Paste a Meta DCA token', kind: 'manual', resumable: false, inputSchema: { type: 'object', properties: { token: { type: 'string', format: 'password', minLength: 5 } }, required: ['token'], additionalProperties: false } },
  ],
  extensions: { realUpstream: 'NOT_RUN', productionRegistration: 'NOT_RUN', usage: 'subscription_usage events only; account/revision-scoped volatile cache', tools: 'not exposed; subscription namespace and attestation unverified', subscriptionTerms: 'Upstream warns this external-client path may be restricted by Meta subscription terms or client attestation.' },
}
export function prepareRequest(request, context = {}) {
  const fields = request?.kind === 'chat' ? ['messages', 'model', 'stream', 'max_tokens', 'max_completion_tokens', 'reasoning_effort', 'n'] : ['input', 'model', 'instructions', 'stream', 'store', 'max_output_tokens', 'reasoning', 'text', 'generate', 'prompt_cache_retention', 'safety_identifier', 'stream_options', 'client_metadata']
  const credentialRef = validateRequest(request, context, fields, ['chat', 'responses'])
  const id = typeof request.modelId === 'string' ? request.modelId.replace(/^muse\//, '') : ''
  if (!models.some(row => row.upstreamId === id)) fail('MODEL_UNSUPPORTED')
  if (request.input.model && request.input.model !== id && request.input.model !== request.modelId) fail('MODEL_MISMATCH')
  if (request.protocol && ![request.kind, request.kind === 'chat' ? 'openai-chat' : 'openai-responses'].includes(request.protocol)) fail('PROTOCOL_MISMATCH')
  const input = request.input
  let body
  if (request.kind === 'chat') {
    body = responsesFromChat(input.messages)
    const maximum = input.max_tokens ?? input.max_completion_tokens
    if (maximum) body.max_output_tokens = maximum
    if (input.reasoning_effort !== undefined) body.reasoning = { effort: input.reasoning_effort }
  } else body = nativeResponses(input)
  for (const key of ['generate', 'prompt_cache_retention', 'safety_identifier', 'stream_options', 'client_metadata']) delete body[key]
  body.instructions ??= ''
  if (Array.isArray(body.input) && body.store !== true) body.input = body.input.filter(row => row.type !== 'reasoning' || typeof row.encrypted_content === 'string' && row.encrypted_content.trim())
  if (!body.input.length) fail('INPUT_INVALID')
  if (body.reasoning !== undefined && (!['minimal', 'low', 'medium', 'high', 'xhigh', 'max'].includes(body.reasoning?.effort) || Object.keys(body.reasoning).some(key => !['effort', 'summary'].includes(key)))) fail('INPUT_INVALID')
  return { requestId: request.requestId, transport: 'sse', url: ORIGIN + CHAT_PATH, method: 'POST', body: { ...body, model: id, stream: true }, responseProtocol: 'openai-responses', credentialRef }
}
export function usageFromPayload(payload, accountRef, at = null) {
  const windows = []
  for (const id of ['weekly', 'window']) {
    const raw = payload?.[id], used = quantity(raw?.used_percent)
    if (used === null) continue
    const reset = positive(raw.resets_at), resetsAt = reset && reset < 8640000000000 ? reset * 1000 : null
    windows.push(windowOf(id, 'percent', used, 100, Math.max(0, 100 - used), resetsAt))
  }
  return snapshot(accountRef, windows, at, typeof payload?.tier === 'string' ? payload.tier : null)
}
export const responseEvents = (source, options) => streamEvents(source, { ...options, format: 'responses', allowance: usageFromPayload })
