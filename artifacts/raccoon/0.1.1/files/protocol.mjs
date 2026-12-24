// Independently authored protocol/DTO functions. No IO, Node imports, credentials
// authority, source implementation, model defaults, or ambient host capability.
import { PACKAGE_ID, SOURCE_VERSION } from './descriptors.mjs'

export class RaccoonError extends Error {
  constructor(code, { status, retryable = false, message = code } = {}) { super(message); this.name = 'RaccoonError'; this.code = code; this.retryable = retryable; if (status !== undefined) this.status = status }
}
export const ACCOUNT_RESTRICTED_MESSAGE = '账号暂时受限，请等待上游解除限制后再试（200109）'
export function isAccountRestricted(value, depth = 0) {
  if (depth > 6) return false
  if (typeof value === 'string') {
    try { return isAccountRestricted(JSON.parse(value), depth + 1) } catch { return false }
  }
  if (!record(value)) return false
  if (String(value.code) === '200109') return true
  return ['error', 'data', 'details', 'message', 'msg'].some(key => isAccountRestricted(value[key], depth + 1))
}
export function throwIfAccountRestricted(value, status) {
  if (isAccountRestricted(value)) throw new RaccoonError('RACCOON_ACCOUNT_RESTRICTED', { status, message: ACCOUNT_RESTRICTED_MESSAGE })
}
export const fail = code => { throw new RaccoonError(code) }
export const record = value => value !== null && typeof value === 'object' && !Array.isArray(value)
export const copy = value => JSON.parse(JSON.stringify(value))
export function exact(value, keys, required = []) {
  if (!record(value) || Object.keys(value).some(key => !keys.includes(key)) || required.some(key => !Object.hasOwn(value, key))) fail('RACCOON_INVALID_INPUT')
  return value
}
export function aborted(signal) { if (signal?.aborted) fail('RACCOON_CANCELLED') }
export function finite(value) {
  if (typeof value !== 'number' && !(typeof value === 'string' && /^\d+(?:\.\d+)?$/.test(value.trim()))) return null
  const number = Number(value)
  return Number.isFinite(number) && number >= 0 ? number : null
}
export function timestamp(value) { const n = typeof value === 'number' ? value : typeof value === 'string' ? Date.parse(value) : NaN; return Number.isFinite(n) && n >= 0 ? Math.floor(n) : null }
export function accountKey(ref) {
  exact(ref, ['packageId', 'providerId', 'accountId'], ['packageId', 'providerId', 'accountId'])
  if (ref.packageId !== PACKAGE_ID || ref.providerId !== PACKAGE_ID || !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(ref.accountId)) fail('RACCOON_ACCOUNT_SCOPE')
  return JSON.stringify([ref.packageId, ref.providerId, ref.accountId])
}
export function unwrap(payload) {
  if (!record(payload)) fail('RACCOON_INVALID_RESPONSE')
  throwIfAccountRestricted(payload)
  if (Object.hasOwn(payload, 'code') && payload.code !== 0) {
    if ([200001, 200003].includes(payload.code)) throw new RaccoonError('RACCOON_AUTH_EXPIRED', { status: 401 })
    if (payload.code === 200035) fail('RACCOON_CODE_EXPIRED')
    // Raccoon refuses the model service itself with 200114 (HTTP 403): it is not the 429
    // family, so no account is rested for it, and the vendor's own words are kept
    // (magpie raccoon 0.1.44). The message says which side refused.
    if (payload.code === 200114) {
      const said = typeof payload.msg === 'string' && payload.msg.trim() ? payload.msg.trim().slice(0, 300) : typeof payload.message === 'string' && payload.message.trim() ? payload.message.trim().slice(0, 300) : '当前请求无权访问模型服务'
      throw new RaccoonError('RACCOON_MODEL_SERVICE_REFUSED', { status: 403, message: `上游拒绝模型服务（200114）：${said}` })
    }
    fail('RACCOON_UPSTREAM_REJECTED')
  }
  const data = Object.hasOwn(payload, 'data') ? payload.data : payload
  if (!record(data)) fail('RACCOON_INVALID_RESPONSE')
  return data
}
export function configuration(value = {}) {
  exact(value, ['mainOrigin', 'authBase', 'llmBase', 'approvedOrigins', 'platform', 'catalogueTtlMs', 'deriveQuotaLimits'])
  const approved = value.approvedOrigins ?? ['https://xiaohuanxiong.com']
  if (!Array.isArray(approved) || !approved.length || approved.some(origin => { try { const u = new URL(origin); return u.origin !== origin || u.protocol !== 'https:' } catch { return true } })) fail('RACCOON_INVALID_CONFIGURATION')
  function url(input, originOnly = false) {
    let parsed; try { parsed = new URL(input) } catch { fail('RACCOON_INVALID_CONFIGURATION') }
    if (!approved.includes(parsed.origin) || parsed.protocol !== 'https:' || parsed.username || parsed.password || parsed.search || parsed.hash || originOnly && parsed.pathname !== '/') fail('RACCOON_INVALID_CONFIGURATION')
    return parsed.href.replace(/\/+$/, '')
  }
  const mainOrigin = url(value.mainOrigin ?? 'https://xiaohuanxiong.com', true)
  const catalogueTtlMs = value.catalogueTtlMs ?? 600000
  if (!Number.isSafeInteger(catalogueTtlMs) || catalogueTtlMs < 1 || catalogueTtlMs > 3600000 || value.deriveQuotaLimits !== undefined && typeof value.deriveQuotaLimits !== 'boolean') fail('RACCOON_INVALID_CONFIGURATION')
  return Object.freeze({ mainOrigin, authBase: url(value.authBase ?? `${mainOrigin}/api/web/auth/v1`), llmBase: url(value.llmBase ?? `${mainOrigin}/api/web/llm/v2`), approvedOrigins: [...approved], platform: value.platform ?? 'unknown', catalogueTtlMs, deriveQuotaLimits: value.deriveQuotaLimits ?? true })
}

