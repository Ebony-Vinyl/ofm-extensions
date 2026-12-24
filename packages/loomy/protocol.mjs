export const ID = 'loomy', VERSION = '0.1.1', GATEWAY = 'https://loomyad.xunfei.cn', WEB = 'https://loomy.xunfei.cn', ACCOUNT = 'https://account.xfinfr.com', BASE = GATEWAY + '/api/v1', SESSION_TTL = 14 * 86400000
// Loomy 2.0 names itself on every model request; the names are the service's fixed contract, not a credential.
export const CLIENT_VERSION = '2.0.0', KERNEL = 'pi/1.4.0'
// A request over Loomy's ~3 MiB is answered with a 400 that says only 「请求有误，请重试」, so its size is measured here.
export const BODY_CAP = 3 * 1024 * 1024 - 4096, VIDEO_MAX_BYTES = 3 * 1024 * 1024, CAP_SAID = /请求有误，请重试|若多次出现请更新应用版本/
export const NO_WEB_SESSION = '每日签到要用 loomy_web_session 网页会话：请在 loomy.xunfei.cn 网页登录后从浏览器 Cookie 复制 loomy_web_session 的值，并在登录时一并填写'
export const WEB_ONLY_WAY = '在账号那一行重新登录，填入新的 loomy_web_session 值即可，账号和登录不变'
export const clone = value => value === undefined ? undefined : structuredClone(value)
export const record = value => value !== null && typeof value === 'object' && !Array.isArray(value)
export function fail(code, status) { throw Object.assign(new Error(code), { code, ...(status ? { status } : {}) }) }
export function scope(ref) { if (ref?.packageId !== ID || ref.providerId !== ID || typeof ref.accountId !== 'string' || !ref.accountId) fail('LOOMY_ACCOUNT_SCOPE'); return JSON.stringify([ID, ID, ref.accountId]) }
export const evidence = { version: '0.1.25', source: 'magpie-community/plugins@545c080afdd20d38bc42181e1708f13b64064b82/packages/loomy', verifiedAt: null }
export const descriptor = { id: ID, name: 'Loomy（讯飞）', regions: ['cn'], plans: ['Daily and permanent points'], operationKinds: ['chat', 'image', 'video'], authMethods: [
  { id: 'sms', label: '短信验证码登录', kind: 'form', resumable: true, expiresInMs: 300000, inputSchema: { type: 'object', properties: { phone: { type: 'string' }, webSession: { type: 'string', format: 'password' } }, required: ['phone'], additionalProperties: false } },
  { id: 'session', label: '粘贴 Loomy session 或账号 JSON', kind: 'manual', resumable: false, inputSchema: { type: 'object', properties: { session: { type: 'string', format: 'password' }, webSession: { type: 'string', format: 'password' } }, required: ['session'], additionalProperties: false } },
], actions: [{ id: 'checkin', label: '每日签到', kind: 'checkin', inputSchema: { type: 'object', properties: {}, additionalProperties: false }, outputSchema: { type: 'object' }, idempotent: true, reentrant: false, sideEffects: ['Claims the daily grant on the Loomy website with the account\'s own loomy_web_session cookie; never the gateway first-login route, whose success credits nothing'] }], evidence, extensions: { sessionRefresh: 'not-supported; sign in again', imageEdits: false, imageOrigins: 'explicit exact network grants required for returned resources', webSession: 'optional loomy_web_session cookie value; the only way to a real daily check-in', video: 'Loomy 2.0 videos API: 720p/1080p, 4-15 seconds, one first frame, 3 MiB body' } }
export const amount = value => (typeof value === 'number' || typeof value === 'string' && value.trim()) && Number.isFinite(Number(value)) && Number(value) >= 0 ? Number(value) : null
export const midnight = at => Math.floor((at + 8 * 3600000) / 86400000) * 86400000 + 86400000 - 8 * 3600000
export const businessDate = (now = Date.now()) => new Date(now + 8 * 3600000).toISOString().slice(0, 10)
export function phoneOf(value) { const text = String(value ?? '').replace(/[\s-]/g, '').replace(/^(?:\+86|86)(?=1\d{10}$)/, ''); if (!/^1[3-9]\d{9}$/.test(text)) fail('LOOMY_PHONE_INVALID'); return text }
export function business(value, status = 200) {
  const code = String(value?.code ?? '').trim()
  if (['020002', '100002'].includes(code)) fail('LOOMY_SESSION_EXPIRED', 401)
  if (status === 401 || status === 403) fail('LOOMY_GATEWAY_BLOCKED', 502)
  if (status >= 400) fail('LOOMY_UPSTREAM', status)
  if (code && code !== '000000') throw Object.assign(new Error('LOOMY_BUSINESS_REJECTED'), { code: 'LOOMY_BUSINESS_REJECTED', status: 502, said: webSaid(value, '') })
  if (!record(value) && !Array.isArray(value)) fail('LOOMY_RESPONSE_INVALID', 502)
  return value
}

