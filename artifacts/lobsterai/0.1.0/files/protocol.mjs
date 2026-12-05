import { ID, VERSION, clone, fail, validId, positive, quantity, accountKey, validateRequest, textMessages, snapshot, windowOf, streamEvents } from './runtime.mjs'
export { ID, VERSION }
export const ORIGIN = 'https://lobsterai-server.youdao.com', CHAT_PATH = '/api/proxy/v1/chat/completions'
const evidence = { version: '0.4.0', source: 'Static review of magpie-lobsterai-auth@0.4.0; live catalog and entitlement NOT_RUN', verifiedAt: null, evidenceRef: 'source.json' }
const seeds = [
  ['deepseek-flash', 'DeepSeek-V4.1-Flash'], ['deepseek-v4-pro', 'DeepSeek-V4-Pro'], ['qwen4-max', 'Qwen4-Max'],
  ['qwen3.8-max', 'Qwen3.8-Max'], ['qwen3.8-flash', 'Qwen3.8-Flash'], ['glm-5.3-flashx', 'GLM-5.3-FlashX'],
  ['glm-5.3-flash', 'GLM-5.3-Flash'], ['glm-5.3', 'GLM-5.3'], ['kimi-k3.1-pro', 'Kimi-K3.1-Pro'],
  ['kimi-k3.1-pro-highspeed', 'Kimi-K3.1-Pro-Highspeed'], ['kimi-k2.8-preview', 'Kimi-K2.8-Preview'],
  ['MiniMax-M3.1-Flash', 'MiniMax-M3.1-Flash'], ['MiniMax-M3', 'MiniMax-M3'], ['doubao-seed-2-1-pro-260915', 'Doubao-Seed-2.1-Pro'],
  ['qwen3.8-omni-flash', 'Qwen3.8-Omni-Flash'], ['deepseek-v4-flash-vision-exp', 'DeepSeek-V4-Flash-Vision-Exp'],
  ['deepseek-v4-flash', 'DeepSeek-V4-Flash'], ['qwen3.7-max', 'Qwen3.7-Max'], ['qwen3.7-plus', 'Qwen3.7-Plus'], ['kimi-k3', 'Kimi-K3'], ['glm-5.2', 'GLM-5.2'],
]
function model(id, name, contextWindow = null, maxOutput = null, source = evidence) {
  return { id: `${ID}/${id}`, upstreamId: id, providerId: ID, name, wire: 'openai-chat', operationKinds: ['chat'], contextWindow, maxOutput, tools: false, inputModalities: ['text'], outputModalities: ['text'], source: clone(source) }
}
export const models = seeds.map(([id, name]) => model(id, name))
export const descriptor = {
  id: ID, name: 'LobsterAI (Youdao)', operationKinds: ['chat'], models: clone(models), evidence: clone(evidence), requiredCapabilities: [],
  authMethods: [
    { id: 'browser', label: 'LobsterAI browser login', kind: 'browser', resumable: false, inputSchema: { type: 'object', properties: {}, additionalProperties: false } },
    { id: 'token', label: 'Paste personal LobsterAI tokens', kind: 'manual', resumable: false, inputSchema: { type: 'object', properties: { accessToken: { type: 'string', format: 'password', minLength: 1 }, refreshToken: { type: 'string', format: 'password' } }, required: ['accessToken'], additionalProperties: false } },
  ],
  extensions: { realUpstream: 'NOT_RUN', productionRegistration: 'NOT_RUN', catalog: 'authenticated /api/models/available; OpenAI-compatible nonvirtual entries only', usage: 'quota plus profile-summary campaign balances', supportedSubset: 'personal accounts, text chat; no identity rewriting, automatic daily check-in, multimodal or client tools' },
}
export function dataOf(payload) {
  if (payload?.code === 40100 || payload?.code === 40101) fail('AUTH_REJECTED')
  if (payload?.code !== undefined && payload.code !== 0) fail('UPSTREAM_FAILED')
  return payload?.data
}
export function modelsFromPayload(payload, accountRef, at = null) {
  accountKey(accountRef)
  const data = dataOf(payload)
  if (!Array.isArray(data)) fail('CATALOG_INVALID')
  const rows = new Map()
  for (const raw of data) {
    const id = raw?.modelId ?? raw?.id
    if (raw?.accessible === false || ['yd-fast', 'yd-ultra'].includes(id) || raw.apiFormat && raw.apiFormat !== 'openai') continue
    if (!validId(id)) fail('CATALOG_INVALID')
    const options = Array.isArray(raw.contextWindowOptions) ? raw.contextWindowOptions.filter(value => positive(value)) : []
    const contextWindow = options.length ? Math.max(...options) : positive(raw.contextWindow)
    const descriptor = model(id, typeof raw.modelName === 'string' ? raw.modelName : id, contextWindow, positive(raw.maxTokens), { ...evidence, source: ORIGIN + '/api/models/available', verifiedAt: at })
    descriptor.accountRef = clone(accountRef)
    if (raw.thinkingConfig?.options?.length) descriptor.extensions = { thinkingConfig: clone(raw.thinkingConfig), requestCapabilities: Array.isArray(raw.requestCapabilities) ? clone(raw.requestCapabilities) : null }
    rows.set(id, descriptor)
  }
  return [...rows.values()]
}
export function prepareRequest(request, context = {}) {
  const credentialRef = validateRequest(request, context, ['messages', 'model', 'stream', 'max_tokens', 'max_completion_tokens', 'reasoning_effort', 'temperature', 'top_p', 'n', 'presence_penalty', 'frequency_penalty'], ['chat'])
  const id = typeof request.modelId === 'string' ? request.modelId.replace(/^lobsterai\//, '') : ''
  const roster = context.catalogModels ?? models
  const selected = roster.find(row => row.upstreamId === id)
  if (!selected) fail('MODEL_UNSUPPORTED')
  if (request.input.model && request.input.model !== id && request.input.model !== request.modelId) fail('MODEL_MISMATCH')
  if (request.protocol && !['chat', 'openai-chat'].includes(request.protocol)) fail('PROTOCOL_MISMATCH')
  const body = { ...clone(request.input), messages: textMessages(request.input.messages), model: id, stream: true }
  for (const key of ['temperature', 'top_p', 'presence_penalty', 'frequency_penalty']) if (body[key] !== undefined && typeof body[key] !== 'number') fail('INPUT_INVALID')
  if (body.top_p !== undefined && (body.top_p < 0 || body.top_p > 1) || body.temperature !== undefined && (body.temperature < 0 || body.temperature > 2)) fail('INPUT_INVALID')
  if (body.max_completion_tokens !== undefined && body.max_tokens === undefined) body.max_tokens = body.max_completion_tokens
  delete body.max_completion_tokens
  if (id.toLowerCase().replace(/[^a-z0-9]/g, '') === 'kimik3') {
    for (const key of ['temperature', 'top_p', 'n', 'presence_penalty', 'frequency_penalty']) delete body[key]
    body.reasoning_effort = 'max'
  } else {
    const priorThinking = /^(?:deepseek-|glm-)/.test(id)
    const config = selected.extensions?.thinkingConfig
    if (config || priorThinking) {
      let level = body.reasoning_effort ?? config?.defaultLevel ?? (id.startsWith('glm-') ? 'max' : 'high')
      if (config) {
        const options = config.options ?? []
        level = options.find(row => row.level === level || row.openclawLevel === level)?.level
        if (!level) fail('THINKING_LEVEL_UNSUPPORTED')
      } else { if (level === 'xhigh') level = 'max'; if (['none', 'off'].includes(level)) level = 'off'; if (!['off', 'high', 'max'].includes(level)) fail('THINKING_LEVEL_UNSUPPORTED') }
      if (selected.extensions?.requestCapabilities && !selected.extensions.requestCapabilities.includes('thinking-level-control-v1')) fail('THINKING_LEVEL_UNSUPPORTED')
      body.lobsterai_options = { version: 1, thinking: { level } }; delete body.reasoning_effort
    } else if (body.reasoning_effort !== undefined) fail('THINKING_LEVEL_UNSUPPORTED')
  }
  return { requestId: request.requestId, transport: 'sse', url: ORIGIN + CHAT_PATH, method: 'POST', body, responseProtocol: 'openai-chat', credentialRef }
}
function timestamp(value) {
  if (typeof value !== 'string' || !value.trim()) return null
  const time = Date.parse(/(?:Z|[+-]\d{2}:?\d{2})$/.test(value) ? value : value + '+08:00')
  return Number.isFinite(time) && time >= 0 ? time : null
}
export function usageFromPayload(payload, accountRef, at = null, profile) {
  const data = dataOf(payload) ?? {}, campaign = profile ? dataOf(profile) ?? {} : {}, windows = []
  for (const [id, total, consumed] of [['team', 'limit', 'used'], ['free', 'freeCreditsTotal', 'freeCreditsUsed'], ['monthly', 'monthlyCreditsLimit', 'monthlyCreditsUsed'], ['daily', 'dailyCreditsLimit', 'dailyCreditsUsed'], ['credits', 'creditsLimit', 'creditsUsed']]) {
    const limit = quantity(data[total]), used = quantity(data[consumed])
    if (limit === null && used === null) continue
    windows.push(windowOf(id, 'credits', used, limit, used === null || limit === null ? null : Math.max(0, limit - used), timestamp(data.periodEndExclusive ?? data.periodEnd ?? data.nextResetAt ?? data.resetAt)))
  }
  const items = []
  for (const [index, item] of (Array.isArray(campaign.creditItems) ? campaign.creditItems : []).entries()) {
    const balance = quantity(item?.creditsRemaining)
    if (balance !== null) items.push(windowOf('campaign-' + index, 'credits', null, null, balance, timestamp(item.expiresAt)))
  }
  const selected = items.length ? items : windows, balance = quantity(campaign.totalCreditsRemaining) ?? quantity(data.creditsRemaining)
  if (balance !== null) selected.push(windowOf('balance', 'credits', null, null, balance))
  return snapshot(accountRef, selected, at, typeof data.planName === 'string' ? data.planName : typeof data.plan === 'string' ? data.plan : null)
}
export const responseEvents = (source, options) => streamEvents(source, { ...options, format: 'chat' })