const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'
export function tokenClaims(value) {
  if (typeof value !== 'string' || value.length > 32768) fail('RACCOON_INVALID_TOKEN')
  const token = value.trim().replace(/^Bearer\s+/i, '')
  const parts = token.split('.')
  if (parts.length !== 3 || parts.some(part => !part || !/^[A-Za-z0-9_-]+$/.test(part))) fail('RACCOON_INVALID_TOKEN')
  const encoded = parts[1].replaceAll('-', '+').replaceAll('_', '/')
  if (encoded.length % 4 === 1) fail('RACCOON_INVALID_TOKEN')
  let bits = 0, accumulator = 0; const bytes = []
  for (const char of encoded) { accumulator = (accumulator << 6) | alphabet.indexOf(char); bits += 6; if (bits >= 8) { bits -= 8; bytes.push((accumulator >>> bits) & 255) } }
  let claims; try { claims = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(new Uint8Array(bytes))) } catch { fail('RACCOON_INVALID_TOKEN') }
  if (!record(claims)) fail('RACCOON_INVALID_TOKEN')
  let subject = ''
  for (const key of ['sid', 'iss']) if (typeof claims[key] === 'string' && /^(?:0x)?[a-fA-F0-9]{1,128}$/.test(claims[key])) { subject = BigInt(`0x${claims[key].replace(/^0x/, '')}`).toString(); break }
  if (!subject) for (const key of ['sub', 'id', 'user_id']) if (typeof claims[key] === 'string' && claims[key].trim().length <= 256) { subject = claims[key].trim(); if (subject) break }
  const name = typeof claims.name === 'string' ? claims.name.trim().slice(0, 256) : ''
  const exp = finite(claims.exp), expiresAt = exp !== null && exp > 0 && Number.isSafeInteger(exp * 1000) ? exp * 1000 : null
  return { token, subject, name, expiresAt, identityVerified: false }
}
export function maskPhone(value) {
  if (typeof value !== 'string') return null
  let digits = value.replace(/\D/g, '')
  if (digits.startsWith('0086') && digits.length >= 15) digits = digits.slice(4)
  else if (digits.startsWith('86') && digits.length >= 13) digits = digits.slice(2)
  return digits.length === 11 ? `${digits.slice(0, 3)}****${digits.slice(-4)}` : null
}
export function parseManual(input, expectedState) {
  exact(input, ['format', 'value'], ['format', 'value'])
  if (typeof input.value !== 'string' || input.value.length > 65536) fail('RACCOON_INVALID_INPUT')
  if (input.format === 'callback-url') {
    let url; try { url = new URL(input.value.trim()) } catch { fail('RACCOON_CALLBACK_MISMATCH') }
    if (url.protocol !== 'office-raccoon:' || url.hostname !== 'auth' || url.pathname !== '/callback' || url.username || url.password || url.port || url.hash || url.searchParams.getAll('state').length !== 1 || !expectedState || url.searchParams.get('state') !== expectedState || url.searchParams.getAll('code').length !== 1 || !url.searchParams.get('code') || url.searchParams.get('code').length > 4096 || url.searchParams.has('error')) fail('RACCOON_CALLBACK_MISMATCH')
    return { code: url.searchParams.get('code') }
  }
  if (input.format === 'access-token') return { access: tokenClaims(input.value).token, refresh: '' }
  if (input.format !== 'token-pair') fail('RACCOON_INVALID_INPUT')
  let value; try { value = JSON.parse(input.value) } catch { fail('RACCOON_INVALID_INPUT') }
  exact(value, ['access_token', 'accessToken', 'refresh_token', 'refreshToken'])
  if (Object.hasOwn(value, 'access_token') && Object.hasOwn(value, 'accessToken') || Object.hasOwn(value, 'refresh_token') && Object.hasOwn(value, 'refreshToken')) fail('RACCOON_INVALID_INPUT')
  const access = tokenClaims(value.access_token ?? value.accessToken).token
  const refresh = value.refresh_token ?? value.refreshToken ?? ''
  if (typeof refresh !== 'string' || refresh.length > 32768) fail('RACCOON_INVALID_INPUT')
  return { access, refresh: refresh.trim() }
}

