export const ID = 'mimo', PROVIDER = 'mimo-app', VERSION = '0.1.1', ACCOUNT = 'https://account.xiaomi.com', PLATFORM = 'https://platform.xiaomimimo.com', APP_VERSION = '26.929.292248', SOURCE = 'mimocode-cli-free', UA = 'miNative PC/Normal Windows_NT/10.0.26100 SDKV/1.0.0 DEVT/PC DEVS/Windows APP/miaccount_desktop APPV/0.1.0'
export const BASES = { SGP: 'https://mimo-server-sgp.xiaomimimo.com/api', RU: 'https://mimo-server-ru.xiaomimimo.com/api', IN: 'https://mimo-server-in.xiaomimimo.com/api' }
export const PLAN_ORIGINS = ['https://token-plan-cn.xiaomimimo.com']
export const clone = value => value === undefined ? undefined : structuredClone(value)
export const record = value => value !== null && typeof value === 'object' && !Array.isArray(value)
export function fail(code, status) { throw Object.assign(new Error(code), { code, ...(status ? { status } : {}) }) }
export function scope(ref) { if (ref?.packageId !== ID || ref.providerId !== PROVIDER || typeof ref.accountId !== 'string' || !ref.accountId) fail('MIMO_ACCOUNT_SCOPE'); return JSON.stringify([ref.packageId, ref.providerId, ref.accountId]) }
const method = (id, label, kind, properties = {}, required = []) => ({ id, label, kind, resumable: false, expiresInMs: 600000, inputSchema: { type: 'object', properties, required, additionalProperties: false } })
export const descriptor = { id: PROVIDER, name: 'Xiaomi MiMo', regions: ['sgp', 'ru', 'in'], plans: ['Free', 'Starter', 'Plus', 'Pro', 'Ultra', 'Token Plan'], operationKinds: ['chat'], authMethods: [method('xiaomi-browser', 'Sign in with a Xiaomi account or Xiaomi QR code', 'browser'), method('session-json', 'Import a supplied MiMo OAuth session', 'manual', { session: { type: 'string' } }, ['session'])], actions: [], evidence: { version: '0.1.14', source: 'MIT magpie-community/plugins@545c080afdd20d38bc42181e1708f13b64064b82/packages/mimo; live NOT_RUN', verifiedAt: null }, extensions: { refreshLeadMs: 600000, renewAfterMs: 86400000, membershipFallback: 'Token Plan', credentialImport: 'explicit-supplied-only' } }
export function accountJson(value) { try { return JSON.parse(String(value).trim().replace(/^&&&START&&&/, '')) } catch { return null } }
export function credentialsOf(value) {
  if (!record(value) || typeof value.userId !== 'string' || !value.userId || typeof value.passToken !== 'string' || !value.passToken) fail('MIMO_XIAOMI_ACCOUNT_INVALID')
  for (const key of ['userId', 'cUserId', 'passToken', 'deviceId']) if (value[key] !== undefined && (typeof value[key] !== 'string' || /[;\r\n\u0000]/.test(value[key]) || value[key].length > 65536)) fail('MIMO_XIAOMI_ACCOUNT_INVALID')
  const region = String(value.region || 'SGP').toUpperCase(), base = value.base || BASES[region]
  if (!BASES[region] || base !== BASES[region]) fail('MIMO_REGION_INVALID')
  return { userId: value.userId, cUserId: value.cUserId ?? '', passToken: value.passToken, deviceId: value.deviceId ?? '', region, base }
}
export function cookieHeader(cookies) { if (!record(cookies)) fail('MIMO_SESSION_COOKIES_INVALID'); const first = ['serviceToken', 'userId', 'cUserId'], names = [...first.filter(name => Object.hasOwn(cookies, name)), ...Object.keys(cookies).filter(name => !first.includes(name))]; return names.map(name => { if (!/^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/.test(name) || typeof cookies[name] !== 'string' || /[;\r\n\u0000]/.test(cookies[name]) || cookies[name].length > 65536) fail('MIMO_SESSION_COOKIES_INVALID'); return `${name}=${cookies[name]}` }).join('; ') }
export function serverTime(value, utc = false) { let text = String(value ?? '').trim(); if (/^\d{4}-\d\d-\d\d$/.test(text)) text += 'T00:00:00'; if (/^\d{4}-\d\d-\d\d[T ]\d\d:\d\d:\d\d(?:\.\d+)?$/.test(text)) text = text.replace(' ', 'T') + (utc ? 'Z' : '+08:00'); const stamp = /^\d{4}-\d\d-\d\dT/.test(text) ? Date.parse(text) : NaN; return Number.isFinite(stamp) ? stamp : null }
export function modelsOf(accountRef, region = 'SGP') { scope(accountRef); return [['mimo-pro', 'MiMo Pro'], ['mimo-flash', 'MiMo Flash']].map(([id, name]) => ({ id: `${PROVIDER}/${id}`, name, providerId: PROVIDER, accountRef: clone(accountRef), upstreamId: id, region: region.toLowerCase(), wire: 'openai-chat', operationKinds: ['chat'], contextWindow: 1000000, maxOutput: 128000, inputModalities: ['text', 'image'], outputModalities: ['text'], tools: true, pricing: null, source: descriptor.evidence, extensions: { region, catalog: 'reviewed app model declarations' } })) }
export function usageOf(subscription, usage, tokenPlan, accountRef, at) {
  scope(accountRef); const app = record(subscription?.current) ? subscription.current : null, names = { 1: 'Starter', 2: 'Plus', 3: 'Pro', 4: 'Ultra' }, windows = []; let plan = 'Free', until = null, renew = null
  if (app) { plan = typeof app.title === 'string' && app.title.trim() || names[app.planTier] || app.planCode || 'MiMo'; until = serverTime(app.endTime); renew = ['MONTHLY', 'YEARLY'].includes(app.renewalMode) ? true : app.renewalMode === 'ONE_TIME' ? false : null }
  else if (tokenPlan) { plan = tokenPlan.plan; until = tokenPlan.until; renew = tokenPlan.renew }
  if (typeof usage?.percent === 'number' && Number.isFinite(usage.percent) && typeof usage.resetDate === 'string') { const remaining = Math.min(100, Math.max(0, usage.percent)); windows.push({ id: 'app-weekly', state: 'known', unit: '%', used: 100 - remaining, limit: 100, remaining, resetsAt: serverTime(usage.resetDate) }) }
  if (tokenPlan?.window) windows.push(clone(tokenPlan.window))
  return { accountRef: clone(accountRef), fetchedAt: at, state: windows.length ? 'known' : 'unknown', windows, plan: String(plan), credits: !app && tokenPlan?.window ? tokenPlan.window.remaining : null, calls: null, extensions: { billingPeriodEndsAt: until, autoRenew: renew, tokenPlanAside: !!app && !!tokenPlan?.window } }
}
export function prepareRequest(request, context = {}) {
  if (scope(request?.accountRef) !== scope(context.accountRef)) fail('MIMO_ACCOUNT_SCOPE_MISMATCH'); if (context.signal?.aborted) fail('CANCELLED'); if (request.kind !== 'chat' || !record(request.input) || !Array.isArray(request.input.messages) || !request.input.messages.length) fail('MIMO_CHAT_INPUT_REQUIRED')
  for (const name of ['url', 'baseURL', 'baseUrl', 'headers', 'authorization', 'cookie', 'cookies', 'passToken']) if (name in request.input) fail('MIMO_PARAMETER_DENIED')
  let model = String(request.modelId ?? '').replace(/^mimo-app\//, ''); if (model === 'mimo-auto') model = 'mimo-pro'; if (!['mimo-pro', 'mimo-flash'].includes(model)) fail('MIMO_MODEL_INVALID')
  const region = request.extensions?.ofmModelMetadata?.region || 'SGP'; if (!BASES[region]) fail('MIMO_REGION_INVALID')
  return { requestId: request.requestId, transport: 'sse', url: BASES[region] + '/route/chat/completions', method: 'POST', body: { ...clone(request.input), model, stream: true }, credentialRef: clone(request.extensions?.ofmCredentialRef), responseProtocol: 'openai-chat' }
}
