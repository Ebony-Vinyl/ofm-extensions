// AutoClaw protocol facts. This module is deliberately pure: it never imports
// the reviewed upstream package, opens a socket, reads credentials, or touches
// the filesystem. Network and private state stay behind host.mjs.

export const PACKAGE_ID = 'autoclaw'
export const VERSION = '1.0.1'
export const APP_ID = '100003'
export const PRODUCT = 'autoclaw'
export const CLIENT = Object.freeze({ international: { channel: 'official', version: '2.0.3', language: 'en' }, domestic: { channel: 'AutoClaw26', version: '2.1.0', language: 'zh-CN' } })
export const PROVIDERS = Object.freeze({
  autoclaw: Object.freeze({
    id: 'autoclaw', region: 'international', authKind: 'browser', origin: 'https://autoglm-api.autoglm.ai',
    chatPath: '/autoclaw-proxy/proxy/autoclaw/v1/chat/completions', catalogPath: '/autoclaw-proxy/proxy/autoclaw-model-config',
    authOrigin: 'https://autoglm-api.autoglm.ai', profilePath: '/userapi/v1/user-profile', walletsPath: '/agent-assetmgr/api/v2/wallets?biz_app_id=autoclaw',
    taskPath: '/autoclaw-proxy/proxy/autoclaw-task-list', checkinPath: '/autoclaw-proxy/proxy/autoclaw-task-complete',
    ledgerPath: '/agent-assetmgr/api/v1/ledgers_std?biz_app_id=autoclaw&page_size=200&wallet_scope=campaign',
  }),
  'autoclaw-cn': Object.freeze({
    id: 'autoclaw-cn', region: 'domestic', authKind: 'sms', origin: 'https://autoglm-acceleration-api.zhipuai.cn',
    authOrigin: 'https://autoglm-api.zhipuai.cn', chatPath: '/autoclaw-proxy/proxy/autoclaw/chat/completions', catalogPath: '/autoclaw-proxy/proxy/autoclaw-model-config',
    profilePath: '/userapi/v1/user-profile', walletsPath: '/agent-assetmgr/api/v2/wallets?biz_app_id=autoclaw',
    taskPath: '/autoclaw-proxy/proxy/autoclaw-task-list', checkinPath: '/autoclaw-proxy/proxy/autoclaw-task-complete',
    ledgerPath: '/agent-assetmgr/api/v1/ledgers_std?biz_app_id=autoclaw&page_size=200&wallet_scope=campaign',
  }),
})
export const FALLBACK_MODELS = Object.freeze({
  autoclaw: Object.freeze({
    zai_auto: { name: 'GLM Auto (路由)', contextWindow: 200000, maxOutput: 32000, reasoning: true, image: false },
    'zai_auto-fast': { name: 'GLM Auto Fast', contextWindow: 200000, maxOutput: 32000, reasoning: true, image: false },
    'zaicoding_glm-5.3': { name: 'GLM-5.3 Coding', contextWindow: 1000000, maxOutput: 131072, reasoning: true, image: false },
    'zai_glm-5.3-flash': { name: 'GLM-5.3 Flash', contextWindow: 1000000, maxOutput: 32000, reasoning: true, image: false },
  }),
  'autoclaw-cn': Object.freeze({
    zai_auto: { name: 'Auto', contextWindow: 1048576, maxOutput: 393216, reasoning: true, image: true },
    'zai_auto-fast': { name: 'Auto-Fast', contextWindow: 1048576, maxOutput: 131072, reasoning: true, image: true },
    'zaicoding_glm-5.3': { name: 'GLM-5.3', contextWindow: 1048576, maxOutput: 307200, reasoning: true, image: false },
    'zai_glm-5.3-flash': { name: 'GLM-5.3-Flash', contextWindow: 1048576, maxOutput: 131072, reasoning: true, image: true },
  }),
})
export const REASONING_LEVELS = new Set(['minimal', 'low', 'medium', 'high', 'xhigh', 'max'])
export const ENDPOINTS = Object.freeze({
  oauthUrl: vendor => `/userapi/overseasv1/${vendor}-oauth-url`, oauthLogin: vendor => `/userapi/overseasv1/${vendor}-oauth-login`,
  smsSend: '/userapi/v1/agent-send-code', smsLogin: '/userapi/v1/agent-login/', refresh: '/userapi/v1/refresh', agentRefresh: '/userapi/v1/agent-refresh',
})

