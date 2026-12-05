export const ID = 'loomy', VERSION = '0.1.0', GATEWAY = 'https://loomyad.xunfei.cn', ACCOUNT = 'https://account.xfinfr.com', BASE = GATEWAY + '/api/v1', SESSION_TTL = 14 * 86400000
export const clone = value => value === undefined ? undefined : structuredClone(value)
export const record = value => value !== null && typeof value === 'object' && !Array.isArray(value)
export function fail(code, status) { throw Object.assign(new Error(code), { code, ...(status ? { status } : {}) }) }
export function scope(ref) { if (ref?.packageId !== ID || ref.providerId !== ID || typeof ref.accountId !== 'string' || !ref.accountId) fail('LOOMY_ACCOUNT_SCOPE'); return JSON.stringify([ID, ID, ref.accountId]) }
export const evidence = { version: '0.1.12', source: 'magpie-community/plugins@d065859462647722214164d5112279815d70d0c5/packages/loomy', verifiedAt: null }
export const descriptor = { id: ID, name: 'Loomy（讯飞）', regions: ['cn'], plans: ['Daily and permanent points'], operationKinds: ['chat', 'image'], authMethods: [
  { id: 'sms', label: '短信验证码登录', kind: 'form', resumable: true, expiresInMs: 300000, inputSchema: { type: 'object', properties: { phone: { type: 'string' } }, required: ['phone'], additionalProperties: false } },
  { id: 'session', label: '粘贴 Loomy session', kind: 'manual', resumable: false, inputSchema: { type: 'object', properties: { session: { type: 'string', format: 'password' } }, required: ['session'], additionalProperties: false } },
], actions: [{ id: 'checkin', label: '刷新每日赠送积分', kind: 'checkin', inputSchema: { type: 'object', properties: {}, additionalProperties: false }, outputSchema: { type: 'object' }, idempotent: true, reentrant: false, sideEffects: ['Claims the daily first-login point grant on the Loomy account'] }], evidence, extensions: { sessionRefresh: 'not-supported; sign in again', imageEdits: false, imageOrigins: 'explicit exact network grants required for returned CDN resources' } }
export const amount = value => (typeof value === 'number' || typeof value === 'string' && value.trim()) && Number.isFinite(Number(value)) && Number(value) >= 0 ? Number(value) : null
export const midnight = at => Math.floor((at + 8 * 3600000) / 86400000) * 86400000 + 86400000 - 8 * 3600000
export function phoneOf(value) { const text = String(value ?? '').replace(/[\s-]/g, '').replace(/^(?:\+86|86)(?=1\d{10}$)/, ''); if (!/^1[3-9]\d{9}$/.test(text)) fail('LOOMY_PHONE_INVALID'); return text }
export function business(value, status = 200) {
  const code = String(value?.code ?? '').trim()
  if (['020002', '100002'].includes(code)) fail('LOOMY_SESSION_EXPIRED', 401)
  if (status === 401 || status === 403) fail('LOOMY_GATEWAY_BLOCKED', 502)
  if (status >= 400) fail('LOOMY_UPSTREAM', status)
  if (code && code !== '000000') fail('LOOMY_BUSINESS_REJECTED', 502)
  if (!record(value) && !Array.isArray(value)) fail('LOOMY_RESPONSE_INVALID', 502)
  return value
}
export const IMAGE_MODELS = ['doubao-seedream-5-lite', 'qwen-image-3.0-pro', 'Hy-Image-3.5-preview']
export function modelsOf(answer, accountRef, at) {
  scope(accountRef); business(answer); const rows = Array.isArray(answer?.data) ? answer.data : Array.isArray(answer?.data?.data) ? answer.data.data : Array.isArray(answer) ? answer : [], seen = new Set(), out = []
  for (const row of rows) {
    const id = row?.id; if (typeof id !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._:/+-]{0,219}$/.test(id) || seen.has(id)) continue; seen.add(id)
    const caps = row.capabilities ?? {}, image = IMAGE_MODELS.includes(id) || row.type === 'image' || caps.image_generation === true, label = String(row.name ?? row.display_name ?? id).slice(0, 255), suffix = /\s*[（(]x(\d+(?:\.\d+)?)[)）]\s*$/i.exec(label), rate = suffix ? Number(suffix[1]) : null, context = amount(row.context_window ?? row.context_length ?? row.limit?.context), output = amount(row.max_tokens ?? row.limit?.output)
    out.push({ id: ID + '/' + id, upstreamId: id, providerId: ID, accountRef: clone(accountRef), name: suffix ? label.slice(0, suffix.index).trim() || id : label, region: 'cn', wire: image ? 'loomy-image' : 'openai-chat', operationKinds: [image ? 'image' : 'chat'], contextWindow: context > 0 ? context : null, maxOutput: output > 0 ? output : null, inputModalities: !image && caps.vision === true ? ['text', 'image'] : ['text'], outputModalities: [image ? 'image' : 'text'], tools: image ? false : typeof caps.function_calling === 'boolean' ? caps.function_calling : null, pricing: null, source: { ...evidence, source: BASE + '/models', verifiedAt: at }, extensions: { pointRate: rate, reasoning: typeof caps.reasoning === 'boolean' ? caps.reasoning : null } })
  }
  if (!out.length) fail('LOOMY_EMPTY_MODEL_CATALOG')
  for (const id of IMAGE_MODELS) if (!seen.has(id)) out.push({ id: ID + '/' + id, upstreamId: id, providerId: ID, accountRef: clone(accountRef), name: id, region: 'cn', wire: 'loomy-image', operationKinds: ['image'], contextWindow: null, maxOutput: null, inputModalities: ['text'], outputModalities: ['image'], tools: false, pricing: null, source: evidence, extensions: { catalog: 'reviewed image-generation route; not in current live chat catalog', upstreamAvailability: 'NOT_RUN' } })
  return out
}
export function walletsOf(answer) {
  business(answer); const data = answer?.data?.data ?? answer?.data ?? {}, daily = amount(data.dailyBalance), permanent = amount(data.balance), limit = amount(data.dailyLimitPoints), remaining = amount(data.dailyRemainingPoints), pair = limit !== null && remaining !== null
  if (daily === null && permanent === null && !pair) fail('LOOMY_BALANCE_FIELDS_MISSING', 502)
  return { daily: pair ? remaining : daily, permanent, dailyLimit: pair ? limit : null, dailySpent: pair ? Math.max(0, Math.min(limit, limit - remaining)) : null }
}
export function usageOf(answer, accountRef, at) {
  scope(accountRef); const wallets = walletsOf(answer), windows = [], reset = midnight(at), total = wallets.daily !== null && wallets.permanent !== null ? wallets.daily + wallets.permanent : null
  if (total !== null) windows.push({ id: 'total', state: 'known', unit: 'credits', used: wallets.dailySpent, limit: wallets.dailySpent !== null ? wallets.dailySpent + total : null, remaining: total, resetsAt: wallets.daily > 0 || total === 0 ? reset : null })
  if (wallets.daily !== null) windows.push({ id: 'daily', state: 'known', unit: 'credits', used: wallets.dailySpent, limit: wallets.dailyLimit, remaining: wallets.daily, resetsAt: reset })
  if (wallets.permanent !== null) windows.push({ id: 'permanent', state: 'known', unit: 'credits', used: null, limit: null, remaining: wallets.permanent, resetsAt: null })
  return { accountRef: clone(accountRef), fetchedAt: at, state: 'known', windows, plan: 'Loomy', credits: total, calls: null, extensions: { dailyExpiringCredits: wallets.daily, dailyExpiresAt: wallets.daily !== null ? reset : null, walletsAside: total !== null ? ['daily', 'permanent'] : [], partialWallets: total === null } }
}
export function normalizeChat(input, model) {
  const body = { ...clone(input), model, stream: true, stream_options: { ...input.stream_options, include_usage: true } }
  if (!Array.isArray(body.messages) || !body.messages.length) fail('LOOMY_MESSAGES_REQUIRED')
  const fold = value => ['minimal', 'low'].includes(value) ? 'low' : value === 'medium' ? 'medium' : ['high', 'max'].includes(value) ? 'high' : null
  if (typeof body.reasoning_effort === 'string') { const value = fold(body.reasoning_effort); if (value) body.reasoning_effort = value; else delete body.reasoning_effort }
  if (record(body.reasoning) && typeof body.reasoning.effort === 'string') { const value = fold(body.reasoning.effort); if (value) body.reasoning.effort = value; else delete body.reasoning.effort }
  if (/^deepseek-v4-flash(?:-0731)?$/i.test(model.split('/').at(-1))) for (const message of body.messages) {
    if (!Array.isArray(message.content)) continue
    for (let index = message.content.length - 1; index >= 0; index--) {
      const part = message.content[index], url = typeof part?.image_url === 'string' ? part.image_url : part?.image_url?.url
      if (!['image_url', 'input_image'].includes(part?.type) || typeof url !== 'string' || !url.startsWith('data:')) continue
      const text = '<image_base64>' + url + '</image_base64>'; message.content.splice(index, 1)
      if (message.content[index - 1]?.type === 'text') message.content[index - 1].text += '\n' + text
      else if (message.content[index]?.type === 'text') message.content[index].text = text + '\n' + message.content[index].text
      else message.content.splice(index, 0, { type: 'text', text })
    }
  }
  return body
}
export function prepareRequest(request, context = {}) {
  if (scope(request?.accountRef) !== scope(context.accountRef)) fail('LOOMY_ACCOUNT_SCOPE_MISMATCH'); if (context.signal?.aborted) fail('CANCELLED'); if (!record(request.input)) fail('LOOMY_INPUT_INVALID')
  for (const key of ['url', 'baseURL', 'baseUrl', 'headers', 'authorization', 'apiKey', '_ofm']) if (key in request.input) fail('LOOMY_PARAMETER_DENIED')
  const model = String(request.modelId ?? '').replace(/^loomy\//, ''); if (!/^[A-Za-z0-9][A-Za-z0-9._:/+-]{0,219}$/.test(model)) fail('LOOMY_MODEL_INVALID')
  let body
  if (request.kind === 'chat') body = normalizeChat(request.input, model)
  else if (request.kind === 'image') {
    if (typeof request.input.prompt !== 'string' || !request.input.prompt.trim() || request.input.edits || request.input.operation === 'edit' || request.input.mask || request.input.image) fail('LOOMY_IMAGE_GENERATION_ONLY')
    if (request.input.response_format !== undefined && request.input.response_format !== 'url') fail('LOOMY_IMAGE_URL_OUTPUT_REQUIRED')
    body = { ...clone(request.input), model, response_format: 'url' }; delete body.stream
  } else fail('LOOMY_OPERATION_UNSUPPORTED')
  return { requestId: request.requestId, transport: request.kind === 'chat' ? 'sse' : 'http', url: BASE + (request.kind === 'chat' ? '/chat/completions' : '/images/generations'), method: 'POST', body, ...(request.extensions?.ofmCredentialRef ? { credentialRef: clone(request.extensions.ofmCredentialRef) } : {}), responseProtocol: request.kind === 'chat' ? 'openai-chat' : 'json' }
}
