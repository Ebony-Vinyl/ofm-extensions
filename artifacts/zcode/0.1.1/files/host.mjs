import { APP_VERSION, authMethods, CODING_ORIGIN, CONTRACT, ORIGIN, PACKAGE_ID } from './descriptors.mjs'
import { accountKey, beijingDay, clone, fail, modelsFromConfig, parseClaim, record, token, usageFromBalance } from './protocol.mjs'
import { legacyMappings, prepareLegacyImport } from './legacy-import.mjs'

const REST = Object.freeze({ target: 'header', name: 'authorization', secret: 'zcodeToken', prefix: 'Bearer ' })
const DEVICE = Object.freeze({ target: 'header', name: 'x-device-mid', secret: 'deviceMid' })
const FLOW = Object.freeze({ target: 'header', name: 'authorization', secret: 'flowSecret', prefix: 'Bearer ' })
const REFRESH = Object.freeze({ target: 'body', path: ['token'], secret: 'zcodeToken' })
const FLOW_ID = /^[A-Za-z0-9_-]{1,256}$/
const CLIENT_HEADERS = Object.freeze({ 'user-agent': `ZCode/${APP_VERSION}`, 'http-referer': ORIGIN, 'x-zcode-app-version': APP_VERSION })
const ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/
const endpoint = Object.freeze({
  'zcode.start.chat': { origin: ORIGIN, path: '/api/v1/zcode-plan/anthropic/v1/messages', method: 'POST', binding: REST, stream: true, signer: 'zcode-start', responsePolicy: 'trusted-json-error-classifier', recoveryStatuses: [400, 403, 405, 429] },
  'zcode.coding.chat': { origin: CODING_ORIGIN, path: '/api/anthropic/v1/messages', method: 'POST', binding: REST, stream: true },
  'zcode.catalog': { origin: ORIGIN, path: '/api/v1/client/configs', method: 'GET', binding: REST, query: ['app_version', 'platform'] },
  'zcode.balance': { origin: ORIGIN, path: '/api/v1/zcode-plan/billing/balance', method: 'GET', binding: REST, query: ['app_version'] },
  'zcode.preview': { origin: ORIGIN, path: '/api/v1/zcode-plan/billing/preview', method: 'GET', binding: REST, query: ['app_version', 'platform'] },
  'zcode.activation': { origin: ORIGIN, path: '/api/v1/event/report', method: 'POST', binding: REST },
  'zcode.claim': { origin: ORIGIN, path: '/api/v1/zcode-plan/billing/claim', method: 'POST', binding: REST },
  'zcode.oauth.init': { origin: ORIGIN, path: '/api/v1/oauth/cli/init', method: 'POST', bootstrap: true },
  'zcode.oauth.poll': { origin: ORIGIN, path: '/api/v1/oauth/cli/poll/{flowId}', method: 'GET', bootstrap: true, pathParams: { flowId: { pattern: FLOW_ID.source } } },
  'zcode.oauth.refresh': { origin: ORIGIN, path: '/api/v1/oauth/cli/init', method: 'POST', bootstrap: true },
})

