import { createHash, generateKeyPairSync, randomBytes, sign } from 'node:crypto'
import { APP_HEADERS, FUNCTIONS, PATHS, SITES, VERSION, assertUpstream, descriptor, fail, parseModels, selectOrigins, upstreamFailure, usageFromPages, when } from './protocol.mjs'
import { transformSoloStream } from './stream.mjs'
import { legacyMappings, prepareLegacyImport } from './legacy-import.mjs'

const clone = value => structuredClone(value)
const binding = [{ target: 'header', name: 'authorization', secret: 'accessToken', prefix: 'Cloud-IDE-JWT ' }]
const json = value => { try { return typeof value === 'string' ? JSON.parse(value) : value ?? {} } catch { fail('TRAE_INVALID_AUTH_DATA') } }
const jwtExpiry = token => { try { return when(JSON.parse(Buffer.from(token.split('.')[1], 'base64url')).exp) } catch { return null } }
const required = value => { if (typeof value !== 'string' || !value || value.length > 64000 || /[\r\n\u0000]/.test(value)) fail('TRAE_INVALID_AUTH_DATA'); return value }
const actualSecrets = new Set(['accessToken', 'refreshToken', 'devicePrivateKey', 'devicePublicKey', 'deviceId', 'machineId', 'userId'])
function unpack(secrets) { if (!secrets.accountData) return secrets; let data; try { data = JSON.parse(secrets.accountData) } catch { fail('TRAE_INVALID_AUTH_DATA') }; return { ...data, ...Object.fromEntries(Object.entries(secrets).filter(([key]) => key !== 'accountData')) } }
function stored(credential) { const privateFields = {}, data = {}; for (const [key, value] of Object.entries(credential.secrets)) (actualSecrets.has(key) ? privateFields : data)[key] = value; return { ...credential, secrets: { ...privateFields, accountData: JSON.stringify(data) } } }
export function generateTraeDevice(id) {
  const pair = generateKeyPairSync('ec', { namedCurve: 'prime256v1', publicKeyEncoding: { type: 'spki', format: 'pem' }, privateKeyEncoding: { type: 'pkcs8', format: 'pem' } })
  const size = id === 'trae-cn' ? 15 : 19, bytes = randomBytes(size)
  return { deviceId: [...bytes].map((b, i) => String(i === 0 ? b % 9 + 1 : b % 10)).join(''), machineId: randomBytes(id === 'trae-cn' ? 32 : 16).toString('hex'), devicePrivateKey: pair.privateKey, devicePublicKey: pair.publicKey }
}

function chatDevice(secrets, accountRef) {
  const seed = typeof secrets.userId === 'string' && secrets.userId.trim() ? secrets.userId.trim() : accountRef.accountId
  const raw = typeof secrets.deviceId === 'string' ? secrets.deviceId.trim() : ''
  const machine = typeof secrets.machineId === 'string' ? secrets.machineId.trim().toLowerCase() : ''
  const counter = Buffer.alloc(4)
  const deviceId = /^\d{15}$/.test(raw) ? raw : [...createHash('sha256').update(`devid:${seed}`, 'utf8').update(counter).digest()].slice(0, 15).map(byte => String(byte % 10)).join('')
  return { deviceId, machineId: /^[0-9a-f]{64}$/.test(machine) ? machine : createHash('sha256').update(`trae-chat-machine:${seed}`, 'utf8').digest('hex') }
}

