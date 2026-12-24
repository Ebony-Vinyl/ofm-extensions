// Trusted artifact-bound AutoClaw services. All privileged requests resolve a
// fixed endpoint profile here; this module has no ambient network or storage.
import {
  APP_ID, CLIENT, ENDPOINTS, PACKAGE_ID, PRODUCT, PROVIDERS, VERSION,
  campaignBreakdown, expiringSoonest, mergeCheckinResults, modelDescriptor, nonEmpty, parseCatalog, parseCheckinResult, parseError,
  parseWallets, provider, safeCode, safeReplyText, signInHeaders, tokenCredential,
} from './protocol.mjs'

const HOST_CONTRACT = 'ofm-autoclaw-host/1'
const STATE_KEY = 'autoclaw-v1'
const CHECKIN_DAYS_KEY = 'checkin-days'
const OAUTH_CALLBACK_PORTS = Object.freeze([18432, 19654, 19723, 53699])
const clone = value => structuredClone(value)
const record = value => value !== null && typeof value === 'object' && !Array.isArray(value)
const fail = code => { throw Object.assign(new Error(code), { code }) }
const exact = (value, allowed, required = []) => {
  if (!record(value) || Object.keys(value).some(key => !allowed.includes(key)) || required.some(key => !Object.hasOwn(value, key))) fail('AUTOCLAW_INVALID_INPUT')
  return value
}

const REST_BINDING = Object.freeze({ target: 'header', name: 'Authorization', secret: 'accessToken', prefix: 'Bearer ' })
const CHAT_BINDING = Object.freeze({ target: 'header', name: 'X-Authorization', secret: 'accessToken', prefix: 'Bearer ' })
const signingId = 'autoclaw-sign-in-v1'
const checkinSigningId = 'autoclaw-checkin-v1'
const chatFailurePolicy = 'trusted-json-error-classifier'

function route(providerId, endpoint, path, method = 'GET', options = {}) {
  const p = provider(providerId)
  return Object.freeze({
    endpointId: `${providerId}.${endpoint}`,
    providerId,
    origin: options.auth ? p.authOrigin : p.origin,
    path,
    method,
    binding: options.binding ?? null,
    signerId: options.signer === false ? null : options.signer ?? signingId,
    responsePolicy: options.responsePolicy ?? 'json-no-retry',
    bootstrap: options.bootstrap === true,
    bodyRequired: options.bodyRequired === true,
    queryKeys: Object.freeze(options.queryKeys ?? []),
    staticHeaders: Object.freeze(options.staticHeaders ?? { accept: 'application/json' }),
  })
}

function makeRoutes() {
  const rows = []
  for (const providerId of Object.keys(PROVIDERS)) {
    const p = PROVIDERS[providerId]
    const auth = providerId === 'autoclaw'
    const bind = { binding: REST_BINDING }
    rows.push(
      route(providerId, 'chat', p.chatPath, 'POST', { binding: CHAT_BINDING, responsePolicy: chatFailurePolicy, bodyRequired: true, staticHeaders: { accept: 'text/event-stream, application/json', 'content-type': 'application/json' } }),
      route(providerId, 'catalog', p.catalogPath, 'GET', { ...bind }),
      route(providerId, 'profile', p.profilePath, 'GET', { ...bind }),
      route(providerId, 'wallets', '/agent-assetmgr/api/v2/wallets', 'GET', { ...bind, queryKeys: ['biz_app_id'] }),
      route(providerId, 'wallet-instances', '/agent-assetmgr/api/v1/wallet-instances', 'GET', { ...bind, queryKeys: ['wallet_type', 'wallet_scope'] }),
      route(providerId, 'tasks', p.taskPath, 'GET', { ...bind }),
      route(providerId, 'checkin', p.checkinPath, 'POST', { ...bind, bodyRequired: true }),
      route(providerId, 'ledger', '/agent-assetmgr/api/v1/ledgers_std', 'GET', { ...bind, queryKeys: ['biz_app_id', 'page_size', 'wallet_scope'] }),
      route(providerId, 'expiring', '/agent-assetmgr/api/v1/points/expiring-instances', 'GET', { ...bind, signer: checkinSigningId, queryKeys: ['biz_app_id', 'window_seconds', 'page_size', 'page_token'] }),
      route(providerId, 'checkin-card', '/asset-operation/api/v1/checkin/card', 'GET', { ...bind, signer: checkinSigningId }),
      route(providerId, 'checkin-claim', '/asset-operation/api/v1/checkin/claim', 'POST', { ...bind, signer: checkinSigningId, bodyRequired: true }),
      route(providerId, 'refresh', providerId === 'autoclaw-cn' ? ENDPOINTS.agentRefresh : ENDPOINTS.refresh, 'POST', { auth: true, bootstrap: true, bodyRequired: true }),
    )
    if (providerId === 'autoclaw-cn') {
      rows.push(
        route(providerId, 'wallets-fallback', '/agent-assetmgr/api/v2/wallets', 'GET', { ...bind, auth: true, queryKeys: ['biz_app_id'] }),
        route(providerId, 'wallet-instances-fallback', '/agent-assetmgr/api/v1/wallet-instances', 'GET', { ...bind, auth: true, queryKeys: ['wallet_type', 'wallet_scope'] }),
        route(providerId, 'expiring-fallback', '/agent-assetmgr/api/v1/points/expiring-instances', 'GET', { ...bind, auth: true, signer: checkinSigningId, queryKeys: ['biz_app_id', 'window_seconds', 'page_size', 'page_token'] }),
        route(providerId, 'checkin-card-fallback', '/asset-operation/api/v1/checkin/card', 'GET', { ...bind, auth: true, signer: checkinSigningId }),
        route(providerId, 'checkin-claim-fallback', '/asset-operation/api/v1/checkin/claim', 'POST', { ...bind, auth: true, signer: checkinSigningId, bodyRequired: true }),
      )
    }
    if (auth) {
      for (const vendor of ['google', 'zai']) {
        rows.push(
          route(providerId, `oauth.${vendor}.url`, ENDPOINTS.oauthUrl(vendor), 'POST', { auth: true, bootstrap: true, bodyRequired: true }),
          route(providerId, `oauth.${vendor}.login`, ENDPOINTS.oauthLogin(vendor), 'POST', { auth: true, bootstrap: true, bodyRequired: true }),
        )
      }
    } else {
      rows.push(
        route(providerId, 'sms.send', ENDPOINTS.smsSend, 'POST', { auth: true, bootstrap: true, bodyRequired: true }),
        route(providerId, 'sms.login', ENDPOINTS.smsLogin, 'POST', { auth: true, bootstrap: true, bodyRequired: true }),
      )
    }
  }
  return Object.freeze(Object.fromEntries(rows.map(item => [item.endpointId, item])))
}

