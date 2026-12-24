import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { COSY_VERSION, PATHS, SITES, assertUpstream, configuredSites, declaredModels, descriptor, fail, httpsOrigin, parseModels, pickSite, usageFromEnvelope, when } from './protocol.mjs'
import { signCosy } from './crypto.mjs'
import { classifyFailure, transformQoderStream } from './stream.mjs'
import { legacyMappings, prepareLegacyImport } from './legacy-import.mjs'

const clone = value => structuredClone(value)
const bearer = secret => [{ target: 'header', name: 'authorization', secret, prefix: 'Bearer ' }]
const required = value => { if (typeof value !== 'string' || !value || value.length > 64000 || /[\r\n\u0000]/.test(value)) fail('QODER_INVALID_AUTH_INPUT'); return value }
const secretFields = new Set(['accessToken', 'refreshToken', 'deviceToken', 'deviceRefresh', 'usageToken', 'machineId', 'machineToken', 'userId', 'pat'])
function unpack(secrets) { if (!secrets.accountData) return secrets; let data; try { data = JSON.parse(secrets.accountData) } catch { fail('QODER_INVALID_AUTH_INPUT') }; return { ...data, ...Object.fromEntries(Object.entries(secrets).filter(([key]) => key !== 'accountData')) } }
function stored(credential) { const privateFields = {}, data = {}; for (const [key, value] of Object.entries(credential.secrets)) (secretFields.has(key) ? privateFields : data)[key] = value; return { ...credential, secrets: { ...privateFields, accountData: JSON.stringify(data) } } }
const qworkHeaders = { 'user-agent': 'qoderwork/1.2.1', 'x-qwenwork-version': '1.2.1', 'x-qwenwork-release-version': '1.2.1-26092107', 'x-qwenwork-build': '26092107', 'x-qwenwork-platform': process.platform, 'x-qwenwork-arch': process.arch, 'x-qwenwork-channel': 'stable' }
export function createQoderHostServices({ configuration = {}, authPorts = {}, clock = () => Date.now() } = {}) {
  let closed = false
  const variants = configuredSites(configuration), requestProfiles = {}, byEndpoint = new Map(), modelsCache = new Map(), tasks = new Map()
  const fixedOrigins = new Set(Object.values(SITES).flatMap(site => [site.web, site.openapi, site.api]))
  const requiredNetworkOrigins = [...new Set(variants.flatMap(site => [site.web, site.openapi, site.api]).filter(origin => !fixedOrigins.has(origin)))]
  function profile(site, key, origin, path, method, bindings, extra = {}) {
    const identity = [origin, path, method].join('|')
    if (byEndpoint.has(identity)) return byEndpoint.get(identity)
    const endpoint = `qoder.${Object.keys(requestProfiles).length}.${key}`
    requestProfiles[endpoint] = { providerId: site.id, origin, path, method, credentialBindings: bindings, fixedHeaders: { accept: 'application/json', ...(site.deviceOnly ? qworkHeaders : {}), ...(method === 'POST' ? { 'content-type': 'application/json' } : {}) }, ...extra }
    byEndpoint.set(identity, endpoint); return endpoint
  }
  for (const site of variants) {
    site.endpoints = {}
    site.endpoints.poll = profile(site, 'poll', site.openapi, PATHS.poll, 'GET', [], { queryKeys: ['nonce', 'verifier', 'challenge_method'] })
    site.endpoints.deviceRefresh = profile(site, 'device-refresh', site.openapi, PATHS.deviceRefresh, 'POST', [])
    site.endpoints.job = profile(site, 'job', site.openapi, PATHS.job, 'POST', bearer('deviceToken'))
    site.endpoints.pat = profile(site, 'pat', site.openapi, PATHS.pat, 'POST', [])
    site.endpoints.refresh = profile(site, 'refresh', site.openapi, PATHS.refresh, 'POST', [])
    site.endpoints.user = profile(site, 'user', site.openapi, site.deviceOnly ? PATHS.context : PATHS.user, 'GET', bearer('usageToken'), site.deviceOnly ? { queryKeys: ['include'] } : {})
    site.endpoints.models = profile(site, 'models', site.api, PATHS.models, 'GET', [], { signerId: 'qoder-cosy', queryValues: { Encode: '1' } })
    site.endpoints.chat = profile(site, 'chat', site.api, PATHS.chat, 'POST', [], { signerId: 'qoder-cosy', queryValues: { FetchKeys: 'llm_model_result', AgentId: 'agent_common', Encode: '1' }, responseTransformId: 'qoder-cosy', responsePolicy: 'trusted-json-error-classifier' })
    site.endpoints.usage = site.deviceOnly ? site.endpoints.user : profile(site, 'usage', site.openapi, PATHS.usage, 'GET', bearer('usageToken'), { fixedHeaders: { accept: 'application/json', 'cosy-clienttype': '10', 'user-agent': 'Qoder' } })
    if (site.id === 'qwenwork') site.endpoints.wallets = profile(site, 'wallets', site.openapi, PATHS.wallets, 'GET', bearer('usageToken'))
    if (!site.deviceOnly) { site.endpoints.campaigns = profile(site, 'campaigns', site.openapi, PATHS.campaigns, 'GET', bearer('usageToken'), { signerId: 'qoder-campaign' }); site.endpoints.claim = profile(site, 'claim', site.openapi, `${PATHS.campaigns}/{campaignId}/claim`, 'POST', bearer('usageToken'), { signerId: 'qoder-campaign', pathParams: { campaignId: { pattern: '^[A-Za-z0-9_-]{1,256}$' } } }) }
  }
  function check(input, context) {
    if (closed || context?.signal?.aborted) fail(context?.signal?.aborted ? 'QODER_CANCELLED' : 'QODER_CLOSED')
    const ref = input?.accountRef
    if (!ref || ref.packageId !== 'qoder' || !SITES[ref.providerId] || JSON.stringify(ref) !== JSON.stringify(context?.accountRef)) fail('QODER_ACCOUNT_SCOPE')
    return JSON.stringify([ref, context.expectedRevision, context.artifactDigest])
  }
  function siteFor(secrets) { return pickSite(variants, secrets.providerId, { apiOrigin: secrets.apiOrigin, instance: secrets.instance }) }
  async function privateAccount(context, operation) {
    if (typeof authPorts.withCredential !== 'function') fail('QODER_PRIVATE_CREDENTIAL_PORT_REQUIRED')
    return authPorts.withCredential(context.accountRef, ({ credential, signal }) => { const expanded = { ...credential, secrets: unpack(credential.secrets) }; if (expanded.secrets.providerId !== context.accountRef.providerId) fail('QODER_ACCOUNT_SCOPE'); return operation(expanded, signal) }, { signal: context.signal, expectedRevision: context.expectedRevision, credentialRef: context.credentialRef })
  }
  async function bootstrap(site, key, { body, query, credential, pathParams } = {}, signal) {
    if (closed || signal?.aborted) fail(signal?.aborted ? 'QODER_CANCELLED' : 'QODER_CLOSED')
    if (typeof authPorts.bootstrapJson !== 'function') fail('QODER_AUTH_TRANSPORT_REQUIRED')
    const answer = await authPorts.bootstrapJson({ endpointId: site.endpoints[key], ...(body === undefined ? {} : { body }), ...(query ? { query } : {}), ...(pathParams ? { pathParams } : {}) }, { ...(credential ? { credential } : {}), signal })
    return assertUpstream(answer)
  }
  function expiry(value, device = false) {
    return when(value.expire_time ?? value.expires_at) ?? (typeof value.expires_in === 'number' && value.expires_in > 0 ? clock() + value.expires_in * (device ? 1000 : 1) : clock() + 86400000)
  }
  function secretsFor(site, input = {}) { return { providerId: site.id, apiOrigin: site.api, openApiOrigin: site.openapi, machineId: input.machineId !== undefined ? required(input.machineId) : randomUUID(), ...(site.instance ? { instance: site.instance } : {}), ...(input.machineToken ? { machineToken: required(input.machineToken) } : {}), ...(input.machineType ? { machineType: required(input.machineType) } : {}) } }
  async function finish(site, chat, device, extra, signal) {
    const access = required(chat.token ?? chat.access_token ?? chat.device_token)
    const temporary = { secrets: { ...extra, accessToken: access, usageToken: device?.token ?? access, ...(device?.token ? { deviceToken: device.token } : {}) } }
    const info = await bootstrap(site, 'user', { credential: temporary, ...(site.deviceOnly ? { query: { include: 'user,plan,quota,page,data_sharing' } } : {}) }, signal)
    const user = info.user ?? info, userId = String(user.id ?? user.user_id ?? user.uid ?? device?.user_id ?? extra.userId ?? '')
    if (!userId) fail('QODER_ACCOUNT_ID_MISSING')
    const organization = user.organization ?? {}, orgId = user.organization_id ?? user.organizationId ?? organization.id ?? extra.organizationId
    const secrets = { ...extra, accessToken: access, refreshToken: String(chat.refresh_token ?? chat.refreshToken ?? extra.refreshToken ?? ''), usageToken: device?.token ?? access, userId,
      ...(device?.token ? { deviceToken: device.token } : {}), ...(device?.refresh_token ? { deviceRefresh: device.refresh_token } : {}),
      ...(orgId ? { organizationId: String(orgId) } : {}), ...(user.organization_name ?? organization.name ?? extra.organizationName ? { organizationName: String(user.organization_name ?? organization.name ?? extra.organizationName) } : {}),
      ...(site.deviceOnly && (user.is_biz === true || info.is_biz === true) && (user.team_id ?? info.team_id) ? { identity: 'biz', teamId: String(user.team_id ?? info.team_id) } : {}),
      ...(site.deviceOnly || extra.deviceChat === 'true' ? { deviceChat: 'true' } : {}) }
    if (!secrets.refreshToken) delete secrets.refreshToken
    const credential = stored({ secrets, expiresAt: expiry(chat, site.deviceOnly || extra.deviceChat === 'true') })
    return { state: 'completed', credential, label: `${site.name} ${String(user.email ?? user.name ?? 'account').slice(0, 64)}${site.id === 'qoder-team' && secrets.organizationName ? ` (${secrets.organizationName.slice(0, 48)})` : ''}`, region: site.id === 'qoder' ? 'global' : 'CN', plan: site.id === 'qoder-team' ? 'Teams' : null }
  }
  async function begin(input) {
    if (closed || input.signal?.aborted) fail(input.signal?.aborted ? 'QODER_CANCELLED' : 'QODER_CLOSED')
    const id = Object.keys(SITES).find(id => descriptor(id).authMethods.some(m => m.id === input.method?.id)); if (!id) fail('QODER_AUTH_METHOD')
    const values = input.input ?? {}, site = pickSite(variants, id, values), extra = secretsFor(site, values)
    if (input.method.id.endsWith('-pat')) {
      const pat = required(values.pat), chat = await bootstrap(site, 'pat', { body: { personal_token: pat } }, input.signal)
      return finish(site, chat, null, { ...extra, pat }, input.signal)
    }
    if (input.method.id.endsWith('-import')) {
      const chat = { token: required(values.token), refresh_token: required(values.refreshToken) }, device = values.deviceToken ? { token: required(values.deviceToken), ...(values.deviceRefresh ? { refresh_token: required(values.deviceRefresh) } : {}) } : null
      return finish(site, chat, device, { ...extra, userId: required(values.userId), ...(values.organizationId ? { organizationId: required(values.organizationId) } : {}), ...(values.organizationName ? { organizationName: required(values.organizationName) } : {}), ...(site.deviceOnly ? { deviceChat: 'true' } : {}) }, input.signal)
    }
    const verifier = randomBytes(64).toString('base64url'), nonce = randomUUID(), challenge = createHash('sha256').update(verifier).digest('base64url')
    // A site with a device wrapper of its own names the client, redirect and host that
    // wrapper accepts (QwenWork Intl: the brand's client and the bare qwenwork:// deeplink
    // on the gateway); everywhere else the site's own are the wrapper's (magpie qoder 0.2.112).
    const url = new URL('/device/selectAccounts', site.deviceWeb ?? site.web), deviceClientId = site.deviceClientId ?? site.clientId, deviceRedirect = site.deviceRedirect ?? (site.deviceOnly && site.id !== 'qwenwork-enterprise' ? 'qwenwork-cn://' : undefined)
    for (const [key, value] of Object.entries({ challenge, challenge_method: 'S256', nonce, machine_id: extra.machineId, client_id: deviceClientId, ...(deviceRedirect ? { redirect_uri: deviceRedirect } : {}) })) url.searchParams.set(key, value)
    if (input.host?.browser?.open) await input.host.browser.open(url.href)
    return { state: 'waiting', presentation: { url: url.href, verificationUri: url.href, instructions: `Authorize this device with ${site.name}.`, intervalMs: 2000 }, privateState: { variant: site.variant, providerId: id, verifier, nonce, expiresAt: clock() + 900000, ...extra } }
  }
  async function step(input) {
    if (closed || input.signal?.aborted) fail(input.signal?.aborted ? 'QODER_CANCELLED' : 'QODER_CLOSED')
    const state = input.privateState
    if (!state || state.expiresAt <= clock() || !state.verifier || !state.nonce) fail('QODER_AUTH_EXPIRED')
    const site = variants.find(s => s.variant === state.variant && s.id === state.providerId)
    if (!site || !descriptor(site.id).authMethods.some(m => m.id === input.method?.id)) fail('QODER_AUTH_SCOPE')
    let token
    try { token = await bootstrap(site, 'poll', { query: { nonce: state.nonce, verifier: state.verifier, challenge_method: 'S256' } }, input.signal) }
    catch (error) { if (input.signal?.aborted || error.status && ![400, 404, 408, 425, 429].includes(error.status)) throw error; return { state: 'waiting', privateState: state, presentation: { instructions: `Waiting for ${site.name} authorization.`, intervalMs: 2000 } } }
    if (!token?.token) return { state: 'waiting', privateState: state, presentation: { instructions: `Waiting for ${site.name} authorization.`, intervalMs: 2000 } }
    const extra = { providerId: site.id, apiOrigin: site.api, openApiOrigin: site.openapi, machineId: state.machineId, ...(site.instance ? { instance: site.instance } : {}) }
    let chat = token
    if (!site.deviceOnly) {
      try { chat = await bootstrap(site, 'job', { credential: { secrets: { deviceToken: token.token } }, body: { clientId: site.clientId } }, input.signal) }
      catch (error) { if (!site.deviceChat || ![400, 401, 403, 404].includes(error.status)) throw error; extra.deviceChat = 'true' }
    }
    return finish(site, chat, token, extra, input.signal)
  }
  async function refresh({ credential, signal }) {
    const old = unpack(credential.secrets), site = siteFor(old)
    let token
    if (old.deviceChat === 'true' || site.deviceOnly) {
      const refresh = required(old.deviceRefresh ?? old.refreshToken)
      // The pair that minted the token is the one to renew it: the device wrapper's where
      // the site has one of its own, the site's own otherwise (magpie qoder 0.2.112).
      const deviceClientId = site.deviceClientId ?? site.clientId, deviceRedirect = site.deviceRedirect ?? (site.id === 'qwenwork' ? 'qwenwork-cn://' : undefined)
      token = await bootstrap(site, 'deviceRefresh', { body: { refresh_token: refresh, ...(site.deviceOnly ? old.identity === 'biz' && old.teamId ? { target: 'biz', team_id: old.teamId, client_id: deviceClientId, ...(deviceRedirect ? { redirect_uri: deviceRedirect } : {}) } : { target: 'c', client_id: deviceClientId, ...(deviceRedirect ? { redirect_uri: deviceRedirect } : {}) } : {}) } }, signal)
      const access = required(token.token ?? token.access_token)
      const renewed = required(token.refresh_token ?? token.refreshToken)
      // A renewal that hands the same token back is not a renewal: keep the stored credential
      // unchanged so the free view is not renewed again for it (magpie qoder 0.2.80).
      if (access === old.accessToken && renewed === (old.deviceRefresh ?? old.refreshToken)) return stored(credential)
      return stored({ secrets: { ...old, accessToken: access, usageToken: access, deviceToken: access, refreshToken: renewed, deviceRefresh: renewed }, expiresAt: expiry(token, true) })
    }
    try { token = await bootstrap(site, 'refresh', { body: { refresh_token: required(old.refreshToken) } }, signal) }
    catch (error) { if (!old.pat || signal?.aborted || error.status && ![400, 401, 403].includes(error.status)) throw error; token = await bootstrap(site, 'pat', { body: { personal_token: old.pat } }, signal) }
    const access = required(token.token ?? token.access_token), renewed = required(token.refresh_token ?? token.refreshToken)
    if (access === old.accessToken && renewed === old.refreshToken) return stored(credential)
    const secrets = { ...old, accessToken: access, refreshToken: renewed }
    if (!old.deviceToken) secrets.usageToken = secrets.accessToken
    return stored({ secrets, expiresAt: expiry(token) })
  }
  async function beforeRequest(input, context) {
    check(input, context)
    let expires
    try { expires = await privateAccount(context, credential => credential.expiresAt) }
    catch (error) { if (error.code !== 'AUTH_ACCOUNT_UNAVAILABLE') throw error; expires = 0 }
    if (expires !== undefined && expires - clock() < 300000) { if (typeof authPorts.refreshAccount !== 'function') fail('QODER_REFRESH_PORT_REQUIRED'); await authPorts.refreshAccount(context.accountRef, { expectedRevision: context.expectedRevision, signal: context.signal }) }
  }
  async function request(context, site, key, { body, pathParams } = {}) {
    const profile = requestProfiles[site.endpoints[key]], path = pathParams ? profile.path.replace('{campaignId}', pathParams.campaignId) : profile.path, url = new URL(path, profile.origin)
    for (const [name, value] of Object.entries(profile.queryValues ?? {})) url.searchParams.set(name, value)
    if (site.deviceOnly && ['user', 'usage'].includes(key)) url.searchParams.set('include', 'user,plan,quota')
    return context.transport.requestJson({ requestId: `qoder-${randomBytes(8).toString('hex')}`, transport: 'http', url: url.href, method: profile.method, ...(body === undefined ? {} : { body }), credentialRef: clone(context.credentialRef) })
  }
  async function readSite(context) { return privateAccount(context, credential => siteFor(credential.secrets)) }
  async function models(input, context, force = false) {
    const key = check(input, context), old = modelsCache.get(key)
    if (!force && old && clock() - old.at < 300000) return clone(old.models)
    const site = await readSite(context)
    let answer
    try { answer = await request(context, site, 'models') }
    catch (error) {
      if (site.id === 'qwenwork-intl') answer = null
      else { if (site.id !== 'qwenwork-enterprise' || error.status !== 503) throw error; answer = { qwork: ['flash', 'pro', 'qwen3.8-max-preview'].map((key, index) => ({ key, display_name: ['标准', '高级', 'Qwen3.8-Max'][index], is_vl: false, is_reasoning: false, max_input_tokens: 131072 })) } }
    }
    // QwenWork Intl's gateway serves three tiers and nothing else: a listing that gives
    // none keeps the three declared tiers rather than an empty catalog (magpie qoder 0.2.112).
    let result = []
    try { result = answer === null ? [] : parseModels(answer, input.accountRef, site, clock()) } catch (error) { if (site.id !== 'qwenwork-intl') throw error }
    if (result.length === 0 && site.id === 'qwenwork-intl') result = declaredModels(site, input.accountRef, clock())
    check(input, context); modelsCache.set(key, { at: clock(), models: clone(result) }); return result
  }
  async function usage(input, context) { check(input, context); const site = await readSite(context), page = await request(context, site, 'usage'); let wallets; if (site.endpoints.wallets) { try { wallets = await request(context, site, 'wallets') } catch (error) { if (context.signal?.aborted) throw error } }; check(input, context); return usageFromEnvelope(input.accountRef, site, page, wallets, clock()) }
  async function actions(input, context) {
    check(input, context); const site = await readSite(context)
    if (site.deviceOnly || input.actionId !== 'checkin') fail('QODER_ACTION_UNAVAILABLE')
    if (!context.state?.withActionLease || !context.state?.read || !context.state?.compareAndSwap) fail('QODER_ACTION_STATE_REQUIRED')
    return context.state.withActionLease('daily-checkin', async () => {
      const list = assertUpstream(await request(context, site, 'campaigns')), rows = (list.campaigns ?? []).filter(c => c.actionType === 'CLAIM_BENEFIT')
      const active = rows.filter(c => (when(c.startAt) ?? 0) <= clock() && clock() < (when(c.endAt) ?? Infinity)), done = active.find(c => c.claimStatus === 'CLAIMED'), campaign = active.find(c => c.claimStatus === 'CLAIMABLE')
      if (done) return { ...input, state: 'succeeded', result: { outcome: 'already-claimed', credits: typeof done.benefit?.amount === 'number' ? done.benefit.amount : null, endsAt: when(done.endAt) } }
      if (!campaign) return { ...input, state: 'succeeded', result: { outcome: 'inactive', reason: 'The upstream did not offer an active claimable campaign for this account and device.' } }
      const campaignId = String(campaign.campaignId ?? '')
      if (!/^[A-Za-z0-9_-]{1,256}$/.test(campaignId)) fail('QODER_CAMPAIGN_ID_INVALID')
      const previous = await context.state.read('daily-checkin')
      if (previous.value?.campaignId === campaignId) return { ...input, state: 'succeeded', result: { outcome: 'unknown', reason: 'A claim was already attempted for this campaign; read status before another claim.' } }
      await context.state.compareAndSwap('daily-checkin', previous.revision, { campaignId, attemptedAt: clock() })
      const claim = assertUpstream(await request(context, site, 'claim', { body: {}, pathParams: { campaignId } }))
      const back = assertUpstream(await request(context, site, 'campaigns')), observed = (back.campaigns ?? []).find(c => String(c.campaignId) === campaignId)
      const claimed = observed?.claimStatus === 'CLAIMED' || claim.status === 'CLAIMED'
      return { ...input, state: 'succeeded', result: { outcome: claimed ? 'claimed' : 'unknown', credits: claimed && typeof (claim.benefit?.amount ?? campaign.benefit?.amount) === 'number' ? claim.benefit?.amount ?? campaign.benefit.amount : null, endsAt: when(campaign.endAt) } }
    })
  }
  async function cosy(draft, context) {
    const accountSecrets = unpack(context.credential.secrets), site = siteFor(accountSecrets)
    if (new URL(draft.url).origin !== site.api) fail('QODER_ACCOUNT_ORIGIN_MISMATCH')
    if (new URL(draft.url).pathname === PATHS.chat) {
      const body = JSON.parse(Buffer.from(draft.body).toString('utf8'))
      body.session_id = createHash('sha256').update([accountSecrets.machineId, context.accountRef.accountId, body.session_id].join(':')).digest('hex')
      const key = createHash('sha256').update(JSON.stringify([context.accountRef, body.session_id, body._ofmTaskHint])).digest('hex')
      delete body._ofmTaskHint
      let task = tasks.get(key)
      if (!task || clock() - task.used > 7200000) task = { id: randomUUID(), begin: clock(), used: clock(), sent: false }
      task.used = clock(); tasks.delete(key); tasks.set(key, task)
      while (tasks.size > 512) tasks.delete(tasks.keys().next().value)
      body.request_set_id = task.id; body.business.id = task.id; body.business.begin_at = task.begin; body.business.stage = task.sent ? 'processing' : 'start'; task.sent = true
      const signed = await signCosy({ ...draft, body: Buffer.from(JSON.stringify(body)) }, context, site, clock())
      signed.headers['x-model-key'] = body.model_config.key; signed.headers['x-model-source'] = body.model_config.source
      return signed
    }
    return signCosy(draft, context, site, clock())
  }
  async function campaignSigner(draft, context) {
    const s = unpack(context.credential.secrets), site = siteFor(s)
    if (new URL(draft.url).origin !== site.openapi) fail('QODER_ACCOUNT_ORIGIN_MISMATCH')
    return { ...draft, headers: { ...draft.headers, 'cosy-clienttype': '10', 'user-agent': 'Qoder', ...(s.machineToken ? { 'cosy-machinetoken': s.machineToken } : {}), ...(s.machineType ? { 'cosy-machinetype': s.machineType } : {}) } }
  }
  return { legacyImports: { mappings: legacyMappings, prepare(input, options) { if (closed) fail('QODER_CLOSED'); return prepareLegacyImport(input, options) } }, adapter: { begin, step, refresh }, credentialBindings: [], requestProfiles, requiredNetworkOrigins, signers: { 'qoder-cosy': cosy, 'qoder-campaign': campaignSigner }, responseTransforms: { 'qoder-cosy': transformQoderStream }, beforeRequest,
    services: { read: { methods: { 'models.list': models, 'models.refresh': (input, context) => models(input, context, true), 'usage.read': usage } }, actions: { invoke: actions } },
    onHttpFailure({ status, diagnostic }) { return classifyFailure(status, diagnostic) },
    close() { closed = true; modelsCache.clear(); tasks.clear() } }
}
