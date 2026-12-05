import { SITES, BOOTSTRAP, parseRemoteConfig, usageFromWallet, usageFromBalance, isAllowedPlatformUrl } from './source-core.mjs'
import { bootstrapMediaSpecs, parseModelsConfig } from './media.mjs'
import { anthropicInput, responsesInput } from './wire-input.mjs'
export { SITES, BOOTSTRAP, parseRemoteConfig, bootstrapMediaSpecs, parseModelsConfig }
export const ID = 'minimax-design', VERSION = '0.1.0', SOURCE_VERSION = '0.2.0'
export const record = value => !!value && typeof value === 'object' && !Array.isArray(value)
export const clone = value => JSON.parse(JSON.stringify(value))
export const fail = (code, status) => { throw Object.assign(new Error(code), { code, ...(status ? { status } : {}) }) }
export const secret = (value, optional = false) => { if (optional && (value === undefined || value === null || value === '')) return ''; if (typeof value !== 'string' || !value || value.length > 64000 || /[\s\u0000-\u001f\u007f]/.test(value)) fail('MINIMAX_DESIGN_AUTH_INVALID'); return value }
export function siteOf(id) { const site = SITES[id]; if (!site) fail('MINIMAX_DESIGN_SITE_INVALID'); return site }
export function scope(ref) { if (ref?.packageId !== ID || !SITES[ref.providerId] || typeof ref.accountId !== 'string' || !ref.accountId) fail('MINIMAX_DESIGN_ACCOUNT_SCOPE'); return JSON.stringify([ref.packageId, ref.providerId, ref.accountId]) }
export const wireOf = spec => spec.npm === '@ai-sdk/openai' ? 'openai-responses' : spec.npm === '@ai-sdk/openai-compatible' ? 'openai-chat' : 'anthropic-messages'
export function baseOf(site, spec) {
  const value = spec.url ?? site.defaultLlmBase
  if (!isAllowedPlatformUrl(value, site)) fail('MINIMAX_DESIGN_GATEWAY_DENIED')
  const url = new URL(value)
  if (url.pathname.length > 240 || /%2f|%5c/i.test(url.pathname)) fail('MINIMAX_DESIGN_GATEWAY_DENIED')
  return url.href.replace(/\/+$/, '')
}
export function chatModels(specs, accountRef, at, basis = 'live') {
  scope(accountRef); const site = siteOf(accountRef.providerId)
  return specs.filter(spec => typeof spec.id === 'string' && spec.id.length <= 220 && !/[\u0000-\u001f\u007f]/.test(spec.id)).map(spec => {
    const wire = wireOf(spec), context = Number(spec.limit?.context), output = Number(spec.limit?.output)
    return { id: site.id + '/' + spec.id, upstreamId: spec.apiId ?? spec.id, name: String(spec.name ?? spec.id).slice(0, 200), providerId: site.id, accountRef: clone(accountRef), wire, operationKinds: ['chat', ...(wire === 'anthropic-messages' ? ['messages'] : wire === 'openai-responses' ? ['responses'] : [])], contextWindow: Number.isSafeInteger(context) && context > 0 ? context : null, maxOutput: Number.isSafeInteger(output) && output > 0 ? output : null, inputModalities: clone(spec.inputs ?? ['text']), outputModalities: ['text'], tools: spec.tool_call !== false, pricing: null, source: { version: SOURCE_VERSION, source: site.cloud + '/api/v1/config', verifiedAt: basis === 'live' ? at : null }, extensions: { designSpec: { ...clone(spec), url: baseOf(site, spec) }, catalogBasis: basis, reasoning: spec.reasoning === true, reasoningLevels: Object.keys(spec.variants ?? {}) } }
  })
}
export function mediaModels(specs, accountRef, at, basis = 'live') {
  scope(accountRef); const site = siteOf(accountRef.providerId)
  return specs.filter(spec => typeof spec.id === 'string' && spec.id.length <= 220).map(spec => ({ id: site.id + '/' + spec.id, upstreamId: spec.id, name: String(spec.name ?? spec.id).slice(0, 200), providerId: site.id, accountRef: clone(accountRef), wire: 'minimax-design-media/1', operationKinds: [spec.kind], contextWindow: null, maxOutput: null, inputModalities: spec.backend === 'kling_avatar' ? ['text', 'image', 'audio'] : ['text', 'image'], outputModalities: [spec.kind], tools: false, pricing: null, source: { version: SOURCE_VERSION, source: site.cloud + '/api/v1/models/config', verifiedAt: basis === 'live' ? at : null }, extensions: { designMediaSpec: clone(spec), catalogBasis: basis } }))
}
export function usageOf(site, wallet, balance, accountRef, at, hasGroupId) {
  scope(accountRef)
  const value = wallet ? usageFromWallet(site, wallet, at) : balance ? usageFromBalance(site, balance, { hasGroupId }) : null
  if (!value) return { accountRef: clone(accountRef), fetchedAt: at, state: 'unknown', windows: [], plan: null, credits: null, calls: null }
  const windowApplicability = {}, windows = value.windows.map((row, index) => {
    const number = typeof row.balance === 'number' ? row.balance : parseFloat(row.display), known = Number.isFinite(number), id = index ? 'credit-detail-' + index : 'credits', expiry = Date.parse(row.runsOutAt)
    windowApplicability[id] = { aside: row.aside === true, label: row.name, ...(row.runsOut !== undefined ? { expiringAmount: row.runsOut } : {}) }
    return { id, state: known ? 'known' : 'unknown', unit: 'credits', used: null, limit: null, remaining: known ? Math.max(0, number) : null, resetsAt: null, ...(Number.isFinite(expiry) ? { endsAt: expiry } : {}) }
  })
  return { accountRef: clone(accountRef), fetchedAt: at, state: windows[0]?.state ?? 'unknown', windows, plan: value.plan ?? null, credits: windows[0]?.remaining ?? null, calls: null, extensions: { windowApplicability, ...(value.until ? { planExpiresAt: Date.parse(value.until) } : {}) } }
}
export function prepareRequest(request, context = {}) {
  if (scope(request?.accountRef) !== scope(context.accountRef)) fail('MINIMAX_DESIGN_ACCOUNT_SCOPE_MISMATCH')
  if (context.signal?.aborted) fail('CANCELLED')
  const site = siteOf(request.accountRef.providerId), spec = request.extensions?.ofmModelMetadata?.designSpec
  if (!record(spec) || !record(request.input) || !request.extensions?.ofmCredentialRef || !['chat', 'messages', 'responses'].includes(request.kind)) fail('MINIMAX_DESIGN_REQUEST_INVALID')
  for (const key of ['url', 'baseURL', 'baseUrl', 'headers', 'authorization', 'token', 'accessToken', 'groupId', 'deviceId', 'ofmGroupId']) if (key in request.input) fail('MINIMAX_DESIGN_PARAMETER_DENIED')
  const wire = wireOf(spec)
  if (request.kind === 'messages' && wire !== 'anthropic-messages' || request.kind === 'responses' && wire !== 'openai-responses') fail('MINIMAX_DESIGN_PROTOCOL_MISMATCH')
  let input = clone(request.input)
  if (request.kind === 'chat') { if (!Array.isArray(input.messages) || !input.messages.length) fail('MINIMAX_DESIGN_MESSAGES_REQUIRED'); if (wire === 'anthropic-messages') input = anthropicInput(input); else if (wire === 'openai-responses') input = responsesInput(input) }
  const sourceOptions = clone(spec.options ?? {}), effort = request.input.reasoning_effort ?? request.input.output_config?.effort ?? request.input.reasoning?.effort
  if (effort && record(spec.variants?.[effort])) Object.assign(sourceOptions, clone(spec.variants[effort]))
  const defaults = {}
  if (wire === 'anthropic-messages') { if (sourceOptions.thinking) defaults.thinking = sourceOptions.thinking; if (sourceOptions.effort) defaults.output_config = { effort: sourceOptions.effort } }
  if (wire === 'openai-responses') { defaults.store = false; defaults.reasoning = { ...(sourceOptions.reasoningEffort ? { effort: sourceOptions.reasoningEffort } : {}), ...(sourceOptions.reasoningSummary ? { summary: sourceOptions.reasoningSummary } : {}) }; if (sourceOptions.include) defaults.include = sourceOptions.include }
  input = { ...defaults, ...input, ...(defaults.output_config || input.output_config ? { output_config: { ...defaults.output_config, ...input.output_config } } : {}), ...(wire === 'openai-responses' ? { store: false, reasoning: { ...defaults.reasoning, ...input.reasoning } } : {}) }
  input.model = String(spec.apiId ?? spec.id); input.stream = true
  if (!input.model || input.model.length > 256 || /[\u0000-\u001f\u007f]/.test(input.model) || new TextEncoder().encode(JSON.stringify(input)).byteLength > 4 * 1024 * 1024) fail('MINIMAX_DESIGN_BODY_INVALID')
  return { requestId: request.requestId, transport: 'sse', url: baseOf(site, spec) + ({ 'anthropic-messages': '/messages', 'openai-responses': '/responses', 'openai-chat': '/chat/completions' })[wire], method: 'POST', body: input, credentialRef: clone(request.extensions.ofmCredentialRef), responseProtocol: wire }
}