function profile(row, id) {
  const bindings = row.bootstrap ? [id === 'zcode.oauth.refresh' ? REFRESH : FLOW, DEVICE] : row.binding ? [row.binding, ...(row.origin === ORIGIN ? [DEVICE] : [])] : []
  return {
    origin: row.origin, path: row.path, method: row.method, queryKeys: [...(row.query ?? [])],
    ...(row.pathParams ? { pathParams: clone(row.pathParams) } : {}),
    staticHeaders: { ...CLIENT_HEADERS, ...(!row.stream ? { accept: 'application/json' } : { 'anthropic-version': '2023-06-01' }), ...(row.method === 'POST' ? { 'content-type': 'application/json' } : {}) },
    ...(row.stream ? { headers: { accept: { enum: ['text/event-stream', 'application/json'] } } } : {}),
    credentialBindings: clone(bindings), responseProtocol: row.stream ? 'anthropic-messages' : 'json', ...(row.signer ? { signerId: row.signer } : {}),
    ...(row.responsePolicy ? { responsePolicy: row.responsePolicy } : {}),
    ...(row.recoveryStatuses ? { recoveryStatuses: [...row.recoveryStatuses] } : {}),
  }
}
const requestProfiles = Object.freeze(Object.fromEntries(Object.entries(endpoint).map(([id, row]) => [id, profile(row, id)])))
function openCheck(closed, clock, signal) { if (closed) fail('ZCODE_HOST_CLOSED'); if (typeof clock !== 'function') fail('ZCODE_CLOCK_PORT_NOT_READY'); if (signal?.aborted) fail('ZCODE_CANCELLED') }
function contextCheck(input, context) { openCheck(false, context?.clock ?? (() => 0), context?.signal); if (!context || context.packageId !== PACKAGE_ID || context.providerId !== PACKAGE_ID || !/^[a-f0-9]{64}$/.test(context.artifactDigest ?? '') || accountKey(context.accountRef) !== accountKey(input.accountRef) || !Number.isSafeInteger(context.expectedRevision) || context.expectedRevision < 1 || context.credentialRef?.revision !== context.expectedRevision || typeof context.credentialRef.id !== 'string' || typeof context.transport?.requestJson !== 'function') fail('ZCODE_HOST_SCOPE_REQUIRED'); return context }
function plan(endpointId, requestId, options = {}) {
  const row = endpoint[endpointId]; if (!row) fail('ZCODE_ENDPOINT_UNKNOWN')
  const url = new URL(row.path, row.origin); for (const [key, value] of Object.entries(options.query ?? {})) { if (!row.query?.includes(key)) fail('ZCODE_QUERY_INVALID'); url.searchParams.set(key, String(value)) }
  return { requestId: String(requestId ?? `zcode-${endpointId.split('.').at(-1)}`), transport: row.stream ? 'sse' : 'http', url: url.href, method: row.method, headers: row.method === 'POST' ? { accept: row.stream ? 'text/event-stream' : 'application/json', 'content-type': 'application/json', ...(row.stream ? { 'anthropic-version': '2023-06-01' } : {}) } : { accept: 'application/json' }, ...(options.body === undefined ? {} : { body: clone(options.body) }), ...(options.credentialRef ? { credentialRef: clone(options.credentialRef) } : {}), extensions: { ofmNative: { endpointId } } }
}
function readStatePort(context, state) { const port = context?.state ?? state; if (typeof port?.read !== 'function' || typeof port?.compareAndSwap !== 'function' || typeof port?.withActionLease !== 'function') fail('ZCODE_STATE_PORT_NOT_READY'); return port }