const ROUTES = makeRoutes()
const routeProfile = value => Object.freeze({
  origin: value.origin,
  path: value.path,
  method: value.method,
  staticHeaders: Object.fromEntries(Object.entries(value.staticHeaders).filter(([key]) => value.responsePolicy !== chatFailurePolicy || key !== 'accept')),
  ...(value.responsePolicy === chatFailurePolicy ? { headers: { accept: { enum: ['text/event-stream', 'application/json'] } } } : {}),
  queryKeys: [...value.queryKeys],
  credentialBinding: value.binding ? value.binding.name === 'X-Authorization' ? 'chat' : 'rest' : null,
  signerId: value.signerId,
  responsePolicy: value.responsePolicy,
})
const REQUEST_PROFILES = Object.freeze(Object.fromEntries(Object.entries(ROUTES).map(([id, value]) => [id, routeProfile(value)])))

function safeError(error) {
  if (error?.code === 'HOST_STATE_REVISION_CONFLICT') return Object.assign(new Error('HOST_STATE_REVISION_CONFLICT'), { code: 'HOST_STATE_REVISION_CONFLICT' })
  if (error?.code === 'AUTOCLAW_CANCELLED' || error?.code === 'AUTOCLAW_AUTH_EXPIRED' || error?.code === 'AUTOCLAW_CHECKIN_TASK_UNAVAILABLE') return Object.assign(new Error(error.code), { code: error.code })
  if (error?.code === 'CANCELLED' || error?.code === 'AUTH_CANCELLED') return Object.assign(new Error('AUTOCLAW_CANCELLED'), { code: 'AUTOCLAW_CANCELLED' })
  const status = error?.status ?? error?.details?.status
  if (status === 401) return Object.assign(new Error('AUTOCLAW_AUTH_EXPIRED'), { code: 'AUTOCLAW_AUTH_EXPIRED' })
  return Object.assign(new Error('AUTOCLAW_HOST_REQUEST_FAILED'), { code: 'AUTOCLAW_HOST_REQUEST_FAILED', ...(Number.isInteger(status) ? { status } : {}) })
}

function methodFor(providerId, methodId) {
  if (providerId === 'autoclaw-cn' && methodId === 'sms') return { id: 'sms', kind: 'form' }
  if (providerId === 'autoclaw' && ['google-oauth', 'zai-oauth'].includes(methodId)) return { id: methodId, kind: 'browser' }
  fail('AUTOCLAW_AUTH_METHOD_UNKNOWN')
}

function accountKey(accountRef) {
  if (!record(accountRef) || accountRef.packageId !== PACKAGE_ID || !PROVIDERS[accountRef.providerId] || typeof accountRef.accountId !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(accountRef.accountId)) fail('AUTOCLAW_ACCOUNT_SCOPE_MISMATCH')
  return JSON.stringify([accountRef.packageId, accountRef.providerId, accountRef.accountId])
}

function dataOf(payload) {
  if (!record(payload)) fail('AUTOCLAW_INVALID_RESPONSE')
  if (payload.code !== undefined && payload.code !== 0 && payload.code !== '0') {
    if (['401', '410000', '200001', '200003'].includes(String(payload.code))) fail('AUTOCLAW_AUTH_EXPIRED')
    fail('AUTOCLAW_UPSTREAM_REJECTED')
  }
  const data = payload.data ?? payload
  if (!record(data)) fail('AUTOCLAW_INVALID_RESPONSE')
  return data
}

function oauthState(urlValue) {
  if (typeof urlValue !== 'string' || urlValue.length > 8192) return null
  try {
    const url = new URL(urlValue)
    if (url.protocol !== 'https:' || url.username || url.password || url.hash) return null
    const states = url.searchParams.getAll('state')
    if (states.length !== 1) return null
    const state = states[0]
    return typeof state === 'string' && state.length > 0 && state.length <= 1024 && !/[\s\u0000-\u001f\u007f]/u.test(state) ? state : null
  } catch { return null }
}

function validOAuthValue(value, maxLength) {
  return typeof value === 'string' && value.length > 0 && value.length <= maxLength && !/[\s\u0000-\u001f\u007f]/u.test(value)
}

function beijingDay(now) { return new Date(now + 8 * 60 * 60 * 1000).toISOString().slice(0, 10) }
function callbackUri(value, callbackPath) {
  if (typeof value !== 'string' || value.length > 512) fail('AUTOCLAW_LOOPBACK_URI_INVALID')
  let url
  try { url = new URL(value) } catch { fail('AUTOCLAW_LOOPBACK_URI_INVALID') }
  if (url.protocol !== 'http:' || url.hostname !== 'localhost' || url.username || url.password || url.pathname !== callbackPath || url.search || url.hash || !OAUTH_CALLBACK_PORTS.includes(Number(url.port))) fail('AUTOCLAW_LOOPBACK_URI_INVALID')
  return url.href
}

