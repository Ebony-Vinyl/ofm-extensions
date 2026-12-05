import { createHash, randomUUID } from 'node:crypto'
import { decryptV2Token } from './decrypt.mjs'
import { SITES, ID, record, clone, fail, secret, siteOf, scope, chatModels, mediaModels, parseRemoteConfig, BOOTSTRAP, bootstrapMediaSpecs, parseModelsConfig, baseOf, usageOf, prepareRequest } from './protocol.mjs'
import { decodeJwtClaims, jwtOwnerId, isExpiredJwt, inferRegionFromConfig } from './source-core.mjs'
import { submitImages, submitVideo, queryVideoStatus, resolveVideoDownloadUrl, extractImageUrls, decodeVideoId } from './media.mjs'
const hash = value => createHash('sha256').update(JSON.stringify(value)).digest('hex')
const scrub = value => {
  if (Array.isArray(value)) return value.map(scrub)
  if (!record(value)) return value
  return Object.fromEntries(Object.entries(value).filter(([key]) => !/secret|password|authorization|cookie|credential|(?:api|access|refresh|private|session)[-_]?(?:key|token)|^headers$|^token$/i.test(key)).map(([key, child]) => [key, scrub(child)]))
}
const authFailure = (status, text) => status === 401 || status === 403 && /REAUTH_REQUIRED|invalid[\s_-]*(?:access[\s_-]*)?token|token[\s_-]*(?:is[\s_-]*)?(?:expired|invalid|empty|missing)|unauthoriz|not[\s_-]*log|未登录|登录.*(?:过期|失效)/i.test(text)
const quotaFailure = (status, text) => [400, 402, 403, 429].includes(status) && /insufficient[_\s-]*(?:credit|credits|balance)|(?:credit|credits|balance).*(?:insufficient|exhausted|depleted)|out.of.credits|余额不足|积分不足|积分已用完|积分用完/i.test(text)
export function createMiniMaxDesignHostServices({ authPorts = {}, configuration = {}, approvedOrigins = [], clock = () => Date.now() } = {}) {
  if (Object.keys(configuration).some(key => key !== 'versionCode') || configuration.versionCode !== undefined && (typeof configuration.versionCode !== 'string' || !/^\d+\.\d+\.\d+$/.test(configuration.versionCode))) fail('MINIMAX_DESIGN_OPTIONS_INVALID')
  const versionCode = configuration.versionCode ?? '4.0.18', requestProfiles = {}, catalogs = new Map(), fallbacks = new Map(), reconciled = new Map(), assetProfiles = new Set()
  let closed = false
  const check = signal => { if (closed || signal?.aborted) fail(signal?.aborted ? 'CANCELLED' : 'MINIMAX_DESIGN_CLOSED') }
  const origins = new Set([...Object.values(SITES).flatMap(site => site.allowedHosts.map(host => 'https://' + host)), ...approvedOrigins])
  function add(site, name, origin, path, method, extra = {}) { requestProfiles[site.id + '.' + name] = { providerId: site.id, origin, path, method, signerId: 'minimax-design', ...extra } }
  for (const site of Object.values(SITES)) {
    for (const [name, path] of [['profile', '/api/v1/account/profile'], ['config', '/api/v1/config'], ['media', '/api/v1/models/config'], ['wallet', '/api/v1/credit/wallet'], ['balance', '/api/v1/credit/balance']]) add(site, name, site.cloud, path, 'GET', { acceptedStatuses: [200, 400, 401, 402, 403, 404, 429, 500, 502, 503], responseEnvelope: true })
    const routes = [
      ['/api/v1/files/upload', 'POST'],
      ...['minimax', 'openai', 'nano_banana', 'seedream'].flatMap(backend => [[`/api/v2/image/${backend}/generate`, 'POST'], [`/api/v2/image/${backend}/tasks/{task}`, 'GET']]),
      ['/api/v1/image/midjourney/generate', 'POST'], ['/api/v1/image/midjourney/tasks/{task}', 'GET'],
      ...['minimax-v3', 'seedance', 'wan3', 'kling-omni', 'kling', 'veo3'].flatMap(backend => [[`/api/v1/video/${backend}/generate`, 'POST'], [`/api/v1/video/${backend}/tasks/{task}`, 'GET']]),
      ['/api/v1/video/kling/avatar', 'POST'], ['/api/v1/video/kling/avatar/{task}', 'GET'], ['/api/v1/video/minimax/files/{task}', 'GET'],
    ]
    for (const [index, [path, method]] of routes.entries()) add(site, 'cloud-' + index, site.cloud, path, method, { ...(path.includes('{task}') ? { pathParams: { task: { pattern: '[A-Za-z0-9_-]{1,256}' } } } : {}), ...(path === '/api/v1/video/veo3/generate' ? { queryKeys: ['model'] } : {}) })
    for (const spec of BOOTSTRAP) registerChat(site, spec)
  }
  function registerChat(site, spec) {
    const base = new URL(baseOf(site, spec)), path = base.pathname.replace(/\/+$/, '') + (spec.npm === '@ai-sdk/openai' ? '/responses' : spec.npm === '@ai-sdk/openai-compatible' ? '/chat/completions' : '/messages')
    add(site, 'llm-' + hash([base.origin, path]).slice(0, 32), base.origin, path, 'POST', { responsePolicy: 'trusted-json-error-classifier', recoveryStatuses: [401, 403] })
  }
  const unwrap = answer => {
    if (!record(answer) || !Number.isInteger(answer.status) || !record(answer.body)) fail('MINIMAX_DESIGN_ENVELOPE_REQUIRED', 502)
    if (answer.status >= 200 && answer.status < 300) return answer.body
    const text = JSON.stringify(answer.body)
    fail(authFailure(answer.status, text) ? 'MINIMAX_DESIGN_REAUTH_REQUIRED' : quotaFailure(answer.status, text) ? 'MINIMAX_DESIGN_QUOTA' : /client_upgrade_required/.test(text) ? 'MINIMAX_DESIGN_CLIENT_UPGRADE_REQUIRED' : 'MINIMAX_DESIGN_UPSTREAM_REJECTED', quotaFailure(answer.status, text) ? 402 : answer.status)
  }
  const bootstrap = async (site, name, credential, signal) => {
    check(signal); if (typeof authPorts.bootstrapJson !== 'function') fail('MINIMAX_DESIGN_AUTH_TRANSPORT_REQUIRED')
    return unwrap(await authPorts.bootstrapJson({ endpointId: site.id + '.' + name }, { credential, signal, timeoutMs: 15000 }))
  }
  const keyOf = credential => hash([credential.secrets.site, credential.secrets.accessToken, credential.secrets.groupId ?? ''])
  async function selected(site, selection, signal) {
    if (typeof selection !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(selection) || typeof authPorts.desktopImport?.readSelected !== 'function') fail('MINIMAX_DESIGN_EXPLICIT_IMPORT_REQUIRED')
    let material = await authPorts.desktopImport.readSelected({ selection, maximumBytes: 262144, signal })
    if (typeof material === 'string') { try { material = JSON.parse(material) } catch { fail('MINIMAX_DESIGN_IMPORT_UNREADABLE') } }
    const cfg = material?.config ?? material?.hubConfig
    if (!record(cfg) || !cfg.tokens?.accessToken) fail('MINIMAX_DESIGN_IMPORT_WAITING')
    let key
    if (material.tokenKeyBase64 !== undefined) { if (typeof material.tokenKeyBase64 !== 'string' || !/^[A-Za-z0-9+/]+={0,2}$/.test(material.tokenKeyBase64)) fail('MINIMAX_DESIGN_IMPORT_UNREADABLE'); key = Buffer.from(material.tokenKeyBase64, 'base64'); if (key.length !== 32) fail('MINIMAX_DESIGN_IMPORT_UNREADABLE') }
    let accessToken, lkg
    try { accessToken = secret(decryptV2Token(cfg.tokens.accessToken, key).trim()); if (cfg.lkgProviderConfig) { try { lkg = JSON.parse(decryptV2Token(cfg.lkgProviderConfig, key)) } catch {} } }
    catch { fail('MINIMAX_DESIGN_IMPORT_UNREADABLE') }
    if (isExpiredJwt(accessToken, clock())) fail('MINIMAX_DESIGN_IMPORT_WAITING')
    const detected = inferRegionFromConfig(cfg, lkg, '', material.configFile ?? '')
    if (detected && detected !== site.region) fail('MINIMAX_DESIGN_IMPORT_REGION_MISMATCH')
    const userId = cfg.user?.userID == null ? '' : String(cfg.user.userID), groupId = userId && record(cfg.selectedGroupIds) ? String(cfg.selectedGroupIds[userId] ?? '') : ''
    const secrets = { accessToken, site: site.id, ...(userId ? { userId: secret(userId) } : {}), ...(groupId ? { groupId: secret(groupId) } : {}), ...(cfg.deviceId ? { deviceId: secret(cfg.deviceId) } : {}), importSelection: selection }
    if (lkg) { fallbacks.set(keyOf({ secrets }), scrub(lkg)); while (fallbacks.size > 64) fallbacks.delete(fallbacks.keys().next().value) }
    return { secrets }
  }
  async function verify(site, credential, signal, expectedUser) {
    if (credential.secrets.site !== site.id || isExpiredJwt(credential.secrets.accessToken, clock())) fail('MINIMAX_DESIGN_REAUTH_REQUIRED', 401)
    const profile = await bootstrap(site, 'profile', credential, signal), uid = profile.uid == null ? '' : String(profile.uid)
    if (!uid || uid.length > 256 || expectedUser && uid !== expectedUser || credential.secrets.userId && uid !== credential.secrets.userId) fail('MINIMAX_DESIGN_ACCOUNT_IDENTITY_MISMATCH', 401)
    const head = decodeJwtClaims(credential.secrets.accessToken), expiresAt = typeof head?.exp === 'number' && Number.isSafeInteger(head.exp * 1000) ? head.exp * 1000 : null
    credential = { secrets: { ...credential.secrets, userId: uid, ...(jwtOwnerId(credential.secrets.accessToken) ? { ownerId: jwtOwnerId(credential.secrets.accessToken) } : {}) }, ...(expiresAt ? { expiresAt } : {}) }
    reconciled.set(keyOf(credential), clock()); while (reconciled.size > 256) reconciled.delete(reconciled.keys().next().value)
    return { state: 'completed', credential, label: String(profile.user_name || profile.account || uid).slice(0, 128), region: site.region, plan: null }
  }
  const waiting = state => ({ state: 'waiting', privateState: state, presentation: { verificationUrl: siteOf(state.site).officialSite, pollAfterMs: 2000, expiresAt: state.expiresAt } })
  const authContext = context => { check(context.signal); if (typeof context.transactionId !== 'string' || !context.transactionId || typeof context.nonce !== 'string' || context.nonce.length < 16) fail('MINIMAX_DESIGN_AUTH_TRANSACTION_INVALID'); return siteOf(context.providerId ?? context.accountRef?.providerId) }
  const adapter = {
    async begin(context) {
      const site = authContext(context)
      if (context.method?.id === 'access-token') {
        if (!context.input?.accessToken) return waiting({ method: 'access-token', transactionId: context.transactionId, nonce: context.nonce, site: site.id, expiresAt: clock() + 300000 })
        return verify(site, { secrets: { accessToken: secret(context.input.accessToken.trim()), site: site.id, ...(context.input.groupId ? { groupId: secret(context.input.groupId) } : {}), ...(context.input.deviceId ? { deviceId: secret(context.input.deviceId) } : {}) } }, context.signal)
      }
      if (context.method?.id !== 'selected-import') fail('MINIMAX_DESIGN_AUTH_METHOD_INVALID')
      const state = { method: 'selected-import', transactionId: context.transactionId, nonce: context.nonce, site: site.id, selection: context.input?.selection ?? '', expiresAt: clock() + 300000 }
      if (!state.selection) return waiting(state)
      try { const credential = await selected(site, state.selection, context.signal); return verify(site, credential, context.signal) }
      catch (error) { if (!['MINIMAX_DESIGN_IMPORT_WAITING', 'MINIMAX_DESIGN_IMPORT_UNREADABLE'].includes(error.code)) throw error; return waiting(state) }
    },
    async step(context) {
      const site = authContext(context), state = context.privateState
      if (state?.transactionId !== context.transactionId || state.nonce !== context.nonce || state.site !== site.id || state.method !== context.method?.id) fail('MINIMAX_DESIGN_AUTH_TRANSACTION_MISMATCH')
      if (clock() >= state.expiresAt) fail('MINIMAX_DESIGN_IMPORT_EXPIRED')
      if (state.method === 'access-token') return adapter.begin(context)
      const selection = context.input?.selection ?? state.selection
      if (!selection) return waiting(state)
      try { return await verify(site, await selected(site, selection, context.signal), context.signal) }
      catch (error) { if (!['MINIMAX_DESIGN_IMPORT_WAITING', 'MINIMAX_DESIGN_IMPORT_UNREADABLE'].includes(error.code)) throw error; return waiting({ ...state, selection }) }
    },
    async refresh(context) {
      check(context.signal); const old = context.credential, site = siteOf(context.accountRef?.providerId ?? old?.secrets?.site)
      if (!old?.secrets || old.secrets.site !== site.id) fail('MINIMAX_DESIGN_AUTH_SITE_MISMATCH')
      if (!old.secrets.importSelection) return verify(site, clone(old), context.signal, old.secrets.userId)
      let live
      try { live = await selected(site, old.secrets.importSelection, context.signal) } catch (error) { check(context.signal); if (['MINIMAX_DESIGN_IMPORT_WAITING', 'MINIMAX_DESIGN_IMPORT_UNREADABLE'].includes(error.code) && !isExpiredJwt(old.secrets.accessToken, clock())) return verify(site, clone(old), context.signal, old.secrets.userId); throw error }
      // A selected desktop export can change account independently. It must not
      // silently transfer this authority account to another upstream user.
      if (live.secrets.userId && live.secrets.userId !== old.secrets.userId || old.secrets.ownerId && jwtOwnerId(live.secrets.accessToken) && jwtOwnerId(live.secrets.accessToken) !== old.secrets.ownerId) return verify(site, clone(old), context.signal, old.secrets.userId)
      try { return await verify(site, live, context.signal, old.secrets.userId) }
      catch (error) { if (error.code !== 'MINIMAX_DESIGN_ACCOUNT_IDENTITY_MISMATCH') throw error; return verify(site, clone(old), context.signal, old.secrets.userId) }
    },
  }
  const load = async context => {
    scope(context.accountRef); check(context.signal)
    if (typeof authPorts.withCredential !== 'function') fail('MINIMAX_DESIGN_PRIVATE_CREDENTIAL_PORT_REQUIRED')
    const value = await authPorts.withCredential(context.accountRef, ({ credential }) => clone(credential), { signal: context.signal })
    if (value?.secrets?.site !== context.accountRef.providerId) fail('MINIMAX_DESIGN_AUTH_SITE_MISMATCH')
    return value
  }
  async function beforeRequest(_input, context) {
    const saved = await load(context), site = siteOf(context.accountRef.providerId)
    let changed = isExpiredJwt(saved.secrets.accessToken, clock())
    if (saved.secrets.importSelection) {
      try { const fresh = await selected(site, saved.secrets.importSelection, context.signal); if ((!fresh.secrets.userId || fresh.secrets.userId === saved.secrets.userId) && (!saved.secrets.ownerId || !jwtOwnerId(fresh.secrets.accessToken) || jwtOwnerId(fresh.secrets.accessToken) === saved.secrets.ownerId)) changed ||= fresh.secrets.accessToken !== saved.secrets.accessToken || (fresh.secrets.groupId ?? '') !== (saved.secrets.groupId ?? '') || (fresh.secrets.deviceId ?? '') !== (saved.secrets.deviceId ?? '') }
      catch { check(context.signal) }
    }
    const last = reconciled.get(keyOf(saved))
    changed ||= last !== undefined && clock() - last > 300000
    if (changed) { if (typeof authPorts.refreshAccount !== 'function') fail('MINIMAX_DESIGN_REFRESH_PORT_REQUIRED'); await authPorts.refreshAccount(context.accountRef, { signal: context.signal, expectedRevision: context.expectedRevision }) }
  }
  async function models(_input, context, force = false) {
    const credential = await load(context), site = siteOf(context.accountRef.providerId), key = hash([context.accountRef, keyOf(credential)]), cached = catalogs.get(key)
    if (!force && cached && clock() - cached.at < 300000) return clone(cached.rows)
    let chat, media, chatBasis = 'live', mediaBasis = 'live'
    try { chat = parseRemoteConfig(site, await bootstrap(site, 'config', credential, context.signal)); if (chat === null) fail('MINIMAX_DESIGN_CATALOG_INVALID') }
    catch (error) { check(context.signal); if ([401, 403].includes(error.status) || /REAUTH/.test(error.code ?? '')) throw error; chat = parseRemoteConfig(site, fallbacks.get(keyOf(credential))) ?? BOOTSTRAP; chatBasis = fallbacks.has(keyOf(credential)) ? 'selected-lkg' : 'frozen-source-fallback' }
    try { media = parseModelsConfig(await bootstrap(site, 'media', credential, context.signal)); if (media === null) fail('MINIMAX_DESIGN_MEDIA_CATALOG_INVALID') }
    catch (error) { check(context.signal); if (error.status === 401 || /REAUTH/.test(error.code ?? '')) throw error; media = bootstrapMediaSpecs(site); mediaBasis = 'frozen-source-fallback' }
    chat = scrub(chat); for (const spec of chat) registerChat(site, spec)
    const rows = [...chatModels(chat, context.accountRef, clock(), chatBasis), ...mediaModels(media, context.accountRef, clock(), mediaBasis)]
    catalogs.set(key, { at: clock(), rows }); while (catalogs.size > 128) catalogs.delete(catalogs.keys().next().value)
    return clone(rows)
  }
  async function usage(_input, context) {
    const credential = await load(context), site = siteOf(context.accountRef.providerId)
    let wallet, balance
    try { wallet = await bootstrap(site, 'wallet', credential, context.signal); const result = usageOf(site, wallet, null, context.accountRef, clock(), !!credential.secrets.groupId); if (result.state === 'known') return result }
    catch (error) { check(context.signal); if (/REAUTH|CLIENT_UPGRADE/.test(error.code ?? '')) throw error }
    balance = await bootstrap(site, 'balance', credential, context.signal)
    return usageOf(site, null, balance, context.accountRef, clock(), !!credential.secrets.groupId)
  }
  function signer(draft, { credential, accountRef, signal } = {}) {
    check(signal); const secrets = credential?.secrets, site = siteOf(secrets?.site), url = new URL(draft.url)
    if (accountRef && accountRef.providerId !== site.id) fail('MINIMAX_DESIGN_SIGNER_SCOPE_DENIED')
    const matches = Object.values(requestProfiles).some(row => {
      if (row.providerId !== site.id || row.origin !== url.origin || row.method !== draft.method || row.signerId !== 'minimax-design') return false
      const path = row.path.replace('{task}', '[A-Za-z0-9_-]{1,256}')
      return new RegExp('^' + path + '$').test(url.pathname) && [...url.searchParams.keys()].every(key => (row.queryKeys ?? []).includes(key))
    })
    if (!matches || url.username || url.password || url.hash) fail('MINIMAX_DESIGN_SIGNER_SCOPE_DENIED')
    return { ...draft, headers: { accept: draft.headers?.accept ?? 'application/json', ...(draft.body ? { 'content-type': 'application/json' } : {}), token: secret(secrets.accessToken), version_code: versionCode, ...(secrets.groupId ? { 'x-group-id': secret(secrets.groupId) } : {}), ...(secrets.deviceId ? { device_id: secret(secrets.deviceId) } : {}) } }
  }
  async function onRequestFailure({ request, status, diagnostic }, context) {
    if (scope(request?.accountRef) !== scope(context?.accountRef)) fail('MINIMAX_DESIGN_ACCOUNT_SCOPE_MISMATCH')
    if (!authFailure(status, JSON.stringify(diagnostic ?? ''))) return { retry: false }
    const previous = await load(context); if (!previous.secrets.importSelection) return { retry: false }
    if (typeof authPorts.refreshAccount !== 'function') fail('MINIMAX_DESIGN_REFRESH_PORT_REQUIRED')
    await authPorts.refreshAccount(context.accountRef, { signal: context.signal, expectedRevision: context.expectedRevision })
    const next = await load(context)
    return { retry: next.secrets.accessToken !== previous.secrets.accessToken }
  }
  async function* execute(request, context) {
    if (scope(request?.accountRef) !== scope(context?.accountRef)) fail('MINIMAX_DESIGN_ACCOUNT_SCOPE_MISMATCH')
    let source, sequence = 0
    try {
      const model = String(request.modelId ?? '').replace(new RegExp('^' + context.accountRef.providerId + '/'), ''), rows = await models({}, context), chosen = rows.find(row => row.id === request.modelId || row.upstreamId === model)
      if (!chosen?.extensions?.designSpec) fail('MINIMAX_DESIGN_MODEL_UNAVAILABLE', 400)
      if (typeof context.transport?.execute !== 'function') fail('MINIMAX_DESIGN_NATIVE_EXECUTE_PORT_REQUIRED')
      const prepared = prepareRequest({ ...request, extensions: { ...request.extensions, ofmCredentialRef: context.credentialRef, ofmModelMetadata: { designSpec: chosen.extensions.designSpec } } }, context)
      source = context.transport.execute(prepared, { signal: context.signal, timeoutMs: request.timeoutMs ?? 120000, retry: { maxAttempts: 1 }, trustedHttpFailure: { endpointId: context.accountRef.providerId + '.llm', allowText: true, classify: ({ status, diagnostic }) => onHttpFailure({ status, diagnostic }) } })
      for await (const event of source) { sequence = event.sequence + 1; yield event.type === 'error' && event.error.code === 'MINIMAX_DESIGN_QUOTA' ? { ...event, error: { ...event.error, details: { status: 402 } } } : event }
    } catch (error) {
      if (context.signal?.aborted || error.code === 'CANCELLED') { yield { requestId: request.requestId, sequence, type: 'cancelled', reason: 'cancelled' }; return }
      const code = /^MINIMAX_DESIGN_[A-Z_]+$/.test(error.code ?? '') ? error.code : 'MINIMAX_DESIGN_UPSTREAM_FAILED', status = Number.isInteger(error.status) && error.status >= 400 && error.status <= 599 ? error.status : 502
      yield { requestId: request.requestId, sequence, type: 'error', error: { code, message: code, stage: 'request', retryable: status === 429 || status >= 500, details: { status } } }
    } finally { await source?.return?.() }
  }
  function onHttpFailure({ status, diagnostic }) { const text = JSON.stringify(diagnostic ?? ''); return { code: quotaFailure(status, text) ? 'MINIMAX_DESIGN_QUOTA' : authFailure(status, text) ? 'MINIMAX_DESIGN_REAUTH_REQUIRED' : /client_upgrade_required/.test(text) ? 'MINIMAX_DESIGN_CLIENT_UPGRADE_REQUIRED' : 'MINIMAX_DESIGN_UPSTREAM', message: 'MiniMax Design rejected the request.', stage: 'request', retryable: status === 429 || status >= 500, details: { status: quotaFailure(status, text) ? 402 : status } } }
  // Native media operations are attached below; their state is account-bound.
  const operations = createMediaOperations({ models, load, requestProfiles, origins, check, clock })
  return { adapter, operations, requestProfiles, recoveryStatuses: [401, 403], credentialBindings: [], signers: { 'minimax-design': signer }, beforeRequest, onRequestFailure, onHttpFailure, services: { execute, read: { methods: { 'models.list': models, 'models.refresh': (input, context) => models(input, context, true), 'usage.read': usage } } }, async close() { closed = true; catalogs.clear(); fallbacks.clear(); reconciled.clear(); for (const id of assetProfiles) delete requestProfiles[id]; assetProfiles.clear() } }
}

