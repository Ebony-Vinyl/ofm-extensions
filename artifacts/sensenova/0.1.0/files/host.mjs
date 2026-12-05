import { ID, PROVIDER, HOST_CONTRACT, ORIGINS, descriptor, BROWSER_HINTS, copy, record, safe, exact, accountKey, aborted, fail, pkcePair, keyPrefix, identityFromTokens, normalizeKey, authorizeUrl, exchangeForm, refreshForm, allowedLoginUrl, collectCookies, cookieHeader, modelsFromCatalog, fallbackModels, poolList, usageFromPools, unknownUsage } from './protocol.mjs'

const apiBinding = { target: 'header', name: 'authorization', secret: 'apiKey', prefix: 'Bearer ' }
const consoleBinding = { target: 'header', name: 'authorization', secret: 'accessToken', prefix: 'Bearer ' }
const messageBinding = { target: 'header', name: 'x-api-key', secret: 'apiKey' }
const oauthHeaders = { ...BROWSER_HINTS, origin: ORIGINS.console, referer: ORIGINS.console + '/', accept: 'application/json', 'content-type': 'application/x-www-form-urlencoded' }
const consoleHeaders = { ...BROWSER_HINTS, origin: ORIGINS.console, referer: ORIGINS.console + '/console/keys', accept: 'application/json', 'content-type': 'application/json' }
const statusOf = e => e?.status ?? e?.details?.status
const keyType = 'API_KEY_TYPE_TOKEN_PLAN'
function profiles() {
  const result = {}
  for (const [kind, pathname, binding] of [['chat', '/v1/chat/completions', apiBinding], ['responses', '/v1/responses', apiBinding], ['messages', '/v1/messages', messageBinding]]) result[`sensenova.${kind}`] = { origin: ORIGINS.api, path: pathname, method: 'POST', headers: { 'content-type': { const: 'application/json' }, accept: { enum: ['application/json', 'text/event-stream'] }, ...(kind === 'messages' ? { 'anthropic-version': { const: '2023-06-01' } } : {}) }, credentialBindings: [binding], bodySchema: { type: 'object' } }
  result['sensenova.models'] = { origin: ORIGINS.api, path: '/v1/models', method: 'GET', headers: { accept: { const: 'application/json' } }, credentialBindings: [apiBinding] }
  result['sensenova.probe'] = { ...copy(result['sensenova.models']), responseEnvelope: true, acceptedStatuses: [401, 403, 429, 500, 503] }
  result['sensenova.pools'] = { origin: ORIGINS.console, path: '/lite/console/v1/tokenplan/pool-usage', method: 'GET', staticHeaders: { ...BROWSER_HINTS, accept: 'application/json', referer: ORIGINS.console + '/console' }, headers: {}, credentialBindings: [consoleBinding] }
  for (const [host, origin] of [['browser', ORIGINS.console], ['iam', ORIGINS.signin]]) result[`sensenova.${host}.token`] = { origin, path: '/oauth2/token', method: 'POST', staticHeaders: copy(oauthHeaders), headers: {}, credentialBindings: [], redirectMode: 'manual', responseEnvelope: true, acceptedStatuses: [400, 401, 403, 429, 500, 503], bodySchema: { type: 'string' } }
  result['sensenova.jwks'] = { origin: ORIGINS.signin, path: '/.well-known/jwks.json', method: 'GET', staticHeaders: { accept: 'application/json', 'user-agent': BROWSER_HINTS['user-agent'] }, credentialBindings: [] }
  result['sensenova.iam.login'] = { origin: ORIGINS.iam, path: '/iam/authn/v1/auth/nova/login', method: 'POST', staticHeaders: copy(consoleHeaders), headers: { cookie: {} }, credentialBindings: [], redirectMode: 'manual', responseEnvelope: true, acceptedStatuses: [400, 401, 403, 429], bodySchema: { type: 'object', required: ['username', 'password', 'challenge', 'is_encrypt'], additionalProperties: false, properties: { username: { type: 'string' }, password: { type: 'string' }, challenge: { type: 'string' }, is_encrypt: { const: true } } } }
  result['sensenova.keys.list'] = { origin: ORIGINS.console, path: '/lite/console/v1/metered/api-keys', method: 'GET', staticHeaders: copy(consoleHeaders), queryValues: { key_type: keyType, page_size: '20' }, credentialBindings: [consoleBinding] }
  result['sensenova.keys.create'] = { origin: ORIGINS.console, path: '/lite/console/v1/metered/api-keys', method: 'POST', staticHeaders: copy(consoleHeaders), credentialBindings: [consoleBinding], bodySchema: { type: 'object', properties: { displayname: { type: 'string', maxLength: 64 }, key_type: { const: keyType } }, required: ['displayname', 'key_type'], additionalProperties: false } }
  result['sensenova.keys.delete'] = { origin: ORIGINS.console, path: '/lite/console/v1/metered/api-keys/{id}', method: 'DELETE', pathParams: { id: { pattern: '^[A-Za-z0-9_-]{1,256}$' } }, staticHeaders: copy(consoleHeaders), credentialBindings: [consoleBinding], responseEnvelope: true, acceptedStatuses: [404] }
  return result
}
function cleanError(e) {
  if (/^SENSENOVA_[A-Z0-9_]+$/.test(e?.code ?? '')) return e
  if (['CANCELLED', 'AUTH_CANCELLED'].includes(e?.code) || e?.name === 'AbortError') return Object.assign(Error('SENSENOVA_CANCELLED'), { code: 'SENSENOVA_CANCELLED' })
  if (e?.code === 'AUTH_REVISION_CONFLICT') return e
  return Object.assign(Error('SENSENOVA_UPSTREAM_FAILED'), { code: 'SENSENOVA_UPSTREAM_FAILED', ...(Number.isInteger(statusOf(e)) ? { status: statusOf(e) } : {}) })
}
function waitFor(operation, signal) {
  aborted(signal)
  return new Promise((resolve, reject) => {
    const abort = () => { signal?.removeEventListener('abort', abort); reject(Object.assign(Error('SENSENOVA_CANCELLED'), { code: 'SENSENOVA_CANCELLED' })) }
    signal?.addEventListener('abort', abort, { once: true })
    Promise.resolve(operation).then(resolve, reject).finally(() => signal?.removeEventListener('abort', abort))
    if (signal?.aborted) abort()
  })
}
function sleep(ms, signal) {
  return new Promise((resolve, reject) => {
    const abort = () => { clearTimeout(timer); signal?.removeEventListener('abort', abort); reject(Object.assign(Error('SENSENOVA_CANCELLED'), { code: 'SENSENOVA_CANCELLED' })) }
    const timer = setTimeout(() => { signal?.removeEventListener('abort', abort); resolve() }, ms)
    signal?.addEventListener('abort', abort, { once: true }); if (signal?.aborted) abort()
  })
}
/** Trusted host only: crypto, redirect capture, private bootstrap and vault access
 * are injected capabilities, never Node imports or ambient worker globals.
 */