export function modelsFromCatalogue(payload, { accountRef, fetchedAt, origin }) {
  accountKey(accountRef)
  const data = unwrap(payload)
  if (!Array.isArray(data.categories)) fail('RACCOON_INVALID_CATALOGUE')
  const byId = new Map()
  for (const category of data.categories) {
    if (!record(category) || !Array.isArray(category.models)) fail('RACCOON_INVALID_CATALOGUE')
    for (const item of category.models) {
      if (!record(item)) fail('RACCOON_INVALID_CATALOGUE')
      const id = typeof (item.name ?? item.model_name) === 'string' ? (item.name ?? item.model_name).trim() : ''
      if (!id || id.length > 256) fail('RACCOON_INVALID_CATALOGUE')
      const tags = Array.isArray(item.tags) ? item.tags.filter(value => typeof value === 'string').map(value => value.toLowerCase()) : []
      const image = tags.some(tag => ['vision', 'image', 'image-understanding'].includes(tag))
      const context = finite(item.context_window ?? item.contextWindow ?? item.params?.context_window ?? item.params?.contextWindow)
      const output = finite(item.max_tokens ?? item.maxTokens ?? item.params?.max_tokens ?? item.params?.maxTokens)
      const base = finite(item.billing_multiplier), effective = finite(item.billing_effective_multiplier)
      const model = { id, name: String(item.display_name ?? item.description ?? id).slice(0, 200) || id, providerId: PACKAGE_ID, accountRef: copy(accountRef), upstreamId: id, region: null, wire: 'openai-chat', operationKinds: ['chat'], contextWindow: context && Number.isSafeInteger(context) ? context : null, maxOutput: output && Number.isSafeInteger(output) ? output : null, inputModalities: image ? ['text', 'image'] : ['text'], outputModalities: ['text'], tools: typeof item.tool_call === 'boolean' ? item.tool_call : null, pricing: null,
        source: { version: SOURCE_VERSION, source: `${origin}/model_catalog`, verifiedAt: fetchedAt }, extensions: { raccoon: { tags, reasoning: tags.includes('reasoning') ? true : null, creditMultiplier: effective ?? base, originalCreditMultiplier: base, limitedFree: (effective ?? base) === 0, billingStatus: typeof item.billing_status === 'string' ? item.billing_status.slice(0, 128) : null, capabilityValidation: 'SOURCE_DECLARATION_REAL_BEHAVIOR_NOT_RUN' } } }
      if (byId.has(id) && JSON.stringify(byId.get(id)) !== JSON.stringify(model)) fail('RACCOON_CONFLICTING_MODEL')
      byId.set(id, model)
    }
  }
  if (!byId.size) fail('RACCOON_EMPTY_CATALOGUE')
  return [...byId.values()]
}

