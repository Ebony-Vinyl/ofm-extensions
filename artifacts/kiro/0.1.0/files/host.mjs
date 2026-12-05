import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { BUILDER_PROFILE, CALLBACK_PORTS, OIDC_REGIONS, REGIONS, SCOPES, apiRegion, descriptor, fail, management, oidcRegion, parseModels, regionOf, runtime, usageSnapshot } from './protocol.mjs'
import { transformKiroStream } from './stream.mjs'

const binding = [{ target: 'header', name: 'authorization', secret: 'accessToken', prefix: 'Bearer ' }]
const required = value => { if (typeof value !== 'string' || !value || value.length > 64000 || /[\r\n\u0000]/.test(value)) fail('KIRO_INVALID_AUTH_INPUT'); return value }
const parse = value => { try { return typeof value === 'string' ? JSON.parse(value) : value } catch { fail('KIRO_INVALID_IMPORT_JSON') } }
const unpack = credential => ({ ...credential, secrets: { ...parse(credential.secrets.accountData ?? '{}'), ...Object.fromEntries(Object.entries(credential.secrets).filter(([key]) => key !== 'accountData')) } })
const stored = credential => { const data = {}, secrets = {}; for (const [key, value] of Object.entries(credential.secrets)) (['accessToken', 'refreshToken', 'clientId', 'clientSecret'].includes(key) ? secrets : data)[key] = value; return { ...credential, secrets: { ...secrets, accountData: JSON.stringify(data) } } }
export function createKiroHostServices({ authPorts = {}, configuration = {}, clock = () => Date.now() } = {}) {
  let closed = false
  const caches = new Map(), tasks = new Map(), requestProfiles = {}, controllers = new Set()
  const add = (id, origin, path, method, extra = {}) => { requestProfiles[id] = { providerId: 'kiro', origin, path, method, credentialBindings: [], fixedHeaders: { accept: 'application/json', ...(method === 'POST' ? { 'content-type': 'application/json' } : {}) }, ...extra } }
  add('kiro.social-token', 'https://prod.us-east-1.auth.desktop.kiro.dev', '/oauth/token', 'POST')
  for (const region of REGIONS) {
    add(`kiro.${region}.refresh`, `https://prod.${region}.auth.desktop.kiro.dev`, '/refreshToken', 'POST', { fixedHeaders: { 'content-type': 'application/json', 'user-agent': 'Kiro-Desktop/0.2.13 (darwin; arm64)' } })
    add(`kiro.${region}.profiles`, management(region), '/List-Available-Profiles', 'POST', { credentialBindings: binding, signerId: 'kiro-api' })
    add(`kiro.${region}.models`, management(region), '/List-Available-Models', 'GET', { queryKeys: ['origin', 'profileArn', 'nextToken'], credentialBindings: binding, signerId: 'kiro-api' })
    add(`kiro.${region}.usage`, management(region), '/Get-Usage-Limits', 'GET', { queryKeys: ['origin', 'profileArn', 'resourceType', 'isEmailRequired'], credentialBindings: binding, signerId: 'kiro-api' })
    for (const operation of ['models', 'usage', 'profile']) add(`kiro.${region}.key-${operation}`, management(region), `/ofm-control/${operation}`, 'POST', { credentialBindings: binding, signerId: 'kiro-api' })
    add(`kiro.${region}.chat`, runtime(region), '/generateAssistantResponse', 'POST', { credentialBindings: binding, signerId: 'kiro-api', fixedHeaders: { 'content-type': 'application/json', accept: 'application/vnd.amazon.eventstream' }, responseTransformId: 'kiro-eventstream', responsePolicy: 'trusted-json-error-classifier' })
  }
  for (const region of OIDC_REGIONS) for (const [name, path] of [['register', '/client/register'], ['token', '/token']]) add(`kiro.${region}.${name}`, `https://oidc.${region}.amazonaws.com`, path, 'POST')
  function open(signal) { if (closed || signal?.aborted) fail(signal?.aborted ? 'KIRO_CANCELLED' : 'KIRO_CLOSED') }
  function scope(input, context) { open(context?.signal); if (input?.accountRef?.packageId !== 'kiro' || input.accountRef.providerId !== 'kiro' || JSON.stringify(input.accountRef) !== JSON.stringify(context?.accountRef)) fail('KIRO_ACCOUNT_SCOPE'); return JSON.stringify([input.accountRef, context.expectedRevision, context.artifactDigest]) }
  async function bootstrap(endpointId, { body, query, credential, signal } = {}) { open(signal); if (typeof authPorts.bootstrapJson !== 'function') fail('KIRO_AUTH_TRANSPORT_REQUIRED'); return authPorts.bootstrapJson({ endpointId, ...(body === undefined ? {} : { body }), ...(query ? { query } : {}) }, { ...(credential ? { credential } : {}), signal }) }
  async function privateAccount(context, operation) { if (typeof authPorts.withCredential !== 'function') fail('KIRO_PRIVATE_CREDENTIAL_PORT_REQUIRED'); return authPorts.withCredential(context.accountRef, ({ credential, signal }) => operation(unpack(credential), signal), { signal: context.signal, expectedRevision: context.expectedRevision, credentialRef: context.credentialRef }) }
  async function renew(raw, signal) {
    const credential = unpack(raw), secrets = credential.secrets
    if (secrets.method === 'apikey') return stored(credential)
    if (!secrets.refreshToken) fail('KIRO_REFRESH_REQUIRED')
    let value
    if (secrets.method === 'idc') value = await bootstrap(`kiro.${oidcRegion(secrets.oidcRegion ?? secrets.region)}.token`, { body: { clientId: required(secrets.clientId), clientSecret: required(secrets.clientSecret), refreshToken: secrets.refreshToken, grantType: 'refresh_token' }, signal })
    else value = await bootstrap(`kiro.${apiRegion(secrets.authRegion ?? 'us-east-1')}.refresh`, { body: { refreshToken: secrets.refreshToken }, signal })
    return stored({ secrets: { ...secrets, accessToken: required(value.accessToken), refreshToken: value.refreshToken ? required(value.refreshToken) : secrets.refreshToken }, expiresAt: clock() + (Number.isFinite(value.expiresIn) && value.expiresIn > 0 ? value.expiresIn : 3600) * 1000 })
  }
  async function discover(credential, signal) {
    const secrets = unpack(credential).secrets
    if (secrets.loginProvider?.toLowerCase() === 'builderid') return { 'us-east-1': BUILDER_PROFILE }
    const profiles = {}, errors = []
    for (const region of REGIONS) {
      try {
        const data = await bootstrap(`kiro.${region}.${secrets.method === 'apikey' ? 'key-profile' : 'profiles'}`, { body: {}, credential, signal })
        const rows = secrets.method === 'apikey' ? [data.profile] : data.profiles ?? []
        for (const row of rows) if (/^arn:aws:codewhisperer:(us-east-1|eu-central-1):\d{12}:profile\/[A-Za-z0-9_-]+$/.test(row?.arn ?? '')) profiles[regionOf(row.arn, region)] ??= row.arn
      } catch (error) { open(signal); errors.push(error) }
    }
    if (!Object.keys(profiles).length && /^arn:aws:codewhisperer:(us-east-1|eu-central-1):\d{12}:profile\/[A-Za-z0-9_-]+$/.test(secrets.profileArn ?? '')) profiles[regionOf(secrets.profileArn, secrets.region)] = secrets.profileArn
    if (!Object.keys(profiles).length && secrets.method !== 'apikey') throw errors[0] ?? Object.assign(new Error('KIRO_PROFILE_REQUIRED'), { code: 'KIRO_PROFILE_REQUIRED' })
    return profiles
  }
  async function finish(raw, signal) {
    let credential = unpack(raw), secrets = credential.secrets
    const profiles = await discover(stored(credential), signal), region = apiRegion(configuration.region ?? (profiles[secrets.region] ? secrets.region : Object.keys(profiles)[0] ?? secrets.region ?? 'us-east-1'))
    secrets = { ...secrets, region, profiles, profileArn: profiles[region] ?? '' }; credential = stored({ ...credential, secrets })
    let info = null
    try { info = await bootstrap(`kiro.${region}.${secrets.method === 'apikey' ? 'key-usage' : 'usage'}`, { ...(secrets.method === 'apikey' ? { body: { origin: 'KIRO_CLI' } } : { query: { origin: 'KIRO_CLI', resourceType: 'CREDIT', isEmailRequired: 'true' } }), credential, signal }) } catch { open(signal) }
    return { state: 'completed', credential, label: `${info?.userInfo?.email ?? 'Kiro account'}${secrets.loginProvider ? ` (${secrets.loginProvider})` : ''}`.slice(0, 128), region, plan: info?.subscriptionInfo?.subscriptionTitle ?? null }
  }
  async function imported(raw, signal) {
    let value = parse(raw); if (Array.isArray(value)) { if (value.length !== 1) fail('KIRO_IMPORT_ONE_ACCOUNT_REQUIRED'); value = value[0] }
    value = value?.credentials ? { ...value, ...value.credentials } : value
    if (!value || typeof value !== 'object') fail('KIRO_INVALID_IMPORT_JSON')
    const provider = String(value.provider ?? value.loginProvider ?? ''), idc = /builder|enterprise|identity|internal/i.test(provider) || /idc/i.test(value.auth ?? value.method ?? '')
    if (!provider && !value.method && !value.auth) fail('KIRO_IMPORT_PROVIDER_REQUIRED')
    const region = String(value.region ?? 'us-east-1'), method = idc ? 'idc' : 'social'
    const secrets = { accessToken: value.accessToken ?? value.access ?? '', refreshToken: required(value.refreshToken ?? value.refresh), method, loginProvider: provider, region: regionOf(value.profileArn, region), oidcRegion: oidcRegion(region), authRegion: 'us-east-1', profileArn: value.profileArn ?? '', ...(idc ? { clientId: required(value.clientId), clientSecret: required(value.clientSecret) } : {}) }
    return finish(await renew(stored({ secrets }), signal), signal)
  }
  async function begin(input) {
    open(input.signal)
    const id = input.method?.id, values = input.input ?? {}
    if (!descriptor.authMethods.some(method => method.id === id)) fail('KIRO_AUTH_METHOD')
    if (id === 'session-json') return imported(required(values.session), input.signal)
    if (id === 'selected-import') { if (!/^[A-Za-z0-9_-]{1,128}$/.test(values.selection ?? '') || typeof authPorts.desktopImport?.readSelected !== 'function') fail('KIRO_EXPLICIT_IMPORT_SELECTION_REQUIRED'); return imported(await authPorts.desktopImport.readSelected({ selection: values.selection, maximumBytes: 262144, signal: input.signal }), input.signal) }
    if (id === 'api-key') return finish(stored({ secrets: { method: 'apikey', accessToken: required(values.apiKey), region: apiRegion(values.region ?? 'us-east-1'), loginProvider: 'API key' } }), input.signal)
    if (typeof authPorts.prepareLoopback !== 'function' || typeof authPorts.authorizeLoopback !== 'function') fail('KIRO_BROWSER_CALLBACK_PORT_REQUIRED')
    const flowId = `kiro-${randomBytes(16).toString('hex')}`, verifier = randomBytes(48).toString('base64url'), state = randomBytes(24).toString('base64url'), challenge = createHash('sha256').update(verifier).digest('base64url'), controller = new AbortController(), abort = () => controller.abort()
    input.signal?.addEventListener('abort', abort, { once: true }); controllers.add(controller)
    try {
      open(input.signal)
      const isPortal = id === 'portal', path = isPortal ? '/signin/callback' : '/oauth/callback'
      const callback = await authPorts.prepareLoopback({ flowId, transactionId: input.transactionId, callbackPath: path, callbackPorts: [...CALLBACK_PORTS], ...(isPortal ? { responseFields: ['code', 'state', 'login_option', 'error', 'error_description'], requiredFields: ['state', 'code', 'login_option'], correlation: { field: 'state', value: state } } : {}), signal: controller.signal })
      const redirect = isPortal ? new URL(callback.navigateUri).origin.replace('127.0.0.1', 'localhost') : callback.navigateUri
      let url, registration, region = 'us-east-1'
      if (isPortal) { url = new URL('https://app.kiro.dev/signin'); for (const [key, value] of Object.entries({ state, code_challenge: challenge, code_challenge_method: 'S256', redirect_uri: redirect, redirect_from: 'KiroIDE' })) url.searchParams.set(key, value) }
      else {
        region = oidcRegion(values.region ?? 'us-east-1')
        const issuer = id === 'builder-id' ? 'https://view.awsapps.com/start' : required(values.startUrl)
        let parsed; try { parsed = new URL(issuer) } catch { fail('KIRO_ISSUER_INVALID') }; if (parsed.protocol !== 'https:' || parsed.username || parsed.password || parsed.hash) fail('KIRO_ISSUER_INVALID')
        registration = await bootstrap(`kiro.${region}.register`, { body: { clientName: 'Kiro IDE', clientType: 'public', scopes: SCOPES, grantTypes: ['authorization_code', 'refresh_token'], redirectUris: ['http://127.0.0.1/oauth/callback'], issuerUrl: issuer }, signal: controller.signal })
        required(registration.clientId); required(registration.clientSecret)
        url = new URL(`https://oidc.${region}.amazonaws.com/authorize`)
        for (const [key, value] of Object.entries({ response_type: 'code', client_id: registration.clientId, redirect_uri: redirect, scopes: SCOPES.join(','), state, code_challenge: challenge, code_challenge_method: 'S256' })) url.searchParams.set(key, value)
      }
      const answer = await authPorts.authorizeLoopback({ flowId, transactionId: input.transactionId, authorizationUrl: url.href, navigateUri: callback.navigateUri, expectedState: state, signal: controller.signal }), data = answer.parameters ?? answer
      if (data.state !== state) fail('KIRO_CALLBACK_STATE_MISMATCH')
      let token, provider
      if (isPortal) { if (!['google', 'github'].includes(data.login_option)) fail('KIRO_USE_DEDICATED_AWS_SIGNIN'); provider = data.login_option === 'google' ? 'Google' : 'Github'; token = await bootstrap('kiro.social-token', { body: { code: required(data.code), code_verifier: verifier, redirect_uri: `${redirect}${path}?login_option=${data.login_option}` }, signal: controller.signal }) }
      else { provider = id === 'builder-id' ? 'BuilderId' : 'Enterprise'; token = await bootstrap(`kiro.${region}.token`, { body: { clientId: registration.clientId, clientSecret: registration.clientSecret, grantType: 'authorization_code', redirectUri: redirect, code: required(data.code), codeVerifier: verifier }, signal: controller.signal }) }
      return await finish(stored({ secrets: { accessToken: required(token.accessToken), refreshToken: required(token.refreshToken), method: isPortal ? 'social' : 'idc', loginProvider: provider, region: regionOf(token.profileArn, region), authRegion: 'us-east-1', oidcRegion: region, profileArn: token.profileArn ?? '', ...(registration ? { clientId: registration.clientId, clientSecret: registration.clientSecret } : {}) }, expiresAt: clock() + (token.expiresIn > 0 ? token.expiresIn : 3600) * 1000 }), controller.signal)
    } finally { controller.abort(); controllers.delete(controller); input.signal?.removeEventListener('abort', abort) }
  }
  async function beforeRequest(input, context) {
    scope(input, context); let expires
    try { expires = await privateAccount(context, credential => credential.secrets.method === 'apikey' ? null : credential.expiresAt ?? 0) } catch (error) { if (error.code !== 'AUTH_ACCOUNT_UNAVAILABLE') throw error; expires = 0 }
    if (expires !== null && expires - clock() < 120000) { if (typeof authPorts.refreshAccount !== 'function') fail('KIRO_REFRESH_PORT_REQUIRED'); await authPorts.refreshAccount(context.accountRef, { expectedRevision: context.expectedRevision, signal: context.signal }) }
  }
  async function request(context, region, key, apiKey, body) {
    const profile = requestProfiles[`kiro.${region}.${apiKey ? `key-${key}` : key}`]
    return context.transport.requestJson({ requestId: `kiro-${randomBytes(8).toString('hex')}`, transport: 'http', url: `${profile.origin}${profile.path}`, method: profile.method, ...(body === undefined ? {} : { body }), credentialRef: structuredClone(context.credentialRef) })
  }
  async function models(input, context, refresh = false) {
    const key = scope(input, context), cached = caches.get(key)
    if (!refresh && cached && clock() - cached.at < 300000) return structuredClone(cached.value)
    if (tasks.has(key)) return structuredClone(await tasks.get(key))
    const task = (async () => {
      const route = await privateAccount(context, credential => ({ region: credential.secrets.region, apiKey: credential.secrets.method === 'apikey' })), result = { models: [] }, seen = new Set()
      let next
      for (let page = 0; page < 20; page++) {
        const profile = requestProfiles[`kiro.${route.region}.${route.apiKey ? 'key-models' : 'models'}`], url = new URL(profile.origin + profile.path)
        if (next && !route.apiKey) url.searchParams.set('nextToken', next)
        const data = await context.transport.requestJson({ requestId: `kiro-${randomBytes(8).toString('hex')}`, transport: 'http', url: url.href, method: profile.method, ...(route.apiKey ? { body: { origin: 'KIRO_CLI', ...(next ? { nextToken: next } : {}) } } : {}), credentialRef: structuredClone(context.credentialRef) })
        result.models.push(...(data.models ?? [])); result.defaultModel ??= data.defaultModel
        next = data.nextToken; if (!next) break
        if (seen.has(next) || page === 19) fail('KIRO_MODEL_PAGINATION_INCOMPLETE'); seen.add(next)
      }
      const value = parseModels(result, input.accountRef, route, clock()); scope(input, context); caches.set(key, { at: clock(), value: structuredClone(value) }); return value
    })()
    tasks.set(key, task); try { return structuredClone(await task) } finally { tasks.delete(key) }
  }
  async function usage(input, context) {
    scope(input, context)
    const route = await privateAccount(context, credential => ({ region: credential.secrets.region, apiKey: credential.secrets.method === 'apikey', regions: credential.secrets.method === 'idc' && credential.secrets.loginProvider?.toLowerCase() !== 'builderid' ? Object.keys(credential.secrets.profiles ?? {}) : [credential.secrets.region] }))
    const pages = []
    for (const region of route.regions) pages.push({ region, data: await request(context, region, 'usage', route.apiKey, route.apiKey ? { origin: 'KIRO_CLI' } : undefined) })
    scope(input, context); return usageSnapshot(input.accountRef, pages, clock())
  }
  async function signer(draft, { accountRef, credential, signal }) {
    open(signal)
    if (accountRef?.packageId !== 'kiro' || accountRef.providerId !== 'kiro') fail('KIRO_ACCOUNT_SCOPE')
    const secrets = unpack(credential).secrets, url = new URL(draft.url), region = REGIONS.find(region => [runtime(region), management(region)].includes(url.origin))
    if (!region) fail('KIRO_ORIGIN_DENIED')
    const headers = { ...draft.headers, authorization: `Bearer ${required(secrets.accessToken)}` }
    if (secrets.method === 'apikey') headers.tokentype = 'API_KEY'; else if (secrets.method === 'idc') headers.tokentype = 'SSO_OIDC'
    let body = draft.body
    if (url.pathname === '/generateAssistantResponse') {
      if (region !== secrets.region) fail('KIRO_ACCOUNT_REGION_MISMATCH')
      const data = parse(Buffer.from(body).toString('utf8')), hash = createHash('sha256').update(JSON.stringify([accountRef, data.conversationState.conversationId])).digest('hex')
      data.conversationState.conversationId = `${hash.slice(0, 8)}-${hash.slice(8, 12)}-4${hash.slice(13, 16)}-${'89ab'[parseInt(hash[16], 16) & 3]}${hash.slice(17, 20)}-${hash.slice(20, 32)}`
      if (secrets.profiles?.[region] ?? secrets.profileArn) data.profileArn = secrets.profiles?.[region] ?? secrets.profileArn
      body = Buffer.from(JSON.stringify(data))
      Object.assign(headers, { 'amz-sdk-invocation-id': randomUUID(), 'amz-sdk-request': 'attempt=1; max=1', 'x-amzn-kiro-client-attribution': 'kiro-ide', 'x-amzn-codewhisperer-optout': 'true', 'x-amzn-kiro-agent-mode': 'vibe', 'user-agent': 'aws-sdk-js/1.0.0 KiroIDE-1.1.70 acp-client/kiro-ide', 'x-amz-user-agent': 'aws-sdk-js/1.0.0 KiroIDE-1.1.70 acp-client/kiro-ide' })
    } else if (url.pathname.startsWith('/ofm-control/')) {
      if (secrets.method !== 'apikey' || draft.method !== 'POST') fail('KIRO_TOKEN_KIND_MISMATCH')
      const operation = { models: 'KiroControlPlaneBearerService.ListAvailableModels', usage: 'AmazonCodeWhispererService.GetUsageLimits', profile: 'AmazonCodeWhispererService.GetProfile' }[url.pathname.slice(13)]
      if (!operation) fail('KIRO_ENDPOINT_DENIED')
      url.pathname = '/'; url.search = ''; if (!operation.endsWith('GetProfile')) url.searchParams.set('origin', 'KIRO_CLI')
      headers['x-amz-target'] = operation; headers['content-type'] = 'application/x-amz-json-1.0'; headers['x-amzn-codewhisperer-optout'] = 'false'
    } else if (['/List-Available-Models', '/Get-Usage-Limits'].includes(url.pathname)) {
      if (secrets.method === 'apikey') fail('KIRO_TOKEN_KIND_MISMATCH')
      url.searchParams.set('origin', 'KIRO_CLI')
      const profile = secrets.profiles?.[region] ?? secrets.profileArn
      if (profile) url.searchParams.set('profileArn', profile)
      if (url.pathname === '/Get-Usage-Limits') { url.searchParams.set('resourceType', 'CREDIT'); url.searchParams.set('isEmailRequired', 'true') }
    } else if (url.pathname !== '/List-Available-Profiles') fail('KIRO_ENDPOINT_DENIED')
    return { ...draft, url: url.href, headers, body }
  }
  return { adapter: { begin, step: async () => fail('KIRO_AUTH_RESTART_REQUIRED'), refresh: ({ credential, signal }) => renew(credential, signal) }, credentialBindings: binding, requestProfiles, signers: { 'kiro-api': signer }, responseTransforms: { 'kiro-eventstream': transformKiroStream }, beforeRequest, services: { read: { methods: { 'models.list': models, 'models.refresh': (input, context) => models(input, context, true), 'usage.read': usage } } }, onHttpFailure({ status, diagnostic }) { const quota = /USAGE_LIMIT|MONTHLY_REQUEST_COUNT|quota|credit/i.test(typeof diagnostic === 'string' ? diagnostic : JSON.stringify(diagnostic ?? {})); return { code: quota ? 'KIRO_QUOTA' : status === 401 ? 'KIRO_AUTH_EXPIRED' : status === 429 ? 'KIRO_THROTTLED' : 'KIRO_UPSTREAM', message: quota ? 'Kiro credits are exhausted in this region.' : 'Kiro rejected the request.', stage: 'request', retryable: !quota && (status === 429 || status >= 500), details: { status } } }, close() { closed = true; for (const controller of controllers) controller.abort(); caches.clear(); tasks.clear() } }
}