export function createSenseNovaHostServices({ configuration = {}, authPorts = {}, hash, random, hostTag, clock = Date.now, delay = sleep } = {}) {
  safe(configuration)
  if (!record(configuration) || Object.keys(configuration).some(k => !['create_key', 'prune_old_keys', 'protocol', 'quotaTtlMs', 'loginTimeoutMs'].includes(k))) fail('SENSENOVA_INVALID_CONFIGURATION')
  const settings = { create_key: true, prune_old_keys: false, protocol: 'chat', quotaTtlMs: 60000, loginTimeoutMs: 480000, ...configuration }
  if (typeof settings.create_key !== 'boolean' || typeof settings.prune_old_keys !== 'boolean' || !['chat', 'anthropic', 'responses'].includes(settings.protocol) || !Number.isSafeInteger(settings.quotaTtlMs) || settings.quotaTtlMs < 1 || settings.quotaTtlMs > 3600000 || !Number.isSafeInteger(settings.loginTimeoutMs) || settings.loginTimeoutMs < 1 || settings.loginTimeoutMs > 600000 || typeof clock !== 'function' || typeof delay !== 'function') fail('SENSENOVA_INVALID_CONFIGURATION')
  const requestProfiles = profiles(), sessions = new Map(), cache = new Map(), controllers = new Set()
  let closed = false, closeJob
  function open(signal) { if (closed) fail('SENSENOVA_CLOSED'); aborted(signal) }
  function job(signal) {
    open(signal)
    const controller = new AbortController(), abort = () => controller.abort()
    signal?.addEventListener('abort', abort, { once: true }); controllers.add(controller)
    return { signal: controller.signal, abort, release() { controllers.delete(controller); signal?.removeEventListener('abort', abort) } }
  }
  function scope(input, context) {
    open(context?.signal)
    if (!context || context.packageId !== ID || context.providerId !== PROVIDER || !/^[a-f0-9]{64}$/.test(context.artifactDigest ?? '') || !Number.isSafeInteger(context.expectedRevision) || context.expectedRevision < 1 || context.credentialRef?.revision !== context.expectedRevision || typeof context.credentialRef.id !== 'string' || accountKey(context.accountRef) !== accountKey(input.accountRef)) fail('SENSENOVA_HOST_SCOPE')
    return JSON.stringify([accountKey(context.accountRef), context.expectedRevision])
  }
  async function bootstrap(endpointId, body, context, credential, extra = {}) {
    open(context.signal)
    if (typeof authPorts.bootstrapJson !== 'function') fail('SENSENOVA_BOOTSTRAP_PORT_NOT_READY')
    try {
      const result = await authPorts.bootstrapJson({ endpointId, ...(body === undefined ? {} : { body }), ...extra }, { signal: context.signal, timeoutMs: 20000, ...(credential ? { credential } : {}) })
      open(context.signal); safe(result); return result
    } catch (e) { throw cleanError(e) }
  }
  function unwrap(value) {
    const envelope = record(value) && Number.isInteger(value.status) && Object.hasOwn(value, 'body')
    const body = envelope ? value.body : value
    if (envelope && (value.status < 200 || value.status >= 300)) fail('SENSENOVA_HTTP_REJECTED', { status: value.status })
    if (!record(body)) fail('SENSENOVA_RESPONSE_INVALID')
    return body
  }
  async function tokens(endpoint, form, context) {
    const result = await bootstrap(`sensenova.${endpoint}.token`, form, context), body = record(result?.body) ? result.body : result
    if (body?.error === 'invalid_grant') fail('SENSENOVA_INVALID_GRANT', { dead: true, signIn: 'expired', status: result.status ?? 400 })
    if (body?.error || result.status && (result.status < 200 || result.status >= 300)) fail('SENSENOVA_TOKEN_REJECTED', { dead: false, status: result.status ?? 502 })
    if (typeof body?.access_token !== 'string' || !body.access_token || body.access_token.length > 65536) fail('SENSENOVA_TOKEN_INVALID')
    return body
  }
  function credentialFromTokens(value, source, prior = {}, identity = {}) {
    const lifetime = Number(value.expires_in), secrets = { ...copy(prior), accessToken: value.access_token, refreshToken: value.refresh_token || prior.refreshToken || '', tokenHost: source }
    if (typeof secrets.refreshToken !== 'string' || !secrets.refreshToken || secrets.refreshToken.length > 65536) fail('SENSENOVA_REFRESH_TOKEN_REQUIRED')
    if (identity.username) secrets.username = identity.username.slice(0, 256)
    if (identity.uid) secrets.uid = identity.uid.slice(0, 256)
    return { secrets, expiresAt: clock() + (Number.isFinite(lifetime) && lifetime > 0 ? lifetime * 1000 : 10800000) }
  }
  async function probe(apiKey, context) {
    try {
      const reply = await bootstrap('sensenova.probe', undefined, context, { secrets: { apiKey } })
      if ([401, 403].includes(reply.status)) fail('SENSENOVA_KEY_REJECTED', { status: reply.status })
      return reply.status === undefined || reply.status >= 200 && reply.status < 300
    } catch (e) { if ([401, 403].includes(statusOf(e))) fail('SENSENOVA_KEY_REJECTED', { status: statusOf(e) }); if (context.signal?.aborted || e.code === 'SENSENOVA_UNSAFE_PAYLOAD' || /PORT_NOT_READY/.test(e.code ?? '')) throw e; return false }
  }
  async function ensureKey(credential, owner, context) {
    if (typeof hostTag !== 'string' || !hostTag || hostTag.length > 256 || typeof hash !== 'function' || typeof random !== 'function') fail('SENSENOVA_KEY_PORT_NOT_READY')
    const prefix = keyPrefix(hostTag, owner, hash), keyPath = id => { if (typeof id !== 'string' || !/^[A-Za-z0-9_-]{1,256}$/.test(id)) fail('SENSENOVA_KEY_ID_INVALID'); return { pathParams: { id } } }
    const list = async () => unwrap(await bootstrap('sensenova.keys.list', undefined, context, credential))
    let listing
    try { listing = await list() } catch (e) { if (context.signal?.aborted || e.code === 'SENSENOVA_UNSAFE_PAYLOAD') throw e; listing = null }
    const rows = (listing?.api_keys ?? []).filter(r => record(r) && typeof r.id === 'string')
    const ours = rows.filter(r => typeof r.displayname === 'string' && r.displayname.startsWith(prefix)).sort((a, b) => (Date.parse(b.create_time) || 0) - (Date.parse(a.create_time) || 0))
    for (const row of ours) {
      if (typeof row.api_key !== 'string' || !row.api_key) continue
      try { if (await probe(normalizeKey(row.api_key), context)) return normalizeKey(row.api_key) } catch (e) { if (context.signal?.aborted || e.code !== 'SENSENOVA_KEY_REJECTED') throw e }
    }
    if (!listing) listing = await list()
    const total = Math.max(Number(listing.total_count ?? listing.total_size) || 0, (listing.api_keys ?? []).filter(r => r?.id).length)
    if (total >= 20) fail('SENSENOVA_KEY_LIMIT')
    const entropy = random(2)
    if (!(entropy instanceof Uint8Array) || entropy.length !== 2) fail('SENSENOVA_RANDOM_PORT_INVALID')
    const stamp = new Date(clock()).toISOString().slice(0, 16).replace(/[-:T]/g, ''), suffix = [...entropy].map(n => n.toString(16).padStart(2, '0')).join('')
    const name = `${prefix}${stamp}-${suffix}`.slice(0, 64)
    const created = unwrap(await bootstrap('sensenova.keys.create', { displayname: name, key_type: keyType }, context, credential)), apiKey = normalizeKey(created.api_key_plain ?? created.api_key ?? '')
    async function cleanup() {
      try {
        const id = created.id ?? (await list()).api_keys?.find(r => r.displayname === name)?.id
        if (id) await bootstrap('sensenova.keys.delete', undefined, context, credential, keyPath(id))
      } catch (e) { if (context.signal?.aborted || e.code === 'SENSENOVA_UNSAFE_PAYLOAD') throw e }
    }
    if (!apiKey) { await cleanup(); fail('SENSENOVA_KEY_MISSING') }
    let refusal
    for (const ms of [0, 1500, 3000, 4500, 6000]) {
      if (ms) await delay(ms, context.signal)
      try { await probe(apiKey, context); refusal = null; break } catch (e) { refusal = e; if (e.code !== 'SENSENOVA_KEY_REJECTED') throw e }
    }
    if (refusal) { await cleanup(); throw refusal }
    // Pruning is explicit opt-in, after validation, never used to bypass a full account.
    if (settings.prune_old_keys) {
      let keys
      try { keys = (await list()).api_keys ?? [] } catch (e) { if (context.signal?.aborted || e.code === 'SENSENOVA_UNSAFE_PAYLOAD') throw e; keys = [] }
      const owned = keys.filter(r => typeof r.displayname === 'string' && r.displayname.startsWith(prefix)).sort((a, b) => (Date.parse(b.create_time) || 0) - (Date.parse(a.create_time) || 0))
      const keep = new Set(owned.slice(0, 2).map(r => r.id))
      for (const row of owned) {
        if (keep.has(row.id) || row.id === created.id || row.displayname === name || String(row.api_key ?? '').endsWith(apiKey.slice(-4)) || !(Date.parse(row.create_time) > 0)) continue
        try { await bootstrap('sensenova.keys.delete', undefined, context, credential, keyPath(row.id)) } catch (e) { if (context.signal?.aborted || e.code === 'SENSENOVA_UNSAFE_PAYLOAD') throw e }
      }
    }
    return apiKey
  }
  async function releaseSession(id) {
    const session = sessions.get(id)
    if (!session) return
    sessions.delete(id); clearTimeout(session.timer); session.job.abort(); session.job.release()
    await session.capture.close()
  }
  function authContext(raw) {
    open(raw?.signal)
    if (!raw || !descriptor.authMethods.some(m => m.id === raw.method?.id) || typeof raw.transactionId !== 'string' || !raw.transactionId || typeof raw.nonce !== 'string' || raw.nonce.length < 16) fail('SENSENOVA_AUTH_CONTEXT')
  }
  async function headless(input, context) {
    if (typeof authPorts.walkRequest !== 'function' || typeof authPorts.sealLoginSecret !== 'function') fail('SENSENOVA_HEADLESS_PORT_NOT_READY')
    const pair = pkcePair(random, hash), jar = new Map()
    async function walk(start, wanted) {
      let location = start
      for (let hop = 0; hop <= 8; hop++) {
        if (!allowedLoginUrl(location) || !Object.values(ORIGINS).includes(new URL(location).origin)) fail('SENSENOVA_REDIRECT_DENIED')
        if (new URL(location).searchParams.has(wanted)) return new URL(location)
        if (hop === 8) break
        const cookie = cookieHeader(jar, location, clock())
        const response = await authPorts.walkRequest({ url: location, method: 'GET', headers: { 'user-agent': BROWSER_HINTS['user-agent'], accept: '*/*', ...(cookie ? { cookie } : {}) }, redirect: 'manual', timeoutMs: 20000 }, { signal: context.signal })
        open(context.signal); safe(response)
        collectCookies(jar, response.headers?.['set-cookie'] ?? [], location, clock())
        let next = response.headers?.location
        if (!next) {
          const text = String(response.text ?? ''), values = [...text.matchAll(/(?:location\.(?:replace\(|href\s*=)\s*["']|https?:\/\/)([^"'\s<>]+)/g)].map(m => m[0].replace(/^location\.(?:replace\(|href\s*=)\s*["']/, ''))
          const meta = /<meta[^>]+http-equiv=["']refresh["'][^>]+url=["']([^"']+)/i.exec(text)
          if (meta) values.push(meta[1])
          next = values.find(v => { try { const u = new URL(v, location); return allowedLoginUrl(u.href) && u.searchParams.has(wanted) } catch { return false } })
        }
        if (!next) fail('SENSENOVA_LOGIN_CHALLENGE_MISSING')
        location = new URL(next, location).href
      }
      fail('SENSENOVA_LOGIN_HOPS_EXCEEDED')
    }
    const challenge = await walk(authorizeUrl(pair, false), 'login_challenge'), jwks = unwrap(await bootstrap('sensenova.jwks', undefined, context))
    const jwk = jwks.keys?.find(k => k.kid === 'public:hydra.openid.id-token' && k.kty === 'RSA')
    if (!jwk) fail('SENSENOVA_JWE_KEY_MISSING')
    const encrypted = await authPorts.sealLoginSecret({ plaintext: input.password, jwk: copy(jwk), alg: 'RSA-OAEP', hash: 'SHA-1', enc: 'A256GCM', ivBytes: 12, tagBits: 128 }, { signal: context.signal })
    open(context.signal)
    if (typeof encrypted !== 'string' || !/^[A-Za-z0-9_-]+(?:\.[A-Za-z0-9_-]+){4}$/.test(encrypted)) fail('SENSENOVA_JWE_INVALID')
    const iamCookie = cookieHeader(jar, ORIGINS.iam + '/', clock())
    const result = unwrap(await bootstrap('sensenova.iam.login', { username: input.username.trim(), password: encrypted, challenge: challenge.searchParams.get('login_challenge'), is_encrypt: true }, context, undefined, iamCookie ? { headers: { cookie: iamCookie } } : {}))
    if (typeof result.redirect !== 'string' || !result.redirect) fail('SENSENOVA_LOGIN_REJECTED')
    const callback = await walk(new URL(result.redirect, ORIGINS.iam).href, 'code')
    if (callback.origin !== ORIGINS.console || callback.searchParams.get('state') !== pair.state) fail('SENSENOVA_CALLBACK_MISMATCH')
    const value = await tokens('iam', exchangeForm(callback.searchParams.get('code'), pair.verifier, pair.state, true), context)
    jar.clear(); return credentialFromTokens(value, 'password', {}, { username: input.username.trim(), uid: input.username.trim() })
  }
  const adapter = {
    async begin(raw) {
      authContext(raw); safe(raw.input ?? {})
      if (raw.method.id === 'api-key') {
        exact(raw.input, ['apiKey'], ['apiKey'])
        const apiKey = normalizeKey(raw.input.apiKey)
        if (!apiKey) fail('SENSENOVA_KEY_REQUIRED')
        await probe(apiKey, raw); return { state: 'completed', credential: { secrets: { apiKey } } }
      }
      if (raw.method.id === 'account-password') {
        exact(raw.input, ['username', 'password', 'apiKey'], ['username', 'password'])
        if (typeof raw.input.username !== 'string' || !raw.input.username.trim() || raw.input.username.length > 256 || typeof raw.input.password !== 'string' || !raw.input.password.trim() || raw.input.password.length > 16384) fail('SENSENOVA_INVALID_INPUT')
        const active = job(raw.signal)
        try {
          const credential = await headless(raw.input, { ...raw, signal: active.signal }), apiKey = normalizeKey(raw.input.apiKey ?? '')
          if (apiKey) { await probe(apiKey, { ...raw, signal: active.signal }); credential.secrets.apiKey = apiKey }
          return { state: 'completed', credential }
        } finally { active.abort(); active.release() }
      }
      exact(raw.input ?? {}, [])
      if (sessions.has(raw.transactionId)) fail('SENSENOVA_AUTH_TRANSACTION_EXISTS')
      const pair = pkcePair(random, hash)
      if (typeof authPorts.browserCapture?.open !== 'function') fail('SENSENOVA_BROWSER_CAPTURE_PORT_NOT_READY')
      const active = job(raw.signal)
      let capture
      try {
        capture = await authPorts.browserCapture.open({ authorizeUrl: authorizeUrl(pair), expectedState: pair.state, callbackOrigin: ORIGINS.console, callbackPath: '/', stopBeforeSpa: true, isolatedProfile: true, timeoutMs: settings.loginTimeoutMs }, { signal: active.signal })
        open(active.signal)
        if (!capture || typeof capture.close !== 'function' || typeof capture.result?.then !== 'function') fail('SENSENOVA_BROWSER_CAPTURE_INVALID')
        capture.result.catch(() => {})
        const session = { pair, capture, job: active, nonce: raw.nonce, expiresAt: clock() + settings.loginTimeoutMs }
        session.timer = setTimeout(() => { active.abort(); void releaseSession(raw.transactionId).catch(() => {}) }, settings.loginTimeoutMs)
        sessions.set(raw.transactionId, session)
        return { state: 'waiting', privateState: { transactionId: raw.transactionId, nonce: raw.nonce }, presentation: { message: '请在一次性 SenseNova 窗口中登录。默认会复用或创建此账号的 Token Plan API Key。' } }
      } catch (e) { active.abort(); active.release(); await capture?.close?.(); throw cleanError(e) }
    },
    async step(raw) {
      authContext(raw); exact(raw.input ?? {}, [])
      const session = sessions.get(raw.transactionId)
      if (!session || session.nonce !== raw.nonce || raw.privateState?.nonce !== raw.nonce || raw.privateState?.transactionId !== raw.transactionId) fail('SENSENOVA_AUTH_TRANSACTION_MISMATCH')
      const abortStep = () => session.job.abort()
      raw.signal?.addEventListener('abort', abortStep, { once: true })
      if (raw.signal?.aborted) abortStep()
      try {
        if (clock() >= session.expiresAt) fail('SENSENOVA_LOGIN_TIMEOUT')
        const callback = await waitFor(session.capture.result, session.job.signal)
        open(session.job.signal); safe(callback)
        if (!record(callback) || callback.state !== session.pair.state || typeof callback.code !== 'string' || !callback.code || callback.code.length > 4096) fail('SENSENOVA_CALLBACK_MISMATCH')
        if (callback.redirectUrl) {
          let url; try { url = new URL(callback.redirectUrl) } catch { fail('SENSENOVA_CALLBACK_MISMATCH') }
          if (url.origin !== ORIGINS.console || url.pathname !== '/' || url.username || url.password || url.hash || url.searchParams.get('state') !== session.pair.state || url.searchParams.get('code') !== callback.code) fail('SENSENOVA_CALLBACK_MISMATCH')
        }
        const local = { ...raw, signal: session.job.signal }, value = await tokens('browser', exchangeForm(callback.code, session.pair.verifier, callback.state), local), identity = identityFromTokens(value), credential = credentialFromTokens(value, 'browser', {}, identity)
        if (settings.create_key) {
          const owner = identity.username || identity.uid || `sensenova-${typeof hash === 'function' ? hash(value.refresh_token).slice(0, 12) : ''}`
          credential.secrets.apiKey = await ensureKey(credential, owner, local)
        }
        return { state: 'completed', credential }
      } catch (e) { throw cleanError(e) }
      finally { raw.signal?.removeEventListener('abort', abortStep); await releaseSession(raw.transactionId) }
    },
    async cancel(raw) {
      const session = sessions.get(raw?.transactionId)
      if (!session) return
      if (raw.nonce !== session.nonce) fail('SENSENOVA_AUTH_TRANSACTION_MISMATCH')
      await releaseSession(raw.transactionId)
    },
    async refresh(raw) {
      open(raw?.signal); accountKey(raw?.accountRef)
      let secrets = raw.credential?.secrets
      safe(secrets ?? {})
      if (!record(secrets) || typeof secrets.refreshToken !== 'string' || !secrets.refreshToken) fail('SENSENOVA_REAUTH_REQUIRED', { signIn: 'expired' })
      if (Object.values(secrets).some(v => typeof v === 'string' && v.startsWith('dpapi:'))) {
        if (typeof authPorts.unsealLegacy !== 'function') fail('SENSENOVA_LEGACY_DPAPI_PORT_NOT_READY')
        secrets = copy(secrets)
        for (const key of ['accessToken', 'refreshToken', 'apiKey']) if (secrets[key]?.startsWith('dpapi:')) secrets[key] = await authPorts.unsealLegacy(secrets[key], { signal: raw.signal })
      }
      const active = job(raw.signal)
      try { const result = await tokens(secrets.tokenHost === 'browser' ? 'browser' : 'iam', refreshForm(secrets.refreshToken), { ...raw, signal: active.signal }); return credentialFromTokens(result, secrets.tokenHost ?? 'password', secrets) }
      catch (e) { throw cleanError(e) }
      finally { active.abort(); active.release() }
    },
  }
  async function privateCredential(context, callback, allowCurrent = false) {
    open(context.signal)
    if (typeof authPorts.withCredential !== 'function') fail('SENSENOVA_CREDENTIAL_PORT_NOT_READY')
    return authPorts.withCredential(context.accountRef, async ({ credential, signal }) => {
      open(signal ?? context.signal); safe(credential)
      if (!record(credential?.secrets)) fail('SENSENOVA_CREDENTIAL_UNAVAILABLE')
      return callback(credential, signal ?? context.signal)
    }, { signal: context.signal, ...(!allowCurrent ? { expectedRevision: context.expectedRevision, credentialRef: context.credentialRef } : {}) })
  }
  async function readNetwork(context, endpoint) {
    open(context.signal)
    if (typeof context.transport?.requestJson !== 'function') fail('SENSENOVA_TRANSPORT_PORT_NOT_READY')
    const profile = requestProfiles[`sensenova.${endpoint}`]
    try {
      const value = await context.transport.requestJson({ requestId: `sensenova-${endpoint}`, transport: 'http', method: 'GET', url: profile.origin + profile.path, headers: { accept: 'application/json' }, credentialRef: copy(context.credentialRef) }, { signal: context.signal, timeoutMs: 20000, maxJsonBytes: 4 * 1024 * 1024, retry: { maxAttempts: 1 } })
      open(context.signal); safe(value); return value
    } catch (e) { throw cleanError(e) }
  }
  function cacheEntry(key) {
    if (!cache.has(key)) { if (cache.size >= 128) cache.delete(cache.keys().next().value); cache.set(key, {}) }
    return cache.get(key)
  }
  async function flags(context) { return privateCredential(context, credential => ({ apiKey: typeof credential.secrets.apiKey === 'string' && Boolean(credential.secrets.apiKey), console: typeof credential.secrets.accessToken === 'string' && Boolean(credential.secrets.accessToken), refresh: Boolean(credential.secrets.refreshToken), expiresAt: credential.expiresAt ?? null })) }
  function rethrowBoundary(e) { if (['SENSENOVA_CANCELLED', 'SENSENOVA_CLOSED', 'SENSENOVA_UNSAFE_PAYLOAD', 'AUTH_REVISION_CONFLICT'].includes(e.code) || /PORT_NOT_READY/.test(e.code ?? '')) throw e }
  const read = {
    async 'models.list'(input, context) {
      exact(input, ['accountRef'], ['accountRef']); const key = scope(input, context), state = await flags(context), entry = cacheEntry(key)
      if (!state.apiKey) return []
      let covered = null
      if (state.console) {
        try {
          if (!entry.plan || clock() - entry.plan.at >= settings.quotaTtlMs) { const raw = await readNetwork(context, 'pools'); entry.plan = { at: clock(), pools: poolList(raw) } }
          covered = [...new Set(entry.plan.pools.flatMap(p => p.model_ids ?? []).filter(v => typeof v === 'string' && v))]
        } catch (e) { rethrowBoundary(e); return copy(entry.models ?? fallbackModels(context.accountRef, settings.protocol)) }
        if (!covered.length) return []
      }
      if (entry.raw && clock() - entry.rawAt < 21600000) return modelsFromCatalog(entry.raw, context.accountRef, covered, settings.protocol)
      if (entry.emptyAt && clock() - entry.emptyAt < 30000) return copy(entry.models ?? fallbackModels(context.accountRef, settings.protocol))
      try {
        const raw = await readNetwork(context, 'models'), models = modelsFromCatalog(raw, context.accountRef, covered, settings.protocol)
        const rows = Array.isArray(raw) ? raw : raw.data ?? raw.models
        if (!rows.length) { entry.emptyAt = clock(); return copy(entry.models ?? fallbackModels(context.accountRef, settings.protocol)) }
        entry.raw = copy(raw); entry.rawAt = clock(); entry.models = copy(models); return models
      } catch (e) { rethrowBoundary(e); if ([401, 403].includes(statusOf(e))) { delete entry.raw; entry.models = []; return [] }; return copy(entry.models ?? fallbackModels(context.accountRef, settings.protocol)) }
    },
    async 'models.refresh'(input, context) { const key = scope(input, context); const entry = cacheEntry(key); delete entry.plan; delete entry.raw; delete entry.emptyAt; return read['models.list'](input, context) },
    async 'usage.read'(input, context) {
      exact(input, ['accountRef'], ['accountRef']); const key = scope(input, context), state = await flags(context), entry = cacheEntry(key)
      if (!state.console) return unknownUsage(context.accountRef, clock(), 'API_KEY_ONLY_NO_CREDIT_POOLS')
      if (entry.usage && clock() - entry.usageAt < settings.quotaTtlMs) return copy(entry.usage)
      let raw
      try { raw = await readNetwork(context, 'pools') }
      catch (e) {
        rethrowBoundary(e)
        if (statusOf(e) !== 401) return unknownUsage(context.accountRef, clock(), 'POOL_READ_FAILED_SIGNIN_KEPT')
        if (typeof authPorts.refreshAccount !== 'function') fail('SENSENOVA_REFRESH_PORT_NOT_READY')
        // The authority serializes rotating refresh and persists before resolving.
        // No refresh token is spent from inside a credential lease.
        let summary
        try { summary = await authPorts.refreshAccount(context.accountRef, { expectedRevision: context.expectedRevision, signal: context.signal }) }
        catch (error) { if (error.code !== 'AUTH_REVISION_CONFLICT') throw cleanError(error) }
        if (!record(summary) || !Number.isSafeInteger(summary.revision) || summary.revision <= context.expectedRevision) fail('SENSENOVA_REVISION_RETRY')
        raw = await privateCredential({ ...context, expectedRevision: summary.revision, credentialRef: summary.credential }, credential => bootstrap('sensenova.pools', undefined, context, credential))
      }
      let usage
      try { usage = usageFromPools(raw, context.accountRef, clock()) } catch (e) { rethrowBoundary(e); return unknownUsage(context.accountRef, clock(), 'POOL_RESPONSE_UNRECOGNIZED') }
      entry.usage = copy(usage); entry.usageAt = clock(); return usage
    },
  }
  async function beforeRequest(input, context) {
    scope(input, context)
    const state = await flags(context)
    if (context.operation === 'request.execute' && !state.apiKey) fail('SENSENOVA_KEY_REQUIRED')
    if (state.refresh && state.expiresAt !== null && state.expiresAt - clock() <= 600000) {
      if (typeof authPorts.refreshAccount !== 'function') fail('SENSENOVA_REFRESH_PORT_NOT_READY')
      await authPorts.refreshAccount(context.accountRef, { expectedRevision: context.expectedRevision, signal: context.signal })
    }
  }
  return { contract: HOST_CONTRACT, adapter, requestProfiles, credentialBindings: [copy(apiBinding)], providerDescriptor: copy(descriptor), beforeRequest, services: { beforeRequest, read: { methods: read } }, integrationStatus: { production: 'NOT_CONNECTED', realUpstream: 'NOT_RUN', browserCapture: typeof authPorts.browserCapture?.open === 'function' ? 'PORT_INJECTED_NOT_VERIFIED' : 'NOT_READY', headlessJwe: typeof authPorts.sealLoginSecret === 'function' && typeof authPorts.walkRequest === 'function' ? 'PORT_INJECTED_NOT_VERIFIED' : 'NOT_READY', credentialStorage: 'HOST_PRIVATE_VAULT' },
    close() { if (!closeJob) { closed = true; for (const ac of controllers) ac.abort(); cache.clear(); closeJob = Promise.allSettled([...sessions.keys()].map(releaseSession)).then(() => { controllers.clear() }) }; return closeJob },
  }
}