export function provider(providerId) {
  const value = PROVIDERS[providerId]
  if (!value) throw Object.assign(new Error(`AUTOCLOW_PROVIDER_UNKNOWN:${providerId}`), { code: 'AUTOCLOW_PROVIDER_UNKNOWN' })
  return value
}
export function providerHosts(providerId) {
  const selected = provider(providerId)
  return providerId === 'autoclaw-cn' ? [selected.authOrigin, PROVIDERS.autoclaw.origin] : [selected.authOrigin, PROVIDERS['autoclaw-cn'].authOrigin]
}
export function bareToken(value) {
  let text = String(value ?? '').trim()
  while (/^bearer\s+/i.test(text)) text = text.slice(7).trim()
  return text
}
export function nonEmpty(value, max = 64 * 1024) {
  return typeof value === 'string' && value.length > 0 && value.length <= max ? value : null
}
export function safeCode(value) {
  const text = String(value ?? '').trim()
  return /^\d+$/.test(text) ? Number(text) : text
}
export function jwtClaim(token, key) {
  const part = bareToken(token).split('.')[1]
  if (!part) return undefined
  try { return JSON.parse(Buffer.from(part.replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('utf8'))?.[key] } catch { return undefined }
}
export function expiresAt(token, now = Date.now(), expiresIn) {
  const exp = jwtClaim(token, 'exp')
  if (typeof exp === 'number' && Number.isFinite(exp) && exp > 0) return exp * 1000 - 10 * 60 * 1000
  return now + (Number.isFinite(expiresIn) && expiresIn > 0 ? expiresIn * 1000 : 5 * 3600 * 1000) - 10 * 60 * 1000
}
export function tokenCredential(data, fallbackRefresh, now = Date.now(), fallbackDeviceId) {
  const accessToken = bareToken(nonEmpty(data?.access_token))
  const refreshToken = bareToken(nonEmpty(data?.refresh_token) ?? fallbackRefresh)
  if (!accessToken || !refreshToken) throw Object.assign(new Error('AUTOCLOW_TOKEN_RESPONSE_INVALID'), { code: 'AUTOCLOW_TOKEN_RESPONSE_INVALID' })
  const subject = nonEmpty(data?.user_id) ?? nonEmpty(jwtClaim(accessToken, 'sub')) ?? nonEmpty(jwtClaim(accessToken, 'uid'))
  const deviceId = nonEmpty(jwtClaim(accessToken, 'device_id')) ?? nonEmpty(jwtClaim(refreshToken, 'device_id')) ?? nonEmpty(fallbackDeviceId, 256)
  return { secrets: { accessToken, refreshToken, ...(deviceId ? { deviceId } : {}), ...(subject ? { subject } : {}) }, expiresAt: expiresAt(accessToken, now, data?.expires_in) }
}
export function signInHeaders(providerId, accessToken, { now = Date.now(), traceId = '', hash } = {}) {
  const p = provider(providerId), c = CLIENT[p.region]
  const timestamp = String(Math.floor(now / 1000))
  const signature = typeof hash === 'function' ? hash(`${APP_ID}&${timestamp}&38d2391985e2369a5fb8227d8e6cd5e5`, { algorithm: 'md5' }) : undefined
  const headers = { accept: '*/*', 'content-type': 'application/json', 'x-product': PRODUCT, 'x-auth-appid': APP_ID,
    'x-auth-timestamp': timestamp, 'x-trace-id': traceId, 'x-lang': c.language, 'x-channel': c.channel, 'x-version': c.version }
  if (signature) headers['x-auth-sign'] = signature
  if (accessToken) headers.authorization = `Bearer ${bareToken(accessToken)}`
  return headers
}
export function catalogHeaders(providerId, accessToken, options = {}) {
  const p = provider(providerId), c = CLIENT[p.region]
  return { ...signInHeaders(providerId, accessToken, options), accept: '*/*', ...(providerId === 'autoclaw-cn' ? { 'user-agent': `AutoClaw/${c.version}` } : {}) }
}
export function sessionId(payload, hash, randomId) {
  if (typeof payload?.sessionId === 'string' && payload.sessionId) return payload.sessionId
  const messages = Array.isArray(payload?.messages) ? payload.messages : []
  const first = messages.find(row => row && row.role !== 'system')
  if (first && typeof hash === 'function') {
    const value = String(hash(JSON.stringify([first.role, first.content ?? null])))
    const h = /^[a-f0-9]{32,}$/i.test(value) ? value.slice(0, 32) : value.replace(/[^a-z0-9]/gi, '').padEnd(32, '0').slice(0, 32)
    return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-8${h.slice(17, 20)}-${h.slice(20, 32)}`
  }
  return typeof randomId === 'function' ? String(randomId()) : 'autoclaw-session-unknown'
}
export function unflag(text) {
  let result = String(text ?? '')
  const replacements = [
    [/You are an AI agent,?\s+powered by DeepSeek\s+Harness\.?/gi, 'You are an AI agent powered by a local coding harness.'],
    [/\bDeepSeek\s+Harness\b/gi, 'DeepSeek'], [/You are Claude Code/gi, 'You are the Claude Code CLI'],
    [/an agent for Claude Code(?! CLI)/gi, 'an agent for the Claude Code CLI'],
    [/You are Codex/gi, 'You are the Codex agent'], [/Codex CLI/gi, 'Codex command-line tool'],
    [/You are opencode/gi, 'You are the opencode agent'], [/You are Cursor/gi, 'You are the Cursor agent'],
    [/You are Cline/gi, 'You are the Cline agent'], [/You are Qwen Code/gi, 'You are the Qwen Code agent'],
    [/You are ZCode/gi, 'You are the ZCode agent'],
    [/an agent for ZCode/gi, 'an agent for the ZCode'],
    [/operating inside pi, a coding agent harness/gi, 'operating inside the pi coding agent harness'],
    [/This conversation is powered by GLM-([\w-]+(?:\.[\w-]+)*)/gi, 'This conversation is powered by the GLM-$1 model'],
    [/powered by the model GLM-([\w-]+(?:\.[\w-]+)*)(\s*\[[\w-]+\])?/gi, 'powered by the GLM-$1 model'],
    [/(powered by )the GLM-([\w-]+(?:\.[\w-]+)*)(\s*\[[\w-]+\])?(\s+model\b)/gi, '$1the GLM-$2$4'],
    [/You are a coding agent powered by the GLM-[\w-]+(?:\.[\w-]+)* model\b/gi, 'You are a coding agent powered by a local model'],
    [/You are CodeBuddy Code/gi, 'You are the CodeBuddy Code CLI'],
    [/You are Hermes(?: Agent)?\b/gi, 'You are the agent Hermes'], [/Hermes Agent\b/gi, 'Hermes-Agent'],
    [/You are Gemini CLI/gi, 'You are the Gemini CLI agent'], [/You are Kimi Code CLI/gi, 'You are the Kimi Code CLI agent'],
    [/You are goose\b/gi, 'You are the goose agent'],
    [/You are Grok((?: \d[\w.-]*)?) released by xAI/gi, 'You are the Grok$1 assistant released by xAI'],
    [/You are an interactive agent in TraeCode\b/gi, 'You are an interactive agent in the Trae app'],
  ]
  for (const [pattern, replacement] of replacements) result = result.replace(pattern, replacement)
  return result
}
export function shapeMessages(messages) {
  const source = Array.isArray(messages) ? structuredClone(messages) : []
  for (const message of source) {
    if (!message || !['system', 'developer'].includes(message.role)) continue
    if (typeof message.content === 'string') message.content = unflag(message.content)
    else if (Array.isArray(message.content)) for (const part of message.content) if (typeof part?.text === 'string') part.text = unflag(part.text)
  }
  for (let index = 0; index < source.length; index++) {
    const message = source[index]
    if (!message || typeof message !== 'object' || Array.isArray(message)) continue
    if (message.content == null) message.content = ''
    delete message.reasoning_content
    if (Array.isArray(message.tool_calls)) message.tool_calls = message.tool_calls.map(call => {
      const args = call?.function?.arguments
      return call?.function && typeof args !== 'string' ? { ...call, function: { ...call.function, arguments: args == null ? '{}' : JSON.stringify(args) } } : call
    })
  }
  const prefix = 'You are AutoClaw. Answer the user directly and concisely.'
  const system = source.findIndex(message => message?.role === 'system')
  if (system >= 0) {
    const first = source[system]
    first.content = Array.isArray(first.content) ? [{ type: 'text', text: prefix }, ...first.content] : `${prefix}\n\n${String(first.content ?? '')}`
  } else source.unshift({ role: 'system', content: prefix })
  return source
}
export function shapeChatBody(input) {
  const body = input && typeof input === 'object' && !Array.isArray(input) ? structuredClone(input) : {}
  delete body.max_tokens; delete body.max_completion_tokens
  if (Object.hasOwn(body, 'tools') && !(Array.isArray(body.tools) && body.tools.length > 0)) { delete body.tools; delete body.tool_choice }
  body.model = nonEmpty(body.model, 256) ?? 'zai_auto'
  body.messages = shapeMessages(body.messages)
  return body
}
export function parseCatalogEntry(raw) {
  if (typeof raw === 'string') return nonEmpty(raw, 256) ? { id: raw.trim(), name: raw.trim(), bare: true } : null
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const id = nonEmpty(raw.id, 256)
  if (!id || (raw.api !== undefined && !['openai-completions', 'anthropic-messages'].includes(raw.api))) return null
  const inputModalities = Array.isArray(raw.input) ? [...new Set(raw.input.filter(value => value === 'text' || value === 'image'))] : null
  const levelsRaw = raw.reasoningLevel ?? raw.reasoningLevels
  const levels = Array.isArray(levelsRaw) ? [...new Set(levelsRaw.filter(value => REASONING_LEVELS.has(value)))] : []
  const factor = Number(raw.creditCostFactor)
  const notice = raw.metadata?.forbiddenNotice
  const description = nonEmpty(notice?.desc ?? notice?.title, 300)
  return { id, name: nonEmpty(raw.name, 2048) ?? id, api: raw.api, reasoning: raw.reasoning === true, image: inputModalities === null ? null : inputModalities.includes('image'), inputModalities, contextWindow: Number.isSafeInteger(raw.contextWindow) && raw.contextWindow >= 1000 ? raw.contextWindow : null, maxOutput: Number.isSafeInteger(raw.maxTokens) && raw.maxTokens > 0 ? raw.maxTokens : null, levels, creditFactor: Number.isFinite(factor) && factor > 0 ? factor : null, forbiddenNotice: description, resetHours: description && /24\s*(?:小时|hours?)/i.test(description) ? 24 : null, gates: raw.metadata?.gates }
}
export function gateHolds(condition, context) {
  if (!condition || typeof condition !== 'object') return true
  if (condition.dimension === 'channel') return Array.isArray(condition.in) ? condition.in.includes(context.channel) : Array.isArray(condition.notIn) ? !condition.notIn.includes(context.channel) : true
  if (condition.dimension === 'clientVersion') return (!condition.gte || String(context.version) >= String(condition.gte)) && (!condition.lt || String(context.version) < String(condition.lt))
  if (condition.dimension === 'entitlement') return false
  if (condition.dimension === 'experiment' || condition.dimension === 'surface') return !Array.isArray(condition.in) && !Array.isArray(condition.bucket)
  return true
}
export function gatedOut(gates, context) {
  return Array.isArray(gates) && gates.some(gate => (gate?.effect === 'hidden' || gate?.effect === 'disabled') && (gate.when?.all ? gate.when.all.every(item => gateHolds(item, context)) : gateHolds(gate, context)))
}
export function modelDescriptor(providerId, entry, accountRef, source = { version: VERSION, source: 'autoclaw catalog', verifiedAt: null, evidenceRef: null }) {
  const fallback = FALLBACK_MODELS[providerId][entry.id] ?? {}
  const inputModalities = entry.inputModalities ?? (entry.image === null || entry.image === undefined
    ? (fallback.image === true ? ['text', 'image'] : ['text'])
    : (entry.image ? ['text', 'image'] : ['text']))
  return { id: `${providerId}/${entry.id}`, name: entry.name ?? fallback.name ?? entry.id, providerId, accountRef, upstreamId: entry.id,
    region: providerId === 'autoclaw-cn' ? 'cn' : 'international', wire: 'openai-chat', operationKinds: ['chat'], contextWindow: entry.contextWindow ?? fallback.contextWindow ?? null,
    maxOutput: entry.maxOutput ?? fallback.maxOutput ?? null, inputModalities, outputModalities: ['text'], tools: true,
    pricing: entry.creditFactor ? { creditFactor: entry.creditFactor, unit: 'credits/request' } : null, source, extensions: { ...(entry.levels?.length ? { reasoningLevels: entry.levels } : {}), ...(entry.forbiddenNotice ? { forbiddenNotice: entry.forbiddenNotice } : {}), ...(entry.resetHours ? { resetHours: entry.resetHours } : {}), ...(Array.isArray(entry.gates) ? { gates: structuredClone(entry.gates) } : {}) } }
}
export function parseCatalog(providerId, payload, accountRef, now = Date.now()) {
  if (!payload || typeof payload !== 'object' || !Array.isArray(payload.models) || payload.models.length === 0 || payload.models.length > 128) return null
  const context = providerId === 'autoclaw-cn' ? { version: CLIENT.domestic.version, channel: 'domestic' } : { version: CLIENT.international.version, channel: 'overseas' }
  const rows = [], seen = new Set()
  for (const raw of payload.models) {
    const entry = parseCatalogEntry(raw)
    if (!entry || seen.has(entry.id)) return null
    seen.add(entry.id)
    if (entry.api === 'anthropic-messages' || gatedOut(entry.gates, context)) continue
    rows.push(modelDescriptor(providerId, entry, accountRef, { version: VERSION, source: 'autoclaw model catalog', verifiedAt: now, evidenceRef: 'autoclaw-catalog' }))
  }
  return rows.length ? rows : null
}
export function parseWallets(providerId, accountRef, data, now = Date.now()) {
  const raw = data?.total_balance
  if (raw === null || raw === undefined || raw === '' || !Number.isFinite(Number(raw))) return { accountRef, fetchedAt: now, state: 'unknown', windows: [], plan: null, credits: null, calls: null, error: null, extensions: { autoclaw: { providerId, reason: 'invalid-total-balance' } } }
  const total = Number(raw)
  const windows = [{ id: 'credits', state: 'known', unit: 'credits', currency: null, used: null, limit: null, remaining: total, resetsAt: null, startsAt: null, endsAt: null }]
  for (const wallet of Array.isArray(data.wallets) ? data.wallets.slice(0, 8) : []) {
    const amount = Number(wallet?.balance)
    if (Number.isFinite(amount) && amount > 0 && Math.round(amount) !== Math.round(total)) windows.push({ id: `wallet-${String(wallet.public_wallet_type ?? wallet.display_name ?? 'other').slice(0, 96)}`, state: 'known', unit: 'credits', currency: null, used: null, limit: null, remaining: amount, resetsAt: null, startsAt: null, endsAt: null })
  }
  return { accountRef, fetchedAt: now, state: 'known', windows, plan: null, credits: total, calls: null, extensions: { autoclaw: { providerId, balanceSource: 'wallets.total_balance' } } }
}
export function parseCheckinResult(data) {
  if (!data || typeof data !== 'object') return { outcome: 'unconfirmed', credit: null, dailyReceipt: null, onboardingReceipt: null, message: '上游签到结果缺失' }
  if (data.success === true) return { outcome: 'claimed', credit: Number.isFinite(Number(data.reward_points)) && Number(data.reward_points) > 0 ? Number(data.reward_points) : null, dailyReceipt: { status: 'claimed', continuousDays: Number.isFinite(Number(data.continuous_days)) ? Number(data.continuous_days) : null }, onboardingReceipt: null, message: '每日签到已领取' }
  if (data.already_completed === true) return { outcome: 'already-done', credit: Number.isFinite(Number(data.reward_points)) && Number(data.reward_points) > 0 ? Number(data.reward_points) : null, dailyReceipt: { status: 'already-done' }, onboardingReceipt: null, message: '今日已签到' }
  return { outcome: 'unconfirmed', credit: null, dailyReceipt: null, onboardingReceipt: null, message: nonEmpty(data.message ?? data.msg, 500) ?? '签到未确认' }
}
export function campaignBreakdown(entries, now = Date.now()) {
  const wallets = new Map()
  let claimed = 0, expired = 0
  for (const entry of Array.isArray(entries) ? entries : []) {
    if (!entry || typeof entry !== 'object') continue
    const metadata = entry.metadata && typeof entry.metadata === 'object' ? entry.metadata : {}
    if (String(entry.wallet_scope ?? metadata.wallet_scope ?? '').toLowerCase() !== 'campaign') continue
    const kind = String(entry.mutation_type ?? '').toLowerCase()
    if (!['credit', 'debit', 'expire'].includes(kind)) continue
    const amount = Number(entry.amount)
    if (!Number.isFinite(amount)) continue
    const id = String(entry.wallet_id ?? '?')
    const wallet = wallets.get(id) ?? { credit: 0, debit: 0, expire: 0, label: '', expiresAt: 0 }
    const expiry = Number(entry.wallet_expires_at)
    if (Number.isFinite(expiry) && expiry > 0) wallet.expiresAt = expiry * 1000
    if (kind === 'credit') {
      wallet.credit += amount; claimed += amount
      wallet.label = String(metadata.description ?? entry.description ?? '').trim().replace(/\s*\+\s*[\d.,]+\s*(?:credits?|积分)?\s*$/i, '').trim() || wallet.label
    } else if (kind === 'debit') wallet.debit += Math.abs(amount)
    else { wallet.expire += Math.abs(amount); expired += Math.abs(amount) }
    wallets.set(id, wallet)
  }
  if (!wallets.size) return null
  let remaining = 0, expiresAt = null, expiresCredits = 0
  const labels = new Set()
  for (const wallet of wallets.values()) {
    const balance = Math.max(0, wallet.credit - wallet.debit - wallet.expire)
    remaining += balance
    if (balance > 0 && wallet.label) labels.add(wallet.label)
    if (!(balance > 0 && wallet.expiresAt > now)) continue
    if (expiresAt === null || wallet.expiresAt < expiresAt) { expiresAt = wallet.expiresAt; expiresCredits = balance }
    else if (wallet.expiresAt === expiresAt) expiresCredits += balance
  }
  return { claimed, expired, remaining, labels: [...labels], expiresAt, expiresCredits }
}
export function parseError(status, body) {
  const rawCode = body?.code ?? body?.error?.code
  const code = typeof rawCode === 'number' && Number.isFinite(rawCode) || typeof rawCode === 'string'
    ? String(rawCode).trim().slice(0, 64) || null
    : null
  const rawMessage = body?.message ?? body?.msg ?? body?.error?.message ?? (typeof body === 'string' ? body : undefined)
  const message = typeof rawMessage === 'string' ? rawMessage.replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, 512) : ''
  if (String(code) === '410000') return { kind: 'expired', status: 401, message: message || 'HTTP 410000', code }
  if (status === 403 && (String(code) === '810000' || /额度|余额不足|用完|用尽|quota|insufficient[_ ]?(balance|credit)|exhausted/i.test(message))) return { kind: 'quota', status: 429, message, code }
  if ((status === 401 || status === 403) && (String(code) === '410004' || /\bbanned\b|封禁|封号|账号异常|账户异常|account (has been |is |was )?(suspended|frozen|disabled|blocked|restricted)|账[号户](已|已被|被)?(冻结|停用|禁用)/i.test(message))) return { kind: 'banned', status: 403, message, code }
  if (status === 413) return { kind: 'too_large', status: 413, message: message || 'HTTP 413', code }
  if (status === 406) return { kind: 'refused', status: 406, message: message || 'HTTP 406', code }
  if (status === 401 || status === 403) return { kind: 'expired', status: 401, message: message || `HTTP ${status}`, code }
  return { kind: 'error', status, message: message || `HTTP ${status}`, code }
}

const SAID_MAX = 400
export function safeReplyText(value, accessToken = '') {
  const raw = typeof value === 'string' ? value : value == null ? '' : JSON.stringify(value)
  const trimmed = raw.trim()
  if (!trimmed) return ''
  let said = ''
  if (/^\s*</.test(trimmed)) {
    said = trimmed.slice(0, 16384).replace(/<(script|style)[^>]*>[\s\S]*?<\/\1>/gi, ' ').replace(/<[^>]*>/g, ' ')
  } else {
    let j
    try { j = JSON.parse(trimmed) } catch {}
    if (j && typeof j === 'object' && !Array.isArray(j)) {
      const words = []
      const add = v => { if (typeof v === 'string' && v.trim()) words.push(v) }
      add(j.message); add(j.msg); add(j.error_description)
      add(typeof j.error === 'string' ? j.error : j.error?.message ?? j.error?.msg)
      const code = j.code ?? j.error_code ?? j.status_code ?? j.base_resp?.status_code ?? j.statusInfo?.code
      if (!words.length && code != null && String(code) !== '0') words.push(`code ${code}`)
      said = words.join('; ') || trimmed.slice(0, 16384)
    } else said = trimmed.slice(0, 16384)
  }
  said = said.replace(/\s+/g, ' ').trim()
  if (accessToken && String(accessToken).length >= 8) said = said.split(String(accessToken)).join('…')
  said = said.replace(/\beyJ[\w-]{6,}\.[\w-]{6,}\.[\w-]*/g, '…').replace(/\b(bearer)\s+[^\s"',;）)]+/gi, '$1 …')
  return said.length > SAID_MAX ? said.slice(0, SAID_MAX).trimEnd() + '…' : said
}

export function expiringSoonest(pages, now = Date.now()) {
  if (!Array.isArray(pages) || pages.length === 0) return null
  const whole = v => typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : null
  const seen = new Map()
  for (const d of pages) {
    if (!d || typeof d !== 'object' || !Array.isArray(d.instances)) return null
    for (const i of d.instances) {
      const id = typeof i?.wallet_id === 'string' ? i.wallet_id.trim() : ''
      const balance = whole(i?.balance), effective = whole(i?.effective_at), expires = whole(i?.expires_at)
      if (!id || balance === null || effective === null || expires === null) return null
      if (!seen.has(id)) seen.set(id, { balance, expires: expires * 1000 })
    }
  }
  let lapseAt = 0, lapsing = 0
  for (const { balance, expires } of seen.values()) {
    if (!(balance > 0) || !(expires > now)) continue
    if (!lapseAt || expires < lapseAt) { lapseAt = expires; lapsing = balance }
    else if (expires === lapseAt) lapsing += balance
  }
  const last = pages[pages.length - 1], more = typeof last.next_page_token === 'string' && last.next_page_token.trim() !== ''
  if (more) {
    const nearest = whole(pages[0].summary?.nearest_expires_at)
    if (nearest === null || (nearest > 0 && nearest * 1000 > now && (!lapseAt || nearest * 1000 < lapseAt))) return null
  }
  return { lapseAt, lapsing }
}

export function mergeCheckinResults(task, card) {
  if (!task) return card ?? { outcome: 'inactive' }
  if (!card) return task
  if (task.outcome === 'unconfirmed') return task
  const rank = { failed: 0, claimed: 1, done: 2, ineligible: 3, inactive: 4 }
  const parts = [task, card].filter(Boolean)
  const outcome = parts.map(p => p.outcome).sort((a, b) => (rank[a] ?? 0) - (rank[b] ?? 0))[0] ?? 'failed'
  let credit
  for (const p of parts) if (p.credit && ['claimed', 'done', 'failed'].includes(p.outcome)) credit = (credit ?? 0) + p.credit
  const streak = task.streak ?? card.streak
  const messages = parts.filter(p => p.message && (p.outcome === 'failed' || p.outcome === 'claimed' || p.outcome === outcome)).map(p => p.message)
  const out = { outcome }
  if (credit) out.credit = credit
  if (streak) out.streak = streak
  if (messages.length) out.message = messages.join(' · ')
  return out
}