function createMediaOperations({ models, load, requestProfiles, origins, check, clock }) {
  const validTask = value => typeof value === 'string' && /^[A-Za-z0-9_-]{1,256}$/.test(value)
  const statePort = context => { if (!context.state?.read || !context.state?.compareAndSwap || !context.state?.withActionLease) fail('MINIMAX_DESIGN_OPERATION_STATE_REQUIRED'); return context.state }
  async function jobOf(handle, context) {
    if (scope(handle.accountRef) !== scope(context.accountRef)) fail('MINIMAX_DESIGN_ACCOUNT_SCOPE_MISMATCH')
    const key = context.upstreamJobId ?? handle.upstreamJobId
    if (typeof key !== 'string' || !/^media-[a-f0-9]{64}$/.test(key)) fail('MINIMAX_DESIGN_OPERATION_ID_INVALID')
    const saved = await statePort(context).read(key), value = saved.value, credential = await load(context)
    if (!record(value) || value.state !== 'submitted' || value.site !== context.accountRef.providerId || value.uid !== credential.secrets.userId || value.kind !== handle.kind) fail('MINIMAX_DESIGN_OPERATION_STATE_INVALID')
    if ((value.groupId ?? '') !== (credential.secrets.groupId ?? '')) fail('MINIMAX_DESIGN_OPERATION_WORKSPACE_CHANGED', 409)
    return value
  }
  const cloud = context => async (method, path, body, options = {}) => {
    check(context.signal)
    const site = siteOf(context.accountRef.providerId), target = new URL(path, site.cloud)
    if (target.origin !== site.cloud || target.username || target.password || target.hash || typeof context.transport?.requestJson !== 'function') fail('MINIMAX_DESIGN_CLOUD_SCOPE_DENIED')
    try { return await context.transport.requestJson({ requestId: 'design-cloud-' + randomUUID(), transport: 'http', url: target.href, method, ...(body === undefined ? {} : { body }), credentialRef: clone(context.credentialRef), responseProtocol: 'json' }, { signal: options.signal ?? context.signal, timeoutMs: Math.min(options.timeoutMs ?? 30000, 120000), maxRequestBytes: 64 * 1024 * 1024, maxResponseBytes: 4 * 1024 * 1024, retry: { maxAttempts: 1 }, maxRedirects: 0, trustedHttpFailure: { endpointId: site.id + '.cloud', allowText: true, classify: ({ status, diagnostic }) => ({ code: quotaFailure(status, JSON.stringify(diagnostic ?? '')) ? 'MINIMAX_DESIGN_QUOTA' : authFailure(status, JSON.stringify(diagnostic ?? '')) ? 'MINIMAX_DESIGN_REAUTH_REQUIRED' : 'MINIMAX_DESIGN_MEDIA_REJECTED', details: { status } }) } }) }
    catch (error) { if (error.code === 'MINIMAX_DESIGN_QUOTA') fail('QUOTA_EXCEEDED', 402); throw error }
  }
  async function assetPlan(raw, context, operation) {
    let target; try { target = new URL(raw) } catch { fail('MINIMAX_DESIGN_ASSET_INVALID') }
    if (target.protocol !== 'https:' || target.username || target.password || target.hash) fail('MINIMAX_DESIGN_ASSET_INVALID')
    if (!origins.has(target.origin)) throw Object.assign(new Error('MINIMAX_DESIGN_NETWORK_GRANT_REQUIRED'), { code: 'MINIMAX_DESIGN_NETWORK_GRANT_REQUIRED', requiredNetworkOrigins: [target.origin] })
    const values = {}, seen = new Set()
    for (const [key, value] of target.searchParams) { if (!key || key.length > 128 || !value || value.length > 4096 || seen.has(key) || /[\u0000-\u001f\u007f]/.test(value)) fail('MINIMAX_DESIGN_ASSET_QUERY_INVALID'); values[key] = value; seen.add(key) }
    const id = context.accountRef.providerId + '.asset-' + randomUUID()
    requestProfiles[id] = { providerId: context.accountRef.providerId, origin: target.origin, path: target.pathname, method: 'GET', queryValues: values, privateQuery: true, credentialBindings: [] }
    try { return await operation({ requestId: 'design-asset-' + randomUUID(), transport: 'binary', url: target.href, method: 'GET' }) }
    finally { delete requestProfiles[id] }
  }
  const external = context => async (url, init = {}) => assetPlan(url, context, async plan => {
    if (typeof context.request !== 'function') fail('MINIMAX_DESIGN_ASSET_PORT_REQUIRED')
    const response = await context.request(plan), headers = new Headers(response.headers)
    return { status: response.status, ok: response.status >= 200 && response.status < 300, headers, body: { cancel: () => response.cancel() }, async arrayBuffer() {
      const chunks = []; let size = 0
      try { for await (const chunk of response.body) { check(init.signal ?? context.signal); size += chunk.byteLength; if (size > 64 * 1024 * 1024) fail('MINIMAX_DESIGN_ASSET_TOO_LARGE'); chunks.push(Buffer.from(chunk)) }; return Buffer.concat(chunks, size) }
      finally { await response.cancel() }
    } }
  })
  async function download(raw, kind, context) {
    return assetPlan(raw, context, async plan => {
      if (typeof context.download !== 'function' || typeof context.request !== 'function') fail('MINIMAX_DESIGN_ASSET_PORT_REQUIRED')
      let mimeType = kind === 'video' ? 'video/mp4' : ''
      if (!mimeType) {
        const probe = await context.request(plan)
        try { mimeType = String(probe.headers?.['content-type'] ?? '').split(';')[0].trim().toLowerCase() }
        finally { await probe.cancel() }
        if (!['image/png', 'image/jpeg', 'image/webp', 'image/gif', 'image/heic', 'image/heif'].includes(mimeType)) fail('MINIMAX_DESIGN_ASSET_MIME_INVALID')
      }
      return context.download({ plan, mimeType, options: { timeoutMs: 120000, maxRedirects: 0, retry: { maxAttempts: 1 } } })
    })
  }
  return { kinds: ['image', 'video'], async: true, adapter: {
    async create(request, context) {
      if (scope(request?.accountRef) !== scope(context?.accountRef)) fail('MINIMAX_DESIGN_ACCOUNT_SCOPE_MISMATCH')
      check(context.signal)
      if (!['image', 'video'].includes(request.kind) || !record(request.input)) fail('MINIMAX_DESIGN_MEDIA_INPUT_INVALID', 400)
      if (request.input.mask !== undefined || request.input.extra?.mask !== undefined) fail('MINIMAX_DESIGN_MASK_NOT_SUPPORTED', 400)
      const rows = await models({}, context), model = String(request.modelId ?? '').replace(new RegExp('^' + context.accountRef.providerId + '/'), ''), selected = rows.find(row => row.id === request.modelId || row.upstreamId === model), spec = selected?.extensions?.designMediaSpec
      if (!spec || spec.kind !== request.kind) fail('MINIMAX_DESIGN_MEDIA_MODEL_UNAVAILABLE', 400)
      const credential = await load(context), fields = clone(request.input)
      fields.model = spec.id; fields.response_format = 'url'
      const key = 'media-' + hash(request.requestId), signature = hash([request.kind, request.modelId, request.input, credential.secrets.userId, credential.secrets.groupId ?? '']), state = statePort(context)
      return state.withActionLease(key, async () => {
        const old = await state.read(key)
        if (old.value) {
          if (old.value.signature !== signature) fail('MINIMAX_DESIGN_IDEMPOTENCY_KEY_REUSED')
          if (old.value.state !== 'submitted') fail('MINIMAX_DESIGN_SUBMISSION_OUTCOME_UNKNOWN')
          return { state: 'queued', upstreamJobId: key, progress: 0, extensions: { model: spec.id, upstreamCancellation: 'not-supported' } }
        }
        await state.compareAndSwap(key, old.revision, { signature, state: 'submitting', site: context.accountRef.providerId, uid: credential.secrets.userId, groupId: credential.secrets.groupId ?? '', kind: request.kind, createdAt: clock() })
        const call = cloud(context), options = { cloudPost: (path, body, opts) => call('POST', path, body, opts), cloudGet: (path, opts) => call('GET', path, undefined, opts), externalFetch: external(context), signal: context.signal, nowMs: clock }
        let submission
        if (request.kind === 'image') submission = await submitImages(spec, fields, [], fields.edits === true || fields.operation === 'edit', options)
        else { const created = await submitVideo(spec, fields, options), decoded = decodeVideoId(created.id); submission = { tasks: [{ taskId: decoded.taskId }] } }
        if (!Array.isArray(submission.tasks) || !submission.tasks.length || submission.tasks.length > 4 || submission.tasks.some(row => !validTask(row.taskId))) fail('MINIMAX_DESIGN_MEDIA_SUBMISSION_INVALID')
        const pending = await state.read(key)
        await state.compareAndSwap(key, pending.revision, { ...pending.value, state: 'submitted', spec: clone(spec), tasks: clone(submission.tasks) })
        return { state: 'queued', upstreamJobId: key, progress: 0, extensions: { model: spec.id, upstreamCancellation: 'not-supported' } }
      })
    },
    async get(handle, context) {
      check(context.signal)
      const job = await jobOf(handle, context), call = cloud(context), options = { cloudGet: (path, opts) => call('GET', path, undefined, opts), signal: context.signal }
      if (job.kind === 'video') {
        const value = await queryVideoStatus(job.spec, job.tasks[0].taskId, options)
        if (value.status === 'failed') return { state: 'failed', error: { code: 'UPSTREAM_FAILED' } }
        if (value.status !== 'completed') return { state: value.status === 'queued' && handle.state !== 'running' ? 'queued' : 'running', progress: Number.isFinite(value.progress) ? Math.min(0.99, value.progress / 100) : null }
        const url = await resolveVideoDownloadUrl(job.spec, value, options), resource = await download(url, 'video', context)
        return { state: 'succeeded', progress: 1, output: { model: job.spec.id, resourceId: resource.id } }
      }
      const urls = []; let completed = 0
      for (const task of job.tasks) {
        const value = await call('GET', task.queryPath + '/' + task.taskId), status = String(value?.status ?? '').toLowerCase()
        if (['failed', 'cancelled', 'canceled'].includes(status)) return { state: 'failed', error: { code: 'UPSTREAM_FAILED' } }
        if (['success', 'completed'].includes(status)) { const found = extractImageUrls(value); if (!found.length) fail('MINIMAX_DESIGN_IMAGE_RESULT_INVALID'); urls.push(...(task.take == null ? found : found.slice(0, task.take))); completed++ }
      }
      if (completed !== job.tasks.length) return { state: 'running', progress: Math.min(0.99, completed / job.tasks.length) }
      const images = []
      for (const url of urls) { const resource = await download(url, 'image', context); images.push({ resourceId: resource.id }) }
      return { state: 'succeeded', progress: 1, output: { model: job.spec.id, images } }
    },
    async cancel(handle, context) { if (scope(handle.accountRef) !== scope(context.accountRef)) fail('MINIMAX_DESIGN_ACCOUNT_SCOPE_MISMATCH'); check(context.signal); return { state: 'cancelled', extensions: { upstreamCancellation: 'not-supported', upstreamMayContinue: true } } },
  } }
}
