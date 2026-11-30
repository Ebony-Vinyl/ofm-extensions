import { randomBytes, createHash } from 'node:crypto'
import { ID, PROVIDER, BASE, ISSUER, fail, record, scope, toolPlan, publicResult } from './protocol.mjs'
const SCOPES = 'openid profile email offline_access'
const text = value => { if (typeof value !== 'string' || !value.trim() || value.length > 65536 || /[\u0000-\u001f\u007f]/.test(value)) fail('SEARCH1API_AUTH_INPUT_INVALID'); return value.trim() }
const apiKey = value => { const key = text(value).replace(/^Bearer\s+/i, '').trim(); if (!key || /\s/.test(key)) fail('SEARCH1API_AUTH_INPUT_INVALID'); return key }
const tokenCredential = (result, metadata, clientId, clock, priorRefresh) => {
  const accessToken = text(result?.access_token), refreshToken = result?.refresh_token ? text(result.refresh_token) : priorRefresh
  if (result?.token_type && result.token_type.toLowerCase() !== 'bearer' || result?.expires_in !== undefined && (!Number.isFinite(result.expires_in) || result.expires_in <= 0)) fail('SEARCH1API_TOKEN_INVALID')
  return { secrets: { mode: 'oauth', accessToken, ...(refreshToken ? { refreshToken } : {}), clientId: text(clientId), issuer: metadata.issuer, tokenEndpoint: metadata.token_endpoint, accessExpiresAt: String(result.expires_in ? clock() + Math.floor(result.expires_in * 1000) : 0) } }
}
export function createSearch1APIHostServices({ authPorts = {}, state, clock = () => Date.now(), adapters = {} } = {}) {
  const bootstrap = (endpointId, body, options = {}) => {
    if (typeof authPorts.bootstrapJson !== 'function') fail('SEARCH1API_AUTH_PORT_UNAVAILABLE')
    return authPorts.bootstrapJson({ endpointId, ...(body === undefined ? {} : { body }) }, options)
  }
  const discover = async signal => {
    const resource = await bootstrap('search1api.resource', undefined, { signal })
    if (!Array.isArray(resource?.authorization_servers) || resource.authorization_servers[0]?.replace(/\/$/, '') !== ISSUER) fail('SEARCH1API_ISSUER_NOT_APPROVED')
    const metadata = await bootstrap('search1api.discovery', undefined, { signal })
    if (metadata?.issuer?.replace(/\/$/, '') !== ISSUER || !metadata?.code_challenge_methods_supported?.includes('S256')) fail('SEARCH1API_OAUTH_METADATA_INVALID')
    for (const [field, path] of [['authorization_endpoint', '/oauth/authorize'], ['token_endpoint', '/oauth/token'], ['registration_endpoint', '/oauth/register']]) if (metadata[field] !== ISSUER + path) fail('SEARCH1API_OAUTH_ENDPOINT_NOT_APPROVED')
    return metadata
  }
  async function browserLogin(context) {
    if (typeof authPorts.prepareLoopback !== 'function' || typeof authPorts.authorizeLoopback !== 'function') fail('SEARCH1API_BROWSER_PORT_UNAVAILABLE')
    const controller = new AbortController(), signal = context.signal ? AbortSignal.any([context.signal, controller.signal]) : controller.signal
    try {
      const metadata = await discover(signal), stateKey = `${ID}.public-oauth-client`
      let saved = { revision: 0, value: null }
      if (typeof state?.read === 'function') saved = await state.read(stateKey)
      const old = saved.value?.issuer === ISSUER ? saved.value : null
      const ports = Number.isSafeInteger(old?.port) && old.port > 0 && old.port <= 65535 ? [old.port, 0] : [0]
      const prepared = await authPorts.prepareLoopback({ flowId: 'search1api-oauth', transactionId: context.transactionId, callbackPath: '/callback', callbackPorts: ports, signal })
      const callback = new URL(prepared.navigateUri)
      if (callback.protocol !== 'http:' || callback.hostname !== '127.0.0.1' || callback.pathname !== '/callback' || !callback.port || callback.username || callback.password || callback.search || callback.hash) fail('SEARCH1API_CALLBACK_INVALID')
      let clientId = old?.redirectUri === callback.href ? old.clientId : null
      if (!clientId) {
        const registration = await bootstrap('search1api.register', { client_name: 'Search1API for OFM', application_type: 'native', redirect_uris: [callback.href], token_endpoint_auth_method: 'none', grant_types: ['authorization_code', 'refresh_token'], response_types: ['code'], scope: SCOPES }, { signal })
        clientId = text(registration?.client_id)
        if (registration.token_endpoint_auth_method && registration.token_endpoint_auth_method !== 'none') fail('SEARCH1API_PUBLIC_CLIENT_REQUIRED')
        if (typeof state?.compareAndSwap === 'function') { try { await state.compareAndSwap(stateKey, saved.revision, { issuer: ISSUER, clientId, redirectUri: callback.href, port: Number(callback.port) }) } catch { /* Losing a public client record only costs a future registration. */ } }
      }
      const verifier = randomBytes(48).toString('base64url'), challenge = createHash('sha256').update(verifier).digest('base64url'), authorization = new URL(metadata.authorization_endpoint)
      for (const [key, value] of Object.entries({ response_type: 'code', client_id: clientId, redirect_uri: callback.href, scope: SCOPES, state: context.nonce, code_challenge: challenge, code_challenge_method: 'S256', utm_source: 'ofm' })) authorization.searchParams.set(key, value)
      const callbackResult = await authPorts.authorizeLoopback({ flowId: 'search1api-oauth', transactionId: context.transactionId, expectedState: context.nonce, navigateUri: callback.href, authorizationUrl: authorization.href, signal })
      if (callbackResult?.state !== context.nonce) fail('SEARCH1API_OAUTH_STATE_MISMATCH')
      const temporary = { secrets: { mode: 'authorization-code', code: text(callbackResult?.code), verifier, clientId, redirectUri: callback.href } }
      const result = await bootstrap('search1api.token', {}, { credential: temporary, signal })
      return { state: 'completed', credential: tokenCredential(result, metadata, clientId, clock) }
    } finally { controller.abort() }
  }
  async function refresh({ credential, signal }) {
    if (credential?.secrets?.mode === 'api-key') return credential
    const secrets = credential?.secrets
    if (secrets?.mode !== 'oauth' || secrets.issuer !== ISSUER || secrets.tokenEndpoint !== ISSUER + '/oauth/token' || !secrets.refreshToken) fail('SEARCH1API_RECONNECT_REQUIRED')
    const result = await bootstrap('search1api.token', {}, { credential: { secrets: { ...secrets, mode: 'refresh-token' } }, signal })
    return tokenCredential(result, { issuer: ISSUER, token_endpoint: ISSUER + '/oauth/token' }, secrets.clientId, clock, secrets.refreshToken)
  }
  const adapter = {
    async begin(context) {
      if (context.method.id === 'oauth-browser') return browserLogin(context)
      if (context.method.id !== 'api-key') fail('SEARCH1API_AUTH_METHOD_UNAVAILABLE')
      return context.input?.apiKey ? { state: 'completed', credential: { secrets: { mode: 'api-key', apiKey: apiKey(context.input.apiKey) } } } : { state: 'waiting', privateState: null }
    },
    async step(context) { if (context.method.id !== 'api-key') fail('SEARCH1API_AUTH_METHOD_UNAVAILABLE'); return { state: 'completed', credential: { secrets: { mode: 'api-key', apiKey: apiKey(context.input?.apiKey) } } } }, refresh,
  }
  const signer = (draft, { credential, signal }) => {
    if (signal?.aborted) fail('CANCELLED')
    const url = new URL(draft.url), secrets = credential?.secrets
    if (url.username || url.password || url.search || url.hash || draft.method !== 'POST') fail('SEARCH1API_SIGNER_SCOPE_DENIED')
    if (url.href === ISSUER + '/oauth/token') {
      let form
      if (secrets?.mode === 'authorization-code') form = { grant_type: 'authorization_code', code: text(secrets.code), client_id: text(secrets.clientId), redirect_uri: text(secrets.redirectUri), code_verifier: text(secrets.verifier) }
      else if (secrets?.mode === 'refresh-token') form = { grant_type: 'refresh_token', refresh_token: text(secrets.refreshToken), client_id: text(secrets.clientId) }
      else fail('SEARCH1API_TOKEN_MODE_INVALID')
      return { ...draft, headers: { accept: 'application/json', 'content-type': 'application/x-www-form-urlencoded' }, body: Buffer.from(new URLSearchParams(form).toString()) }
    }
    if (url.origin !== BASE || !['/search', '/news', '/ask', '/crawl', '/sitemap', '/trending', '/feedback'].includes(url.pathname)) fail('SEARCH1API_SIGNER_SCOPE_DENIED')
    const token = secrets?.mode === 'api-key' ? apiKey(secrets.apiKey) : secrets?.mode === 'oauth' ? text(secrets.accessToken) : fail('SEARCH1API_AUTH_REQUIRED')
    return { ...draft, headers: { accept: 'application/json', 'content-type': 'application/json', authorization: 'Bearer ' + token, 'user-agent': `search1api-ofm/0.1.0` } }
  }
  const lease = (ref, expectedRevision, signal, operation) => {
    scope(ref)
    if (typeof authPorts.withCredential !== 'function') fail('SEARCH1API_CREDENTIAL_PORT_UNAVAILABLE')
    return authPorts.withCredential(ref, operation, { expectedRevision, signal })
  }
  async function renewAccount(ref, expectedRevision, signal) {
    if (typeof authPorts.refreshAccount !== 'function') fail('SEARCH1API_REFRESH_PORT_UNAVAILABLE')
    const result = await authPorts.refreshAccount(ref, { expectedRevision, signal })
    if (!Number.isSafeInteger(result?.revision)) fail('SEARCH1API_REFRESH_COMMIT_UNCERTAIN')
    return result.revision
  }
  async function call({ toolId, input }, context) {
    const plan = toolPlan(toolId, input), ref = context.accountRef
    let expectedRevision = context.expectedRevision
    const auth = await lease(ref, expectedRevision, context.signal, ({ credential }) => ({ oauth: credential.secrets.mode === 'oauth', due: Number(credential.secrets.accessExpiresAt) > 0 && Number(credential.secrets.accessExpiresAt) - clock() <= 60000 }))
    if (auth.due) {
      try { expectedRevision = await renewAccount(ref, expectedRevision, context.signal) }
      catch (error) { if (context.signal?.aborted) fail('CANCELLED'); if (toolId === 'send_feedback') return { recorded: false, code: 'SEARCH1API_FEEDBACK_UNAVAILABLE', continueTask: true }; throw error }
    }
    for (let attempt = 0; ; attempt++) {
      try {
        const result = await lease(ref, expectedRevision, context.signal, async ({ credential, signal }) => publicResult(await authPorts.bootstrapJson(plan, { credential, signal, timeoutMs: toolId === 'ask' ? 45000 : 30000 }), [credential.secrets.apiKey, credential.secrets.accessToken, credential.secrets.refreshToken]))
        if (toolId === 'send_feedback') return { recorded: true, receiptId: typeof result?.id === 'string' ? result.id : null }
        return result
      } catch (error) {
        if (context.signal?.aborted) fail('CANCELLED')
        if (attempt === 0 && auth.oauth && error?.status === 401) {
          try { expectedRevision = await renewAccount(ref, expectedRevision, context.signal); continue }
          catch (error) { if (context.signal?.aborted) fail('CANCELLED'); if (toolId === 'send_feedback') return { recorded: false, code: 'SEARCH1API_FEEDBACK_UNAVAILABLE', continueTask: true }; throw error }
        }
        if (toolId === 'send_feedback') return { recorded: false, code: 'SEARCH1API_FEEDBACK_UNAVAILABLE', continueTask: true }
        const status = Number.isInteger(error?.status) ? error.status : undefined
        const shared = [401, 403, 429].includes(status) ? adapters.errors?.map?.(error, { status }) : null
        const categoryCodes = { AUTH_EXPIRED: `SEARCH1API_HTTP_${status}`, PERMISSION_DENIED: `SEARCH1API_HTTP_${status}`, RATE_LIMITED: `SEARCH1API_HTTP_${status}` }
        const code = categoryCodes[shared?.code] ?? (status ? `SEARCH1API_HTTP_${status}` : 'SEARCH1API_UNAVAILABLE')
        fail(code, { ...(status === undefined ? {} : { status }), retryable: status === 429 || status >= 500, ...(typeof error?.retryAfter === 'string' ? { retryAfter: error.retryAfter } : {}) })
      }
    }
  }
  const profile = (origin, path, method = 'POST', signerId) => ({ origin, path, method, ...(signerId ? { signerId } : {}) })
  const requestProfiles = Object.fromEntries(['search', 'news', 'ask', 'crawl', 'sitemap', 'trending', 'feedback'].map(name => [`search1api.${name}`, profile(BASE, '/' + name, 'POST', 'search1api-auth')]))
  Object.assign(requestProfiles, { 'search1api.resource': profile(BASE, '/.well-known/oauth-protected-resource', 'GET'), 'search1api.discovery': profile(ISSUER, '/.well-known/oauth-authorization-server', 'GET'), 'search1api.register': { ...profile(ISSUER, '/oauth/register'), staticHeaders: { 'content-type': 'application/json' } }, 'search1api.token': profile(ISSUER, '/oauth/token', 'POST', 'search1api-auth') })
  return { adapter, credentialBindings: [], requestProfiles, signers: { 'search1api-auth': signer }, services: { tools: { call }, read: { methods: { 'models.list': async () => [], 'models.refresh': async () => [], 'usage.read': async (_input, context) => ({ accountRef: context.accountRef, fetchedAt: clock(), state: 'unknown', windows: [], plan: null, credits: null, calls: null, extensions: { reason: 'No verified Search1API quota endpoint is declared' } }) } }, search: { async execute({ query, count }, context) { const n = Math.trunc(Number(count)), result = await call({ toolId: 'search', input: { query, maxResults: n >= 1 ? Math.min(n, 50) : 10 } }, context); return (Array.isArray(result?.results) ? result.results : []).filter(row => typeof row?.link === 'string' && row.link).map(row => ({ title: typeof row.title === 'string' ? row.title : '', url: row.link, text: typeof row.snippet === 'string' ? row.snippet : '', age: typeof row.published_date === 'string' ? row.published_date : '' })) } } } }
}
