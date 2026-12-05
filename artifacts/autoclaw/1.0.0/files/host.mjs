// Trusted artifact-bound AutoClaw services. All privileged requests resolve a
// fixed endpoint profile here; this module has no ambient network or storage.
import {
  APP_ID, CLIENT, ENDPOINTS, PACKAGE_ID, PRODUCT, PROVIDERS, VERSION,
  campaignBreakdown, modelDescriptor, nonEmpty, parseCatalog, parseCheckinResult, parseError,
  parseWallets, provider, safeCode, signInHeaders, tokenCredential,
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
    signerId: options.signer === false ? null : signingId,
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
      route(providerId, 'tasks', p.taskPath, 'GET', { ...bind }),
      route(providerId, 'checkin', p.checkinPath, 'POST', { ...bind, bodyRequired: true }),
      route(providerId, 'ledger', '/agent-assetmgr/api/v1/ledgers_std', 'GET', { ...bind, queryKeys: ['biz_app_id', 'page_size', 'wallet_scope'] }),
      route(providerId, 'refresh', providerId === 'autoclaw-cn' ? ENDPOINTS.agentRefresh : ENDPOINTS.refresh, 'POST', { auth: true, bootstrap: true, bodyRequired: true }),
    )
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
    if (['401', '200001', '200003'].includes(String(payload.code))) fail('AUTOCLAW_AUTH_EXPIRED')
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

export function createAutoClawHostServices({ authPorts = {}, state, clock, hash, random } = {}) {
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
  function signer(providerId, at = now()) {
    if (typeof hash !== 'function') fail('AUTOCLAW_HASH_PORT_NOT_READY')
    const value = signInHeaders(providerId, null, { now: at, traceId: traceId(), hash })
    if (typeof value['x-auth-sign'] !== 'string' || !/^[a-f0-9]{32}$/i.test(value['x-auth-sign'])) fail('AUTOCLAW_SIGNER_PORT_INVALID')
    return value
  }
  const signers = Object.freeze({ [signingId]: (draft = {}, context) => {
    const providerId = context?.providerId ?? context?.accountRef?.providerId ?? draft.providerId
    const headers = signer(providerId)
    // Keep the original bootstrap header-only port while implementing the
    // transport signer contract, which must return the complete signed draft.
    return context === undefined ? headers : { ...draft, headers: { ...headers, ...draft.headers } }
  } })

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
      if (key === 'biz_app_id' && text !== 'autoclaw' || key === 'wallet_scope' && text !== 'campaign' || key === 'page_size' && (!/^\d+$/.test(text) || Number(text) < 1 || Number(text) > 200)) fail('AUTOCLAW_QUERY_INVALID')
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
      const [walletPayload, ledgerPayload] = await Promise.all([
        request(context, `${context.providerId}.wallets`, { query: { biz_app_id: 'autoclaw' } }).catch(error => { if (error.code === 'AUTOCLAW_AUTH_EXPIRED' || error.code === 'AUTOCLAW_CANCELLED') throw error; return null }),
        request(context, `${context.providerId}.ledger`, { query: { biz_app_id: 'autoclaw', page_size: 200, wallet_scope: 'campaign' } }).catch(error => { if (error.code === 'AUTOCLAW_AUTH_EXPIRED' || error.code === 'AUTOCLAW_CANCELLED') throw error; return null }),
      ])
      const wallet = walletPayload ? dataOf(walletPayload) : null
      const snapshot = wallet ? parseWallets(context.providerId, context.accountRef, wallet, now()) : parseWallets(context.providerId, context.accountRef, null, now())
      const ledger = ledgerPayload ? dataOf(ledgerPayload) : null
      const entries = ledger?.items ?? ledger?.ledgers ?? ledger?.records
      const campaigns = Array.isArray(entries) ? campaignBreakdown(entries, now()) : null
      snapshot.extensions.autoclaw.ledgerState = Array.isArray(entries) ? 'known' : 'unknown'
      if (campaigns) snapshot.extensions.autoclaw.campaigns = campaigns
      const profile = await request(context, `${context.providerId}.profile`).then(dataOf).catch(error => { if (error.code === 'AUTOCLAW_AUTH_EXPIRED' || error.code === 'AUTOCLAW_CANCELLED') throw error; return null })
      if (profile) snapshot.extensions.autoclaw.profileState = 'known'
      else snapshot.extensions.autoclaw.profileState = 'unknown'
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
        const taskResponse = await request(local, `${context.providerId}.tasks`)
        const taskData = dataOf(taskResponse)
        const items = Array.isArray(taskData.tasks) ? taskData.tasks : Array.isArray(taskData.items) ? taskData.items : []
        const task = items.find(row => record(row) && ['daily_signin', 'daily-signin', 'checkin', 'daily_checkin'].includes(String(row.task_code ?? row.taskCode ?? row.code ?? '').toLowerCase()))
        const rawTaskId = task?.task_id ?? task?.taskId ?? task?.id
        const taskId = typeof rawTaskId === 'string' ? rawTaskId.trim() : rawTaskId
        if (!(typeof taskId === 'string' && taskId.length > 0 && taskId.length <= 128 || Number.isSafeInteger(taskId))) fail('AUTOCLAW_CHECKIN_TASK_UNAVAILABLE')
        current.value.checkins[day] = { idempotencyKey: input.idempotencyKey, phase: 'dispatched', at: now() }
        const pending = await saveState(port, dayKey, current, local.signal)
        const payload = dataOf(await request(local, `${context.providerId}.checkin`, { body: { task_id: taskId, source_id: PRODUCT } }))
        const parsed = parseCheckinResult(payload)
        const receipt = actionResult(input, context, { ...parsed, day }, parsed.outcome === 'unconfirmed' ? 'AUTOCLAW_ACTION_UNCONFIRMED' : undefined)
        pending.value.checkins[day] = { idempotencyKey: input.idempotencyKey, phase: parsed.outcome === 'unconfirmed' ? 'unconfirmed' : 'complete', at: now(), result: clone(receipt.result), receipt }
        await saveState(port, dayKey, pending, local.signal)
        return receipt
      } catch (error) {
        throw safeError(error)
      }
    })
  }

  function actionResult(input, context, result, code) {
    const unconfirmed = result?.outcome === 'unconfirmed'
    const resultCode = code ?? (unconfirmed ? 'AUTOCLAW_ACTION_UNCONFIRMED' : undefined)
    const safeResult = unconfirmed ? { ...result, reconciliationRequired: true } : result
    const value = { requestId: input.requestId, actionId: 'checkin', accountRef: clone(context.accountRef), input: {}, idempotencyKey: input.idempotencyKey, state: resultCode ? 'failed' : 'succeeded', result: safeResult }
    if (resultCode) value.error = { code: resultCode, message: resultCode, stage: 'checkin', retryable: false }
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