export function createZcodeHostServices({ authPorts = {}, clock = Date.now, random, state } = {}) {
  let closed = false; const cache = new Map()
  const now = () => { const value = typeof clock === 'function' ? clock() : clock?.now?.(); if (!Number.isFinite(value)) fail('ZCODE_CLOCK_PORT_INVALID'); return value }
  // A Start Plan reply with code 3012 and suspension words holds the account for 24 hours,
  // and this computer's other accounts send no Start Plan or gift request meanwhile
  // (magpie zcode 0.1.85). The hold lives in the state document so a restart asks nothing.
  const SUSPEND_WORDS = /suspended|misus|non-zcode client|违规|停用|封禁|代理到非zcode/i
  const SUSPEND_HOLD_MS = 86400000
  const START_GATED = ['zcode.start.chat', 'zcode.claim', 'zcode.preview', 'zcode.activation']
  const memoryHolds = new Map()
  const holdKeyOf = context => String(context?.accountRef?.accountId)
  function isSuspension(value) {
    if (typeof value === 'string') { try { value = JSON.parse(value) } catch { return /\b3012\b/.test(value) && SUSPEND_WORDS.test(value) } }
    if (!record(value)) return false
    const code = value.code ?? value.error?.code
    if (Number(code) !== 3012) return false
    let said = ''
    try { said = JSON.stringify(value) } catch { said = '' }
    return SUSPEND_WORDS.test(said)
  }
  async function readHolds(context) {
    // The Start Plan hold is shared by every ZCode account on this computer and
    // must survive restarts, so it belongs to the package-level state port. The
    // per-account provider state in context only stores this account's attempts.
    const port = state ?? context?.state
    if (typeof port?.read !== 'function') return Object.fromEntries(memoryHolds)
    try { const row = await port.read(stateKey); return record(row?.value?.suspended) ? row.value.suspended : {} } catch { return Object.fromEntries(memoryHolds) }
  }
  async function writeHolds(context, holds) {
    const port = state ?? context?.state
    memoryHolds.clear(); for (const [key, value] of Object.entries(holds)) memoryHolds.set(key, value)
    if (typeof port?.read !== 'function' || typeof port?.compareAndSwap !== 'function') return
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        const row = await port.read(stateKey)
        const value = record(row?.value) ? { ...row.value } : { version: 1, attempts: {} }
        if (Object.keys(holds).length) value.suspended = holds; else delete value.suspended
        await port.compareAndSwap(stateKey, row.revision, value)
        return
      } catch { /* a concurrent writer kept the revision; the hold is still in memory */ }
    }
  }
  async function gateStart(context, endpointId) {
    if (!START_GATED.includes(endpointId)) return
    const key = holdKeyOf(context)
    if (!key || key === 'undefined') return
    const holds = await readHolds(context), at = now(), mine = holds[key]
    if (mine && Number(mine.until) > at) fail('ZCODE_START_SUSPENDED', { status: 405, until: mine.until })
    const other = Object.entries(holds).find(([name, value]) => name !== key && Number(value?.until) > at)
    if (other) fail('ZCODE_START_PLAN_HELD', { status: 429, until: other[1].until, retryAfterSeconds: Math.max(1, Math.ceil((Number(other[1].until) - at) / 1000)) })
  }
  async function armSuspension(context, response) {
    const body = response?.body ?? response?.data ?? response
    if (!isSuspension(body)) return false
    const key = holdKeyOf(context)
    if (!key || key === 'undefined') return false
    const holds = await readHolds(context), until = now() + SUSPEND_HOLD_MS
    holds[key] = { until }
    await writeHolds(context, holds)
    return true
  }
  async function clearSuspensions(context) { await writeHolds(context, {}) }
  const request = async (context, endpointId, options = {}) => {
    openCheck(closed, clock, context.signal)
    await gateStart(context, endpointId)
    const response = await context.transport.requestJson(plan(endpointId, context.requestId, { ...options, credentialRef: context.credentialRef }), { retry: { maxAttempts: 1 }, timeoutMs: options.timeoutMs ?? 20000, maxJsonBytes: 4 * 1024 * 1024, ...(context.signal ? { signal: context.signal } : {}) })
    openCheck(closed, clock, context.signal)
    if (response?.status >= 400) {
      if (await armSuspension(context, response)) { const holds = await readHolds(context); fail('ZCODE_START_SUSPENDED', { status: 405, until: holds[holdKeyOf(context)]?.until }) }
      fail(response.status === 401 ? 'ZCODE_AUTH_EXPIRED' : 'ZCODE_UPSTREAM_REJECTED')
    }
    return response
  }
  const scope = (input, context) => { contextCheck(input, context); return context }
  const stateKey = 'zcode-v1'
  async function readState(port) { const row = await port.read(stateKey); if (!row || !Number.isSafeInteger(row.revision) || row.value !== null && typeof row.value !== 'object') fail('ZCODE_STATE_INVALID'); return { revision: row.revision, value: row.value ?? { version: 1, attempts: {} } } }
  async function saveState(port, row) { const next = await port.compareAndSwap(stateKey, row.revision, row.value); if (next?.revision !== row.revision + 1) fail('ZCODE_STATE_COMMIT_INVALID'); return next }
  const read = {
    async 'models.list'(input, context) { const ctx = scope(input, context); const key = JSON.stringify([accountKey(ctx.accountRef), ctx.expectedRevision]); const old = cache.get(key); if (old && now() - old.at < 600000) return clone(old.value); const catalog = await request(ctx, 'zcode.catalog', { query: { app_version: APP_VERSION, platform: 'unknown' } }); let balance = null; try { balance = await request(ctx, 'zcode.balance', { query: { app_version: APP_VERSION } }) } catch {} const models = modelsFromConfig(catalog, ctx.accountRef, now(), balance?.data ?? balance); cache.set(key, { at: now(), value: models }); return clone(models) },
    async 'models.refresh'(input, context) { const ctx = scope(input, context); cache.delete(JSON.stringify([accountKey(ctx.accountRef), ctx.expectedRevision])); return read['models.list'](input, context) },
    async 'usage.read'(input, context) { const ctx = scope(input, context); const balance = await request(ctx, 'zcode.balance', { query: { app_version: APP_VERSION } }); let preview = null; try { preview = await request(ctx, 'zcode.preview', { query: { app_version: APP_VERSION, platform: 'unknown' } }) } catch {} return usageFromBalance(balance, ctx.accountRef, now(), preview) },
  }
  const heldCodes = new Set(['ZCODE_START_SUSPENDED', 'ZCODE_START_PLAN_HELD'])
  const actions = {
    async invoke(input, context) {
      const ctx = scope(input, context)
      if (!input || input.actionId !== 'checkin' || !ID.test(input.requestId ?? '') || !ID.test(input.idempotencyKey ?? '') || JSON.stringify(input.input ?? {}) !== '{}') fail('ZCODE_INVALID_ACTION')
      const holds = await readHolds(ctx), at = now(), key = holdKeyOf(ctx), mine = holds[key]
      if (mine && Number(mine.until) > at) return { requestId: input.requestId, actionId: 'checkin', accountRef: clone(ctx.accountRef), input: {}, idempotencyKey: input.idempotencyKey, state: 'failed', result: { outcome: 'suspended', until: mine.until }, error: { code: 'ZCODE_START_SUSPENDED', message: 'ZCode suspended this Start Plan account; the hold ends at ' + new Date(mine.until).toISOString(), stage: 'checkin', retryable: false, details: { status: 405, until: mine.until, retryAfterSeconds: Math.max(1, Math.ceil((Number(mine.until) - at) / 1000)) } } }
      const other = Object.entries(holds).find(([name, value]) => name !== key && Number(value?.until) > at)
      if (other) {
        const until = Number(other[1].until), retryAfterSeconds = Math.max(1, Math.ceil((until - at) / 1000))
        return { requestId: input.requestId, actionId: 'checkin', accountRef: clone(ctx.accountRef), input: {}, idempotencyKey: input.idempotencyKey, state: 'failed', result: { outcome: 'held', until }, error: { code: 'ZCODE_START_PLAN_HELD', message: 'Another ZCode Start Plan account on this computer is suspended; the hold ends at ' + new Date(until).toISOString(), stage: 'checkin', retryable: false, details: { status: 429, until, retryAfterSeconds } } }
      }
      const port = readStatePort(ctx, state), day = beijingDay(at)
      return port.withActionLease(`daily-${day}`, async ({ signal } = {}) => {
        const local = { ...ctx, signal }, row = await readState(port)
        if (row.value.attempts[input.idempotencyKey]?.receipt) return { ...clone(row.value.attempts[input.idempotencyKey].receipt), requestId: input.requestId }
        let plans = []
        try {
          for (const event of ['app_launch', 'app_daily_active']) await request(local, 'zcode.activation', { body: { event, device_mid: local.accountRef.accountId, platform: 'unknown', app_version: APP_VERSION } })
          const preview = await request(local, 'zcode.preview', { query: { app_version: APP_VERSION, platform: 'unknown' } })
          plans = (preview?.data?.plans ?? []).filter(item => typeof item?.plan_id === 'string')
        } catch (error) { if (heldCodes.has(error?.code)) throw error }
        const results = []
        for (const item of plans) {
          try { results.push(parseClaim(await request(local, 'zcode.claim', { body: { plan_id: item.plan_id } }))) }
          catch (error) { if (heldCodes.has(error?.code)) throw error; results.push({ outcome: error?.code === 'ZCODE_CANCELLED' ? 'cancelled' : 'unconfirmed', credit: null, message: error?.code ?? 'claim failed' }) }
        }
        const claimed = results.some(item => item.outcome === 'claimed'), captcha = results.some(item => item.outcome === 'captcha')
        const receipt = { requestId: input.requestId, actionId: 'checkin', accountRef: clone(ctx.accountRef), input: {}, idempotencyKey: input.idempotencyKey, state: results.some(item => item.outcome === 'cancelled') ? 'cancelled' : 'succeeded', result: { outcome: captcha ? 'captcha' : claimed ? 'claimed' : plans.length ? 'already-done' : 'unconfirmed', credit: results.reduce((sum, item) => sum + (item.credit ?? 0), 0) || null, plans: results } }
        row.value.attempts[input.idempotencyKey] = { day, receipt }
        await saveState(port, row)
        return receipt
      })
    },
  }
  function randomHex(size) {
    if (typeof random !== 'function') fail('ZCODE_RANDOM_PORT_NOT_READY')
    const bytes = random(size)
    if (!(bytes instanceof Uint8Array) || bytes.length !== size) fail('ZCODE_RANDOM_PORT_INVALID')
    return [...bytes].map(value => value.toString(16).padStart(2, '0')).join('')
  }
  function deviceMid() {
    const hex = randomHex(16)
    return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-${((parseInt(hex[16], 16) & 3) | 8).toString(16)}${hex.slice(17, 20)}-${hex.slice(20)}`
  }
  function providerOf(input) {
    if (input?.provider === undefined || input.provider === 'zai') return 'zai'
    if (input.provider === 'bigmodel') return 'bigmodel'
    fail('ZCODE_PROVIDER_INVALID')
  }
  async function bootstrap(endpointId, values, credential, signal) {
    openCheck(closed, clock, signal)
    let response
    try { response = await authPorts.bootstrapJson({ endpointId, ...values }, { credential: clone(credential), signal }) }
    catch (error) {
      openCheck(closed, clock, signal)
      if (['CANCELLED', 'AUTH_CANCELLED'].includes(error?.code)) fail('ZCODE_CANCELLED')
      const status = error?.status ?? error?.details?.status
      if (status === 401) fail('ZCODE_AUTH_EXPIRED')
      fail('ZCODE_AUTH_REQUEST_FAILED', Number.isInteger(status) ? { status } : {})
    }
    openCheck(closed, clock, signal)
    if (!record(response)) fail('ZCODE_AUTH_RESPONSE_INVALID')
    if (response.code !== undefined && ![0, '0', 200, '200'].includes(response.code)) fail('ZCODE_AUTH_REJECTED')
    const data = response.data ?? response
    if (!record(data)) fail('ZCODE_AUTH_RESPONSE_INVALID')
    return data
  }
  function waiting(privateState) {
    return { state: 'waiting', privateState, presentation: { url: privateState.authorizationUrl, authorizationUrl: privateState.authorizationUrl, pollIntervalMs: privateState.pollIntervalMs, expiresAt: privateState.expiresAt } }
  }
  const adapter = {
    async begin(input) {
      openCheck(closed, clock, input?.signal)
      if (!input || !authMethods.some(method => method.id === input.method?.id) || typeof input.transactionId !== 'string' || !ID.test(input.transactionId) || typeof input.nonce !== 'string' || input.nonce.length < 16) fail('ZCODE_AUTH_CONTEXT_REQUIRED')
      const provider = providerOf(input.input)
      if (input.method.id === 'token-import') {
        if (!record(input.input) || Object.keys(input.input).some(key => !['token', 'provider', 'deviceMid'].includes(key)) || typeof input.input.token !== 'string') fail('ZCODE_TOKEN_IMPORT_REQUIRED')
        const value = token(input.input.token)
        if (input.input.deviceMid !== undefined && (typeof input.input.deviceMid !== 'string' || !input.input.deviceMid || input.input.deviceMid.length > 256 || /[\u0000-\u001f\u007f]/.test(input.input.deviceMid))) fail('ZCODE_DEVICE_INVALID')
        await clearSuspensions({ state, accountRef: { packageId: PACKAGE_ID, providerId: PACKAGE_ID, accountId: 'sign-in' } })
      return { state: 'completed', credential: { secrets: { zcodeToken: value, provider, deviceMid: input.input.deviceMid ?? deviceMid() } } }
      }
      if (input.input != null && (!record(input.input) || Object.keys(input.input).some(key => key !== 'provider'))) fail('ZCODE_AUTH_INPUT_INVALID')
      if (typeof authPorts.bootstrapJson === 'function') {
        const credential = { secrets: { flowSecret: randomHex(32), deviceMid: deviceMid() } }
        const started = await bootstrap('zcode.oauth.init', { body: { provider } }, credential, input.signal)
        let url
        try { url = new URL(started.authorize_url) } catch { fail('ZCODE_OAUTH_START_INVALID') }
        if (typeof started.flow_id !== 'string' || !FLOW_ID.test(started.flow_id) || url.protocol !== 'https:' || url.username || url.password || url.hash) fail('ZCODE_OAUTH_START_INVALID')
        const back = `${ORIGIN}/app/oauth/login?${new URLSearchParams({ redirect: 'zcode://oauth/callback', app_version: APP_VERSION })}`
        url.searchParams.set(provider === 'bigmodel' ? 'redirect' : 'redirect_uri', back)
        const at = now(), serverExpiry = Number(started.expires_at) * 1000
        const expiresAt = Math.min(at + 300000, Number.isFinite(serverExpiry) && serverExpiry > 0 ? serverExpiry : at + 300000)
        if (expiresAt <= at) fail('ZCODE_AUTH_EXPIRED')
        const seconds = Number(started.poll_interval_sec)
        const pollIntervalMs = Number.isFinite(seconds) && seconds >= 1 ? Math.min(seconds * 1000, 300000) : 2000
        return waiting({ version: 1, transactionId: input.transactionId, nonce: input.nonce, methodId: input.method.id, provider, flowId: started.flow_id, credential, authorizationUrl: url.href, expiresAt, pollIntervalMs, nextPollAt: at + pollIntervalMs })
      }
      // Compatibility for hosts that already supplied the earlier private ports.
      if (typeof authPorts.oauthStart !== 'function' || typeof authPorts.oauthPoll !== 'function') fail('ZCODE_OAUTH_PORT_NOT_READY')
      const started = await authPorts.oauthStart({ provider, transactionId: input.transactionId, nonce: input.nonce, signal: input.signal })
      openCheck(closed, clock, input.signal)
      if (!started?.flowId || !started.authorizationUrl) fail('ZCODE_OAUTH_START_INVALID')
      const result = await authPorts.oauthPoll({ flowId: started.flowId, authorizationUrl: started.authorizationUrl, signal: input.signal })
      openCheck(closed, clock, input.signal)
      if (!result?.token) fail('ZCODE_OAUTH_RESULT_INVALID')
      return { state: 'completed', credential: { secrets: { zcodeToken: token(result.token), provider, deviceMid: result.deviceMid ?? deviceMid(), ...(typeof result.subject === 'string' && result.subject ? { subject: result.subject } : {}) } } }
    },
    async step(input) {
      openCheck(closed, clock, input?.signal)
      const previous = input?.privateState
      if (!record(previous) || previous.version !== 1 || previous.transactionId !== input.transactionId || previous.nonce !== input.nonce || previous.methodId !== input.method?.id || previous.methodId !== 'browser-oauth' || !FLOW_ID.test(previous.flowId ?? '')) fail('ZCODE_AUTH_TRANSACTION_MISMATCH')
      if (now() >= previous.expiresAt) fail('ZCODE_AUTH_EXPIRED')
      if (now() < previous.nextPollAt) return waiting(clone(previous))
      let result
      try { result = await bootstrap('zcode.oauth.poll', { pathParams: { flowId: previous.flowId } }, previous.credential, input.signal) }
      catch (error) {
        if (error.code !== 'ZCODE_AUTH_REQUEST_FAILED' || error.status >= 400 && error.status < 500 && ![408, 429].includes(error.status)) throw error
        return waiting({ ...clone(previous), nextPollAt: now() + previous.pollIntervalMs })
      }
      if (result.status === 'pending') return waiting({ ...clone(previous), nextPollAt: now() + previous.pollIntervalMs })
      if (result.status === 'failed') fail('ZCODE_AUTH_DENIED')
      if (result.status !== 'ready' || typeof result.token !== 'string' || typeof result.user?.user_id !== 'string') fail('ZCODE_OAUTH_RESULT_INVALID')
      await clearSuspensions({ state, accountRef: { packageId: PACKAGE_ID, providerId: PACKAGE_ID, accountId: 'sign-in' } })
      return { state: 'completed', credential: { secrets: { zcodeToken: token(result.token), provider: previous.provider, deviceMid: previous.credential.secrets.deviceMid, subject: result.user.user_id } } }
    },
    async refresh(input) {
      openCheck(closed, clock, input?.signal)
      const old = input?.credential?.secrets
      if (!old?.zcodeToken) fail('ZCODE_CREDENTIAL_UNAVAILABLE')
      let result
      if (typeof authPorts.bootstrapJson === 'function') result = await bootstrap('zcode.oauth.refresh', { body: {} }, input.credential, input.signal)
      else {
        if (typeof authPorts.oauthRefresh !== 'function') fail('ZCODE_REFRESH_PORT_NOT_READY')
        result = await authPorts.oauthRefresh({ token: old.zcodeToken, provider: old.provider, signal: input.signal })
        openCheck(closed, clock, input.signal)
      }
      const renewed = result?.zcode_jwt ?? result?.access_token ?? result?.token
      if (typeof renewed !== 'string') fail('ZCODE_REFRESH_INVALID')
      return { secrets: { ...old, zcodeToken: token(renewed), ...(result.deviceMid ? { deviceMid: result.deviceMid } : {}) } }
    },
  }
  async function onRequestFailure({ diagnostic } = {}, context) {
    if (isSuspension(diagnostic)) await armSuspension(context, { body: diagnostic })
    return { retry: false }
  }
  function onHttpFailure({ status, diagnostic } = {}) {
    if (isSuspension(diagnostic)) return { code: 'ZCODE_START_SUSPENDED', message: 'ZCode suspended this Start Plan account.', stage: 'request', retryable: false, details: { status: Number.isInteger(status) ? status : 405 } }
    if (status === 401) return { code: 'ZCODE_AUTH_EXPIRED', message: 'ZCode rejected the credential.', stage: 'request', retryable: false, details: { status } }
    if (status === 429) return { code: 'ZCODE_RATE_LIMIT', message: 'ZCode rate limited the request.', stage: 'request', retryable: false, details: { status } }
    return { code: 'ZCODE_UPSTREAM_REJECTED', message: 'ZCode rejected the request.', stage: 'request', retryable: status >= 500, details: { status } }
  }
  return { legacyImports: { mappings: legacyMappings, prepare(input, options) { if (closed) fail('ZCODE_HOST_CLOSED'); return prepareLegacyImport(input, options) } }, contract: CONTRACT, adapter, requestProfiles: clone(requestProfiles), credentialBindings: [clone(REST)], signers: { 'zcode-start': async (draft, context) => { await gateStart(context, 'zcode.start.chat'); return draft } }, services: { read: { methods: read }, actions }, onRequestFailure, onHttpFailure, integrationStatus: { providerApi: 'ofm-provider-api/3', liveBehavior: 'NOT_RUN', realUpstream: 'NOT_RUN' }, async close() { closed = true; cache.clear() } }
}
