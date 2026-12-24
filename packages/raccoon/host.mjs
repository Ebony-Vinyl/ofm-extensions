// Trusted artifact-bound host entry. Every effect is an explicit injected port.
// This module has no ambient fetch, filesystem, process, browser, or Node import.
import { PACKAGE_ID, CONTRACT, authMethods } from './descriptors.mjs'
import { ACCOUNT_RESTRICTED_MESSAGE, RaccoonError, aborted, accountKey, beijingDay, billRecords, configuration as parseConfiguration, copy, exact, fail, finite, maskPhone, modelsFromCatalogue, parseManual, reconcileCheckin, record, throwIfAccountRestricted, tokenClaims, unwrap, usageFromObservations } from './protocol.mjs'

const binding = Object.freeze({ target: 'header', name: 'authorization', secret: 'accessToken', prefix: 'Bearer ' })
const ORIGIN = 'https://xiaohuanxiong.com'
const STATE_KEY = 'raccoon-v1'
const BROWSER_FLOW_ID = 'raccoon-browser-login'
const endpointDefinitions = Object.freeze({
  'raccoon.chat': { path: '/api/web/llm/v2/chat/completions', method: 'POST', queryKeys: [], fixedHeaders: { 'x-raccoon-call-kind': 'session_turn' }, dynamicHeaders: { 'x-raccoon-session-id': 'sessionId', 'x-raccoon-turn-id': 'turnId' }, headers: { 'content-type': { const: 'application/json' }, accept: { enum: ['application/json', 'text/event-stream'] } }, bodySchema: { type: 'object' } },
  'raccoon.models': { path: '/api/web/llm/v2/model_catalog', method: 'GET', queryKeys: [], headers: { accept: { const: 'application/json' } } },
  'raccoon.balance': { path: '/api/web/points/v1/balance', method: 'GET', queryKeys: [], headers: { accept: { const: 'application/json' } } },
  'raccoon.entitlement': { path: '/api/web/auth/v1/entitlement_info', method: 'GET', queryKeys: [], headers: { accept: { const: 'application/json' } } },
  'raccoon.bills': { path: '/api/web/points/v1/bills', method: 'GET', queryKeys: ['type', 'paging.limit', 'paging.offset'], headers: { accept: { const: 'application/json' } } },
  'raccoon.setting': { path: '/api/web/office/v3/setting_info', method: 'GET', queryKeys: [], headers: { accept: { const: 'application/json' }, 'x-client-platform': { enum: ['desktop-mac', 'desktop-windows'] }, 'x-client-version': { const: 'v1.0.0' }, 'x-raccoon-language': { const: 'zh' } } },
  'raccoon.onboarding': { path: '/api/web/desktop/v1/login/points/grant', method: 'POST', queryKeys: [], headers: { accept: { const: 'application/json' }, 'content-type': { const: 'application/json' }, 'x-client-platform': { enum: ['desktop-mac', 'desktop-windows'] }, 'x-client-version': { const: 'v1.0.0' } }, bodySchema: { type: 'object' } },
  'raccoon.auth.exchange': { path: '/api/web/auth/v1/login_with_authorization_code', method: 'POST', queryKeys: [], headers: { accept: { const: 'application/json' }, 'content-type': { const: 'application/json' } }, bodySchema: { type: 'object', required: ['authorization_code'], properties: { authorization_code: { type: 'string', maxLength: 4096 } }, additionalProperties: false }, credentialBindings: [] },
  'raccoon.auth.refresh': { path: '/api/web/auth/v1/refresh', method: 'POST', queryKeys: [], headers: { accept: { const: 'application/json' }, 'content-type': { const: 'application/json' } }, bodySchema: { type: 'object', required: ['refresh_token'], properties: { refresh_token: { type: 'string', maxLength: 32768 } }, additionalProperties: false }, credentialBindings: [] },
  'raccoon.auth.user_info': { path: '/api/web/auth/v1/user_info', method: 'GET', queryKeys: [], headers: { accept: { const: 'application/json' } } },
})
const authEndpoints = Object.freeze({ exchange: 'raccoon.auth.exchange', refresh: 'raccoon.auth.refresh', user: 'raccoon.auth.user_info' })
const cloneEmpty = () => ({ version: 1, top: null, onboarding: null, attempts: {}, dailyTouches: {} })
function statusOf(error) { return error?.status ?? error?.details?.status }
function safeError(error) {
  if (error instanceof RaccoonError) return error
  throwIfAccountRestricted(error, statusOf(error))
  if (statusOf(error) === 401) return new RaccoonError('RACCOON_AUTH_EXPIRED', { status: 401 })
  if (error?.code === 'HOST_STATE_REVISION_CONFLICT') return new RaccoonError('HOST_STATE_REVISION_CONFLICT')
  if (['CANCELLED', 'AUTH_CANCELLED'].includes(error?.code)) return new RaccoonError('RACCOON_CANCELLED')
  return new RaccoonError('RACCOON_HOST_REQUEST_FAILED', { status: statusOf(error) })
}
function sourceIdentity(secrets) { return secrets.raccoonSubject ? `subject:${secrets.raccoonSubject}` : secrets.raccoonName ? `name:${secrets.raccoonName}` : null }