// the loomy_web_session cookie value out of a bare value, a 'loomy_web_session=...' pair or a whole Cookie header
export function webSessionOf(raw) {
  const text = String(raw ?? '').trim(); if (!text) return ''
  const named = /(?:^|;\s*)loomy_web_session=([^;]*)/.exec(text), value = (named ? named[1] : text).trim()
  if (!value || /[\s;,"\\\x00-\x1f\x7f]/.test(value)) return ''
  return value
}
const SENSITIVE = /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{4,}\b|\bBearer\s+[A-Za-z0-9._~+/-]{8,}=*/g
export const scrub = text => String(text ?? '').replace(SENSITIVE, '[redacted]')
// what a refused reply said: its code and message fields, else the first ~200 characters of its body
export function webSaid(payload, text) {
  const error = payload?.error
  const words = [typeof error === 'string' ? error : error?.code, error?.message, payload?.code, payload?.message, payload?.msg]
    .filter(value => (typeof value === 'string' && value.trim()) || typeof value === 'number').map(value => String(value).trim())
  if (words.length) return scrub([...new Set(words)].join(' '))
  const said = scrub(String(text ?? '').replace(/\s+/g, ' ').trim())
  return said.length > 200 ? said.slice(0, 200).trimEnd() + '…' : said
}
// A confirmed day is 'done' with the vendor's amount, never 'claimed': the same reply comes back on a repeat call.
export function checkinVerdict(payload, text, date) {
  const day = payload?.data?.dailyCheckIn
  if (payload?.success !== true || day?.status !== 'claimed' || day?.businessDate !== date) return { outcome: 'failed', message: '未确认今日（' + date + '）签到：Loomy 回答 ' + (scrub(String(text ?? '').replace(/\s+/g, ' ').trim()).slice(0, 200) || '空') }
  const credits = amount(day.amount)
  return { outcome: 'done', message: '今日（' + date + '）签到已确认' + (credits !== null ? '：每日赠送 ' + credits + ' 积分' : ''), credits, ...(typeof day.resetsAt === 'string' && day.resetsAt ? { until: day.resetsAt } : {}) }
}

// A pasted account JSON: a single object or an array of them, each {session|access|material|token, webSession?}.
export function parseImport(text) {
  let value; try { value = JSON.parse(String(text ?? '')) } catch { fail('LOOMY_IMPORT_NOT_JSON') }
  const rows = Array.isArray(value) ? value : [value], entries = [], seen = new Set()
  for (const row of rows) {
    if (!record(row)) continue
    const raw = [row.session, row.access, row.material, row.token].find(candidate => typeof candidate === 'string' && candidate.trim())
    if (!raw) continue
    const session = raw.trim(); if (seen.has(session)) continue; seen.add(session)
    const webSession = webSessionOf(row.webSession ?? row.loomy_web_session ?? row.web_session)
    entries.push({ session, ...(webSession ? { webSession } : {}) })
  }
  if (!entries.length) fail('LOOMY_IMPORT_EMPTY')
  return entries
}

export const IMAGE_MODELS = ['doubao-seedream-5-lite', 'qwen-image-3.0-pro', 'Hy-Image-3.5-preview']
function modalitiesOf(row) {
  const pick = (...values) => { const found = values.find(Array.isArray); if (!found) return undefined; return [...new Set(found.filter(value => typeof value === 'string').map(value => value.trim().toLowerCase()).filter(Boolean))] }
  const inputs = pick(row?.capabilities?.input_modalities, row?.modalities?.input, row?.architecture?.input_modalities)
  const added = inputs ? undefined : pick(row?.input_modalities)
  const type = typeof row?.type === 'string' ? row.type.trim().toLowerCase() : ''
  const outputs = pick(row?.capabilities?.output_modalities, row?.modalities?.output, row?.architecture?.output_modalities) ?? (['image', 'video'].includes(type) ? [type] : undefined) ?? pick(row?.output_modalities)
  return { inputs, added, outputs, type }
}
export function modelsOf(answer, accountRef, at) {
  scope(accountRef); business(answer); const rows = Array.isArray(answer?.data) ? answer.data : Array.isArray(answer?.data?.data) ? answer.data.data : Array.isArray(answer) ? answer : [], seen = new Set(), out = []
  for (const row of rows) {
    const id = row?.id; if (typeof id !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._:/+-]{0,219}$/.test(id) || seen.has(id)) continue; seen.add(id)
    const caps = row.capabilities ?? {}, media = modalitiesOf(row), kind = media.outputs?.includes('video') || row.type === 'video' ? 'video' : IMAGE_MODELS.includes(id) || row.type === 'image' || caps.image_generation === true ? 'image' : 'chat'
    const label = String(row.name ?? row.display_name ?? id).slice(0, 255), suffix = /\s*[（(]x(\d+(?:\.\d+)?)[)）]\s*$/i.exec(label), rate = suffix ? Number(suffix[1]) : null
    const context = amount(row.context_window ?? row.context_length ?? row.limit?.context), output = amount(row.max_tokens ?? row.max_output_tokens ?? row.limit?.output)
    const explicit = [...new Set([...(media.inputs ?? []), ...(media.added ?? [])])], inputs = explicit.length ? explicit : ['text'], chatInputs = caps.vision === true && !inputs.includes('image') ? [...inputs, 'image'] : inputs
    out.push({ id: ID + '/' + id, upstreamId: id, providerId: ID, accountRef: clone(accountRef), name: suffix ? label.slice(0, suffix.index).trim() || id : label, region: 'cn', wire: kind === 'image' ? 'loomy-image' : kind === 'video' ? 'loomy-video' : 'openai-chat', operationKinds: [kind], contextWindow: context > 0 ? context : null, maxOutput: output > 0 ? output : null, inputModalities: kind === 'chat' ? chatInputs : kind === 'video' ? ['text', 'image'] : ['text'], outputModalities: [kind === 'chat' ? 'text' : kind === 'image' ? 'image' : 'video'], tools: kind === 'chat' ? typeof caps.function_calling === 'boolean' ? caps.function_calling : null : false, pricing: null, source: { ...evidence, source: BASE + '/models', verifiedAt: at }, extensions: { pointRate: rate, reasoning: typeof caps.reasoning === 'boolean' ? caps.reasoning : null } })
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
export const VIDEO_SIZES = { '720p': '720p', '1280x720': '1280x720', '16:9': '720p', '1080p': '1080p', '1920x1080': '1920x1080' }
export const videoLimitedTo720p = model => /(?:^|[^a-z])(?:fast|mini|flash)(?:[^a-z]|$)/i.test(model)
export const VIDEO_ID = /^video-[A-Za-z0-9_-]{1,180}$/
// magpie's OpenAI-shaped video request as Loomy 2.0's videos API takes it.
export function videoBody(input, model) {
  if (!record(input)) fail('LOOMY_VIDEO_INPUT_INVALID')
  const refs = Array.isArray(input.reference_images) ? input.reference_images.length : input.reference_images ? 1 : 0
  if (input.last_frame || refs) fail('LOOMY_VIDEO_FIRST_FRAME_ONLY')
  const asked = input.size == null ? '' : String(input.size).trim(), size = asked ? VIDEO_SIZES[asked.toLowerCase()] : '720p'
  if (!size) fail('LOOMY_VIDEO_SIZE_UNSUPPORTED')
  if (videoLimitedTo720p(model) && size === '1080p') fail('LOOMY_VIDEO_MODEL_720P_ONLY')
  const body = { model, size }, prompt = typeof input.prompt === 'string' ? input.prompt.trim() : ''
  if (prompt) body.prompt = prompt
  if (input.seconds != null && input.seconds !== '') { const seconds = Number(input.seconds); if (!Number.isInteger(seconds) || (seconds !== -1 && (seconds < 4 || seconds > 15))) fail('LOOMY_VIDEO_SECONDS_INVALID'); body.seconds = seconds }
  body.generate_audio = typeof input.generate_audio === 'boolean' ? input.generate_audio : true
  const first = input.input_reference, url = typeof first === 'string' ? first : first?.image_url?.url ?? first?.image_url ?? first?.url
  if (first != null && first !== '') { if (typeof url !== 'string' || !/^(data:image\/|https:\/\/)/i.test(url)) fail('LOOMY_VIDEO_FIRST_FRAME_INVALID'); body.frame_images = [{ type: 'image_url', image_url: { url }, frame_type: 'first_frame' }] }
  if (!body.prompt && !body.frame_images) fail('LOOMY_VIDEO_PROMPT_REQUIRED')
  return body
}
// a Loomy task as magpie reads an OpenAI video object; acceptance_unknown is still going, cancelled/expired ended with why
export function videoTaskOf(task) {
  if (!record(task) || typeof task.id !== 'string' || !VIDEO_ID.test(task.id)) fail('LOOMY_VIDEO_TASK_INVALID', 502)
  const out = { id: task.id, status: String(task.status ?? ''), ...(typeof task.seconds === 'number' ? { seconds: String(task.seconds) } : {}) }
  const error = record(task.error) ? task.error : {}, reason = (code, message) => ({ code: String(error.code ?? error.type ?? code), message: String(error.message || message) })
  if (out.status === 'acceptance_unknown') out.status = 'in_progress'
  else if (out.status === 'cancelled') { out.status = 'failed'; out.error = reason('cancelled', 'Loomy 的视频任务已取消') }
  else if (out.status === 'expired') { out.status = 'failed'; out.error = reason('expired', 'Loomy 的视频任务已过期，视频不再保留') }
  else if (out.status === 'failed') out.error = reason('failed', 'Loomy 没有说明视频为什么失败')
  return out
}
export function prepareRequest(request, context = {}) {
  if (scope(request?.accountRef) !== scope(context.accountRef)) fail('LOOMY_ACCOUNT_SCOPE_MISMATCH'); if (context.signal?.aborted) fail('CANCELLED'); if (!record(request.input)) fail('LOOMY_INPUT_INVALID')
  for (const key of ['url', 'baseURL', 'baseUrl', 'headers', 'authorization', 'apiKey', '_ofm']) if (key in request.input) fail('LOOMY_PARAMETER_DENIED')
  const model = String(request.modelId ?? '').replace(/^loomy\//, ''); if (!/^[A-Za-z0-9][A-Za-z0-9._:/+-]{0,219}$/.test(model)) fail('LOOMY_MODEL_INVALID')
  let body, transport = 'http', path, protocol = 'json'
  if (request.kind === 'chat') { body = normalizeChat(request.input, model); transport = 'sse'; path = '/chat/completions'; protocol = 'openai-chat' }
  else if (request.kind === 'image') {
    if (typeof request.input.prompt !== 'string' || !request.input.prompt.trim() || request.input.edits || request.input.operation === 'edit' || request.input.mask || request.input.image) fail('LOOMY_IMAGE_GENERATION_ONLY')
    if (request.input.response_format !== undefined && request.input.response_format !== 'url') fail('LOOMY_IMAGE_URL_OUTPUT_REQUIRED')
    body = { ...clone(request.input), model, response_format: 'url' }; delete body.stream; path = '/images/generations'
  } else if (request.kind === 'video') { body = videoBody(request.input, model); path = '/videos' }
  else fail('LOOMY_OPERATION_UNSUPPORTED')
  return { requestId: request.requestId, transport, url: BASE + path, method: 'POST', body, ...(request.extensions?.ofmCredentialRef ? { credentialRef: clone(request.extensions.ofmCredentialRef) } : {}), responseProtocol: protocol }
}
