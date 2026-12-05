export const ID = 'cline', VERSION = '0.1.0', API = 'https://api.cline.bot', BASE = API + '/api/v1', WORKOS = 'https://api.workos.com', CLIENT_ID = 'client_01K3A541FN8TA3EPPHTD2325AR'
export const VERIFICATION_ORIGINS = ['https://authkit.cline.bot', 'https://app.cline.bot']
export const clone = value => value === undefined ? undefined : structuredClone(value)
export const record = value => value !== null && typeof value === 'object' && !Array.isArray(value)
export function fail(code, status) { throw Object.assign(new Error(code), { code, ...(status ? { status } : {}) }) }
export function scope(ref) { if (ref?.packageId !== ID || ref.providerId !== ID || typeof ref.accountId !== 'string' || !ref.accountId) fail('CLINE_ACCOUNT_SCOPE'); return JSON.stringify([ID, ID, ref.accountId]) }
export const evidence = { version: '0.1.16', source: 'npm:@magpie-community/opencode-cline-auth@0.1.16', verifiedAt: null }
export const descriptor = { id: ID, name: 'Cline', regions: ['global'], plans: ['Usage billing', 'ClinePass', 'Free models'], operationKinds: ['chat'], authMethods: [
  { id: 'device', label: 'Cline device sign-in', kind: 'device-code', resumable: true, expiresInMs: 600000, inputSchema: { type: 'object', properties: {}, additionalProperties: false } },
  { id: 'api-key', label: 'Cline API key', kind: 'api-key', resumable: false, inputSchema: { type: 'object', properties: { apiKey: { type: 'string', format: 'password' } }, required: ['apiKey'], additionalProperties: false } },
], actions: [], evidence, extensions: { upstreamPinning: 'opt-in; Cline may reject providerOptions or ignore provider.only', teamSwitching: false } }
export const clientHeaders = () => ({ 'HTTP-Referer': 'https://cline.bot', 'X-Title': 'Cline', 'User-Agent': 'Cline/3.0.68', 'X-IS-MULTIROOT': 'false', 'X-CLIENT-TYPE': 'cline-cli', 'X-CLIENT-VERSION': '3.0.68', 'X-PLATFORM': 'cli', 'X-PLATFORM-VERSION': '3.0.68', 'X-CORE-VERSION': '0.0.90' })
export function unwrap(value) { if (value?.success === false) fail('CLINE_BUSINESS_REJECTED', 502); return record(value) && Object.hasOwn(value, 'data') ? value.data : value }
const positive = value => Number.isSafeInteger(Number(value)) && Number(value) > 0 ? Number(value) : null
const amount = value => (typeof value === 'number' || typeof value === 'string' && value.trim()) && Number.isFinite(Number(value)) && Number(value) >= 0 ? Number(value) : null
export function when(value) { if (typeof value === 'string' && /^\d{4}-\d\d-/.test(value)) { const t = Date.parse(value); return Number.isFinite(t) ? t : null }; const t = amount(value); return t > 0 ? t < 1e12 ? t * 1000 : t : null }
const validId = id => typeof id === 'string' && /^[A-Za-z0-9][A-Za-z0-9._:/+-]{0,219}$/.test(id)
export function modelsOf(recommended, catalog, accountRef, at) {
  scope(accountRef); const rec = unwrap(recommended), raw = unwrap(catalog), cloud = Array.isArray(raw) ? raw : [], rows = new Map()
  const nameOf = (row, id) => [row?.display_name, row?.displayName, row?.name, row?.label].find(value => typeof value === 'string' && value.trim() && value.length < 256) ?? id
  for (const group of ['recommended', 'free', 'clinePass']) for (const row of Array.isArray(rec?.[group]) ? rec[group] : []) {
    const id = typeof row === 'string' ? row : row?.id ?? row?.model ?? row?.modelId ?? row?.model_id ?? row?.key ?? row?.slug
    if (!validId(id)) continue
    const old = rows.get(id), free = group === 'free' || row?.free === true || row?.free === 'true' || old?.free === true, pass = group === 'clinePass' || id.startsWith('cline-pass/') || old?.pass === true
    rows.set(id, { id, name: nameOf(row, id), free, pass })
  }
  for (const row of cloud) if (validId(row?.id)) rows.set(row.id, { ...rows.get(row.id), id: row.id, name: rows.get(row.id)?.name ?? nameOf(row, row.id), cloud: row })
  const bare = id => id.split('/').at(-1).split(':')[0].toLowerCase(), modalities = row => { const values = row?.architecture?.input_modalities ?? row?.input_modalities; return Array.isArray(values) ? ['text', 'image', 'audio', 'video', 'pdf'].filter(kind => values.includes(kind)) : null }
  const out = [...rows.values()].map(row => {
    const relatives = cloud.filter(item => validId(item?.id) && bare(item.id) === bare(row.id) && modalities(item)), matching = row.cloud ?? relatives[0], inputs = row.cloud ? modalities(row.cloud) : relatives.length && relatives.every(item => JSON.stringify(modalities(item)) === JSON.stringify(modalities(relatives[0]))) ? modalities(matching) : null
    return { id: ID + '/' + row.id, upstreamId: row.id, providerId: ID, accountRef: clone(accountRef), name: row.name + (row.free ? ' (free)' : row.pass ? ' (ClinePass)' : ''), wire: 'openai-chat', operationKinds: ['chat'], contextWindow: positive(row.cloud?.context_length ?? row.cloud?.top_provider?.context_length ?? row.cloud?.context), maxOutput: null, inputModalities: inputs ?? ['text'], outputModalities: ['text'], tools: true, pricing: null, source: { ...evidence, source: BASE + '/ai/cline/{recommended-models,models}', verifiedAt: at }, extensions: { free: row.free === true, clinePass: row.pass === true, inputCapabilitiesKnown: inputs !== null } }
  })
  if (!out.length) fail('CLINE_EMPTY_MODEL_CATALOG'); return out
}
export function usageOf(me, balance, limits, accountRef, at, errors = []) {
  scope(accountRef); const windows = [], rows = limits?.limits ?? [], kinds = ['five_hour', 'weekly', 'monthly']
  for (const kind of kinds) { const row = rows.find(row => row?.type === kind); if (!row) continue; const n = amount(row.percentUsed), used = n === null ? null : Math.min(100, n); windows.push({ id: kind, state: used === null ? 'unknown' : 'known', unit: 'percent', used, limit: used === null ? null : 100, remaining: used === null ? null : Math.max(0, 100 - used), resetsAt: when(row.resetsAt) }) }
  let usd = amount(balance?.balance); if (usd !== null) usd /= 1e6
  if (usd !== null) windows.push({ id: 'balance', state: 'known', unit: 'USD', currency: 'USD', used: null, limit: null, remaining: usd, resetsAt: null })
  else if (record(balance)) {
    const flat = {}; const visit = (row, depth = 0) => { if (!record(row) || depth > 2) return; for (const [key, value] of Object.entries(row)) { if (amount(value) !== null) flat[key.toLowerCase()] = amount(value); else visit(value, depth + 1) } }; visit(balance)
    const pick = keys => keys.map(key => flat[key]).find(value => value !== undefined) ?? null, limit = pick(['total', 'totalcredits', 'totalbalance', 'creditstotal', 'limit', 'amount', 'quota']), used = pick(['used', 'usedcredits', 'usedamount', 'spent', 'consumed', 'usagetotal']), remaining = pick(['remaining', 'remainingcredits', 'remainingbalance', 'left', 'available', 'credits', 'current'])
    if ([limit, used, remaining].some(value => value !== null)) windows.push({ id: 'credits', state: 'known', unit: 'credits', limit, used: used ?? (limit !== null && remaining !== null ? Math.max(0, limit - remaining) : null), remaining: remaining ?? (limit !== null && used !== null ? Math.max(0, limit - used) : null), resetsAt: when(balance.resetAt ?? balance.expiresAt) })
  }
  return { accountRef: clone(accountRef), fetchedAt: at, state: errors.length ? 'error' : windows.some(row => row.state === 'known') ? 'known' : 'unknown', windows, plan: [me?.plan, me?.planType, me?.planName, me?.membership, me?.tier].find(value => typeof value === 'string') ?? null, credits: null, calls: null, ...(errors.length ? { error: { code: 'CLINE_PARTIAL_USAGE', message: 'Some Cline account usage could not be read', stage: 'usage', retryable: true } } : {}), extensions: { balanceUSD: usd, unavailable: errors } }
}
export function prepareRequest(request, context = {}) {
  if (scope(request?.accountRef) !== scope(context.accountRef)) fail('CLINE_ACCOUNT_SCOPE_MISMATCH'); if (context.signal?.aborted) fail('CANCELLED')
  if (request.kind !== 'chat' || !record(request.input) || !Array.isArray(request.input.messages) || !request.input.messages.length) fail('CLINE_CHAT_REQUIRED')
  for (const key of ['url', 'baseURL', 'baseUrl', 'headers', 'authorization', 'apiKey', '_ofm']) if (key in request.input) fail('CLINE_PARAMETER_DENIED')
  const model = String(request.modelId ?? '').replace(/^cline\//, ''); if (!validId(model)) fail('CLINE_MODEL_INVALID')
  const body = { ...clone(request.input), model, stream: true, stream_options: { ...request.input.stream_options, include_usage: true } }, metadata = request.extensions?.ofmModelMetadata ?? {}
  if (metadata.pinUpstream === true && body.provider === undefined && body.providerOptions === undefined && !model.startsWith('cline-free/')) {
    const name = model.split('/').at(-1).toLowerCase(); if (name === 'glm-5.3-flash') body.provider = { only: ['z-ai'] }
    else if (name.startsWith('deepseek') || name.startsWith('glm')) body.providerOptions = { gateway: { only: [name.startsWith('deepseek') ? 'deepseek' : 'zai'], ...(/^cline-pass\/deepseek/.test(model) ? { has: [...(metadata.inputModalities?.includes('image') || /"type":"(?:image_url|image|input_image)"/.test(JSON.stringify(body)) ? ['vision'] : []), 'implicit-caching'] } : {}) } }
  }
  return { requestId: request.requestId, transport: 'sse', url: BASE + '/chat/completions', method: 'POST', body, ...(request.extensions?.ofmCredentialRef ? { credentialRef: clone(request.extensions.ofmCredentialRef) } : {}), responseProtocol: 'openai-chat' }
}