export function createAutoClawHostServices({ authPorts = {}, state, clock, hash, random, platform = 'win32' } = {}) {
  const clockNow = typeof clock === 'function' ? clock : typeof clock?.now === 'function' ? () => clock.now() : null
  const cache = new Map()
  let closed = false
  function open(signal) { if (closed) fail('AUTOCLAW_HOST_CLOSED'); if (!clockNow) fail('AUTOCLAW_CLOCK_PORT_NOT_READY'); if (signal?.aborted) fail('AUTOCLAW_CANCELLED') }
  function now() { const value = clockNow(); if (!Number.isFinite(value) || value < 0) fail('AUTOCLAW_CLOCK_PORT_INVALID'); return value }
  function traceId() {
    if (typeof random !== 'function') fail('AUTOCLAW_RANDOM_PORT_NOT_READY')
    const bytes = random(16)
    if (!(bytes instanceof Uint8Array) || bytes.length !== 16) fail('AUTOCLAW_RANDOM_PORT_INVALID')
    return [...bytes].map(value => value.toString(16).padStart(2, '0')).join('')
  }
  function deviceId() {
    if (typeof random !== 'function') fail('AUTOCLAW_RANDOM_PORT_NOT_READY')
    const bytes = random(16)
    if (!(bytes instanceof Uint8Array) || bytes.length !== 16) fail('AUTOCLAW_RANDOM_PORT_INVALID')
    return [...bytes].map(value => value.toString(16).padStart(2, '0')).join('')
  }
  function uuid() {
    const bytes = random(16)
    if (!(bytes instanceof Uint8Array) || bytes.length !== 16) fail('AUTOCLAW_RANDOM_PORT_INVALID')
    const b = Uint8Array.from(bytes); b[6] = (b[6] & 0x0f) | 0x40; b[8] = (b[8] & 0x3f) | 0x80
    const h = [...b].map(value => value.toString(16).padStart(2, '0')).join('')
    return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`
  }
  function signer(providerId, at = now()) {
    if (typeof hash !== 'function') fail('AUTOCLAW_HASH_PORT_NOT_READY')
    const value = signInHeaders(providerId, null, { now: at, traceId: traceId(), hash })
    if (typeof value['x-auth-sign'] !== 'string' || !/^[a-f0-9]{32}$/i.test(value['x-auth-sign'])) fail('AUTOCLAW_SIGNER_PORT_INVALID')
    return value
  }
  function checkinSigner(draft = {}, context = {}) {
    const providerId = context?.providerId ?? context?.accountRef?.providerId ?? draft.providerId
    const cn = providerId === 'autoclaw-cn', version = cn ? '2.6.0' : '2.6.1', at = now()
    if (typeof hash !== 'function') fail('AUTOCLAW_HASH_PORT_NOT_READY')
    const os = platform === 'darwin' ? 'Macintosh; Intel Mac OS X 10_15_7' : platform === 'win32' ? 'Windows NT 10.0; Win64; x64' : 'X11; Linux x86_64'
    const timestamp = String(Math.floor(at / 1000)), signature = hash(`${APP_ID}&${timestamp}&38d2391985e2369a5fb8227d8e6cd5e5`, { algorithm: 'md5' })
    if (typeof signature !== 'string' || !/^[a-f0-9]{32}$/i.test(signature)) fail('AUTOCLAW_SIGNER_PORT_INVALID')
    const headers = {
      accept: 'application/json',
      'user-agent': `Mozilla/5.0 (${os}) AppleWebKit/537.36 (KHTML, like Gecko) zwork/${version} Chrome/152.0.7977.130 Electron/44.7.0 Safari/537.36`,
      'x-version': version, 'x-tm': platform === 'darwin' ? 'darwin-x64' : platform === 'win32' ? 'win-x64' : 'linux-x64',
      'x-product': PRODUCT, 'x-auth-appid': APP_ID, 'x-auth-timestamp': timestamp, 'x-auth-sign': signature,
      'x-lang': 'zh-CN', 'x-channel': 'official', 'x-request-id': uuid(), 'x-trace-id': uuid(),
    }
    if (draft.body !== undefined) headers['content-type'] = 'application/json'
    return { ...draft, headers: { ...headers, ...draft.headers } }
  }
  const signers = Object.freeze({ [signingId]: (draft = {}, context) => {
    const providerId = context?.providerId ?? context?.accountRef?.providerId ?? draft.providerId
    const headers = signer(providerId)
    // Keep the original bootstrap header-only port while implementing the
    // transport signer contract, which must return the complete signed draft.
    return context === undefined ? headers : { ...draft, headers: { ...headers, ...draft.headers } }
  }, [checkinSigningId]: checkinSigner })

  function endpoint(endpointId, expectedProviderId) {
    const value = ROUTES[endpointId]
    if (!value || expectedProviderId && value.providerId !== expectedProviderId) fail('AUTOCLAW_ENDPOINT_NOT_ALLOWED')
    return value
  }
  function validateQuery(routeValue, query) {
    if (query === undefined) return undefined
    if (!record(query) || Object.keys(query).some(key => !routeValue.queryKeys.includes(key))) fail('AUTOCLAW_QUERY_NOT_ALLOWED')
    const result = {}
    for (const [key, value] of Object.entries(query)) {
      if (typeof value !== 'string' && typeof value !== 'number') fail('AUTOCLAW_QUERY_INVALID')
      const text = String(value)
      if (!text || text.length > 256 || /[\u0000-\u001f\u007f]/.test(text)) fail('AUTOCLAW_QUERY_INVALID')
      if (key === 'biz_app_id' && text !== 'autoclaw' || key === 'wallet_scope' && !['campaign', 'all'].includes(text) || key === 'wallet_type' && text !== 'all' || key === 'window_seconds' && (!/^\d+$/.test(text) || Number(text) < 60 || Number(text) > 366 * 86400) || key === 'page_size' && (!/^\d+$/.test(text) || Number(text) < 1 || Number(text) > 200) || key === 'page_token' && (text.length > 256 || !/^[A-Za-z0-9._~-]+$/.test(text))) fail('AUTOCLAW_QUERY_INVALID')
      result[key] = text
    }
    return result
  }
  function bootstrapPlan(endpointId, { body, query } = {}, providerId) {
    const routeValue = endpoint(endpointId, providerId)
    if (!routeValue.bootstrap) fail('AUTOCLAW_BOOTSTRAP_ENDPOINT_NOT_ALLOWED')
    if (body !== undefined && !record(body)) fail('AUTOCLAW_BODY_INVALID')
    if (routeValue.bodyRequired && body === undefined) fail('AUTOCLAW_BODY_REQUIRED')
    const safeQuery = validateQuery(routeValue, query)
    return { endpointId, ...(body === undefined ? {} : { body: clone(body) }), ...(safeQuery ? { query: safeQuery } : {}) }
  }
  function requestPlan(endpointId, { requestId, body, query, credentialRef, providerId, semantic } = {}) {
    const routeValue = endpoint(endpointId, providerId)
    if (body !== undefined && !record(body)) fail('AUTOCLAW_BODY_INVALID')
    if (routeValue.bodyRequired && body === undefined) fail('AUTOCLAW_BODY_REQUIRED')
    const safeQuery = validateQuery(routeValue, query)
    const url = new URL(routeValue.path, routeValue.origin)
    for (const [key, value] of Object.entries(safeQuery ?? {})) url.searchParams.set(key, value)
    const result = {
      requestId: typeof requestId === 'string' ? requestId : 'autoclaw-host-request',
      transport: semantic?.stream === true ? 'sse' : 'http',
      url: url.href,
      method: routeValue.method,
      headers: { ...clone(routeValue.staticHeaders), ...(semantic?.stream === true ? { accept: 'text/event-stream' } : {}) },
    }
    if (body !== undefined) result.body = clone(body)
    if (credentialRef) result.credentialRef = clone(credentialRef)
    if (semantic?.responseProtocol) result.responseProtocol = semantic.responseProtocol
    return result
  }
  async function bootstrap(endpointId, context, values = {}, credential) {
    open(context?.signal)
    if (typeof authPorts.bootstrapJson !== 'function') fail('AUTOCLAW_BOOTSTRAP_PORT_NOT_READY')
    const routeValue = endpoint(endpointId, context?.providerId)
    const plan = bootstrapPlan(endpointId, values, context?.providerId)
    const options = { signal: context.signal }
    if (credential) {
      options.credential = clone(credential)
      if (routeValue.binding) options.credentialBindings = [clone(routeValue.binding)]
    }
    try { const result = await authPorts.bootstrapJson(plan, options); open(context.signal); return dataOf(result) }
    catch (error) { throw safeError(error) }
  }
  function scope(input, context) {
    open(context?.signal)
    const key = accountKey(input?.accountRef)
    const ref = context?.credentialRef
    if (!context || context.packageId !== PACKAGE_ID || context.providerId !== input.accountRef.providerId || context.accountRef?.accountId !== input.accountRef.accountId || accountKey(context.accountRef) !== key || !/^[a-f0-9]{64}$/.test(context.artifactDigest ?? '') || !Number.isSafeInteger(context.expectedRevision) || context.expectedRevision < 1 || !record(ref) || typeof ref.id !== 'string' || ref.revision !== context.expectedRevision) fail('AUTOCLAW_HOST_SCOPE_REQUIRED')
    return context
  }
  async function request(context, endpointId, options = {}) {
    open(context.signal)
    if (typeof context.transport?.requestJson !== 'function') fail('AUTOCLAW_TRANSPORT_PORT_NOT_READY')
    const plan = requestPlan(endpointId, { ...options, requestId: context.requestId, providerId: context.providerId, credentialRef: context.credentialRef })
    try {
      const response = await context.transport.requestJson(plan, { retry: { maxAttempts: 1 }, timeoutMs: options.timeoutMs ?? 20000, maxJsonBytes: options.maxJsonBytes ?? 2 * 1024 * 1024 })
      open(context.signal)
      if (response?.status >= 400) throw Object.assign(new Error('HTTP request failed'), { status: response.status })
      return response
    } catch (error) { throw safeError(error) }
  }
  async function requestAny(context, endpointIds, options = {}) {
    let last
    for (let i = 0; i < endpointIds.length; i++) {
      try { return await request(context, endpointIds[i], options) }
      catch (error) {
        last = error
        if (error.code === 'AUTOCLAW_CANCELLED' || error.code === 'AUTOCLAW_AUTH_EXPIRED' || i === endpointIds.length - 1) throw error
      }
    }
    throw last
  }
  function envelopeOf(payload) {
    if (!record(payload)) fail('AUTOCLAW_INVALID_RESPONSE')
    return { code: payload.code, data: payload.data ?? payload, message: typeof payload.msg === 'string' ? payload.msg : typeof payload.message === 'string' ? payload.message : '' }
  }
  const positive = value => { const n = Number(value); return Number.isFinite(n) && n > 0 ? n : undefined }
  async function dataFromAny(context, endpointIds, options) {
    let last, authError
    for (const endpointId of endpointIds) {
      try { return dataOf(await request(context, endpointId, options)) }
      catch (error) { last = error; if (error.code === 'AUTOCLAW_CANCELLED') throw error; if (error.code === 'AUTOCLAW_AUTH_EXPIRED') authError = error }
    }
    throw authError ?? last
  }
  async function readWallets(context, providerId) {
    let v2 = null, errorCode = null
    const walletEndpoints = providerId === 'autoclaw-cn' ? [`${providerId}.wallets`, `${providerId}.wallets-fallback`] : [`${providerId}.wallets`]
    try { v2 = await dataFromAny(context, walletEndpoints, { query: { biz_app_id: 'autoclaw' } }) }
    catch (error) { if (error.code === 'AUTOCLAW_CANCELLED') throw error; errorCode = error.code }
    const totalOf = value => value != null && value !== '' && Number.isFinite(Number(value)) ? Number(value) : null
    if (v2 && totalOf(v2.total_balance) !== null) return { wallet: v2, error: null }
    let v1 = null
    const instanceEndpoints = providerId === 'autoclaw-cn' ? [`${providerId}.wallet-instances`, `${providerId}.wallet-instances-fallback`] : [`${providerId}.wallet-instances`]
    try { v1 = await dataFromAny(context, instanceEndpoints, { query: { wallet_type: 'all', wallet_scope: 'all' } }) }
    catch (error) { if (error.code === 'AUTOCLAW_CANCELLED') throw error; if (!errorCode) errorCode = error.code }
    if (v1 && totalOf(v1.total_balance) !== null) return { wallet: { total_balance: v1.total_balance, wallets: Array.isArray(v2?.wallets) ? v2.wallets : [] }, error: null }
    return { wallet: null, error: errorCode }
  }
  async function readExpiring(context, providerId) {
    const endpoints = [`${providerId}.expiring`, ...(providerId === 'autoclaw-cn' ? [`${providerId}.expiring-fallback`] : [])]
    const pages = []
    let token = ''
    for (let page = 0; page < 5; page++) {
      const query = { biz_app_id: 'autoclaw', window_seconds: String(31 * 86400), page_size: '100', ...(token ? { page_token: token } : {}) }
      const env = await requestAny(context, endpoints, { query, timeoutMs: 10000 })
      if (!record(env) || env.code !== 0 || !record(env.data) || !Array.isArray(env.data.instances)) throw new Error('AUTOCLAW_EXPIRING_INVALID')
      pages.push(env.data)
      token = typeof env.data.next_page_token === 'string' ? env.data.next_page_token.trim() : ''
      if (!token) break
    }
    return pages
  }
  async function cardFlow(context, providerId) {
    const cardEndpoints = [`${providerId}.checkin-card`, ...(providerId === 'autoclaw-cn' ? [`${providerId}.checkin-card-fallback`] : [])]
    const claimEndpoints = [`${providerId}.checkin-claim`, ...(providerId === 'autoclaw-cn' ? [`${providerId}.checkin-claim-fallback`] : [])]
    let read
    try { read = envelopeOf(await requestAny(context, cardEndpoints, { timeoutMs: 15000 })) }
    catch (error) { if (error.code === 'AUTOCLAW_CANCELLED') throw error; return { outcome: 'failed', message: `连续签到卡片无响应（${error.code ?? 'UPSTREAM'}）` } }
    const cardRefusal = (code, what) => {
      const c = Number(code)
      if (c === 650301) return { outcome: 'ineligible', message: '连续签到不可领' }
      if (c === 650304) return { outcome: 'done' }
      if (c === 650302) return { outcome: 'failed', message: '连续签到奖励发放中，稍后再查' }
      if (c === 650303) return { outcome: 'failed', message: '连续签到身份服务暂不可用' }
      if (c === 410000) return { outcome: 'failed', message: '连续签到登录被拒绝（410000）' }
      return { outcome: 'failed', message: `连续签到${what}失败（${code ?? '未知错误'}）` }
    }
    if (read.code !== 0) return cardRefusal(read.code, '卡片读取')
    const card = read.data
    if (!record(card) || typeof card.biz_date !== 'string' || !card.biz_date) return { outcome: 'failed', message: '连续签到卡片无法解析' }
    const streakBefore = card.daily?.streak
    if (card.claim_status === 'claimed') return { outcome: 'done', credit: positive(card.claimed_amount), streak: positive(streakBefore?.current_streak_days) }
    if (card.card_visible !== true) return { outcome: 'inactive' }
    if (card.claim_status === 'processing') return { outcome: 'failed', message: '连续签到奖励发放中，稍后再查' }
    let claimed
    try { claimed = envelopeOf(await requestAny(context, claimEndpoints, { body: { client_request_id: uuid() }, timeoutMs: 15000 })) }
    catch (error) { if (error.code === 'AUTOCLAW_CANCELLED') throw error; return { outcome: 'failed', message: `连续签到领取无响应（${error.code ?? 'UPSTREAM'}）` } }
    if (claimed.code !== 0) {
      const refusal = cardRefusal(claimed.code, '领取')
      if (refusal.outcome !== 'done') return refusal
      let again = null
      try { again = envelopeOf(await requestAny(context, cardEndpoints, { timeoutMs: 15000 })) } catch (error) { if (error.code === 'AUTOCLAW_CANCELLED') throw error }
      const latest = again?.code === 0 ? again.data : null
      return { outcome: 'done', credit: positive(latest?.claimed_amount), streak: positive(latest?.daily?.streak?.current_streak_days) ?? positive(streakBefore?.current_streak_days) }
    }
    const d = record(claimed.data) ? claimed.data : {}, items = Array.isArray(d.items) ? d.items.filter(record) : []
    const amount = positive(d.claimed_amount), streak = positive(d.streak?.current_streak_days) ?? positive(streakBefore?.projected_current_streak_days) ?? positive(streakBefore?.current_streak_days)
    if (d.result === 'partial_success') return { outcome: 'failed', credit: amount, streak, message: `连续签到部分到账${amount ? ` +${amount}` : ''}，其余稍后重试` }
    if (d.result !== 'success') return { outcome: 'failed', message: `连续签到领取失败（${String(d.result ?? '无结果')}）` }
    if (items.length && items.every(item => item.replayed === true)) return { outcome: 'done', credit: amount, streak }
    return { outcome: 'claimed', credit: amount, streak, message: `连续签到${amount ? ` +${amount}` : ''}${streak ? ` · 连签 ${streak} 天` : ''}` }
  }
  function statePort(context) {
    const port = context?.state ?? state
    if (typeof port?.read !== 'function' || typeof port.compareAndSwap !== 'function' || typeof port.withActionLease !== 'function') fail('AUTOCLAW_STATE_PORT_NOT_READY')
    return port
  }
  async function readState(port, key) {
    const row = await port.read(key)
    if (!record(row) || !Number.isSafeInteger(row.revision) || row.revision < 0 || row.value !== null && !record(row.value)) fail('AUTOCLAW_STATE_INVALID')
    return { revision: row.revision, value: row.value === null ? { version: 1, checkins: {} } : clone(row.value) }
  }
  async function saveState(port, key, current, signal) {
    open(signal)
    const result = await port.compareAndSwap(key, current.revision, current.value)
    open(signal)
    if (!record(result) || result.revision !== current.revision + 1) fail('AUTOCLAW_STATE_COMMIT_INVALID')
    return { revision: result.revision, value: clone(result.value) }
  }

  const adapter = {
    async begin(context) {
      open(context?.signal)
      const selected = methodFor(context.providerId, context.method?.id)
      if (typeof context.transactionId !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(context.transactionId) || typeof context.nonce !== 'string' || context.nonce.length < 16) fail('AUTOCLAW_AUTH_CONTEXT_REQUIRED')
      if (selected.kind === 'form') {
        exact(context.input, ['phone'], ['phone'])
        if (typeof context.input.phone !== 'string' || !/^1\d{10}$/.test(context.input.phone)) fail('AUTOCLAW_PHONE_INVALID')
        const selectedDeviceId = deviceId()
        await bootstrap('autoclaw-cn.sms.send', { providerId: 'autoclaw-cn', signal: context.signal, transactionId: context.transactionId }, { body: { source_id: PRODUCT, device_id: selectedDeviceId, phone: context.input.phone } })
        return { state: 'waiting', privateState: { version: 1, providerId: 'autoclaw-cn', transactionId: context.transactionId, nonce: context.nonce, methodId: selected.id, phone: context.input.phone, deviceId: selectedDeviceId }, presentation: { inputSchema: { type: 'object', properties: { code: { type: 'string', minLength: 4, maxLength: 8 } }, required: ['code'] } } }
      }
      if (context.input !== null && context.input !== undefined) exact(context.input, [])
      const vendor = selected.id === 'google-oauth' ? 'google' : 'zai'
      if (typeof authPorts.prepareLoopback !== 'function') fail('AUTOCLAW_LOOPBACK_PREPARE_PORT_NOT_READY')
      const selectedDeviceId = deviceId()
      const callbackPath = `/auth/callback-${vendor}`
      let loopback
      try { loopback = await authPorts.prepareLoopback({ flowId: `autoclaw-${vendor}`, transactionId: context.transactionId, callbackPorts: [...OAUTH_CALLBACK_PORTS], callbackPath, signal: context.signal }) }
      catch (error) { throw safeError(error) }
      open(context.signal)
      if (!record(loopback) || Object.keys(loopback).some(key => !['navigateUri', 'captchaReceipt'].includes(key))) fail('AUTOCLAW_LOOPBACK_PREPARE_RESULT_INVALID')
      const navigateUri = callbackUri(loopback.navigateUri, callbackPath)
      if (loopback.captchaReceipt !== undefined && loopback.captchaReceipt !== null && !validOAuthValue(loopback.captchaReceipt, 4096)) fail('AUTOCLAW_CAPTCHA_RECEIPT_INVALID')
      const oauthBody = { source_id: PRODUCT, device_id: selectedDeviceId, navigate_uri: navigateUri, ...(validOAuthValue(loopback.captchaReceipt, 4096) ? { ali_captcha_verify_param: loopback.captchaReceipt } : {}) }
      const urlData = await bootstrap(`autoclaw.oauth.${vendor}.url`, { providerId: 'autoclaw', signal: context.signal, transactionId: context.transactionId }, { body: oauthBody })
      const authUrl = urlData.url ?? urlData.auth_url ?? urlData.oauth_url
      const urlState = oauthState(authUrl)
      const expectedState = urlData.state ?? urlState
      if (!urlState || !validOAuthValue(expectedState, 1024) || expectedState !== urlState) fail('AUTOCLAW_OAUTH_RESPONSE_INVALID')
      if (typeof authPorts.authorizeLoopback !== 'function') fail('AUTOCLAW_LOOPBACK_PORT_NOT_READY')
      const callback = await authPorts.authorizeLoopback({
        flowId: `autoclaw-${vendor}`, transactionId: context.transactionId,
        authorizationUrl: authUrl, expectedState, navigateUri, signal: context.signal,
      })
      open(context.signal)
      if (!record(callback) || Object.keys(callback).some(key => !['code', 'state', 'captchaReceipt'].includes(key)) ||
          !validOAuthValue(callback.state, 1024) || callback.state !== expectedState || !validOAuthValue(callback.code, 4096) ||
          callback.captchaReceipt !== undefined && callback.captchaReceipt !== null && !validOAuthValue(callback.captchaReceipt, 4096)) fail('AUTOCLAW_CALLBACK_MISMATCH')
      const body = { ...oauthBody, code: callback.code, state: callback.state }
      const tokenData = await bootstrap(`autoclaw.oauth.${vendor}.login`, { providerId: 'autoclaw', signal: context.signal, transactionId: context.transactionId }, { body })
      const credential = tokenCredential(tokenData, null, now(), selectedDeviceId)
      return { state: 'completed', credential }
    },
    async step(context) {
      open(context?.signal)
      const previous = context.privateState
      if (!record(previous) || previous.version !== 1 || previous.transactionId !== context.transactionId || previous.nonce !== context.nonce || previous.providerId !== context.providerId || previous.methodId !== context.method?.id) fail('AUTOCLAW_AUTH_TRANSACTION_MISMATCH')
      if (context.providerId !== 'autoclaw-cn' || previous.methodId !== 'sms') fail('AUTOCLAW_AUTH_RESTART_REQUIRED')
      if (!validOAuthValue(previous.deviceId, 256)) fail('AUTOCLAW_AUTH_TRANSACTION_MISMATCH')
      exact(context.input, ['code'], ['code'])
      const code = typeof context.input.code === 'string' ? context.input.code.trim() : ''
      if (!/^\d{4,8}$/.test(code)) fail('AUTOCLAW_SMS_CODE_INVALID')
      const data = await bootstrap('autoclaw-cn.sms.login', { providerId: 'autoclaw-cn', signal: context.signal, transactionId: context.transactionId }, { body: { source_id: PRODUCT, device_id: previous.deviceId, phone: previous.phone, code } })
      return { state: 'completed', credential: tokenCredential(data, null, now(), previous.deviceId) }
    },
    async refresh(context) {
      open(context?.signal)
      const providerId = context?.providerId ?? context?.accountRef?.providerId
      provider(providerId)
      const secrets = context?.credential?.secrets
      if (!record(secrets) || !nonEmpty(secrets.refreshToken, 32768)) fail('AUTOCLAW_REAUTH_REQUIRED')
      const body = { source_id: PRODUCT, refresh_token: secrets.refreshToken, ...(nonEmpty(secrets.deviceId, 256) ? { device_id: secrets.deviceId } : {}) }
      const data = await bootstrap(`${providerId}.refresh`, { providerId, signal: context.signal, transactionId: context.requestId ?? 'autoclaw-refresh' }, { body })
      return tokenCredential(data, secrets.refreshToken, now(), secrets.deviceId)
    },
  }

  const read = {
    async 'models.list'(input, context) {
      exact(input, ['accountRef'], ['accountRef']); scope(input, context)
      const cacheKey = JSON.stringify([accountKey(context.accountRef), context.expectedRevision])
      const old = cache.get(cacheKey)
      if (old && now() - old.at >= 0 && now() - old.at < 600000) return clone(old.models)
      const raw = await request(context, `${context.providerId}.catalog`, { timeoutMs: 10000, maxJsonBytes: 2 * 1024 * 1024 })
      const models = parseCatalog(context.providerId, dataOf(raw), context.accountRef, now())
      if (!models) fail('AUTOCLAW_CATALOG_INVALID')
      cache.set(cacheKey, { models: clone(models), at: now() })
      return models
    },
    async 'models.refresh'(input, context) { exact(input, ['accountRef'], ['accountRef']); scope(input, context); cache.delete(JSON.stringify([accountKey(context.accountRef), context.expectedRevision])); return read['models.list'](input, context) },
    async 'usage.read'(input, context) {
      exact(input, ['accountRef'], ['accountRef']); scope(input, context)
      const providerId = context.providerId
      const [walletResult, ledgerPayload, profile, expiring] = await Promise.all([
        readWallets(context, providerId),
        request(context, `${context.providerId}.ledger`, { query: { biz_app_id: 'autoclaw', page_size: 200, wallet_scope: 'campaign' } }).catch(error => { if (error.code === 'AUTOCLAW_AUTH_EXPIRED' || error.code === 'AUTOCLAW_CANCELLED') throw error; return null }),
        request(context, `${providerId}.profile`).then(dataOf).catch(error => { if (error.code === 'AUTOCLAW_AUTH_EXPIRED' || error.code === 'AUTOCLAW_CANCELLED') throw error; return null }),
        readExpiring(context, providerId).catch(error => { if (error.code === 'AUTOCLAW_CANCELLED') throw error; return null }),
      ])
      const snapshot = walletResult.wallet ? parseWallets(providerId, context.accountRef, walletResult.wallet, now()) : parseWallets(providerId, context.accountRef, null, now())
      if (walletResult.error) snapshot.extensions.autoclaw.walletError = walletResult.error
      const ledger = ledgerPayload ? dataOf(ledgerPayload) : null
      const entries = ledger?.items ?? ledger?.ledgers ?? ledger?.records
      const campaigns = Array.isArray(entries) ? campaignBreakdown(entries, now()) : null
      snapshot.extensions.autoclaw.ledgerState = Array.isArray(entries) ? 'known' : 'unknown'
      if (campaigns) snapshot.extensions.autoclaw.campaigns = campaigns
      if (profile) snapshot.extensions.autoclaw.profileState = 'known'
      else snapshot.extensions.autoclaw.profileState = 'unknown'
      const campaignLapse = campaigns ? { lapseAt: campaigns.expiresAt ?? 0, lapsing: campaigns.expiresCredits ?? 0 } : null
      const lapse = expiring ? expiringSoonest(expiring, now()) : campaignLapse
      if (lapse?.lapseAt > 0 && lapse.lapsing > 0 && snapshot.credits > 0) {
        const creditsWindow = snapshot.windows.find(window => window.id === 'credits')
        if (creditsWindow) creditsWindow.endsAt = lapse.lapseAt
        snapshot.extensions.autoclaw.expiringAt = lapse.lapseAt
        snapshot.extensions.autoclaw.expiringCredits = Math.min(snapshot.credits, lapse.lapsing)
      }
      return snapshot
    },
  }

  async function invoke(input, context) {
    exact(input, ['requestId', 'actionId', 'accountRef', 'input', 'idempotencyKey'], ['requestId', 'actionId', 'accountRef', 'input', 'idempotencyKey'])
    exact(input.input, [])
    scope(input, context)
    if (input.actionId !== 'checkin' || !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(input.requestId ?? '') || !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(input.idempotencyKey ?? '')) fail('AUTOCLAW_ACTION_INVALID')
    const port = statePort(context), day = beijingDay(now()), dayKey = `${STATE_KEY}/${context.providerId}/${encodeURIComponent(context.accountRef.accountId)}/${CHECKIN_DAYS_KEY}`
    return port.withActionLease(`autoclaw-checkin-${context.providerId}:${context.accountRef.accountId}:${day}`, async ({ signal } = {}) => {
      const local = { ...context, signal: signal ?? context.signal }, current = await readState(port, dayKey)
      if (current.value.version !== 1 || !record(current.value.checkins)) fail('AUTOCLAW_STATE_INVALID')
      const old = current.value.checkins[day]
      if (old?.idempotencyKey === input.idempotencyKey && old.receipt) return { ...clone(old.receipt), requestId: input.requestId }
      if (old?.phase === 'dispatched' || old?.phase === 'unconfirmed') return actionResult(input, context, { outcome: 'unconfirmed', credit: null, reconciliationRequired: true }, 'AUTOCLAW_ACTION_UNCONFIRMED')
      if (old?.phase === 'complete') return actionResult(input, context, { ...clone(old.result), replayedDailyReceipt: true })
      try {
        let taskPart = null, taskId = null
        try {
          const taskResponse = await request(local, `${context.providerId}.tasks`)
          const taskData = dataOf(taskResponse)
          const items = Array.isArray(taskData.tasks) ? taskData.tasks : Array.isArray(taskData.items) ? taskData.items : []
          const task = items.find(row => record(row) && ['daily_signin', 'daily-signin', 'checkin', 'daily_checkin'].includes(String(row.task_code ?? row.taskCode ?? row.code ?? '').toLowerCase()))
          const rawTaskId = task?.task_id ?? task?.taskId ?? task?.id
          taskId = typeof rawTaskId === 'string' ? rawTaskId.trim() : rawTaskId
          if (!(typeof taskId === 'string' && taskId.length > 0 && taskId.length <= 128 || Number.isSafeInteger(taskId))) fail('AUTOCLAW_CHECKIN_TASK_UNAVAILABLE')
        } catch (error) {
          if (error.code === 'AUTOCLAW_CANCELLED' || error.code === 'AUTOCLAW_CHECKIN_TASK_UNAVAILABLE') throw error
          if (error.status === 404) taskPart = { outcome: 'inactive', message: '每日签到任务接口已下线' }
          else taskPart = { outcome: 'failed', message: `每日签到任务查询失败（${error.code ?? 'UPSTREAM'}）` }
        }
        current.value.checkins[day] = { idempotencyKey: input.idempotencyKey, phase: 'dispatched', at: now() }
        const pending = await saveState(port, dayKey, current, local.signal)
        const cardPart = await cardFlow(local, context.providerId)
        if (!taskPart && taskId !== null) {
          try {
            const payload = dataOf(await request(local, `${context.providerId}.checkin`, { body: { task_id: taskId, source_id: PRODUCT } }))
            taskPart = parseCheckinResult(payload)
          } catch (error) {
            if (error.code === 'AUTOCLAW_CANCELLED') throw error
            if (error.status === 404) taskPart = { outcome: 'inactive', message: '每日签到任务接口已下线' }
            else taskPart = { outcome: 'failed', message: `每日签到失败（${error.code ?? 'UPSTREAM'}）` }
          }
        }
        const parsed = taskPart?.outcome === 'unconfirmed' ? taskPart : mergeCheckinResults(taskPart, cardPart)
        const receipt = actionResult(input, context, { ...parsed, day }, parsed.outcome === 'unconfirmed' ? 'AUTOCLAW_ACTION_UNCONFIRMED' : undefined)
        pending.value.checkins[day] = { idempotencyKey: input.idempotencyKey, phase: ['unconfirmed', 'failed'].includes(parsed.outcome) ? 'unconfirmed' : 'complete', at: now(), result: clone(receipt.result), receipt }
        await saveState(port, dayKey, pending, local.signal)
        return receipt
      } catch (error) {
        throw safeError(error)
      }
    })
  }

  function actionResult(input, context, result, code) {
    const unconfirmed = result?.outcome === 'unconfirmed'
    const failed = result?.outcome === 'failed'
    const resultCode = code ?? (unconfirmed ? 'AUTOCLAW_ACTION_UNCONFIRMED' : failed ? 'AUTOCLAW_CHECKIN_FAILED' : undefined)
    const safeResult = unconfirmed ? { ...result, reconciliationRequired: true } : result
    const value = { requestId: input.requestId, actionId: 'checkin', accountRef: clone(context.accountRef), input: {}, idempotencyKey: input.idempotencyKey, state: resultCode ? 'failed' : 'succeeded', result: safeResult }
    if (resultCode) value.error = { code: resultCode, message: resultCode, stage: 'checkin', retryable: failed && !unconfirmed }
    return value
  }

  return {
    contract: HOST_CONTRACT,
    requestProfiles: REQUEST_PROFILES,
    signers,
    credentialBindings: Object.freeze({ rest: clone(REST_BINDING), chat: clone(CHAT_BINDING) }),
    adapter,
    services: { read: { methods: read }, actions: { invoke } },
    // Trusted host classifier for bounded, already-parsed JSON diagnostics.
    // The candidate host binds this service only to the selected chat profile.
    onHttpFailure({ endpointId, status, diagnostic, signal } = {}) {
      open(signal)
      const routeValue = endpoint(endpointId)
      if (routeValue.responsePolicy !== chatFailurePolicy) fail('AUTOCLAW_HTTP_FAILURE_ENDPOINT_INVALID')
      if (!Number.isInteger(status) || status < 400 || status > 599) fail('AUTOCLAW_HTTP_DIAGNOSTIC_INVALID')
      const failure = parseError(status, diagnostic)
      const publicCodes = {
        quota: 'AUTOCLAW_QUOTA_EXHAUSTED',
        banned: 'AUTOCLAW_ACCOUNT_BANNED',
        expired: 'AUTOCLAW_AUTH_EXPIRED',
        too_large: 'AUTOCLAW_REQUEST_TOO_LARGE',
        refused: 'AUTOCLAW_CHAT_REFUSED',
        error: 'AUTOCLAW_CHAT_HTTP_FAILED',
      }
      const code = publicCodes[failure.kind]
      if (!Object.hasOwn(publicCodes, failure.kind) || typeof code !== 'string' || !/^[A-Z][A-Z0-9_]{1,80}$/.test(code) ||
          !Number.isInteger(failure.status) || failure.status < 400 || failure.status > 599) fail('AUTOCLAW_HTTP_CLASSIFICATION_INVALID')
      return { code, status: failure.status, kind: failure.kind, retryable: false }
    },
    integrationStatus: Object.freeze({ chatDiagnostics: 'TRUSTED_CLASSIFIER_READY', oauthLoopback: typeof authPorts.authorizeLoopback === 'function' ? 'MOCKABLE_LIVE_NOT_RUN' : 'INTEGRATION_NOT_READY_LOOPBACK_PORT_REQUIRED' }),
    async close() { closed = true; cache.clear() },
  }
}

export { HOST_CONTRACT, REQUEST_PROFILES, ROUTES }
