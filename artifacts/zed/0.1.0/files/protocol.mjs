import { providerRequest } from './normalize.mjs'
import { anthropicInput, responsesInput, geminiInput } from './wire-input.mjs'
export const ID = 'zed', VERSION = '0.1.0', CLIENT_VERSION = '1.23.0', CLOUD = 'https://cloud.zed.dev', SITE = 'https://zed.dev'
export const clone = value => value === undefined ? undefined : JSON.parse(JSON.stringify(value))
export const record = value => !!value && typeof value === 'object' && !Array.isArray(value)
export const fail = (code, status) => { throw Object.assign(new Error(code), { code, ...(status ? { status } : {}) }) }
export function scope(ref) { if (ref?.packageId !== ID || ref.providerId !== ID || typeof ref.accountId !== 'string' || !ref.accountId) fail('ZED_ACCOUNT_SCOPE'); return JSON.stringify([ref.packageId, ref.providerId, ref.accountId]) }
export const planName = plan => ({ zed_pro: 'Pro', zed_pro_trial: 'Pro Trial', zed_business: 'Business', zed_student: 'Student', zed_vip: 'VIP', zed_free: 'Free', '': 'Free' })[plan ?? ''] ?? String(plan).replace(/^zed_/, '')
export function organizationOf(me, saved = '') {
  const orgs = (me.organizations ?? []).filter(row => typeof row?.id === 'string' && row.id), enabled = row => row && typeof me.plans_by_organization?.[row.id] === 'string' && !['', 'zed_free'].includes(me.plans_by_organization[row.id]) && me.configuration_by_organization?.[row.id]?.is_zed_model_provider_enabled !== false
  const previous = orgs.find(row => row.id === saved), standard = orgs.find(row => row.id === me.default_organization_id)
  return ([previous, standard].find(enabled) ?? orgs.find(row => row.is_personal && enabled(row)) ?? orgs.find(enabled) ?? previous ?? standard ?? orgs[0])?.id ?? saved ?? ''
}
export function planOf(me, org) { return org && (me.organizations ?? []).some(row => row.id === org) && record(me.plans_by_organization) ? me.plans_by_organization[org] ?? '' : me.plan?.plan_v3 ?? '' }
export const VENDORS = { anthropic: 'anthropic-messages', open_ai: 'openai-responses', x_ai: 'openai-chat', google: 'gemini' }
export function modelsOf(answer, accountRef, at) {
  scope(accountRef)
  if (!Array.isArray(answer?.models)) fail('ZED_MODELS_INVALID')
  const seen = new Set(), result = []
  for (const row of answer.models) {
    if (typeof row?.id !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._:/+-]{0,255}$/.test(row.id) || !VENDORS[row.provider] || row.is_disabled || seen.has(row.id)) continue
    seen.add(row.id); const efforts = [...new Set((row.supported_effort_levels ?? []).map(item => item?.value).filter(value => typeof value === 'string').map(value => value.toLowerCase()))]
    result.push({ id: `${ID}/${row.id}`, upstreamId: row.id, name: row.display_name || row.id, providerId: ID, accountRef: clone(accountRef), wire: VENDORS[row.provider], operationKinds: ['chat', ...(row.provider === 'anthropic' ? ['messages'] : row.provider === 'open_ai' ? ['responses'] : [])], contextWindow: Number.isSafeInteger(row.max_token_count) && row.max_token_count > 0 ? row.max_token_count : null, maxOutput: Number.isSafeInteger(row.max_output_tokens) && row.max_output_tokens > 0 ? row.max_output_tokens : null, inputModalities: row.supports_images ? ['text', 'image'] : ['text'], outputModalities: ['text'], tools: true, pricing: null, source: { version: '0.1.19', source: CLOUD + '/models', verifiedAt: at }, extensions: { zedProvider: row.provider, reasoning: row.supports_thinking === true || efforts.length > 0, reasoningLevels: efforts } })
  }
  if (!result.length) fail('ZED_NO_CALLABLE_MODELS', 402)
  return result
}
export function usageOf(me, secrets, accountRef, at) {
  scope(accountRef); const organizationId = organizationOf(me, secrets.organizationId), plan = planOf(me, organizationId), end = me.plan?.subscription_period?.ended_at, until = typeof end === 'string' && Number.isFinite(Date.parse(end)) ? Date.parse(end) : null
  return { accountRef: clone(accountRef), fetchedAt: at, state: 'unknown', windows: [], plan: ['', 'zed_free'].includes(plan) ? 'No plan' : planName(plan), credits: null, calls: null, extensions: { organizationId, billingPeriodEndsAt: until, overdueInvoices: me.plan?.has_overdue_invoices === true, quota: 'not-reported' } }
}
export function prepareRequest(request, context = {}) {
  if (scope(request?.accountRef) !== scope(context.accountRef)) fail('ZED_ACCOUNT_SCOPE_MISMATCH')
  if (context.signal?.aborted) fail('CANCELLED')
  if (!['chat', 'messages', 'responses'].includes(request.kind) || !record(request.input) || !request.extensions?.ofmCredentialRef) fail('ZED_REQUEST_INVALID')
  for (const key of ['url', 'baseURL', 'baseUrl', 'headers', 'authorization', 'accessToken', 'modelToken', 'provider', 'provider_request', 'thread_id', 'prompt_id']) if (key in request.input) fail('ZED_PARAMETER_DENIED')
  const model = String(request.modelId ?? '').replace(/^zed\//, '')
  if (!/^[A-Za-z0-9][A-Za-z0-9._:/+-]{0,255}$/.test(model)) fail('ZED_MODEL_INVALID')
  const provider = request.extensions?.ofmModelMetadata?.zedProvider ?? (model.startsWith('claude') ? 'anthropic' : model.startsWith('gemini') ? 'google' : model.startsWith('grok') ? 'x_ai' : 'open_ai'), wire = VENDORS[provider]
  if (!wire || request.kind === 'messages' && provider !== 'anthropic' || request.kind === 'responses' && provider !== 'open_ai') fail('ZED_MODEL_PROTOCOL_UNSUPPORTED')
  let input = clone(request.input)
  if (request.kind === 'chat') {
    if (!Array.isArray(input.messages) || !input.messages.length) fail('ZED_MESSAGES_REQUIRED')
    if (provider === 'anthropic') input = anthropicInput(input)
    else if (provider === 'open_ai') input = responsesInput(input)
    else if (provider === 'google') input = geminiInput(input)
  }
  input.model = model; input.stream = true
  const native = { anthropic: 'anthropic', open_ai: 'responses', x_ai: 'chat', google: 'gemini' }[provider]
  input = providerRequest(native, input, model).req
  return { requestId: request.requestId, transport: 'sse', url: CLOUD + '/completions', method: 'POST', body: { provider, model, provider_request: input, ofmSessionId: request.sessionId ?? '' }, credentialRef: clone(request.extensions.ofmCredentialRef), responseProtocol: wire }
}
