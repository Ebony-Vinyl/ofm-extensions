import { MODELS, ANTHROPIC, RESPONSES, GEMINI, rateOf, groupedModels } from './catalog.mjs'
import { anthropicInput, responsesInput, geminiInput } from './wire-input.mjs'
export const ID = 'factory', VERSION = '0.1.0', CLIENT_VERSION = '0.242.0', CLIENT_ID = 'client_01HNM792M5G5G1A2THWPXKFMXB'
export const API = 'https://api.factory.ai', EU = 'https://api.eu.factory.ai', WORKOS = 'https://api.workos.com'
export const clone = value => value === undefined ? undefined : JSON.parse(JSON.stringify(value))
export const record = value => !!value && typeof value === 'object' && !Array.isArray(value)
export const fail = (code, status) => { throw Object.assign(new Error(code), { code, ...(status ? { status } : {}) }) }
export function scope(ref) { if (ref?.packageId !== ID || ref.providerId !== ID || typeof ref.accountId !== 'string' || !ref.accountId) fail('FACTORY_ACCOUNT_SCOPE'); return JSON.stringify([ref.packageId, ref.providerId, ref.accountId]) }
export function httpsOrigin(value) { let url; try { url = new URL(value.includes('://') ? value : 'https://' + value) } catch { fail('FACTORY_ORIGIN_INVALID') }; if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash || url.pathname !== '/') fail('FACTORY_ORIGIN_INVALID'); return url.origin }
export const specOf = id => MODELS.find(model => model.id === String(id ?? '').replace(/^factory\//, ''))
export const wireOf = model => model.wire === ANTHROPIC ? 'anthropic-messages' : model.wire === RESPONSES ? 'openai-responses' : model.wire === GEMINI ? 'gemini' : 'openai-chat'
export const pathOf = model => ({ 'anthropic-messages': '/api/llm/a/v1/messages', 'openai-responses': '/api/llm/o/v1/responses', 'openai-chat': '/api/llm/o/v1/chat/completions', gemini: '/api/llm/g/v1/generate' })[wireOf(model)]
export function modelsOf(accountRef, origin, now, grouped = false) {
  scope(accountRef)
  const rows = grouped ? Object.values(groupedModels(Object.fromEntries(MODELS.map(model => [model.id, model])))) : MODELS
  return rows.map(model => ({ id: `${ID}/${model.id}`, upstreamId: model.id, name: model.name, providerId: ID, accountRef: clone(accountRef), wire: wireOf(model), operationKinds: ['chat', ...(model.wire === ANTHROPIC ? ['messages'] : model.wire === RESPONSES ? ['responses'] : [])], contextWindow: model.context > 0 ? model.context : null, maxOutput: model.output > 0 ? model.output : null, inputModalities: model.images ? ['text', 'image'] : ['text'], outputModalities: ['text'], tools: true, pricing: null, source: { version: '0.1.60', source: 'frozen Droid registry in pinned Factory source', verifiedAt: null }, extensions: { factoryOrigin: origin, catalogSource: 'compiled-registry; not live entitlement', availability: 'requires upstream plan/feature flags; not probed', factoryProvider: model.upstream, reasoning: model.efforts.length > 0, reasoningLevels: clone(model.efforts), ...rateOf(model, now), rateUnit: 'token-multiplier' } }))
}
export function prepareRequest(request, context = {}) {
  if (scope(request?.accountRef) !== scope(context.accountRef)) fail('FACTORY_ACCOUNT_SCOPE_MISMATCH')
  if (context.signal?.aborted) fail('CANCELLED')
  const model = specOf(request.modelId)
  if (!model || !['chat', 'messages', 'responses'].includes(request.kind) || !record(request.input) || !request.extensions?.ofmCredentialRef) fail('FACTORY_REQUEST_INVALID')
  for (const key of ['url', 'baseURL', 'baseUrl', 'headers', 'authorization', 'accessToken', 'refreshToken', 'apiKey', 'x-api-provider', 'ofmRequestId', 'ofmSessionId']) if (key in request.input) fail('FACTORY_PARAMETER_DENIED')
  const wire = wireOf(model)
  if (request.kind === 'messages' && wire !== 'anthropic-messages' || request.kind === 'responses' && wire !== 'openai-responses') fail('FACTORY_NATIVE_PROTOCOL_MISMATCH')
  let input = clone(request.input)
  if (request.kind === 'chat') {
    if (!Array.isArray(input.messages) || !input.messages.length) fail('FACTORY_MESSAGES_REQUIRED')
    if (wire === 'anthropic-messages') input = anthropicInput(input)
    else if (wire === 'openai-responses') input = responsesInput(input)
    else if (wire === 'gemini') input = geminiInput(input)
  }
  input.model = model.id; input.stream = true
  const origin = httpsOrigin(request.extensions?.ofmModelMetadata?.factoryOrigin ?? API)
  return { requestId: request.requestId, transport: 'sse', url: origin + pathOf(model), method: 'POST', body: { ofmRequestId: request.requestId, ofmSessionId: request.sessionId ?? '', ofmSubagentId: request.extensions?.subagentId ?? '', request: input }, credentialRef: clone(request.extensions.ofmCredentialRef), responseProtocol: wire }
}
export function usageOf(value, accountRef, now, standardOnly = false) {
  scope(accountRef); if (!record(value?.limits?.standard)) fail('FACTORY_USAGE_INVALID')
  const windows = [], windowApplicability = {}, core = MODELS.filter(model => !['anthropic', 'openai', 'xai', 'google'].includes(model.upstream) && !model.id.startsWith('muse-')).map(model => model.id), extra = value.extraUsageAllowed === true && typeof value.extraUsageBalanceCents === 'number' && value.extraUsageBalanceCents > 0
  for (const [pool, limits] of [['standard', value.limits.standard], ['core', value.limits.core]]) for (const name of ['fiveHour', 'weekly', 'monthly']) {
    const row = limits?.[name]; if (!record(row)) continue
    const known = typeof row.usedPercent === 'number' && Number.isFinite(row.usedPercent), used = known ? Math.max(0, Math.min(100, row.usedPercent)) : null, reset = typeof row.windowEnd === 'number' || typeof row.windowEnd === 'string' ? new Date(typeof row.windowEnd === 'string' && /^\d+$/.test(row.windowEnd) ? +row.windowEnd : row.windowEnd).getTime() : NaN
    windows.push({ id: `${pool}-${name}`, state: known ? 'known' : 'unknown', unit: 'percent', used, limit: known ? 100 : null, remaining: known ? 100 - used : null, resetsAt: Number.isFinite(reset) ? reset : null })
    windowApplicability[`${pool}-${name}`] = { pool, ...(pool === 'core' ? { models: core } : standardOnly ? {} : { notModels: core }), aside: standardOnly ? pool === 'core' : extra, appliesToAllModels: standardOnly && pool === 'standard' }
  }
  if (typeof value.extraUsageBalanceCents === 'number' && value.extraUsageBalanceCents > 0) { windows.push({ id: 'extra-usage', state: 'known', unit: 'currency', currency: 'USD', used: null, limit: null, remaining: value.extraUsageBalanceCents / 100, resetsAt: null }); windowApplicability['extra-usage'] = { aside: true, enabled: value.extraUsageAllowed === true } }
  return { accountRef: clone(accountRef), fetchedAt: now, state: windows.some(row => row.state === 'known') ? 'known' : 'unknown', windows, plan: null, credits: null, calls: null, extensions: { standardOnly, windowApplicability, routingApplicability: 'per-window model pools; extra allowance does not imply unlimited use' } }
}