export function beijingDay(now) { return new Date(now + 28800000).toISOString().slice(0, 10) }
export function billRecords(payload) {
  const data = unwrap(payload)
  if (!Array.isArray(data.items) || data.items.length > 10000) fail('RACCOON_INVALID_BILLS')
  const seen = new Map()
  for (const item of data.items) {
    if (!record(item)) fail('RACCOON_INVALID_BILLS')
    const points = finite(item.points)
    if (points === null || points <= 0) continue
    const rawKey = item.bill_id ?? item.biz_id
    const id = typeof rawKey === 'string' || typeof rawKey === 'number' ? String(rawKey) : JSON.stringify([item.created_at ?? null, points, item.event_name ?? null])
    if (!id || id.length > 512) fail('RACCOON_INVALID_BILLS')
    const row = { id, points, kind: typeof item.biz_type === 'string' ? item.biz_type : '', expiresAt: timestamp(item.expire_at), createdAt: timestamp(item.created_at) }
    if (seen.has(id) && JSON.stringify(seen.get(id)) !== JSON.stringify(row)) fail('RACCOON_CONFLICTING_BILL')
    seen.set(id, row)
  }
  return { items: [...seen.values()], complete: data.has_more === false ? true : data.has_more === true ? false : null }
}
export function usageFromObservations({ balance, balanceSource, entitlement, bills, accountRef, now, previousTop = null, grantFingerprint, deriveLimits = true }) {
  accountKey(accountRef)
  const data = unwrap(balance), available = finite(data.available_points), daily = finite(data.daily_points)
  if (available === null) fail('RACCOON_INVALID_BALANCE')
  let plan = null, planExpiresAt = null
  if (entitlement) {
    const e = unwrap(entitlement), selected = record(e.office) ? e.office : record(e.code) ? e.code : null
    if (selected && typeof selected.pro_enable === 'boolean') { plan = selected.pro_enable ? String(selected.active_plan?.type ?? selected.plan_type ?? 'Pro') : 'Free'; if (plan === 'none' || !plan) plan = 'Pro'; planExpiresAt = timestamp(selected.pro_expired_time ?? selected.active_plan?.subscription_expired_at) }
  }
  const rows = bills?.items ?? [], live = rows.filter(row => row.expiresAt === null || row.expiresAt > now), expired = rows.filter(row => row.expiresAt !== null && row.expiresAt <= now).sort((a, b) => b.expiresAt - a.expiresAt)
  let billTotal = live.reduce((sum, row) => sum + row.points, 0)
  for (const row of expired) { if (billTotal >= available) break; billTotal += row.points }
  let total = billTotal > 0 && billTotal >= available ? billTotal : null, totalSource = total === null ? 'unknown' : 'bill-derived', top = null
  if (billTotal > 0 && available > billTotal && available - billTotal <= available / 10) {
    const old = previousTop?.fingerprint === grantFingerprint ? finite(previousTop.top) : null
    total = Math.max(available, old ?? 0); top = { fingerprint: grantFingerprint, top: total }; totalSource = 'observed-top'
  }
  const future = rows.filter(row => row.expiresAt !== null && row.expiresAt > now), dailyRows = future.filter(row => row.kind === 'daily_grant'), windowMeta = {}, windows = []
  function expiry(list, remaining) { const at = list.length ? Math.min(...list.map(row => row.expiresAt)) : null; return { grantExpiresAt: at, expiringCredits: at === null ? null : Math.min(remaining, list.filter(row => row.expiresAt === at).reduce((sum, row) => sum + row.points, 0)) } }
  if (daily !== null && daily > 0) {
    const limit = deriveLimits ? Math.max(2100, daily, dailyRows.reduce((sum, row) => sum + row.points, 0)) : null
    windows.push({ id: 'daily-pool', state: 'known', unit: 'credits', used: limit === null ? null : limit - daily, limit, remaining: daily, resetsAt: null })
    windowMeta['daily-pool'] = { routingRole: 'primary', limitSource: deriveLimits ? 'source-derived-300-per-day-seven-day-policy' : 'unknown', ...expiry(dailyRows, daily) }
  }
  windows.push({ id: 'credits', state: 'known', unit: 'credits', used: deriveLimits && total !== null ? total - available : null, limit: deriveLimits ? total : null, remaining: available, resetsAt: null })
  windowMeta.credits = { routingRole: windows.length > 1 ? 'display-only' : 'primary', aside: windows.length > 1, totalSource: deriveLimits ? totalSource : 'unknown', ...expiry(future, available) }
  const snapshot = { accountRef: copy(accountRef), fetchedAt: now, state: 'known', windows, plan, credits: available, calls: null, extensions: { raccoon: { balanceSource, dailyPointsObserved: daily, billsComplete: bills?.complete ?? null, planExpiresAt, windowMeta, estimatesAreNotVendorLimits: true } } }
  return { snapshot, top }
}
export function todayBills(bills, day) { return bills.items.filter(row => row.createdAt !== null && beijingDay(row.createdAt) === day && ['', 'daily_grant', 'reward_grant'].includes(row.kind)) }
export function reconcileCheckin({ before, after, day, onboarding }) {
  const prior = before ? todayBills(before, day) : null, current = after ? todayBills(after, day) : null
  const fresh = prior && current ? current.filter(row => !prior.some(old => old.id === row.id)) : null
  let credit = fresh ? fresh.reduce((sum, row) => sum + row.points, 0) : 0
  if (onboarding?.granted === true && onboarding.points !== null && !(fresh?.some(row => row.kind === 'reward_grant'))) credit += onboarding.points
  const beforeComplete = before?.complete === true, afterComplete = after?.complete === true
  const completeEvidence = beforeComplete && afterComplete
  const uncertain = !prior || !current || !completeEvidence || !onboarding?.settled || onboarding?.granted === true && onboarding.points === null && !fresh?.some(row => row.kind === 'reward_grant')
  return { outcome: uncertain ? 'unconfirmed' : credit > 0 ? 'claimed' : prior.length ? 'already-done' : 'unconfirmed', credit: uncertain ? null : credit, observedNewBillCount: fresh?.length ?? null, knownCredit: credit, dailyReceipt: { newBillIds: fresh?.filter(row => row.kind !== 'reward_grant').map(row => row.id) ?? [], evidenceAvailable: completeEvidence, beforeComplete, afterComplete }, onboardingReceipt: copy(onboarding ?? { settled: false, granted: null, points: null }) }
}