export function createRaccoonHostServices({ configuration = {}, authPorts = {}, state, clock, random, hash } = {}) {
  exact(configuration, ['platform', 'catalogueTtlMs', 'deriveQuotaLimits'])
  const settings = parseConfiguration({ mainOrigin: ORIGIN, approvedOrigins: [ORIGIN], platform: configuration.platform, catalogueTtlMs: configuration.catalogueTtlMs, deriveQuotaLimits: configuration.deriveQuotaLimits }), cache = new Map()
  // kinds are the spellings of catalog this host has read: "paid" for one that puts "-p" on
  // its ids, "free" for one that does not. Only once both have been read is a model listed
  // once, without the suffix; with one kind alone the vendor's own ids say everything
  // (magpie raccoon 0.1.40).
  const kinds = new Set()
  const noteKind = models => { kinds.add((models ?? []).some(m => /-p$/.test(String(m?.id ?? ''))) ? 'paid' : 'free') }
  // Once both kinds are known, the bare spelling is the one listed; each model still says
  // the id it was listed by before, so a pick naming it keeps working.
  const dedupe = models => kinds.size < 2 ? models : models.map(model => {
    const id = String(model.id ?? ''), bare = id.endsWith('-p') ? id.slice(0, -2) : id
    return bare === id ? model : { ...copy(model), id: bare, upstreamId: bare, extensions: { ...copy(model.extensions ?? {}), raccoon: { ...copy(model.extensions?.raccoon ?? {}), former: id } } }
  })
  const requestProfiles = Object.fromEntries(Object.entries(endpointDefinitions).map(([endpointId, definition]) => [endpointId, { origin: ORIGIN, path: definition.path, method: definition.method, ...(definition.fixedHeaders ? { fixedHeaders: copy(definition.fixedHeaders) } : {}), ...(definition.dynamicHeaders ? { dynamicHeaders: copy(definition.dynamicHeaders) } : {}), headers: copy(definition.headers ?? {}), credentialBindings: copy(definition.credentialBindings ?? [binding]), ...(definition.queryKeys.length ? { queryKeys: [...definition.queryKeys] } : {}), ...(definition.bodySchema ? { bodySchema: copy(definition.bodySchema) } : {}) }]))
  const now = typeof clock === 'function' ? clock : typeof clock?.now === 'function' ? () => clock.now() : null
  let closed = false
  function open(signal) { if (closed) fail('RACCOON_CLOSED'); if (!now) fail('RACCOON_CLOCK_PORT_NOT_READY'); aborted(signal) }
  function digest(value) { if (typeof hash !== 'function') fail('RACCOON_HASH_PORT_NOT_READY'); const result = hash(value); if (typeof result !== 'string' || !/^[a-f0-9]{64}$/.test(result)) fail('RACCOON_HASH_PORT_INVALID'); return result }
  function stateToken() {
    if (typeof random !== 'function') fail('RACCOON_RANDOM_PORT_NOT_READY')
    const bytes = random(32)
    if (!(bytes instanceof Uint8Array) || bytes.length !== 32) fail('RACCOON_RANDOM_PORT_INVALID')
    return [...bytes].map(value => value.toString(16).padStart(2, '0')).join('')
  }
  function authContext(context) {
    open(context?.signal)
    if (!context || typeof context.transactionId !== 'string' || typeof context.nonce !== 'string' || !authMethods.some(method => method.id === context.method?.id)) fail('RACCOON_AUTH_CONTEXT_REQUIRED')
    return context
  }
  function scope(input, context) {
    open(context?.signal)
    if (!context || context.packageId !== PACKAGE_ID || context.providerId !== PACKAGE_ID || !/^[a-f0-9]{64}$/.test(context.artifactDigest ?? '') || !Number.isSafeInteger(context.expectedRevision) || context.expectedRevision < 1 || !record(context.credentialRef) || context.credentialRef.revision !== context.expectedRevision || typeof context.credentialRef.id !== 'string' || accountKey(context.accountRef) !== accountKey(input.accountRef)) fail('RACCOON_HOST_SCOPE_REQUIRED')
    return context
  }
  function plan(endpointId, requestId, { body, query } = {}) {
    const definition = endpointDefinitions[endpointId]
    if (!definition) fail('RACCOON_ENDPOINT_NOT_READY')
    if (query !== undefined && (!record(query) || Object.keys(query).some(key => !definition.queryKeys.includes(key) || typeof query[key] !== 'string' && typeof query[key] !== 'number' || String(query[key]).length > 128))) fail('RACCOON_INVALID_QUERY')
    if (body !== undefined && !['raccoon.onboarding'].includes(endpointId)) fail('RACCOON_INVALID_BODY')
    const url = new URL(definition.path, ORIGIN)
    for (const [key, value] of Object.entries(query ?? {})) url.searchParams.set(key, String(value))
    const headers = { accept: 'application/json' }
    if (body !== undefined) headers['content-type'] = 'application/json'
    if (['raccoon.setting', 'raccoon.onboarding'].includes(endpointId)) {
      headers['x-client-platform'] = settings.platform === 'darwin' ? 'desktop-mac' : 'desktop-windows'
      headers['x-client-version'] = 'v1.0.0'
      if (endpointId === 'raccoon.setting') headers['x-raccoon-language'] = 'zh'
    }
    return { requestId: String(requestId || 'raccoon-read').slice(0, 110), transport: 'http', url: url.href, method: definition.method, headers, ...(body === undefined ? {} : { body }), extensions: { ofmNative: { endpointId } } }
  }
  async function bootstrap(endpoint, context, { body, query } = {}, credential) {
    open(context.signal)
    if (typeof authPorts.bootstrapJson !== 'function') fail('RACCOON_BOOTSTRAP_PORT_NOT_READY')
    try {
      const result = await authPorts.bootstrapJson({ endpointId: authEndpoints[endpoint], ...(body === undefined ? {} : { body }), ...(query === undefined ? {} : { query }) }, { ...(credential ? { credential } : {}), signal: context.signal })
      open(context.signal); unwrap(result); return result
    } catch (error) { throw safeError(error) }
  }
  async function verifiedCredential(access, refresh, source, context, selection, prior) {
    const claims = tokenClaims(access)
    if (claims.expiresAt !== null && claims.expiresAt <= now() + 60000) fail('RACCOON_AUTH_EXPIRED')
    if (!claims.subject && !claims.name) fail('RACCOON_SUBJECT_UNRESOLVED')
    const secrets = { accessToken: claims.token, raccoonSource: source, ...(refresh ? { refreshToken: refresh } : {}), ...(claims.subject ? { raccoonSubject: claims.subject } : {}), ...(claims.name ? { raccoonName: claims.name } : {}), ...(selection ? { desktopSelection: selection } : {}) }
    if (prior && sourceIdentity(secrets) !== sourceIdentity(prior)) fail('RACCOON_SUBJECT_MISMATCH')
    // Known-origin authenticated validation happens privately before F03 commit.
    const info = unwrap(await bootstrap('user', context, {}, { secrets }))
    const phone = maskPhone(info.phone)
    if (phone) secrets.maskedPhone = phone
    return { secrets, ...(claims.expiresAt === null ? {} : { expiresAt: claims.expiresAt }) }
  }
  function authorization(state, callbackUri) {
    const url = new URL(`${ORIGIN}/code/authorize`)
    url.searchParams.set('login_source', 'desktop'); url.searchParams.set('appname', '办公小浣熊客户端'); url.searchParams.set('state', state)
    if (callbackUri) { url.searchParams.set('desktop_callback', 'loopback'); url.searchParams.set('redirect', callbackUri) }
    return url.href
  }
  async function exchange(code, context) {
    const data = unwrap(await bootstrap('exchange', context, { body: { authorization_code: code } }))
    if (typeof data.access_token !== 'string' || typeof data.refresh_token !== 'string' || !data.refresh_token.trim() || data.refresh_token.length > 32768) fail('RACCOON_INVALID_CREDENTIAL_RESPONSE')
    return verifiedCredential(data.access_token, data.refresh_token.trim(), 'browser', context)
  }
  async function desktop(context, selection, prior) {
    if (typeof selection !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(selection)) fail('RACCOON_DESKTOP_SELECTION_REQUIRED')
    if (typeof authPorts.desktopImport?.readSelected !== 'function') fail('RACCOON_DESKTOP_PORT_NOT_READY')
    const result = await authPorts.desktopImport.readSelected({ selection, maximumBytes: 262144, expectedSubject: prior?.raccoonSubject ?? null, signal: context.signal })
    open(context.signal)
    if (!record(result) || typeof result.accessToken !== 'string') fail('RACCOON_DESKTOP_IMPORT_FAILED')
    // Deliberately never read a refreshToken/refresh_token from this port result.
    return verifiedCredential(result.accessToken, '', 'desktop', context, selection, prior)
  }
  const adapter = {
    async begin(raw) {
      const context = authContext(raw), method = context.method.id
      if (method === 'desktop-readonly') { exact(context.input, ['selection'], ['selection']); return { state: 'completed', credential: await desktop(context, context.input.selection) } }
      if (method === 'manual-callback-or-token' && record(context.input) && Object.keys(context.input).length) {
        const parsed = parseManual(context.input, null)
        return { state: 'completed', credential: await verifiedCredential(parsed.access, parsed.refresh, 'manual', context) }
      }
      if (context.input !== null && context.input !== undefined) exact(context.input, [])
      if (method === 'manual-callback-or-token') {
        const upstreamState = stateToken(), privateState = { version: 1, transactionId: context.transactionId, nonce: context.nonce, method, upstreamState }
        return { state: 'waiting', privateState, presentation: { url: authorization(upstreamState), inputFormats: ['callback-url', 'access-token', 'token-pair'] } }
      }
      if (typeof authPorts.authorizeLoopback !== 'function') fail('RACCOON_LOOPBACK_PORT_NOT_READY')
      // The trusted loopback port owns the listener and browser. The provider
      // still generates and binds the upstream state so a callback from a
      // different flow cannot be exchanged for this account.
      const upstreamState = stateToken()
      let navigateUri
      if (typeof authPorts.prepareLoopback === 'function') {
        const prepared = await authPorts.prepareLoopback({ flowId: BROWSER_FLOW_ID, transactionId: context.transactionId, callbackPath: '/auth/callback', callbackPorts: [0], signal: context.signal })
        open(context.signal)
        let target
        try { target = new URL(prepared?.navigateUri) } catch { fail('RACCOON_LOOPBACK_URI_INVALID') }
        if (target.protocol !== 'http:' || !['127.0.0.1', 'localhost'].includes(target.hostname) || !target.port || target.username || target.password || target.pathname !== '/auth/callback' || target.search || target.hash) fail('RACCOON_LOOPBACK_URI_INVALID')
        navigateUri = target.href
      }
      const result = await authPorts.authorizeLoopback({ flowId: BROWSER_FLOW_ID, transactionId: context.transactionId, authorizationUrl: authorization(upstreamState, navigateUri), ...(navigateUri ? { navigateUri } : {}), state: upstreamState, signal: context.signal })
      open(context.signal)
      if (!record(result) || result.state !== upstreamState || typeof result.code !== 'string' || !result.code || result.code.length > 4096) fail('RACCOON_CALLBACK_MISMATCH')
      return { state: 'completed', credential: await exchange(result.code, context) }
    },
    async step(raw) {
      const context = authContext(raw), previous = context.privateState
      if (!record(previous) || previous.version !== 1 || previous.transactionId !== context.transactionId || previous.nonce !== context.nonce || previous.method !== context.method.id) fail('RACCOON_AUTH_TRANSACTION_MISMATCH')
      if (previous.method === 'manual-callback-or-token') {
        const parsed = parseManual(context.input, previous.upstreamState)
        return { state: 'completed', credential: parsed.code ? await exchange(parsed.code, context) : await verifiedCredential(parsed.access, parsed.refresh, 'manual', context) }
      }
      fail('RACCOON_AUTH_TRANSACTION_MISMATCH')
    },
    async refresh(context) {
      open(context?.signal)
      accountKey(context?.accountRef)
      const secrets = context.credential?.secrets
      if (!record(secrets) || !secrets.accessToken || !sourceIdentity(secrets)) fail('RACCOON_CREDENTIAL_UNAVAILABLE')
      if (secrets.raccoonSource === 'desktop') return desktop(context, secrets.desktopSelection, secrets)
      if (!secrets.refreshToken) fail('RACCOON_REAUTH_REQUIRED')
      const data = unwrap(await bootstrap('refresh', context, { body: { refresh_token: secrets.refreshToken } }))
      if (typeof data.access_token !== 'string' || data.refresh_token !== undefined && typeof data.refresh_token !== 'string') fail('RACCOON_INVALID_CREDENTIAL_RESPONSE')
      const nextRefresh = data.refresh_token?.trim() || secrets.refreshToken
      if (nextRefresh.length > 32768) fail('RACCOON_INVALID_CREDENTIAL_RESPONSE')
      // A browser sign-in's refresh token is its access token, and Raccoon answers 200 with
      // that same token and the same end: that is no renewal, so nothing is saved and the
      // token is used to its end (magpie raccoon 0.1.41).
      if (data.access_token === secrets.accessToken && nextRefresh === secrets.refreshToken) return context.credential
      return verifiedCredential(data.access_token, nextRefresh, secrets.raccoonSource ?? 'manual', context, undefined, secrets)
    },
  }

  async function request(context, endpoint, values = {}) {
    open(context.signal)
    if (typeof context.transport?.requestJson !== 'function') fail('RACCOON_TRANSPORT_PORT_NOT_READY')
    const endpointId = `raccoon.${endpoint}`
    const prepared = { ...plan(endpointId, context.requestId, values), credentialRef: copy(context.credentialRef) }
    try {
      const result = await context.transport.requestJson(prepared, { retry: { maxAttempts: 1 }, timeoutMs: endpoint === 'models' ? 10000 : 20000, maxJsonBytes: 4 * 1024 * 1024 })
      open(context.signal); unwrap(result); return result
    } catch (error) { throw safeError(error) }
  }
  function statePort(context) {
    const port = context.state ?? state
    if (typeof port?.read !== 'function' || typeof port.compareAndSwap !== 'function' || typeof port.withActionLease !== 'function') fail('RACCOON_STATE_PORT_NOT_READY')
    return port
  }
  async function readState(port) {
    const row = await port.read(STATE_KEY)
    if (!record(row) || !Number.isSafeInteger(row.revision) || row.revision < 0 || row.value !== null && (!record(row.value) || row.value.version !== 1 || !record(row.value.attempts) || !record(row.value.dailyTouches))) fail('RACCOON_STATE_INVALID')
    return { revision: row.revision, value: row.value === null ? cloneEmpty() : copy(row.value) }
  }
  async function saveState(port, stateRow, signal) { open(signal); const next = await port.compareAndSwap(STATE_KEY, stateRow.revision, stateRow.value); open(signal); if (next?.revision !== stateRow.revision + 1) fail('RACCOON_STATE_COMMIT_INVALID'); return { revision: next.revision, value: copy(next.value) } }
  async function bills(context, forCheckin = false) {
    if (forCheckin) return billRecords(await request(context, 'bills', { query: { 'paging.limit': 20, 'paging.offset': 0 } }))
    try { return billRecords(await request(context, 'bills', { query: { type: 'income', 'paging.limit': 200, 'paging.offset': 0 } })) }
    catch (error) { if (['RACCOON_AUTH_EXPIRED', 'RACCOON_CANCELLED', 'RACCOON_ACCOUNT_RESTRICTED'].includes(error.code)) throw error }
    let parsed
    for (const limit of [1000, 5000]) { const raw = await request(context, 'bills', { query: { 'paging.limit': limit, 'paging.offset': 0 } }); parsed = billRecords(raw); if (unwrap(raw).items.length < limit) break }
    return parsed
  }
  function settingBalance(payload) {
    const data = unwrap(payload), available = finite(data.available_points), daily = finite(data.daily_points)
    if (available === null) fail('RACCOON_INVALID_BALANCE')
    return { available_points: available, daily_points: daily }
  }
  async function balance(context) {
    try { const result = await request(context, 'balance'); if (finite(unwrap(result).available_points) === null) fail('RACCOON_INVALID_BALANCE'); return { payload: result, source: 'balance' } }
    catch (error) { if (['RACCOON_AUTH_EXPIRED', 'RACCOON_CANCELLED', 'RACCOON_ACCOUNT_RESTRICTED'].includes(error.code)) throw error }
    const port = statePort(context), day = beijingDay(now())
    return port.withActionLease(`daily-${day}`, async ({ signal } = {}) => {
      const local = { ...context, signal: signal ?? context.signal }, data = await readState(port)
      const previous = data.value.dailyTouches[day]
      if (previous?.state === 'dispatched') fail('RACCOON_SETTING_RECONCILE_REQUIRED')
      if (previous?.state === 'returned') {
        if (finite(previous.available_points) === null) fail('RACCOON_STATE_INVALID')
        return { payload: { data: { available_points: previous.available_points, daily_points: finite(previous.daily_points) } }, source: 'setting-info-cache' }
      }
      if (previous !== undefined) fail('RACCOON_STATE_INVALID')
      data.value.dailyTouches[day] = { state: 'dispatched', at: now() }
      const pending = await saveState(port, data, local.signal)
      const result = settingBalance(await request(local, 'setting'))
      pending.value.dailyTouches[day] = { state: 'returned', at: now(), ...result }
      await saveState(port, pending, local.signal)
      return { payload: { data: result }, source: 'setting-info' }
    })
  }
  const readMethods = {
    async 'models.list'(input, context) {
      exact(input, ['accountRef'], ['accountRef']); scope(input, context)
      const key = JSON.stringify([accountKey(context.accountRef), context.expectedRevision, ORIGIN]), old = cache.get(key)
      if (old && now() - old.at >= 0 && now() - old.at < settings.catalogueTtlMs) return dedupe(old.models)
      const raw = await request(context, 'models'), at = now(), models = modelsFromCatalogue(raw, { accountRef: context.accountRef, fetchedAt: at, origin: `${ORIGIN}/api/web/llm/v2` })
      noteKind(models)
      open(context.signal)
      if (cache.size >= 256) cache.delete(cache.keys().next().value)
      cache.set(key, { models: copy(models), at })
      return dedupe(models)
    },
    async 'models.refresh'(input, context) { exact(input, ['accountRef'], ['accountRef']); scope(input, context); cache.delete(JSON.stringify([accountKey(context.accountRef), context.expectedRevision, ORIGIN])); return readMethods['models.list'](input, context) },
    async 'usage.read'(input, context) {
      exact(input, ['accountRef'], ['accountRef']); scope(input, context)
      const port = statePort(context)
      const optional = promise => promise.catch(error => { if (['RACCOON_AUTH_EXPIRED', 'RACCOON_CANCELLED', 'RACCOON_ACCOUNT_RESTRICTED'].includes(error.code)) throw error; return null })
      const [points, entitlement, grantBills] = await Promise.all([balance(context), optional(request(context, 'entitlement')), optional(bills(context))])
      const at = now(), previous = await readState(port)
      const fingerprint = digest(JSON.stringify((grantBills?.items ?? []).map(row => [row.id, row.points, row.kind, row.expiresAt, row.expiresAt === null || row.expiresAt > at]).sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b)))))
      const result = usageFromObservations({ balance: points.payload, balanceSource: points.source, entitlement, bills: grantBills, accountRef: context.accountRef, now: at, previousTop: previous.value.top, grantFingerprint: fingerprint, deriveLimits: settings.deriveQuotaLimits })
      if (result.top && JSON.stringify(result.top) !== JSON.stringify(previous.value.top)) { previous.value.top = result.top; await saveState(port, previous, context.signal) }
      open(context.signal); return result.snapshot
    },
  }
  function invocation(input, context, result, code) {
    const value = { requestId: input.requestId, actionId: 'checkin', accountRef: copy(context.accountRef), input: {}, idempotencyKey: input.idempotencyKey, state: code ? code === 'RACCOON_CANCELLED' ? 'cancelled' : 'failed' : 'succeeded', result }
    if (code && value.state !== 'cancelled') value.error = { code, message: code === 'RACCOON_ACCOUNT_RESTRICTED' ? ACCOUNT_RESTRICTED_MESSAGE : code, stage: 'checkin', retryable: false }
    return value
  }
  async function invoke(input, context) {
    exact(input, ['requestId', 'actionId', 'accountRef', 'input', 'idempotencyKey'], ['requestId', 'actionId', 'accountRef', 'input', 'idempotencyKey']); exact(input.input, []); scope(input, context)
    if (input.actionId !== 'checkin' || !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(input.requestId ?? '') || !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(input.idempotencyKey ?? '')) fail('RACCOON_INVALID_ACTION')
    const port = statePort(context), day = beijingDay(now())
    return port.withActionLease(`daily-${day}`, async ({ signal } = {}) => {
      const local = { ...context, signal: signal ?? context.signal }, document = await readState(port)
      const existing = document.value.attempts[input.idempotencyKey]
      if (existing?.receipt) return { ...copy(existing.receipt), requestId: input.requestId }
      const uncertain = Object.values(document.value.attempts).find(row => row.day === day && row.phase !== 'complete')
      if (uncertain || document.value.dailyTouches[day]?.state === 'dispatched') return invocation(input, local, { outcome: 'unconfirmed', credit: null, reconciliationRequired: true }, 'RACCOON_ACTION_UNCONFIRMED')
      let current = document, before = null, onboarding = current.value.onboarding?.settled ? copy(current.value.onboarding) : { settled: false, granted: null, points: null }
      const update = async phase => { current.value.attempts[input.idempotencyKey] = { ...(current.value.attempts[input.idempotencyKey] ?? {}), day, phase }; current = await saveState(port, current, local.signal) }
      try {
        await update('reading-before')
        try { before = await bills(local, true) } catch (error) { if (['RACCOON_AUTH_EXPIRED', 'RACCOON_CANCELLED', 'RACCOON_ACCOUNT_RESTRICTED'].includes(error.code)) throw error }
        current.value.attempts[input.idempotencyKey].before = before
        if (current.value.dailyTouches[day] === undefined) {
          current.value.dailyTouches[day] = { state: 'dispatched', at: now() }
          await update('dispatching-daily')
          const dailyBalance = settingBalance(await request(local, 'setting'))
          current.value.dailyTouches[day] = { state: 'returned', at: now(), ...dailyBalance }
          await update('daily-returned')
        } else if (current.value.dailyTouches[day].state !== 'returned' || finite(current.value.dailyTouches[day].available_points) === null) fail('RACCOON_SETTING_RECONCILE_REQUIRED')
        if (!onboarding.settled) {
          await update('dispatching-onboarding')
          const grant = unwrap(await request(local, 'onboarding', { method: 'POST' }))
          onboarding = { settled: typeof grant.granted === 'boolean', granted: typeof grant.granted === 'boolean' ? grant.granted : null, points: grant.granted === false ? 0 : finite(grant.popup?.points) }
          if (onboarding.settled) current.value.onboarding = copy(onboarding)
          await update('onboarding-returned')
        } else onboarding = { settled: true, granted: false, points: 0 }
        const after = await bills(local, true), result = reconcileCheckin({ before, after, day, onboarding })
        const receipt = invocation(input, local, result, result.outcome === 'unconfirmed' ? 'RACCOON_ACTION_UNCONFIRMED' : null)
        current.value.attempts[input.idempotencyKey] = { day, phase: 'complete', receipt }
        // Bound historical receipts. Never evict an uncertain pending attempt.
        const completed = Object.keys(current.value.attempts).filter(key => current.value.attempts[key].phase === 'complete')
        for (const key of completed.slice(0, Math.max(0, completed.length - 64))) delete current.value.attempts[key]
        for (const old of Object.keys(current.value.dailyTouches)) if (old < day && current.value.dailyTouches[old].state === 'returned') delete current.value.dailyTouches[old]
        await saveState(port, current, local.signal)
        return receipt
      } catch (error) {
        const safe = safeError(error)
        // A persisted dispatched phase survives the error. Another invocation
        // must reconcile it; it must never blindly repeat uncertain effects.
        return invocation(input, local, { outcome: 'unconfirmed', credit: null, reconciliationRequired: true }, safe.code)
      }
    })
  }
  return { contract: CONTRACT, adapter, services: { read: { methods: readMethods }, actions: { invoke } }, credentialBindings: [copy(binding)], requestProfiles: copy(requestProfiles),
    async close() { closed = true; cache.clear() },
  }
}