export function createTraeHostServices({ authPorts = {}, clock = () => Date.now(), adapters } = {}) {
  let closed = false
  const cachedModels = new Map(), flights = new Map()
  const requestProfiles = {}
  const add = (id, key, origin, path, credentialBindings, extra = {}) => { requestProfiles[`${id}.${key}`] = { providerId: id, origin, path, method: 'POST', credentialBindings, fixedHeaders: { ...APP_HEADERS }, ...extra } }
  for (const [id, site] of Object.entries(SITES)) {
    for (const [label, origin] of [['default', site.api], ['us', site.us], ['enterprise', site.console]].filter(([, v]) => v)) {
      add(id, `${label}-chat`, origin, PATHS.chat, binding, { signerId: 'trae-ide', responseTransformId: 'trae-solo', responsePolicy: 'trusted-json-error-classifier' })
      add(id, `${label}-models`, origin, PATHS.models, binding, { signerId: 'trae-ide' })
      add(id, `${label}-model`, origin, PATHS.model, binding, { signerId: 'trae-ide' })
    }
    for (const [label, origin] of [['default', site.auth], ['us', site.usPay]].filter(([, v]) => v)) add(id, `${label}-exchange`, origin, PATHS.exchange, [])
    if (id === 'trae-cn') { add(id, 'device-exchange', site.auth, PATHS.deviceExchange, binding); add(id, 'credits', site.auth, PATHS.credits, binding, { signerId: 'trae-ide' }); add(id, 'status', site.auth, PATHS.status, binding, { signerId: 'trae-growth' }); add(id, 'claim', site.auth, PATHS.claim, binding, { signerId: 'trae-growth' }) }
    else { add(id, 'sg-usage', site.pay, PATHS.dollar, binding, { signerId: 'trae-ide' }); add(id, 'us-usage', site.usPay, PATHS.dollar, binding, { signerId: 'trae-ide' }) }
    for (const key of ['quota', 'spent', 'core']) add(id, `enterprise-${key}`, site.console, PATHS[key], binding, { signerId: 'trae-ide' })
  }
  function check(input, context) {
    if (closed) fail('TRAE_CLOSED')
    if (context?.signal?.aborted) fail('TRAE_CANCELLED')
    const ref = input?.accountRef
    if (!ref || ref.packageId !== 'trae' || !SITES[ref.providerId] || JSON.stringify(ref) !== JSON.stringify(context?.accountRef)) fail('TRAE_ACCOUNT_SCOPE')
    return JSON.stringify([ref, context.expectedRevision, context.artifactDigest])
  }
  async function privateAccount(context, operation) {
    if (typeof authPorts.withCredential !== 'function') fail('TRAE_PRIVATE_CREDENTIAL_PORT_REQUIRED')
    return authPorts.withCredential(context.accountRef, ({ credential, signal }) => {
      const expanded = { ...credential, secrets: unpack(credential.secrets) }
      if (expanded.secrets.providerId !== context.accountRef.providerId) fail('TRAE_ACCOUNT_SCOPE')
      return operation(expanded, signal)
    }, { signal: context.signal, expectedRevision: context.expectedRevision, credentialRef: context.credentialRef })
  }
  async function bootstrap(id, key, body, credential, signal) {
    if (closed || signal?.aborted) fail(signal?.aborted ? 'TRAE_CANCELLED' : 'TRAE_CLOSED')
    if (typeof authPorts.bootstrapJson !== 'function') fail('TRAE_AUTH_TRANSPORT_REQUIRED')
    return assertUpstream(await authPorts.bootstrapJson({ endpointId: `${id}.${key}`, body }, { ...(credential ? { credential } : {}), signal }))
  }
  async function renew(credential, signal) {
    const old = unpack(credential.secrets), id = old.providerId, site = SITES[id]
    if (!site || !old.refreshToken) fail('TRAE_REFRESH_REQUIRED')
    let result
    if (id === 'trae-cn') {
      const path = PATHS.deviceExchange
      for (const client of [{ id: 'en1oxy7wnw8j9n', platform: 'SOLO_PC', version: '0.1.64' }, { id: site.client, platform: 'IDE_PC', version: '3.3.99' }]) {
        const at = Math.floor(clock() / 1000), nonce = randomBytes(16).toString('hex'), signature = sign('sha256', Buffer.from(['POST', path, client.id, old.refreshToken, String(at), nonce].join('\n')), old.devicePrivateKey).toString('base64')
        try { result = await bootstrap(id, 'device-exchange', { ClientID: client.id, ClientSecret: '', RefreshToken: old.refreshToken, DeviceInfo: { DeviceID: old.deviceId, MachineID: old.machineId, PlatformCode: client.platform, DeviceType: 'PC', DeviceName: '', DeviceModel: '', ClientVersion: client.version, DevicePublicKey: old.devicePublicKey, OSInfo: 'Windows' }, DeviceProof: { Signature: signature, Timestamp: at, Nonce: nonce }, IDEVersion: client.version }, credential, signal); if (result?.Token ?? result?.token) break; result = null } catch (error) { if (signal?.aborted) throw error }
      }
    }
    if (!result) {
      const origins = selectOrigins(id, old), key = origins.auth === site.usPay ? 'us-exchange' : 'default-exchange'
      result = await bootstrap(id, key, { ClientID: old.clientId ?? site.client, RefreshToken: old.refreshToken, ClientSecret: '-', UserID: '' }, null, signal)
    }
    const token = required(result.Token ?? result.token), info = json(result.UserInfo ?? result.userInfo), refresh = result.RefreshToken ?? result.refreshToken ?? old.refreshToken
    const secrets = { ...old, accessToken: token, refreshToken: required(refresh), ...(info.UserID ? { userId: String(info.UserID) } : {}), ...(info.AIRegion ?? info.region ? { region: String(info.AIRegion ?? info.region) } : {}) }
    const expiresAt = when(result.TokenExpireAt ?? result.tokenExpireAt) ?? jwtExpiry(token)
    return stored({ secrets, ...(expiresAt ? { expiresAt } : {}) })
  }
  async function begin(input) {
    if (closed || input.signal?.aborted) fail(input.signal?.aborted ? 'TRAE_CANCELLED' : 'TRAE_CLOSED')
    const id = Object.keys(SITES).find(id => descriptor(id).authMethods.some(method => method.id === input.method?.id)); if (!id) fail('TRAE_AUTH_METHOD')
    const site = SITES[id], values = input.input ?? {}, d = generateTraeDevice(id)
    let secrets
    if (input.method.id.endsWith('-import')) {
      secrets = { providerId: id, accessToken: required(values.token), refreshToken: required(values.refreshToken), userId: required(values.userId), clientId: site.client, region: values.region ?? site.region, enterprise: String(values.enterprise === true), authOrigin: site.auth, ...d }
      const result = await renew({ secrets }, input.signal)
      return { state: 'completed', credential: result, label: `${site.name} account`, region: unpack(result.secrets).region, plan: values.enterprise ? 'Enterprise' : null }
    }
    if (typeof authPorts.prepareLoopback !== 'function' || typeof authPorts.authorizeLoopback !== 'function') fail('TRAE_BROWSER_CALLBACK_PORT_REQUIRED')
    const pathNonce = randomBytes(24).toString('hex')
    const enterprise = input.method.id.endsWith('-enterprise-browser'), flowId = `trae-${pathNonce}`, callbackPath = `/authorize/${pathNonce}`
    const callback = await authPorts.prepareLoopback({ flowId, transactionId: input.transactionId, callbackPath, responseFields: ['userJwt', 'userInfo', 'refreshToken', 'clientId', 'userId', 'host', 'authHost', 'auth_host', 'consoleHost'], requiredFields: ['userJwt'], correlation: { pathNonce }, signal: input.signal })
    const authorization = new URL('/authorization', enterprise ? site.console : site.web)
    for (const [key, value] of Object.entries({ login_version: '1', auth_from: 'solo', login_channel: 'native_ide', plugin_version: site.plugin, auth_type: 'local', client_id: site.client, redirect: '0', login_trace_id: input.nonce, auth_callback_url: callback.navigateUri, machine_id: d.machineId, device_id: d.deviceId, x_device_id: d.deviceId, x_machine_id: d.machineId, x_device_type: 'windows', x_app_version: site.ide, x_app_type: 'stable', hide_saas_login: 'false' })) authorization.searchParams.set(key, value)
    const answer = await authPorts.authorizeLoopback({ flowId, transactionId: input.transactionId, authorizationUrl: authorization.href, navigateUri: callback.navigateUri, expectedState: input.nonce, signal: input.signal })
    const q = answer.parameters ?? answer, jwt = json(q.userJwt), info = json(q.userInfo), host = q.host ?? info.Host ?? (enterprise ? site.console : site.api)
    const origins = selectOrigins(id, { enterprise: enterprise || host === site.console, apiOrigin: host, authOrigin: q.authHost ?? q.auth_host, region: info.AIRegion ?? info.aiRegion ?? info.region })
    secrets = { providerId: id, accessToken: required(jwt.Token ?? jwt.token), refreshToken: required(jwt.RefreshToken ?? jwt.refreshToken ?? q.refreshToken), userId: String(info.UserID ?? info.userId ?? q.userId ?? ''), clientId: jwt.ClientID ?? q.clientId ?? site.client, region: origins.region, enterprise: String(origins.enterprise), apiOrigin: origins.api, authOrigin: origins.auth, ...d }
    if (!secrets.userId) fail('TRAE_CALLBACK_ACCOUNT_MISSING')
    const initialExpiry = when(jwt.TokenExpireAt ?? jwt.tokenExpireAt) ?? jwtExpiry(secrets.accessToken)
    let credential = stored({ secrets, ...(initialExpiry ? { expiresAt: initialExpiry } : {}) })
    if (id === 'trae-cn') credential = await renew(credential, input.signal)
    return { state: 'completed', credential, label: `${site.name} ${String(info.ScreenName ?? 'account').slice(0, 80)}`, region: origins.region, plan: origins.enterprise ? 'Enterprise' : null }
  }
  async function beforeRequest(input, context) {
    check(input, context)
    let expires
    try { expires = await privateAccount(context, credential => credential.expiresAt ?? jwtExpiry(credential.secrets.accessToken)) }
    catch (error) { if (error.code !== 'AUTH_ACCOUNT_UNAVAILABLE') throw error; expires = 0 }
    if (expires !== null && expires !== undefined && expires - clock() < 120000) { if (typeof authPorts.refreshAccount !== 'function') fail('TRAE_REFRESH_PORT_REQUIRED'); await authPorts.refreshAccount(context.accountRef, { expectedRevision: context.expectedRevision, signal: context.signal }) }
  }
  async function origins(context) { return privateAccount(context, credential => selectOrigins(context.providerId, credential.secrets)) }
  async function request(context, url, body) {
    return context.transport.requestJson({ requestId: `trae-${randomBytes(8).toString('hex')}`, transport: 'http', url, method: 'POST', body, credentialRef: clone(context.credentialRef) })
  }
  async function models(input, context, refresh = false) {
    const traeMaxContext = input.extensions?.traeMaxContext === true
    const key = `${check(input, context)}:${traeMaxContext}`, old = cachedModels.get(key)
    if (!refresh && old && clock() - old.at < 300000) return clone(old.models)
    if (flights.has(key)) return clone(await flights.get(key))
    const work = (async () => {
      const selected = await origins(context)
      let answer = await request(context, selected.api + PATHS.models, { functions: FUNCTIONS, agent_type: '', current_config_info: { config_name: '', is_custom_model: false }, mode_type: 0, access_type: 0, ab_force_vids: '', ab_autotest_advanced_mode: 0, show_custom_model: true })
      if (!Array.isArray(unwrapModels(answer))) {
        const groups = []
        for (const fn of FUNCTIONS) { const data = assertUpstream(await request(context, selected.api + PATHS.model, { function: fn, config_names: null, need_prompt: false, current_config_info: null, poly_prompt: true, mode_type: null, agent_type: null })); if (Array.isArray(data.config_info_list)) groups.push({ function: fn, config_info_list: data.config_info_list }) }
        answer = { function_configs: groups }
      }
      let result = parseModels(answer, input.accountRef, selected, clock(), { traeMaxContext }); check(input, context)
      // A read that answers no model at all (neither endpoint gave one) keeps the account's
      // last good list rather than emptying its catalog (magpie trae 0.2.64).
      const last = cachedModels.get(key)
      if (result.length === 0 && last?.models?.length) result = clone(last.models)
      cachedModels.set(key, { at: clock(), models: clone(result) }); return result
    })()
    flights.set(key, work)
    // A list read where neither endpoint gives a model keeps the account's last good list
    // (magpie 0.2.64), and so does an unclassified upstream refusal. A lapsed sign-in or an
    // exhausted quota still fails closed, so the account is not shown a catalog it can't use.
    const keepsLast = error => ['TRAE_MODELS_UNREADABLE'].includes(error?.code) || /^TRAE_UPSTREAM/.test(String(error?.code ?? ''))
    try { return clone(await work) } catch (error) {
      const last = cachedModels.get(key)
      if (!last || !keepsLast(error)) throw error
      return clone(last.models)
    } finally { flights.delete(key) }
  }
  async function usage(input, context) {
    check(input, context); const selected = await origins(context), id = context.providerId
    const pages = {}
    if (selected.enterprise) for (const key of ['quota', 'spent', 'core']) pages[key] = await request(context, selected.usage + PATHS[key], {})
    else pages.usage = await request(context, selected.usage + (id === 'trae-cn' ? PATHS.credits : PATHS.dollar), id === 'trae-cn' ? { require_usage: true, req_source: 0 } : {})
    check(input, context); return usageFromPages(input.accountRef, selected, pages, clock())
  }
  async function actions(input, context) {
    check(input, context)
    if (context.providerId !== 'trae-cn' || input.actionId !== 'checkin') fail('TRAE_ACTION_UNAVAILABLE')
    if (!context.state?.withActionLease || !context.state?.read || !context.state?.compareAndSwap) fail('TRAE_ACTION_STATE_REQUIRED')
    return context.state.withActionLease('daily-checkin', async () => {
      check(input, context)
      const day = new Date(clock()).toISOString().slice(0, 10), previous = await context.state.read('daily-checkin')
      const status = () => request(context, SITES['trae-cn'].auth + PATHS.status, {}).then(assertUpstream)
      const first = await status()
      if (first.checked_in) return { ...input, state: 'succeeded', result: { outcome: 'already-claimed', credits: typeof first.credits === 'number' ? first.credits : null } }
      if (!first.enable) return { ...input, state: 'succeeded', result: { outcome: 'inactive' } }
      if (previous.value?.day === day) return { ...input, state: 'succeeded', result: { outcome: 'unknown', message: 'A claim was already attempted today; refresh status rather than claim twice.' } }
      // Persist before the side effect: a lost response must never cause a second claim.
      await context.state.compareAndSwap('daily-checkin', previous.revision, { day, attemptedAt: clock() })
      const claim = await request(context, SITES['trae-cn'].auth + PATHS.claim, {})
      const code = Number(claim?.code ?? 0)
      if ([9074, 9095].includes(code)) return { ...input, state: 'succeeded', result: { outcome: 'ineligible', upstreamCode: code } }
      assertUpstream(claim)
      const back = await status()
      return { ...input, state: 'succeeded', result: { outcome: back.checked_in ? 'claimed' : 'unknown', credits: back.checked_in && typeof back.credits === 'number' ? back.credits : null } }
    })
  }
  async function signer(draft, { credential, accountRef, signal }, growth = false) {
    if (signal?.aborted) fail('TRAE_CANCELLED')
    const s = credential?.secrets ? unpack(credential.secrets) : null, id = accountRef.providerId
    if (!s || s.providerId !== id || !SITES[id]) fail('TRAE_ACCOUNT_SCOPE')
    const allowed = Object.values(SITES[id]).filter(v => typeof v === 'string' && v.startsWith('https://'))
    if (!allowed.includes(new URL(draft.url).origin)) fail('TRAE_ORIGIN_DENIED')
    const url = new URL(draft.url), isChat = !growth && id === 'trae-cn' && [PATHS.chat, PATHS.models, PATHS.model].includes(url.pathname)
    const identity = isChat ? chatDevice(s, accountRef) : s
    const headers = { ...draft.headers, authorization: `Cloud-IDE-JWT ${s.accessToken}`, 'x-device-id': growth ? s.deviceId.slice(0, 15) : identity.deviceId, 'x-machine-id': identity.machineId, 'x-uid': s.userId, 'x-request-id': randomBytes(16).toString('hex') }
    if (!growth) { headers['x-cloudide-token'] = s.accessToken; headers['x-ide-token'] = s.accessToken }
    else { headers['x-user-region'] = 'CN'; headers['x-device-type'] = 'Windows'; headers['x-app-version'] = '3.3.104' }
    if (url.pathname === PATHS.chat) {
      const body = JSON.parse(Buffer.from(draft.body).toString('utf8'))
      body.session_id = createHash('sha256').update([identity.machineId, accountRef.accountId, body.session_id].join(':')).digest('hex')
      return { ...draft, headers, body: Buffer.from(JSON.stringify(body)) }
    }
    return { ...draft, headers }
  }
  return { legacyImports: { mappings: legacyMappings, prepare(input, options) { if (closed) fail('TRAE_CLOSED'); return prepareLegacyImport(input, options) } }, adapter: { begin, step: async () => fail('TRAE_AUTH_RESTART_REQUIRED'), refresh: ({ credential, signal }) => renew(credential, signal) }, credentialBindings: binding, requestProfiles,
    signers: { 'trae-ide': (draft, context) => signer(draft, context), 'trae-growth': (draft, context) => signer(draft, context, true) }, responseTransforms: { 'trae-solo': (bytes, options) => transformSoloStream(bytes, { ...options, adapters }) }, beforeRequest,
    services: { read: { methods: { 'models.list': models, 'models.refresh': (input, context) => models(input, context, true), 'usage.read': usage } }, actions: { invoke: actions } },
    onHttpFailure({ status, diagnostic }) { return upstreamFailure(diagnostic, { status }) },
    close() { closed = true; cachedModels.clear(); flights.clear() } }
}
function unwrapModels(answer) { return assertUpstream(answer)?.function_configs }