export function prepareChat(input, call, settings = configuration()) {
  if (!record(input) || input.kind !== 'chat' || typeof input.requestId !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(input.requestId)) fail('RACCOON_INVALID_REQUEST')
  const key = accountKey(input.accountRef)
  if (!call?.accountRef || accountKey(call.accountRef) !== key) fail('RACCOON_ACCOUNT_SCOPE')
  if (!record(input.input) || !Array.isArray(input.input.messages) || !input.input.messages.length) fail('RACCOON_INVALID_REQUEST')
  const model = input.modelId ?? input.input.model
  if (typeof model !== 'string' || !model || model.length > 256 || input.input.model && input.input.model !== model || input.input.stream !== undefined && typeof input.input.stream !== 'boolean') fail('RACCOON_INVALID_REQUEST')
  if (input.protocol && !['openai-chat', 'chat'].includes(input.protocol)) fail('RACCOON_PROTOCOL_NOT_READY')
  const credentialRef = input.extensions?.ofmCredentialRef
  if (!record(credentialRef) || typeof credentialRef.id !== 'string' || !Number.isSafeInteger(credentialRef.revision) || credentialRef.revision < 1) fail('RACCOON_CREDENTIAL_REFERENCE_REQUIRED')
  const session = input.sessionId ?? input.extensions?.raccoonSessionId
  if (typeof session !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(session)) fail('RACCOON_HOST_SESSION_REQUIRED')
  const turn = input.turnId ?? `${session}-turn-${input.input.messages.filter(message => message?.role === 'user').length}`
  if (!turn || turn.length > 256 || /[\r\n]/.test(turn)) fail('RACCOON_INVALID_REQUEST')
  aborted(call.signal)
  const body = { ...copy(input.input), model, stream: input.input.stream !== false }
  // An argument-less tool sent as `"parameters": {}` is refused by SenseTime with 400
  // "tools.N.function.parameters must be a JSON Schema of type object", so a function tool
  // whose root schema names no type goes out as an object with an empty properties map.
  // A schema that names a type, and anything below the root, goes as given (magpie raccoon 0.1.37).
  if (Array.isArray(body.tools)) for (const tool of body.tools) {
    const fn = record(tool) ? tool.function : null, p = record(fn) ? fn.parameters : undefined
    if (!record(p) || 'type' in p) continue
    fn.parameters = { type: 'object', ...p, ...(p.properties ? {} : { properties: {} }) }
  }
  return { requestId: input.requestId, transport: input.input.stream === false ? 'http' : 'sse', url: `${settings.llmBase}/chat/completions`, method: 'POST', headers: { 'content-type': 'application/json', accept: input.input.stream === false ? 'application/json' : 'text/event-stream', 'x-raccoon-call-kind': 'session_turn' }, body, credentialRef: copy(credentialRef), responseProtocol: 'openai-chat', extensions: { ofmNative: { endpointId: 'raccoon.chat' } } }
}
