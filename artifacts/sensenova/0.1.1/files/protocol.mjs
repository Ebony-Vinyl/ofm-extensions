export const ID = 'sensenova'
export const PROVIDER = 'sensenova-token-plan'
export const VERSION = '0.1.1'
export const HOST_CONTRACT = 'ofm-sensenova-host/1'
export const ORIGINS = Object.freeze({ console: 'https://platform.sensenova.cn', api: 'https://token.sensenova.cn', iam: 'https://iam.sensecoreapi.cn', signin: 'https://signin.sensecore.cn' })
export const evidence = { version: '0.3.7', source: '@magpie-community/opencode-sensenova-auth at 545c080afdd20d38bc42181e1708f13b64064b82; local static review only', verifiedAt: null }
const emptyInput = { type: 'object', properties: {}, additionalProperties: false }
export const descriptor = {
  id: PROVIDER, name: 'SenseNova Token Plan（商汤）', regions: ['cn'], plans: ['Token Plan'], operationKinds: ['chat', 'responses', 'messages'],
  authMethods: [
    { id: 'browser-pkce', label: '浏览器登录（默认创建 API Key）', kind: 'oauth-pkce', inputSchema: emptyInput, resumable: true, expiresInMs: 480000 },
    { id: 'account-password', label: '控制台账号登录（JWE 无头回退）', kind: 'form', inputSchema: { type: 'object', properties: { username: { type: 'string' }, password: { type: 'string' }, apiKey: { type: 'string' } }, required: ['username', 'password'], additionalProperties: false }, resumable: false },
    { id: 'api-key', label: '仅 API Key（无积分池）', kind: 'api-key', inputSchema: { type: 'object', properties: { apiKey: { type: 'string' } }, required: ['apiKey'], additionalProperties: false }, resumable: false },
  ],
  actions: [], models: [], requiredCapabilities: [], optionalCapabilities: ['sse', 'tools', 'vision', 'reasoning'], evidence,
  extensions: { distribution: 'builtin-20', hostContract: HOST_CONTRACT, refreshLeadMs: 600000, rotating: true, maxConcurrency: 1, realUpstream: 'NOT_RUN' },
}
export function fail(code, extra = {}) { throw Object.assign(new Error(code), { code, ...extra }) }
export const copy = value => structuredClone(value)
export const record = value => value !== null && typeof value === 'object' && !Array.isArray(value)
export function aborted(signal) { if (signal?.aborted) fail('SENSENOVA_CANCELLED') }
export function safe(value) {
  const seen = new Set(); let budget = 100000
  function visit(item, depth) {
    if (--budget < 0 || depth > 64) fail('SENSENOVA_UNSAFE_PAYLOAD')
    if (item === null || ['string', 'boolean'].includes(typeof item) || typeof item === 'number' && Number.isFinite(item)) return
    if (typeof item !== 'object' || seen.has(item)) fail('SENSENOVA_UNSAFE_PAYLOAD')
    const proto = Object.getPrototypeOf(item)
    if (!Array.isArray(item) && proto !== null && (Object.getPrototypeOf(proto) !== null || Object.getOwnPropertyDescriptor(proto, 'constructor')?.value?.name !== 'Object')) fail('SENSENOVA_UNSAFE_PAYLOAD')
    seen.add(item)
    for (const key of Reflect.ownKeys(item)) {
      if (typeof key !== 'string' || ['__proto__', 'constructor', 'prototype'].includes(key)) fail('SENSENOVA_UNSAFE_PAYLOAD')
      if (Array.isArray(item) && key === 'length') continue
      const desc = Object.getOwnPropertyDescriptor(item, key)
      if (!Object.hasOwn(desc, 'value')) fail('SENSENOVA_UNSAFE_PAYLOAD')
      visit(desc.value, depth + 1)
    }
    seen.delete(item)
  }
  visit(value, 0); return value
}
export function exact(input, allowed, required = []) { safe(input); if (!record(input) || Object.keys(input).some(k => !allowed.includes(k)) || required.some(k => !Object.hasOwn(input, k))) fail('SENSENOVA_INVALID_INPUT') }
export function accountKey(ref) {
  exact(ref, ['packageId', 'providerId', 'accountId'], ['packageId', 'providerId', 'accountId'])
  if (ref.packageId !== ID || ref.providerId !== PROVIDER || !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(ref.accountId ?? '')) fail('SENSENOVA_ACCOUNT_SCOPE')
  return JSON.stringify([ref.packageId, ref.providerId, ref.accountId])
}
const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_'
export function base64url(bytes) {
  let result = ''
  for (let i = 0; i < bytes.length; i += 3) {
    const a = bytes[i], b = bytes[i + 1] ?? 0, c = bytes[i + 2] ?? 0
    result += alphabet[a >>> 2] + alphabet[((a & 3) << 4) | (b >>> 4)]
    if (i + 1 < bytes.length) result += alphabet[((b & 15) << 2) | (c >>> 6)]
    if (i + 2 < bytes.length) result += alphabet[c & 63]
  }
  return result
}
function decode64(value) {
  const normalized = value.replace(/=+$/, '').replace(/\+/g, '-').replace(/\//g, '_')
  if (!/^[A-Za-z0-9_-]*$/.test(normalized) || normalized.length % 4 === 1) fail('SENSENOVA_INVALID_ENCODING')
  const out = []; let acc = 0, bits = 0
  for (const ch of normalized) { acc = (acc << 6) | alphabet.indexOf(ch); bits += 6; if (bits >= 8) { bits -= 8; out.push((acc >>> bits) & 255) } }
  return new Uint8Array(out)
}
function digestHex(value, hash) {
  if (typeof hash !== 'function') fail('SENSENOVA_PKCE_PORT_NOT_READY')
  const result = hash(value)
  if (typeof result !== 'string' || !/^[a-f0-9]{64}$/.test(result)) fail('SENSENOVA_HASH_PORT_INVALID')
  return result
}
export function pkcePair(random, hash) {
  if (typeof random !== 'function' || typeof hash !== 'function') fail('SENSENOVA_PKCE_PORT_NOT_READY')
  function bytes(size) { const result = random(size); if (!(result instanceof Uint8Array) || result.length < size) fail('SENSENOVA_RANDOM_PORT_INVALID'); return result.slice(0, size) }
  const verifier = base64url(bytes(48)), hex = digestHex(verifier, hash)
  return { verifier, challenge: base64url(new Uint8Array(hex.match(/../g).map(pair => Number.parseInt(pair, 16)))), state: base64url(bytes(16)) }
}
export function keyPrefix(host, account, hash) { return `magpie-${digestHex(host || 'host', hash).slice(0, 8)}-${digestHex(account || 'account', hash).slice(0, 8)}-` }
export function identityFromTokens(tokens) {
  function claims(token) { try { const parts = String(token ?? '').split('.'); if (parts.length !== 3) return {}; const value = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(decode64(parts[1]))); safe(value); return record(value) ? value : {} } catch (e) { if (e.code === 'SENSENOVA_UNSAFE_PAYLOAD') throw e; return {} } }
  const a = claims(tokens.access_token), b = claims(tokens.id_token)?.id_token ?? {}
  const first = (...values) => values.find(v => typeof v === 'string' && v.trim())?.trim() ?? ''
  return { username: first(a.ext?.username, a.username, b.username, a.preferred_username, a.email), uid: first(a.sub, a.user_id, b.sub, b.user_id) }
}
export function normalizeKey(input) {
  if (typeof input !== 'string') return ''
  const key = input.trim().replace(/^Bearer\s+/i, '').replace(/^["'`]|["'`]$/g, '').trim()
  if (!key) return ''
  if (key.length > 32768 || /[\u0000-\u0020\u007f]/.test(key)) fail('SENSENOVA_INVALID_KEY')
  return key
}
export function authorizeUrl({ challenge, state }, prompt = true) {
  const query = new URLSearchParams({ client_id: 'nova', response_type: 'code', code_challenge: challenge, code_challenge_method: 'S256', redirect_uri: ORIGINS.console, state, scope: 'openid offline offline_access' })
  if (prompt) query.set('prompt', 'login')
  return `${ORIGINS.console}/oauth2/auth?${query}`
}
export function exchangeForm(code, verifier, state, headless = false) {
  const form = new URLSearchParams({ grant_type: 'authorization_code', client_id: 'nova', code, redirect_uri: ORIGINS.console, code_verifier: verifier })
  if (state && !headless) form.set('state', state)
  if (headless) form.set('scope', 'openid offline offline_access')
  return String(form)
}
export function refreshForm(refresh) { return String(new URLSearchParams({ grant_type: 'refresh_token', client_id: 'nova', refresh_token: refresh })) }
export const BROWSER_HINTS = Object.freeze({
  'user-agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/152.0.0.0 Safari/537.36',
  'sec-ch-ua': '"Chromium";v="152", "Not;A=Brand";v="24", "Google Chrome";v="152"', 'sec-ch-ua-mobile': '?0', 'sec-ch-ua-platform': '"Windows"',
  'sec-fetch-site': 'same-origin', 'sec-fetch-mode': 'cors', 'sec-fetch-dest': 'empty',
})
export function allowedLoginUrl(value) {
  try { const url = new URL(value); return url.protocol === 'https:' && !url.username && !url.password && !url.port && !url.hash && /(^|\.)(sensenova\.cn|sensecore\.cn|sensecoreapi\.cn)$/.test(url.hostname) } catch { return false }
}
export function collectCookies(jar, lines, sourceUrl, now = Date.now()) {
  const source = new URL(sourceUrl)
  for (const line of lines ?? []) {
    const [pair, ...attributes] = String(line).split(';'), equal = pair.indexOf('=')
    if (equal < 1) continue
    const name = pair.slice(0, equal).trim(), value = pair.slice(equal + 1).trim()
    if (!/^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/.test(name) || /[\r\n]/.test(value)) continue
    let domain = source.hostname, pathname = '/', expires = null, maxAge, secure = false, hostOnly = true
    for (const attribute of attributes) {
      const [raw, ...rest] = attribute.trim().split('='), key = raw.toLowerCase(), content = rest.join('=').trim()
      if (key === 'domain') { domain = content.replace(/^\./, '').toLowerCase(); hostOnly = false }
      if (key === 'path' && content.startsWith('/')) pathname = content
      if (key === 'secure') secure = true
      if (key === 'max-age' && /^-?\d+$/.test(content)) maxAge = Number(content)
      if (key === 'expires' && Number.isFinite(Date.parse(content))) expires = Date.parse(content)
    }
    if (!domain || source.hostname !== domain && !source.hostname.endsWith('.' + domain) || ['cn', 'com'].includes(domain) && !hostOnly) continue
    if (maxAge !== undefined) expires = maxAge <= 0 ? 0 : now + maxAge * 1000
    const key = JSON.stringify([name, domain, pathname])
    if (expires !== null && expires <= now) jar.delete(key)
    else jar.set(key, { name, value, domain, pathname, expires, secure, hostOnly })
  }
}
export function cookieHeader(jar, targetUrl, now = Date.now()) {
  let url; try { url = new URL(targetUrl) } catch { return '' }
  return [...jar.entries()].filter(([key, c]) => {
    if (c.expires !== null && c.expires <= now) { jar.delete(key); return false }
    return (!c.secure || url.protocol === 'https:') && (url.hostname === c.domain || !c.hostOnly && url.hostname.endsWith('.' + c.domain)) && (url.pathname === c.pathname || url.pathname.startsWith(c.pathname.endsWith('/') ? c.pathname : c.pathname + '/'))
  }).sort(([, a], [, b]) => b.pathname.length - a.pathname.length).map(([, c]) => `${c.name}=${c.value}`).join('; ')
}
const tiers = {
  'sensenova-6.9-flash': ['none', 'low', 'high', 'max'],
  'sensenova-6.8-flash-lite': ['none', 'low', 'medium', 'high', 'max'],
  'sensenova-6.8-flash': ['none', 'low', 'high', 'max'],
  'deepseek-flash': ['none', 'low', 'high', 'max'],
  'glm-5.3': ['low', 'high', 'max'],
  'kimi-k3': ['low', 'medium', 'high', 'max'],
}
const defaultEfforts = ['none', 'low', 'high', 'max']
const measured = { 'deepseek-flash': 393216 }
const responsesModels = new Set(['sensenova-6.9-flash', 'sensenova-6.8-flash-lite', 'deepseek-flash', 'kimi-k3'])
const bootstrap = [
  ['sensenova-6.9-flash', 'SenseNova 6.9 Flash', 1048576, 393216, ['text', 'image']],
  ['sensenova-6.8-flash-lite', 'SenseNova 6.8 Flash Lite', 262144, 65536, ['text', 'image']],
  ['sensenova-6.8-flash', 'SenseNova 6.8 Flash', 1048576, 131072, ['text', 'image']],
  ['deepseek-flash', 'DeepSeek V4.1 Flash', 1048576, 393216, ['text', 'image', 'video']],
  ['glm-5.3', 'GLM-5.3', 1048576, 131072, ['text']],
  ['kimi-k3', 'Kimi K3', 1048576, 131072, ['text', 'image']],
]
const curated = new Set([...Object.keys(tiers), 'sensenova-u1.6-lite'])
const positive = v => Number.isSafeInteger(Number(v)) && Number(v) > 0 ? Number(v) : null
export function modelsFromCatalog(payload, accountRef, covered = null, protocol = 'chat', fallback = false) {
  accountKey(accountRef); safe(payload)
  const rows = Array.isArray(payload) ? payload : payload?.data ?? payload?.models
  if (!Array.isArray(rows)) fail('SENSENOVA_CATALOG_INVALID')
  const accepted = covered === null ? null : new Set(covered), models = new Map()
  const wire = protocol === 'responses' ? 'openai-responses' : protocol === 'anthropic' ? 'anthropic-messages' : 'openai-chat'
  for (const r of rows) {
    if (!record(r) || typeof r.id !== 'string' || !r.id || r.id.length > 256 || r.id === 'deepseek-v4.1-flash' || accepted && !accepted.has(r.id)) continue
    if (protocol === 'responses' && !responsesModels.has(r.id)) continue
    if (Array.isArray(r.businesses) && r.businesses.length && !r.businesses.includes('tokenplan')) continue
    const output = Array.isArray(r.output_modalities) ? r.output_modalities.filter(x => typeof x === 'string') : ['text']
    if (!output.includes('text')) continue
    const known = curated.has(r.id), seed = bootstrap.find(row => row[0] === r.id)
    const input = (Array.isArray(r.input_modalities) ? r.input_modalities.filter(x => typeof x === 'string') : (seed ? seed[4] : ['text'])).filter(m => wire === 'openai-chat' || m !== 'video')
    const hasFeatures = Array.isArray(r.supported_features), invalidFeatures = r.supported_features !== undefined && !hasFeatures
    const features = hasFeatures ? r.supported_features : []
    const explicitReasoning = typeof r.reasoning === 'boolean' ? r.reasoning : null
    const explicitTools = typeof r.supports_tools === 'boolean' ? r.supports_tools : typeof r.supportsTools === 'boolean' ? r.supportsTools : null
    const reasoning = explicitReasoning !== null ? explicitReasoning : invalidFeatures ? false : hasFeatures ? features.includes('reasoning') : known ? tiers[r.id] !== undefined : true
    const tools = explicitTools !== null ? explicitTools : invalidFeatures ? false : hasFeatures ? features.includes('tools') : true
    const baseEfforts = invalidFeatures ? [] : (tiers[r.id] ?? defaultEfforts)
    const efforts = reasoning ? baseEfforts.filter(e => protocol === 'responses' ? e === 'none' : protocol === 'anthropic' ? !['minimal', 'xhigh'].includes(e) : true) : []
    models.set(r.id, { id: r.id, name: typeof r.name === 'string' && r.name ? r.name.slice(0, 200) : r.id, providerId: PROVIDER, accountRef: copy(accountRef), upstreamId: r.id, region: 'cn', wire, operationKinds: [protocol === 'responses' ? 'responses' : protocol === 'anthropic' ? 'messages' : 'chat'], contextWindow: positive(r.context_length), maxOutput: measured[r.id] ?? positive(r.max_output_length), inputModalities: input.length ? input : ['text'], outputModalities: output, tools, pricing: null, source: copy(evidence), extensions: { fallback, reasoning, reasoningEfforts: [...efforts], measuredOutput: Object.hasOwn(measured, r.id) ? { date: '2026-10-29', source: 'upstream-reported measurement; OFM NOT_RUN' } : null } })
  }
  return [...models.values()]
}
export function fallbackModels(accountRef, protocol = 'chat') { return modelsFromCatalog(bootstrap.map(([id, name, context_length, max_output_length, input_modalities]) => ({ id, name, context_length, max_output_length, input_modalities, output_modalities: ['text'], supported_features: ['tools', 'reasoning'] })), accountRef, null, protocol, true) }
export function poolList(raw) {
  safe(raw)
  const pools = raw?.data?.pools ?? raw?.pools
  if (!Array.isArray(pools)) fail('SENSENOVA_POOLS_UNAVAILABLE')
  return pools.filter(record)
}
const amount = value => value === undefined || value === null || String(value).trim() === '' || !Number.isFinite(Number(value)) ? null : Math.max(0, Number(value))
export function unknownUsage(accountRef, fetchedAt, reason) { accountKey(accountRef); return { accountRef: copy(accountRef), fetchedAt, state: 'unknown', windows: [{ id: 'quota-unknown', state: 'unknown', unit: 'credits', used: null, limit: null, remaining: null, resetsAt: null }], plan: null, credits: null, calls: null, extensions: { reason } } }
export function usageFromPools(payload, accountRef, fetchedAt) {
  accountKey(accountRef)
  const dedicated = p => ['dedicated', 'flash'].includes(String(p.pool_type).toLowerCase()) || /flash|专属/i.test(p.name ?? '')
  const pools = [...poolList(payload)].sort((a, b) => Number(dedicated(a)) - Number(dedicated(b)))
  const dedicatedIds = [...new Set(pools.filter(dedicated).flatMap(p => Array.isArray(p.model_ids) && p.model_ids.length ? p.model_ids : ['sensenova-6.8-flash-lite']))]
  const windows = [], scopes = []; let credits = null, expiry = null
  for (const pool of pools) {
    for (const key of ['window_5h', 'window_7d']) {
      const w = pool[key], limit = amount(w?.limit), used = amount(w?.used), remaining = amount(w?.remaining)
      if (!(limit > 0) || used === null && remaining === null) continue
      const count = used ?? Math.max(0, limit - remaining), id = `pool-${windows.length}`, reset = amount(w.reset_at)
      windows.push({ id, state: 'known', unit: 'credits', used: count, limit, remaining: Math.max(0, limit - count), resetsAt: reset > 0 && Number.isSafeInteger(reset * 1000) ? reset * 1000 : null })
      scopes.push({ id, name: pool.name ?? null, spanSeconds: key === 'window_5h' ? 18000 : 604800, usedPercent: count / limit * 100, models: pool.model_ids ?? (dedicated(pool) ? ['sensenova-6.8-flash-lite'] : []), notModels: dedicated(pool) ? [] : dedicatedIds })
    }
    const grant = amount(pool.grant_balance), expires = amount(pool.nearest_grant_expiry)
    if (grant > 0) { credits = (credits ?? 0) + grant; if (expires > 0 && (expiry === null || expires * 1000 < expiry)) expiry = expires * 1000 }
  }
  const result = { accountRef: copy(accountRef), fetchedAt, state: 'known', windows, plan: payload?.data?.plan?.name ?? payload?.plan?.name ?? 'Token Plan', credits, calls: null, extensions: { scopes, grantsExpireAt: expiry } }
  if (pools.length && !windows.length && credits === null) return { ...unknownUsage(accountRef, fetchedAt, 'No observed usage amounts'), plan: result.plan }
  return result
}
export function prepareRequest(request, context = {}) {
  aborted(context.signal); safe(request)
  if (!record(request) || !['chat', 'responses', 'messages'].includes(request.kind)) fail('SENSENOVA_OPERATION_UNSUPPORTED')
  if (!/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(request.requestId ?? '') || typeof request.modelId !== 'string' || !request.modelId.trim() || request.modelId.length > 256) fail('SENSENOVA_INVALID_INPUT')
  if (accountKey(request.accountRef) !== accountKey(context.accountRef ?? request.accountRef)) fail('SENSENOVA_ACCOUNT_SCOPE')
  const ref = request.extensions?.ofmCredentialRef
  if (!record(ref) || typeof ref.id !== 'string' || !ref.id || !Number.isSafeInteger(ref.revision) || ref.revision < 1 || context.credentialRef && JSON.stringify(ref) !== JSON.stringify(context.credentialRef)) fail('SENSENOVA_CREDENTIAL_REQUIRED')
  const common = ['model', 'stream', 'temperature', 'top_p', 'max_tokens', 'stop', 'tools', 'tool_choice', 'metadata']
  const allowed = request.kind === 'chat' ? [...common, 'messages', 'reasoning', 'reasoning_effort', 'max_completion_tokens', 'stream_options', 'response_format', 'parallel_tool_calls', 'seed', 'presence_penalty', 'frequency_penalty', 'user', 'logprobs', 'top_logprobs', 'n', 'service_tier'] : request.kind === 'responses' ? [...common, 'input', 'instructions', 'reasoning', 'max_output_tokens', 'text', 'previous_response_id', 'store', 'include', 'parallel_tool_calls', 'truncation', 'user', 'service_tier'] : [...common, 'messages', 'system', 'thinking', 'output_config', 'stop_sequences', 'top_k']
  exact(request.input, allowed, [request.kind === 'responses' ? 'input' : 'messages'])
  if (request.kind !== 'responses' && !Array.isArray(request.input.messages) || request.input.stream !== undefined && typeof request.input.stream !== 'boolean' || request.input.model !== undefined && request.input.model !== request.modelId) fail('SENSENOVA_INVALID_INPUT')
  const wire = request.kind === 'chat' ? 'openai-chat' : request.kind === 'responses' ? 'openai-responses' : 'anthropic-messages'
  if (request.protocol && ![wire, request.kind].includes(request.protocol)) fail('SENSENOVA_PROTOCOL_UNSUPPORTED')
  return { requestId: request.requestId, transport: request.input.stream === false ? 'http' : 'sse', url: ORIGINS.api + '/v1/' + (request.kind === 'chat' ? 'chat/completions' : request.kind), method: 'POST', headers: { 'content-type': 'application/json', accept: request.input.stream === false ? 'application/json' : 'text/event-stream', ...(request.kind === 'messages' ? { 'anthropic-version': '2023-06-01' } : {}) }, body: { ...copy(request.input), model: request.modelId, stream: request.input.stream ?? true }, credentialRef: copy(ref), responseProtocol: wire }
}
async function* frames(source, signal) {
  let buffer = '', byteCount = 0
  const decoder = new TextDecoder('utf-8', { fatal: true })
  function parseFrame(text) {
    const data = text.split('\n').filter(s => s.startsWith('data:')).map(s => s.slice(5).trimStart()).join('\n')
    if (!data) return null
    if (data === '[DONE]') return data
    try { const result = JSON.parse(data); safe(result); return result } catch (e) { if (e.code) throw e; fail('SENSENOVA_FRAME_INVALID') }
  }
  for await (const chunk of source) {
    aborted(signal)
    if (record(chunk) && !ArrayBuffer.isView(chunk)) { safe(chunk); yield chunk; continue }
    const text = typeof chunk === 'string' ? chunk : decoder.decode(chunk, { stream: true })
    byteCount += text.length; if (byteCount > 16 * 1024 * 1024) fail('SENSENOVA_RESPONSE_TOO_LARGE')
    buffer += text
    buffer = buffer.replace(/\r\n/g, '\n')
    let end
    while ((end = buffer.indexOf('\n\n')) >= 0) { const parsed = parseFrame(buffer.slice(0, end)); buffer = buffer.slice(end + 2); if (parsed !== null) yield parsed }
  }
  buffer += decoder.decode()
  if (buffer.trim()) {
    if (buffer.trim().startsWith('{')) { let parsed; try { parsed = JSON.parse(buffer) } catch { fail('SENSENOVA_FRAME_INVALID') }; safe(parsed); yield parsed }
    else { const parsed = parseFrame(buffer); if (parsed !== null) yield parsed }
  }
}
export async function* responseEvents(source, { requestId, accountRef, wire = 'openai-chat', signal } = {}) {
  accountKey(accountRef)
  let sequence = 0, finish = null, done = false
  const calls = new Map()
  for await (const frame of frames(source, signal)) {
    aborted(signal)
    if (frame === '[DONE]') { if (done || wire !== 'openai-chat' || finish === null) fail('SENSENOVA_INVALID_TERMINATOR'); done = true; continue }
    if (done) fail('SENSENOVA_DUPLICATE_FINISH')
    if (frame.error || frame.type === 'error' || ['response.failed', 'response.incomplete'].includes(frame.type)) { yield { requestId, sequence: sequence++, type: 'error', error: { code: 'SENSENOVA_UPSTREAM_FAILED', message: 'SENSENOVA_UPSTREAM_FAILED', stage: 'request', retryable: false } }; return }
    const outputs = []
    function end(reason) { if (finish !== null) fail('SENSENOVA_DUPLICATE_FINISH'); finish = reason || 'stop' }
    function delta(type, text) { if (typeof text === 'string' && text) { if (finish !== null) fail('SENSENOVA_DATA_AFTER_FINISH'); outputs.push({ type, payload: { text } }) } }
    if (wire === 'openai-chat') {
      for (const choice of frame.choices ?? []) {
        if (choice.index && choice.index !== 0) continue
        const message = choice.delta ?? choice.message ?? {}
        delta('text', message.content); delta('reasoning', message.reasoning_content ?? message.reasoning)
        for (const c of message.tool_calls ?? []) {
          const key = c.index ?? c.id, old = calls.get(key) ?? { id: c.id, name: '', arguments: '' }
          if (c.id) old.id = c.id
          old.name += c.function?.name ?? ''; old.arguments += c.function?.arguments ?? ''; calls.set(key, old)
        }
        if (choice.finish_reason !== undefined && choice.finish_reason !== null) end(choice.finish_reason)
      }
    } else if (wire === 'openai-responses') {
      if (frame.type === 'response.output_text.delta') delta('text', frame.delta)
      if (['response.reasoning_text.delta', 'response.reasoning_summary_text.delta'].includes(frame.type)) delta('reasoning', frame.delta)
      if (frame.type === 'response.output_item.added' && frame.item?.type === 'function_call') calls.set(frame.output_index, { id: frame.item.call_id ?? frame.item.id, name: frame.item.name, arguments: frame.item.arguments ?? '' })
      if (frame.type === 'response.function_call_arguments.delta') { const call = calls.get(frame.output_index); if (!call) fail('SENSENOVA_TOOL_SEQUENCE'); call.arguments += frame.delta ?? '' }
      if (frame.type === 'response.completed' || frame.object === 'response' && frame.status === 'completed') { if (frame.output) for (const item of frame.output) for (const content of item.content ?? []) delta('text', content.text); end('stop') }
    } else if (wire === 'anthropic-messages') {
      if (frame.type === 'content_block_start' && frame.content_block?.type === 'tool_use') calls.set(frame.index, { id: frame.content_block.id, name: frame.content_block.name, arguments: '' })
      if (frame.type === 'content_block_delta') {
        delta('text', frame.delta?.text); delta('reasoning', frame.delta?.thinking)
        if (frame.delta?.type === 'input_json_delta') { const call = calls.get(frame.index); if (!call) fail('SENSENOVA_TOOL_SEQUENCE'); call.arguments += frame.delta.partial_json ?? '' }
      }
      if (frame.type === 'message_stop') end('stop')
      if (frame.type === 'message') { for (const content of frame.content ?? []) { if (content.type === 'text') delta('text', content.text); if (content.type === 'tool_use') calls.set(content.id, { id: content.id, name: content.name, arguments: JSON.stringify(content.input) }) }; if (frame.stop_reason) end(frame.stop_reason) }
    } else fail('SENSENOVA_PROTOCOL_UNSUPPORTED')
    for (const event of outputs) yield { requestId, sequence: sequence++, ...event }
    const usage = frame.usage ?? frame.response?.usage
    if (record(usage)) yield { requestId, sequence: sequence++, type: 'usage', usage: { accountRef: copy(accountRef), fetchedAt: null, state: 'unknown', windows: [], plan: null, credits: null, calls: null, extensions: { tokenUsage: copy(usage) } } }
  }
  aborted(signal)
  if (finish === null) fail('SENSENOVA_STREAM_TRUNCATED')
  for (const call of calls.values()) {
    if (typeof call.id !== 'string' || !call.id || typeof call.name !== 'string' || !call.name) fail('SENSENOVA_TOOL_INCOMPLETE')
    let args; try { args = JSON.parse(call.arguments || '{}') } catch { fail('SENSENOVA_TOOL_INCOMPLETE') }; safe(args)
    yield { requestId, sequence: sequence++, type: 'tool-call', payload: { id: call.id, name: call.name, arguments: JSON.stringify(args) } }
  }
  yield { requestId, sequence: sequence++, type: 'finish', reason: calls.size ? 'tool_calls' : finish }
}
