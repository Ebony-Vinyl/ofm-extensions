export const ID = 'warp', VERSION = '0.1.0', SERVER = 'https://app.warp.dev', GOOGLE = 'https://securetoken.googleapis.com'
export const FIREBASE_KEY = 'AIzaSyBdy3O3S9hrdayLJxJ7mriBR4qgUaUygAs'
export const CLIENT_VERSION = 'v0.2026.09.02.08.27.stable_01'
export const record = value => !!value && typeof value === 'object' && !Array.isArray(value)
export const fail = (code, status) => { throw Object.assign(new Error(code), { code, ...(status ? { status } : {}) }) }
export const clone = value => structuredClone(value)
export const claims = value => { try { return JSON.parse(Buffer.from(value.split('.')[1], 'base64url').toString('utf8')) } catch { return {} } }
export const token = (value, optional = false) => { if (optional && (value === undefined || value === '')) return ''; if (typeof value !== 'string' || !value || value.length > 64000 || /[\s\u0000-\u001f\u007f]/.test(value)) fail('WARP_AUTH_INPUT_INVALID'); return value }
export function scope(ref) { if (ref?.packageId !== ID || ref.providerId !== ID || typeof ref.accountId !== 'string' || !ref.accountId) fail('WARP_ACCOUNT_SCOPE'); return JSON.stringify([ref.packageId, ref.providerId, ref.accountId]) }
export const MODELS_QUERY = `query GetWorkspacesMetadataForUser($requestContext: RequestContext!) { user(requestContext: $requestContext) { ... on UserOutput { user { workspaces { featureModelChoice { agentMode { defaultId choices { displayName id reasoningLevel visionSupported usageMetadata { requestMultiplier } contextWindow { default max } } } } } } } } }`
export const LIMIT_QUERY = `query GetRequestLimitInfo($requestContext: RequestContext!) { user(requestContext: $requestContext) { ... on UserOutput { user { requestLimitInfo { isUnlimited requestsUsedSinceLastRefresh requestLimit nextRefreshTime requestLimitRefreshDuration } bonusGrants { requestCreditsGranted requestCreditsRemaining expiration } } } } }`
export function userOf(value) {
  if (value?.errors?.length || value?.data?.user?.error || !record(value?.data?.user?.user)) fail('WARP_GRAPHQL_REJECTED', 502)
  return value.data.user.user
}
export function modelsOf(value, accountRef, at) {
  scope(accountRef)
  const user = userOf(value), models = new Map()
  for (const workspace of user.workspaces ?? []) for (const row of workspace?.featureModelChoice?.agentMode?.choices ?? []) {
    if (typeof row?.id !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._:/+-]{0,249}$/.test(row.id)) continue
    const context = Number(row.contextWindow?.default), fallbackContext = !Number.isSafeInteger(context) || context <= 0
    models.set(row.id, { id: ID + '/' + row.id, upstreamId: row.id, name: String(row.displayName || row.id).slice(0, 200), providerId: ID, accountRef: clone(accountRef), wire: 'warp-protobuf/1', operationKinds: ['chat'], contextWindow: fallbackContext ? 200000 : context, maxOutput: 64000, inputModalities: row.visionSupported === true ? ['text', 'image'] : ['text'], outputModalities: ['text'], tools: true, pricing: null, source: { version: '0.1.0', source: SERVER + '/graphql/v2?op=GetWorkspacesMetadataForUser', verifiedAt: at }, extensions: { reasoning: !!row.reasoningLevel, reasoningLevel: row.reasoningLevel ?? null, requestMultiplier: Number.isFinite(row.usageMetadata?.requestMultiplier) ? row.usageMetadata.requestMultiplier : null, outputLimitBasis: 'source-default', ...(fallbackContext ? { contextLimitBasis: 'source-default' } : {}) } })
  }
  if (!models.size || models.size > 1024) fail('WARP_NO_CALLABLE_MODELS', 402)
  return [...models.values()]
}
const nonnegative = value => typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null
export function usageOf(value, accountRef, at) {
  scope(accountRef)
  const user = userOf(value), info = user.requestLimitInfo, windows = [], applies = {}
  if (record(info)) {
    const used = nonnegative(info.requestsUsedSinceLastRefresh), limit = info.isUnlimited === true ? null : nonnegative(info.requestLimit), reset = Date.parse(info.nextRefreshTime)
    windows.push({ id: 'requests', state: used !== null || limit !== null || info.isUnlimited === true ? 'known' : 'unknown', unit: 'requests', used, limit, remaining: used !== null && limit !== null ? Math.max(0, limit - used) : null, resetsAt: Number.isFinite(reset) ? reset : null })
  }
  let granted = 0, remaining = 0, count = 0, allKnown = true
  for (const row of user.bonusGrants ?? []) {
    const expiry = Date.parse(row?.expiration)
    if (Number.isFinite(expiry) && expiry <= at) continue
    const total = nonnegative(row?.requestCreditsGranted), left = nonnegative(row?.requestCreditsRemaining)
    if (total === null || left === null) { allKnown = false; continue }
    count++; granted += Math.max(total, left); remaining += left
  }
  if (count || !allKnown) { windows.push({ id: 'bonus', state: allKnown ? 'known' : 'unknown', unit: 'credits', used: allKnown ? granted - remaining : null, limit: allKnown ? granted : null, remaining: allKnown ? remaining : null, resetsAt: null }); applies.bonus = { aside: true, pool: 'bonus', appliesToAllModels: true } }
  return { accountRef: clone(accountRef), fetchedAt: at, state: windows.some(row => row.state === 'known') ? 'known' : 'unknown', windows, plan: null, credits: count && allKnown ? remaining : null, calls: Number.isSafeInteger(info?.requestsUsedSinceLastRefresh) && info.requestsUsedSinceLastRefresh >= 0 ? info.requestsUsedSinceLastRefresh : null, extensions: { unlimited: info?.isUnlimited === true, windowApplicability: applies, ...(typeof info?.requestLimitRefreshDuration === 'string' ? { refreshDuration: info.requestLimitRefreshDuration } : {}) } }
}
export function prepareRequest(request, context = {}) {
  if (scope(request?.accountRef) !== scope(context.accountRef)) fail('WARP_ACCOUNT_SCOPE_MISMATCH')
  if (context.signal?.aborted) fail('CANCELLED')
  if (request.kind !== 'chat' || !record(request.input) || !request.extensions?.ofmCredentialRef) fail('WARP_REQUEST_INVALID')
  for (const key of ['url', 'baseURL', 'baseUrl', 'headers', 'authorization', 'accessToken', 'refreshToken', 'httpVersion']) if (key in request.input) fail('WARP_PARAMETER_DENIED')
  const input = clone(request.input), model = String(request.modelId ?? '').replace(/^warp\//, '')
  if (!/^[A-Za-z0-9][A-Za-z0-9._:/+-]{0,255}$/.test(model) || !Array.isArray(input.messages) || !input.messages.length || input.messages.length > 4096 || input.messages.some(row => !record(row) || !['system', 'developer', 'user', 'assistant', 'tool'].includes(row.role))) fail('WARP_MESSAGES_INVALID')
  if (new TextEncoder().encode(JSON.stringify(input)).byteLength > 4 * 1024 * 1024 || input.tools !== undefined && (!Array.isArray(input.tools) || input.tools.length > 256)) fail('WARP_REQUEST_TOO_LARGE')
  input.model = model; input.stream = true
  return { requestId: request.requestId, transport: 'sse', url: SERVER + '/ai/multi-agent', method: 'POST', body: input, credentialRef: clone(request.extensions.ofmCredentialRef), responseProtocol: 'openai-chat' }
}
