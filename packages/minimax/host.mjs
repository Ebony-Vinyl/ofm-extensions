import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { ID, SITES, descriptors, actions, evidence, record, clone, fail, siteOf, scope, modelsOf, membershipOf, usageOf, number, prepareRequest, searchPages } from './protocol.mjs'
import { validateArguments } from './schema.mjs'
import { anthropicEvents } from './stream.mjs'
const md5 = text => createHash('md5').update(text).digest('hex'), digest = value => createHash('sha256').update(JSON.stringify(value)).digest('hex'), SIGN_SECRET = 'I*7Cf%WZ#S&%1RlZJ&C2', DEVICE_GRANT = 'urn:ietf:params:oauth:grant-type:device_code'
const secret = value => { if (typeof value !== 'string' || !value || value.length > 65536 || /[\r\n\u0000]/.test(value)) fail('MINIMAX_AUTH_DATA_INVALID'); return value }
const parse = value => { try { return typeof value === 'string' ? JSON.parse(value) : value } catch { fail('MINIMAX_JSON_INVALID') } }
const safeOutput = (value, credential) => { let text = JSON.stringify(value); for (const key of ['accessToken', 'refreshToken']) if (credential?.secrets?.[key]) text = text.replaceAll(credential.secrets[key], '<redacted>'); return JSON.parse(text) }
export function checked(answer, what = 'MiniMax') {
  if (!record(answer)) fail('MINIMAX_RESPONSE_INVALID')
  const payload = record(answer.body) && typeof answer.status === 'number' ? answer.body : answer
  const raw = payload.statusInfo?.code ?? payload.base_resp?.status_code ?? payload.code ?? 0, code = Number(raw)
  if (!Number.isFinite(code)) fail('MINIMAX_RESPONSE_CODE_INVALID')
  if (code) {
    const quota = [1008, 2053].includes(code), rate = [1002, 1039, 1041, 1045, 2045, 2056, 2062].includes(code)
    const errorCode = code === 1000048 ? 'MINIMAX_AUTH_REJECTED' : quota ? 'MINIMAX_QUOTA' : rate ? 'MINIMAX_RATE_LIMIT' : 'MINIMAX_UPSTREAM_REJECTED'
    const mappedStatus = code === 1000048 ? 401 : quota ? 402 : rate ? 429 : (typeof answer.status === 'number' && answer.status >= 400 ? answer.status : undefined)
    throw Object.assign(new Error(`${what}: upstream code ${code}`), { code: errorCode, upstreamCode: String(code), ...(mappedStatus ? { status: mappedStatus } : {}) })
  }
  return payload
}
export function createMiniMaxHostServices({ authPorts = {}, configuration = {}, approvedOrigins = [], clock = () => Date.now(), sleep = (ms, signal) => new Promise((resolve, reject) => { const abort = () => { clearTimeout(timer); reject(Object.assign(new Error('CANCELLED'), { code: 'CANCELLED' })) }, timer = setTimeout(() => { signal?.removeEventListener('abort', abort); resolve() }, ms); signal?.addEventListener('abort', abort, { once: true }); if (signal?.aborted) abort() }) } = {}) {
  let closed = false; const sessions = new Map(), renewing = new Map(), renewed = new Map(), uncertain = new Map(), catalogs = new Map(), controllers = new Set(), assetProfiles = new Map(), stableSession = randomUUID(), requestProfiles = {}, assetOrigins = new Set(approvedOrigins)
  for (const site of Object.values(SITES)) for (const origin of [site.account, site.llm, site.agent, site.platform, site.fallback].filter(Boolean)) assetOrigins.add(origin)
  const open = signal => { if (closed) fail('MINIMAX_CLOSED'); if (signal?.aborted) fail('CANCELLED') }
  const accountPaths = [['identity', '/v1/api/user/info', 'GET'], ['workspace', '/matrix/api/v1/user/get_user_extra_info', 'POST'], ['membership', '/matrix/api/v1/commerce/get_membership_info', 'POST'], ['ledger', '/minimax-cloud/api/v1/credit/details', 'GET'], ['checkin', '/minimax-cloud/api/v1/signin/status', 'GET'], ['claim', '/minimax-cloud/api/v1/signin/claim', 'POST']]
  for (const site of Object.values(SITES)) {
    const add = (name, origin, path, method, options = {}) => { requestProfiles[`${site.id}.${name}`] = { providerId: site.id, origin, path, method, credentialBindings: [], signerId: 'minimax-host', ...options } }
    add('device', site.account, '/oauth2/device/code', 'POST', { acceptedStatuses: [200, 400, 401, 403, 429, 500, 502, 503, 504], responseEnvelope: true }); add('token', site.account, '/oauth2/token', 'POST', { acceptedStatuses: [200, 400, 401, 403, 429, 500, 502, 503, 504], responseEnvelope: true })
    add('models', site.llm, '/mavis/api/v1/models', 'GET', { queryValues: { region: site.region, buildEnv: 'prod' } }); add('chat', site.llm, '/mavis/api/v1/llm/v1/messages', 'POST')
    for (const [name, path, method] of accountPaths) { const extra = name === 'ledger' ? { queryKeys: ['page_number', 'page_size', 'include_expired'] } : {}; add(name, site.agent, path, method, extra); if (site.fallback && site.fallback !== site.agent) add(name + '-fallback', site.fallback, path, method, extra) }
    add('plan', site.platform, '/backend/account/token_plan/remains_percent', 'GET'); add('plan-fallback', site.platform, '/v1/api/openplatform/coding_plan/remains', 'GET'); add('title', site.platform, '/v1/api/openplatform/charge/combo/cycle_audio_resource_package', 'GET', { queryValues: { biz_line: '2', cycle_type: '1', resource_package_type: '7' } }); add('reset-list', site.platform, '/backend/account/reset_card/list', 'GET')
    add('catalog', site.llm, '/minimax-cloud/api/v1/connectors/connected-tools/list', 'POST'); add('call', site.llm, '/minimax-cloud/api/v1/connectors/tools/call', 'POST'); add('search', site.llm, '/mavis/api/v1/mcp/web_search', 'POST')
  }
  const siteForMethod = method => method?.endsWith('-cn') ? SITES['minimax-code'] : method?.endsWith('-global') ? SITES['minimax-code-global'] : fail('MINIMAX_AUTH_METHOD')
  const binding = credential => { const site = siteOf(credential?.secrets?.site); secret(credential.secrets.accessToken); return site }
  const refreshKey = credential => digest([binding(credential).id, credential.secrets.refreshToken])
  function latest(credential) { let current = credential; for (let i = 0; i < 16 && current?.secrets?.refreshToken; i++) { const value = renewed.get(refreshKey(current)); if (!value || clock() - value.at >= 30 * 86400000) break; current = value.credential }; return clone(current) }
  function signer(draft, { credential, accountRef, signal }) {
    open(signal); scope(accountRef); const site = siteOf(accountRef.providerId), url = new URL(draft.url), profile = Object.values(requestProfiles).find(row => row.providerId === site.id && row.origin === url.origin && row.path === url.pathname && row.method === draft.method)
    if (!profile || url.hash || url.username || url.password) fail('MINIMAX_ENDPOINT_DENIED')
    const headers = { accept: 'application/json' }, path = url.pathname; let body = draft.body, value
    if (body !== undefined) { try { value = JSON.parse(Buffer.from(body).toString('utf8')) } catch { fail('MINIMAX_REQUEST_BODY_INVALID') } }
    if (url.origin === site.account) {
      if (!record(value)) fail('MINIMAX_OAUTH_BODY_INVALID')
      const fields = { ...value }; if (fields.grant_type === 'refresh_token') { if (!credential || binding(credential).id !== site.id) fail('MINIMAX_AUTH_SITE_MISMATCH'); fields.refresh_token = secret(credential.secrets.refreshToken) }
      if (Object.keys(fields).some(key => !['client_id', 'scope', 'audience', 'code_challenge', 'code_challenge_method', 'grant_type', 'device_code', 'user_code', 'code_verifier', 'refresh_token'].includes(key))) fail('MINIMAX_OAUTH_PARAMETER_DENIED')
      return { ...draft, headers: { ...headers, 'content-type': 'application/x-www-form-urlencoded' }, body: Buffer.from(new URLSearchParams(fields).toString()) }
    }
    const active = credential ? latest(credential) : null
    if (active && binding(active).id !== site.id) fail('MINIMAX_AUTH_SITE_MISMATCH')
    if (active) headers.authorization = 'Bearer ' + secret(active.secrets.accessToken); else if (path !== '/mavis/api/v1/models') fail('MINIMAX_ACCESS_TOKEN_REQUIRED')
    if (accountPaths.some(([, value]) => path === value)) {
      const now = clock(), query = Object.fromEntries(url.searchParams), checkin = path.startsWith('/minimax-cloud/'), params = { device_platform: 'mcode', biz_id: '3', app_id: '3001', version_code: '22201', ...query, ...(checkin ? { device_platform: 'web', is_desktop: '1', desktop_version: '0.6.12' } : {}), unix: String(now), timezone_offset: String(-new Date(now).getTimezoneOffset() * 60), sys_language: site.lang, lang: site.lang, device_id: '0', os_name: process.platform, browser_name: 'mcode', user_id: active.secrets.userId || '0', client: 'mcode' }
      url.search = new URLSearchParams(params).toString(); const json = body === undefined ? undefined : JSON.stringify(value), at = url.pathname + url.search, ts = Math.floor(now / 1000)
      Object.assign(headers, { 'content-type': 'application/json', 'user-agent': 'MiniMaxCode', yy: md5(`${encodeURIComponent(at)}_${json ?? '{}'}${md5(String(now))}ooui`), 'x-timestamp': String(ts), 'x-signature': md5(`${ts}${SIGN_SECRET}${json ?? ''}`) }); return { ...draft, url: url.href, headers, ...(json === undefined ? {} : { body: Buffer.from(json) }) }
    }
    if (url.origin === site.platform) { if (active.secrets.groupId) headers['x-group-id'] = active.secrets.groupId; return { ...draft, headers } }
    headers['user-agent'] = 'MiniMaxAgent'; if (body !== undefined) headers['content-type'] = 'application/json'
    if (path.endsWith('/messages')) { if (!record(value)) fail('MINIMAX_CHAT_BODY_INVALID'); const metadata = value._ofm ?? {}; delete value._ofm; headers['x-api-key'] = 'sk-xxx'; headers['anthropic-version'] = '2023-06-01'; headers['x-mavis-agent-id'] = 'main'; headers['x-mavis-timezone-offset'] = String(-new Date(clock()).getTimezoneOffset() * 60); headers['x-mavis-session-id'] = typeof metadata.sessionId === 'string' && /^[A-Za-z0-9._:-]{1,128}$/.test(metadata.sessionId) ? metadata.sessionId : stableSession; headers['accept-encoding'] = 'identity'; body = Buffer.from(JSON.stringify(value)) }
    return { ...draft, headers, body }
  }
  const bootstrap = (site, name, credential, options = {}) => { open(options.signal); if (typeof authPorts.bootstrapJson !== 'function') fail('MINIMAX_BOOTSTRAP_PORT_REQUIRED'); return authPorts.bootstrapJson({ endpointId: `${site.id}.${name}`, ...(options.body === undefined ? {} : { body: options.body }), ...(options.query ? { query: options.query } : {}) }, { credential, signal: options.signal, timeoutMs: options.timeoutMs ?? 30000 }) }
  async function call(site, name, credential, options = {}) {
    try { return checked(await bootstrap(site, name, credential, options), name) }
    catch (error) { open(options.signal); if (!site.fallback || !accountPaths.some(([key]) => key === name) || !['TLS_FAILED', 'NETWORK_FAILED', 'ECONNREFUSED', 'ECONNRESET', 'EAI_AGAIN'].includes(error.code)) throw error; return checked(await bootstrap(site, name + '-fallback', credential, options), name) }
  }
  function tokenCredential(site, body, previous) {
    const accessToken = secret(body?.access_token), expires = Number(body.expires_in); if (!Number.isFinite(expires) || expires <= 0 || expires > 365 * 86400) fail('MINIMAX_TOKEN_RESPONSE_INVALID')
    return { secrets: { ...(previous?.secrets ?? {}), site: site.id, accessToken, refreshToken: secret(body.refresh_token ?? previous?.secrets?.refreshToken), userId: previous?.secrets?.userId ?? '', email: previous?.secrets?.email ?? '', label: previous?.secrets?.label ?? site.name }, expiresAt: clock() + Math.trunc(expires * 1000) }
  }
  async function finish(site, credential, signal) {
    const answer = await call(site, 'identity', credential, { signal }), data = answer.data ?? answer, user = data.userInfo ?? data.user_info ?? answer.userInfo ?? answer.user_info, userId = user?.realUserID ?? user?.real_user_id
    if (typeof userId !== 'string' || !userId.trim()) fail('MINIMAX_IDENTITY_INVALID')
    credential.secrets.userId = userId; credential.secrets.email = String(user.userEmail || user.email || user.userMail || user.user_email || ''); credential.secrets.label = String(user.name || user.userName || user.user_name || credential.secrets.email || userId).slice(0, 128)
    return { state: 'completed', credential, label: credential.secrets.label, region: site.region === 'cn' ? 'cn' : 'global', plan: null }
  }
  const presentation = record => ({ state: 'waiting', privateState: { loginId: record.transactionId, site: record.site.id }, presentation: { url: record.url, userCode: record.userCode, instructions: `Confirm code ${record.userCode} on MiniMax Code, then check completion.` } })
  const adapter = {
    async begin(context) {
      open(context.signal); const site = siteForMethod(context.method?.id)
      if (context.accountRef && context.accountRef.providerId !== site.id) fail('MINIMAX_AUTH_SITE_MISMATCH')
      if (context.method.id.startsWith('session-')) { const input = parse(context.input?.session), access = input?.access_token ?? input?.access, refresh = input?.refresh_token ?? input?.refresh, expiresAt = Number(input?.expiresAt ?? input?.expires); if (input.site && input.site !== site.id || !Number.isSafeInteger(expiresAt) || expiresAt <= clock()) fail('MINIMAX_IMPORTED_SESSION_INVALID'); return finish(site, { secrets: { site: site.id, accessToken: secret(access), refreshToken: secret(refresh), userId: '', email: '', label: site.name }, expiresAt }, context.signal) }
      if (!context.method.id.startsWith('device-') || sessions.has(context.transactionId)) fail('MINIMAX_AUTH_METHOD')
      const verifier = randomBytes(32).toString('base64url'), response = await bootstrap(site, 'device', undefined, { body: { client_id: 'mcode-public', scope: 'agent.default', audience: 'agent-backend', code_challenge: createHash('sha256').update(verifier).digest('base64url'), code_challenge_method: 'S256' }, signal: context.signal }), body = response.body
      if (response.status !== 200 || body?.error) fail('MINIMAX_DEVICE_REQUEST_REJECTED', response.status)
      const userCode = secret(body?.user_code), byUser = !body.device_code && number(body.expired_in) > 0, code = body.device_code || (byUser ? userCode : null), url = new URL(body.verification_uri_complete || body.verification_uri || body.verification_url)
      if (!code || url.protocol !== 'https:' || url.username || url.password || ![site.account, site.llm, site.agent, site.platform].includes(url.origin)) fail('MINIMAX_DEVICE_RESPONSE_INVALID')
      const remaining = number(body.expired_in) > 1e12 ? Math.ceil((number(body.expired_in) - clock()) / 1000) : number(body.expired_in), expiresIn = number(body.expires_in) ?? remaining ?? 600, interval = number(body.interval) > 0 ? number(body.interval) * (byUser ? 1 : 1000) : 5000
      const record = { transactionId: context.transactionId, nonce: context.nonce, site, verifier, poll: byUser ? { user_code: userCode } : { device_code: code }, userCode, url: url.href, deadline: clock() + Math.min(600000, expiresIn * 1000), interval: Math.max(100, interval), nextPollAt: clock() + Math.max(100, interval), failures: 0 }
      record.timer = setTimeout(() => sessions.delete(record.transactionId), Math.max(1, record.deadline - clock())); record.timer.unref?.(); sessions.set(record.transactionId, record); return presentation(record)
    },
    async step(context) {
      open(context.signal); const record = sessions.get(context.transactionId)
      if (!record || record.nonce !== context.nonce || context.privateState?.loginId !== context.transactionId || context.privateState?.site !== record.site.id) fail('MINIMAX_AUTH_RESTART_REQUIRED')
      if (clock() >= record.deadline) { clearTimeout(record.timer); sessions.delete(context.transactionId); fail('MINIMAX_DEVICE_EXPIRED') }; if (clock() < record.nextPollAt) return presentation(record)
      let response
      try { response = await bootstrap(record.site, 'token', undefined, { body: { grant_type: DEVICE_GRANT, ...record.poll, client_id: 'mcode-public', code_verifier: record.verifier }, signal: context.signal, timeoutMs: Math.max(1, Math.min(30000, record.deadline - clock())) }) }
      catch (error) { open(context.signal); if (++record.failures <= 3 && (['TLS_FAILED', 'NETWORK_FAILED', 'TIMEOUT'].includes(error.code) || error.status === 408 || error.status === 429 || error.status >= 500)) { record.nextPollAt = clock() + Math.min(30000, record.interval * 2 ** record.failures); return presentation(record) }; throw error }
      const body = response.body, status = body?.error || body?.status
      if ([429, 500, 502, 503, 504].includes(response.status) && ++record.failures <= 3) { record.nextPollAt = clock() + Math.min(30000, record.interval * 2 ** record.failures); return presentation(record) }
      if (['pending', 'authorization_pending', 'slow_down'].includes(status)) { if (status === 'slow_down') record.interval += 5000; record.nextPollAt = clock() + record.interval; record.failures = 0; return presentation(record) }
      clearTimeout(record.timer); sessions.delete(context.transactionId); if (response.status !== 200 || ['denied', 'access_denied', 'expired', 'expired_token'].includes(status) || body?.error) fail('MINIMAX_DEVICE_REJECTED', response.status)
      return finish(record.site, tokenCredential(record.site, body), context.signal)
    },
    async cancel({ transactionId }) { const record = sessions.get(transactionId); if (record) clearTimeout(record.timer); sessions.delete(transactionId) },
    async refresh(context) {
      open(context.signal); const site = siteOf(context.accountRef?.providerId ?? context.credential?.secrets?.site), original = context.credential; if (binding(original).id !== site.id) fail('MINIMAX_AUTH_SITE_MISMATCH'); const current = latest(original)
      if (current.secrets.accessToken !== original.secrets.accessToken && current.expiresAt - clock() > 600000) return current
      secret(current.secrets.refreshToken); const key = refreshKey(current); if (uncertain.has(key)) fail('MINIMAX_REFRESH_OUTCOME_UNKNOWN'); if (renewing.has(key)) return clone(await renewing.get(key))
      const task = (async () => { let response; try { response = await bootstrap(site, 'token', current, { body: { grant_type: 'refresh_token', client_id: 'mcode-public', scope: 'agent.default', audience: 'agent-backend' }, signal: context.signal }) } catch (error) { uncertain.set(key, clock()); throw error }; if (response.status !== 200 || response.body?.error) { if (response.status === 400 && response.body?.error === 'invalid_grant') fail('MINIMAX_SIGN_IN_EXPIRED', 400); fail('MINIMAX_REFRESH_TRANSIENT', response.status) }; let credential; try { credential = tokenCredential(site, response.body, current) } catch (error) { uncertain.set(key, clock()); throw error }; renewed.set(key, { at: clock(), credential: clone(credential) }); return credential })()
      renewing.set(key, task); try { return clone(await task) } finally { renewing.delete(key) }
    },
  }
  async function load(context) { open(context.signal); scope(context.accountRef); if (typeof authPorts.withCredential !== 'function') fail('MINIMAX_PRIVATE_CREDENTIAL_PORT_REQUIRED'); const value = await authPorts.withCredential(context.accountRef, ({ credential }) => latest(credential), { signal: context.signal }); if (binding(value).id !== context.accountRef.providerId) fail('MINIMAX_AUTH_SITE_MISMATCH'); return value }
  async function ensure(context, force = false) {
    let current
    try { current = await load(context) }
    catch (error) { if (error.code !== 'AUTH_ACCOUNT_UNAVAILABLE') throw error; if (typeof authPorts.refreshAccount !== 'function') fail('MINIMAX_REFRESH_PORT_REQUIRED'); await authPorts.refreshAccount(context.accountRef, { signal: context.signal, expectedRevision: context.expectedRevision }); return load(context) }
    if (!force && current.expiresAt - clock() >= 600000) return current
    if (typeof authPorts.refreshAccount !== 'function') fail('MINIMAX_REFRESH_PORT_REQUIRED')
    try { await authPorts.refreshAccount(context.accountRef, { signal: context.signal, expectedRevision: context.expectedRevision }); return await load(context) }
    catch (error) { open(context.signal); const kept = latest(current); if (kept.secrets.accessToken !== current.secrets.accessToken || !force && kept.expiresAt > clock()) return kept; throw error }
  }
  async function beforeRequest(_input, context) { await ensure(context) }
  async function accountCall(name, context, options = {}, retry = true) {
    const credential = options.credential ?? await ensure(context), site = siteOf(context.accountRef.providerId), ready = clone(credential); if (options.groupId) ready.secrets.groupId = options.groupId
    try { return await call(site, name, ready, { ...options, signal: context.signal }) }
    catch (error) { if (retry && error.status === 401) { const next = await ensure(context, true); return accountCall(name, context, { ...options, credential: next }, false) }; throw error }
  }
  async function models(input, context, fresh = false) {
    if (scope(input.accountRef) !== scope(context.accountRef)) fail('MINIMAX_ACCOUNT_SCOPE_MISMATCH'); const credential = await ensure(context), key = digest([scope(context.accountRef), context.artifactDigest, credential.secrets.accessToken]), cached = catalogs.get(key)
    if (!fresh && cached && clock() - cached.at < 600000) return clone(cached.models)
    let answer, fallback = false
    try { answer = await accountCall('models', context, { credential }); if (!answer?.providers?.some(row => row.providerId === 'minimax' && record(row.config?.models) && Object.keys(row.config.models).length)) fail('MINIMAX_MODEL_CATALOG_INVALID') }
    catch (error) { open(context.signal); if (cached) return clone(cached.models); if ([401, 403].includes(error.status)) { try { answer = checked(await bootstrap(siteOf(context.accountRef.providerId), 'models', undefined, { signal: context.signal }), 'models') } catch { fallback = true } } else fallback = true }
    let value; try { value = modelsOf(answer, context.accountRef, clock(), fallback) } catch { value = modelsOf(null, context.accountRef, clock(), true) }; catalogs.set(key, { at: clock(), models: clone(value) }); while (catalogs.size > 128) catalogs.delete(catalogs.keys().next().value); return value
  }
  async function membership(context) {
    let workspace
    try { const answer = await accountCall('workspace', context, { body: {} }); workspace = (answer.workspaces ?? answer.data?.workspaces ?? []).find(row => Number(row.workspace_type) === 0 && row.workspace_id !== undefined) }
    catch (error) { if (error.status === 401 || error.status === 403) throw error; try { return membershipOf(await accountCall('membership', context, { body: {} })) } catch (next) { if (error.status === 404 && next.status === 404) return { unknown: true, balance: null }; throw next } }
    if (!workspace) return { hasTokenPlan: false, balance: null }
    const first = membershipOf(workspace); try { const second = membershipOf(await accountCall('membership', context, { body: { workspace_id: workspace.workspace_id } })); return { hasTokenPlan: first.hasTokenPlan === true || second.hasTokenPlan === true ? true : first.hasTokenPlan === false || second.hasTokenPlan === false ? false : null, groupId: first.groupId || second.groupId, tier: second.tier || first.tier, expiresAt: second.expiresAt ?? first.expiresAt, balance: second.balance ?? first.balance } } catch (error) { if (error.status === 401) throw error; return first }
  }
  async function resetCards(context, groupId) {
    const out = []
    for (let page = 1; page <= 5; page++) {
      const answer = await accountCall('reset-list', context, { groupId, query: { page: String(page), size: '20' }, timeoutMs: 5000 })
      const cards = Array.isArray(answer?.cards) ? answer.cards : []
      out.push(...cards)
      if (!cards.length || out.length >= (number(answer?.total) ?? 0)) break
    }
    return out.filter(c => record(c) && c.source_type != null && c.out_biz_no != null && number(c.expire_time) > clock()).sort((a, b) => number(a.expire_time) - number(b.expire_time))
  }
  function resetsOf(cards) {
    if (!cards.length) return null
    const at = c => new Date(number(c.expire_time)).toISOString()
    return { count: cards.length, until: at(cards[0]), each: cards.map(c => ({ until: at(c) })) }
  }
  async function hasPaidPlan(context) {
    try {
      const answer = await accountCall('plan-fallback', context, { timeoutMs: 5000 }), code = number(answer?.base_resp?.status_code)
      if (code === 2062) return false
      if ((!code || code === 0) && Array.isArray(answer?.model_remains) && answer.model_remains.length) return true
      return undefined
    } catch (error) { if (String(error?.upstreamCode) === '2062' || error?.status === 404) return false; return undefined }
  }
  async function usage(input, context) {
    if (scope(input.accountRef) !== scope(context.accountRef)) fail('MINIMAX_ACCOUNT_SCOPE_MISMATCH')
    const member = await membership(context); let quota, batches = [], complete = false, planError = false, cards = []
    const tasks = [
      (async () => { if (!member.hasTokenPlan || !member.groupId) return; try { quota = await accountCall('plan', context, { groupId: member.groupId, timeoutMs: 5000 }); if (!Array.isArray(quota.model_remains) || !quota.model_remains.length) throw new Error('empty plan') } catch { planError = true; quota = await accountCall('plan-fallback', context, { groupId: member.groupId, timeoutMs: 10000 }) } })(),
      (async () => { if (!member.hasTokenPlan || !member.groupId) return; const answer = await accountCall('title', context, { groupId: member.groupId, timeoutMs: 5000 }); member.title = answer.current_subscribe?.current_subscribe_title })(),
      (async () => { for (let page = 1; page <= 10; page++) { const answer = await accountCall('ledger', context, { query: { page_number: String(page), page_size: '20', include_expired: 'true' } }), data = Array.isArray(answer.details) ? answer : answer.data; if (!Array.isArray(data?.details) || !Number.isSafeInteger(data.total_count)) return; batches.push(...data.details); if (batches.length >= data.total_count) { complete = true; return }; if (!data.details.length) return } })(),
      (async () => { if (!member.hasTokenPlan || !member.groupId) return; try { cards = await resetCards(context, member.groupId) } catch { cards = [] } })(),
    ]
    const results = await Promise.allSettled(tasks); open(context.signal)
    const value = usageOf(member, quota, complete ? batches : null, context.accountRef, clock())
    value.extensions.partial = results.some(row => row.status === 'rejected') || !complete
    const resets = resetsOf(cards)
    value.extensions.minimax = { ...(resets ? { resets } : {}), signIn: !member.unknown && !planError ? 'renewed' : 'kept' }
    return value
  }
  async function checkin(context) {
    let answer
    try { answer = await accountCall('checkin', context) }
    catch (error) {
      if (context.accountRef.providerId === 'minimax-code-global' && error?.upstreamCode === '1406011050') {
        if ((await hasPaidPlan(context)) !== true) return { outcome: 'ineligible', message: 'MiniMax Code (Global) daily check-in requires an active paid plan (code 1406011050)' }
      }
      if (context.accountRef.providerId === 'minimax-code-global' && error?.upstreamCode === '1406010471') return { outcome: 'ineligible', message: 'Daily check-in Credits are currently unavailable for this account (code 1406010471)' }
      throw error
    }
    const days = answer?.data?.days
    if (!Array.isArray(days) || days.length !== 7) fail('MINIMAX_CHECKIN_PANEL_INVALID')
    const sorted = [...days].sort((a, b) => a.day_no - b.day_no)
    if (sorted.some((row, index) => row.day_no !== index + 1) || sorted.filter(row => row.is_today).length > 1 || sorted.filter(row => row.status === 2).length > 1) fail('MINIMAX_CHECKIN_PANEL_INVALID')
    const index = sorted.findIndex(row => row.is_today); if (index < 0) return { outcome: 'inactive' }
    const today = sorted[index], streak = stop => { let n = 0; for (let i = stop; i >= 0 && sorted[i].status === 3; i--) n++; return n }
    if (today.status === 3) return { outcome: 'done', credit: number(today.points), streak: streak(index) }
    if (today.status === 4) return { outcome: 'ineligible' }
    if (today.status !== 2) return { outcome: 'inactive' }
    let got
    try { got = await accountCall('claim', context, { body: {} }) }
    catch (error) { throw Object.assign(new Error(`check-in claim: ${error?.message ?? error?.code ?? 'failed'}`), { code: error?.code ?? 'MINIMAX_UPSTREAM_REJECTED', status: error?.status, upstreamCode: error?.upstreamCode }) }
    if (![1, 2].includes(Number(got.data?.claim_result))) fail('MINIMAX_CHECKIN_RESULT_INVALID')
    return { outcome: Number(got.data.claim_result) === 1 ? 'claimed' : 'done', credit: number(got.data.points), streak: streak(index - 1) + 1 }
  }
  async function matrixCatalog(context) {
    const answer = await accountCall('catalog', context, { body: {} }), body = answer.tools ? answer : answer.data
    if (!record(body) || !Array.isArray(body.tools) || !Array.isArray(body.provider_failures) || typeof body.partial !== 'boolean') fail('MINIMAX_TOOL_CATALOG_INVALID')
    const seen = new Set(); for (const row of body.tools) { if (!record(row) || !['provider', 'provider_tool_name', 'runtime_tool_name', 'input_schema_json'].every(key => typeof row[key] === 'string' && row[key]) || seen.has(row.runtime_tool_name) || !record(parse(row.input_schema_json))) fail('MINIMAX_TOOL_CATALOG_INVALID'); seen.add(row.runtime_tool_name) }
    return body
  }
  async function matrix(name, args, context) {
    const catalog = await matrixCatalog(context), runtime = name.startsWith('connector__') ? name : 'connector__matrix__' + name, entry = catalog.tools.find(row => row.runtime_tool_name === runtime)
    if (!entry) fail(catalog.partial ? 'MINIMAX_TOOL_CATALOG_PARTIAL' : 'MINIMAX_TOOL_NOT_CONNECTED'); validateArguments(parse(entry.input_schema_json), args)
    const answer = await accountCall('call', context, { body: { provider: entry.provider, provider_tool_name: entry.provider_tool_name, runtime_tool_name: entry.runtime_tool_name, arguments_json: JSON.stringify(args) }, timeoutMs: 120000 }), body = answer.result_json !== undefined ? answer : answer.data
    if (body?.is_error === true) fail('MINIMAX_TOOL_EXECUTION_FAILED'); if (typeof body?.result_json !== 'string') fail('MINIMAX_TOOL_RESULT_INVALID'); const value = parse(body.result_json); if (record(value)) checked(value); return value
  }
  const actionSchema = id => actions.find(row => row.id === id)?.inputSchema
  async function perform(actionId, input, context) {
    const schema = actionSchema(actionId); if (!schema) fail('MINIMAX_ACTION_UNAVAILABLE')
    // Frozen named-tool schemas are presentation only. The live account's
    // catalog below is authoritative, including newly added arguments.
    if (['checkin', 'web-search', 'list-tools', 'tool-schema', 'call-tool'].includes(actionId)) validateArguments(schema, input)
    else if (!record(input)) fail('MINIMAX_TOOL_ARGUMENTS_INVALID')
    let result
    if (actionId === 'checkin') result = await checkin(context)
    else if (actionId === 'web-search') { const answer = await accountCall('search', context, { body: input, timeoutMs: 120000 }); const { base_resp, ...payload } = answer; result = payload }
    else if (actionId === 'list-tools') result = await matrixCatalog(context)
    else if (actionId === 'tool-schema') { const catalog = await matrixCatalog(context), runtime = input.name.startsWith('connector__') ? input.name : 'connector__matrix__' + input.name, entry = catalog.tools.find(row => row.runtime_tool_name === runtime); if (!entry) fail('MINIMAX_TOOL_NOT_CONNECTED'); result = { ...entry, input_schema: parse(entry.input_schema_json) } }
    else if (actionId === 'call-tool') result = await matrix(input.name, input.arguments, context)
    else result = await matrix(actionId.replaceAll('-', '_'), input, context)
    return safeOutput(result, await load(context))
  }
  async function durable(key, signature, context, operation) {
    if (!/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(key ?? '') || !context.state?.withActionLease || !context.state?.read || !context.state?.compareAndSwap) fail('MINIMAX_ACTION_STATE_REQUIRED')
    const name = 'operation-' + digest(key)
    return context.state.withActionLease(name, async () => { const old = await context.state.read(name); if (old.value) { if (old.value.signature !== signature) fail('MINIMAX_IDEMPOTENCY_KEY_REUSED'); if (old.value.state === 'completed') return clone(old.value.result); fail('MINIMAX_OPERATION_OUTCOME_UNKNOWN') }; await context.state.compareAndSwap(name, old.revision, { signature, state: 'pending', at: clock() }); const result = await operation(), pending = await context.state.read(name); await context.state.compareAndSwap(name, pending.revision, { signature, state: 'completed', result }); return result })
  }
  async function invoke(input, context) { if (scope(input.accountRef) !== scope(context.accountRef)) fail('MINIMAX_ACCOUNT_SCOPE_MISMATCH'); const result = await durable(input.idempotencyKey, digest([input.actionId, input.input]), context, () => perform(input.actionId, input.input ?? {}, context)); return { ...input, state: 'succeeded', result } }
  const mediaRef = value => { if (typeof value === 'string') value = { url: value }; if (!record(value) || typeof value.url !== 'string') fail('MINIMAX_MEDIA_REFERENCE_INVALID'); let url; try { url = new URL(value.url) } catch { fail('MINIMAX_MEDIA_REFERENCE_INVALID') }; if (url.protocol !== 'https:' || url.username || url.password) fail('MINIMAX_MEDIA_UPLOAD_PORT_REQUIRED'); return { ...value, url: url.href } }
  async function asset(node, context) { const end = clock() + 8000; let url; for (let tries = 0; tries < 9; tries++) { const answer = await matrix('get_asset_url', { node_id: node }, context); url = answer.download_url ?? answer.url ?? answer.temp_url; if (typeof url !== 'string' || !url.startsWith('https://')) fail('MINIMAX_ASSET_URL_INVALID'); if (!url.includes('/visible/') || clock() >= end) return url; await sleep(1000, context.signal) }; return url }
  async function media(request, context) {
    const model = String(request.modelId ?? '').replace(new RegExp('^' + context.accountRef.providerId + '/'), ''), input = clone(request.input); if (!record(input) || typeof input.prompt !== 'string' || !input.prompt.trim()) fail('MINIMAX_MEDIA_INPUT_INVALID')
    if (request.kind === 'image') {
      if (model !== 'MiniMax-Image' || input.mask !== undefined) fail('MINIMAX_IMAGE_MASK_UNSUPPORTED'); let aspect = input.aspect_ratio, area = input.area; const size = /^(\d+)[x×](\d+)$/i.exec(input.size ?? '')
      if (size) { let a = Number(size[1]), b = Number(size[2]); const gcd = (x, y) => y ? gcd(y, x % y) : x, g = gcd(a, b); aspect ??= `${a / g}:${b / g}`; area ??= Math.max(a, b) <= 1280 ? '1K' : Math.max(a, b) <= 2560 ? '2K' : '4K' }
      const args = { requests: [{ prompt: input.prompt, ...(input.n ? { n: input.n } : {}), ...(aspect ? { aspect_ratio: aspect } : {}), ...(area ? { area } : {}), ...(input.output_format ? { output_format: input.output_format } : {}), ...(input.reference_images ? { reference_images: input.reference_images.map(mediaRef) } : {}) }] }, answer = await matrix('generate_image', args, context)
      if (!Array.isArray(answer.success_items) || !answer.success_items.length) fail('MINIMAX_IMAGE_RESULT_INVALID'); const data = []; for (const row of answer.success_items) { if (typeof row.node_id !== 'string') fail('MINIMAX_IMAGE_RESULT_INVALID'); data.push({ url: await asset(row.node_id, context), node_id: row.node_id, file_name: row.file_name ?? null }) }; return { created: Math.floor(clock() / 1000), data, ...(answer.failed_items?.length ? { failed_items: answer.failed_items } : {}) }
    }
    if (request.kind === 'video') { if (!['MiniMax-H3', 'MiniMax-H3-Max', 'MiniMax-Hailuo-2.3'].includes(model)) fail('MINIMAX_VIDEO_MODEL_INVALID'); const args = { ...input, model, duration: input.duration ?? Number(input.seconds || 6), resolution: input.resolution ?? (model === 'MiniMax-H3' ? '2K' : '768P') }; delete args.seconds; delete args.idempotencyKey; for (const key of ['input_image', 'last_frame_image']) if (args[key]) args[key] = mediaRef(args[key]); for (const key of ['reference_images', 'reference_videos', 'reference_audios']) if (args[key]) args[key] = args[key].map(mediaRef); const answer = await matrix('submit_video_generation', args, context), id = answer.task_id ?? answer.taskId ?? answer.id; if (typeof id !== 'string') fail('MINIMAX_VIDEO_RESULT_INVALID'); return { id, model, status: 'queued', createdAt: clock(), queryAction: 'query-video-generation', queryInput: { model, task_id: id } } }
    fail('MINIMAX_OPERATION_UNSUPPORTED')
  }
  async function* execute(request, context) {
    if (scope(request.accountRef) !== scope(context.accountRef)) fail('MINIMAX_ACCOUNT_SCOPE_MISMATCH')
    open(context.signal); let sequence = 0, stream, visible = false, activeModel
    const controller = new AbortController(), abort = () => controller.abort()
    controllers.add(controller); context.signal?.addEventListener('abort', abort, { once: true })
    try {
      await ensure(context)
      yield { requestId: request.requestId, sequence: sequence++, type: 'start', payload: { providerId: context.accountRef.providerId, modelId: request.modelId } }
      if (['image', 'video'].includes(request.kind)) {
        const key = request.input?.idempotencyKey ?? request.requestId, result = await durable(key, digest([request.kind, request.modelId, request.input]), context, () => media(request, context))
        yield { requestId: request.requestId, sequence: sequence++, type: 'finish', reason: 'stop', result: { requestId: request.requestId, kind: request.kind, accountRef: clone(request.accountRef), output: result } }
        return
      }
      const list = await models({ accountRef: request.accountRef }, context), model = list.find(row => row.id === request.modelId || row.upstreamId === request.modelId)
      if (!model || !model.operationKinds.includes(request.kind)) fail('MINIMAX_MODEL_UNAVAILABLE')
      activeModel = model
      for (let attempt = 0; attempt < 2; attempt++) {
        const prepared = prepareRequest({ ...request, extensions: { ...request.extensions, ofmCredentialRef: context.credentialRef, ofmModelMetadata: model.extensions } }, context)
        try {
          if (typeof context.transport?.requestStream !== 'function') fail('MINIMAX_PRIVATE_STREAM_PORT_REQUIRED')
          stream = await context.transport.requestStream(prepared, {
            signal: controller.signal, retry: { maxAttempts: 1 }, timeoutMs: request.timeoutMs ?? 600000, maxRequestBytes: 64 * 1024 * 1024,
            trustedHttpFailure: { endpointId: `${context.accountRef.providerId}.chat`, allowText: true, classify: ({ status, diagnostic }) => {
              const text = JSON.stringify(diagnostic ?? {})
              if (/\(1008\)|"(?:status_)?code"\s*:\s*1008\b/.test(text)) return { code: 'MINIMAX_MODEL_UNPAID' }
              const quota = [402, 403, 429].includes(status) && /insufficient|balance|credit|quota|exhaust|limit|余额|积分|额度|不足|用完|上限/i.test(text)
              return { code: quota ? 'MINIMAX_QUOTA' : status === 401 ? 'MINIMAX_AUTH_REJECTED' : 'MINIMAX_UPSTREAM' }
            } },
          })
          let terminal
          for await (const event of anthropicEvents(stream.body, controller.signal)) {
            open(controller.signal)
            if (event.type === 'tokens') yield { requestId: request.requestId, sequence: sequence++, type: 'usage', usage: { accountRef: clone(request.accountRef), fetchedAt: clock(), state: 'known', windows: [], plan: null, credits: null, calls: 1, extensions: event.tokens } }
            else if (event.type === 'finish') terminal = event
            else { visible = true; yield { requestId: request.requestId, sequence: sequence++, ...event } }
          }
          await stream.completion
          yield { requestId: request.requestId, sequence: sequence++, ...terminal }
          return
        } catch (error) {
          await stream?.cancel(); stream = undefined
          if (error?.code === 'MINIMAX_QUOTA' && (error.upstreamCode === '1008' || /\(1008\)|"(?:status_)?code"\s*:\s*1008\b/.test(error.message ?? ''))) throw Object.assign(new Error('model unavailable (MiniMax 1008)'), { code: 'MINIMAX_MODEL_UNPAID', status: 403 })
          if (!visible && attempt === 0 && (error.status === 401 || error.code === 'MINIMAX_AUTH_REJECTED')) { await ensure(context, true); continue }
          throw error
        }
      }
    } catch (error) {
      if (!sequence) yield { requestId: request.requestId, sequence: sequence++, type: 'start', payload: { providerId: context.accountRef.providerId } }
      if (controller.signal.aborted || context.signal?.aborted) yield { requestId: request.requestId, sequence: sequence++, type: 'cancelled', reason: 'MINIMAX_CANCELLED' }
      else {
        const code = /^[A-Z][A-Z0-9_]{1,100}$/.test(error.code ?? '') ? error.code : 'MINIMAX_REQUEST_FAILED'
        const details = code === 'MINIMAX_MODEL_UNPAID' ? { status: 403, model: activeModel?.upstreamId ?? String(request.modelId ?? '') } : error.status ? { status: error.status } : null
        const retryable = code === 'MINIMAX_MODEL_UNPAID' ? false : error.retryable === true || error.status === 429 || error.status >= 500
        yield { requestId: request.requestId, sequence: sequence++, type: 'error', error: { code, message: code, stage: 'request', retryable, ...(details ? { details } : {}) } }
      }
    } finally { await stream?.cancel(); controllers.delete(controller); context.signal?.removeEventListener('abort', abort) }
  }
  async function downloadNode(nodeId, filename, kind, context) {
    open(context.signal); if (typeof context.download !== 'function') fail('MINIMAX_RESOURCE_DOWNLOAD_PORT_REQUIRED')
    // Only a URL returned by the private, account-bound get_asset_url call can
    // introduce a temporary endpoint. Worker input and arbitrary URLs cannot.
    const target = new URL(await asset(nodeId, context)); if (target.protocol !== 'https:' || target.username || target.password || target.hash || !assetOrigins.has(target.origin)) fail('MINIMAX_ASSET_DOWNLOAD_ORIGIN_REQUIRED')
    const values = {}, keys = new Set(); for (const [key, value] of target.searchParams) { if (!key || key.length > 128 || keys.has(key) || !value || value.length > 4096 || /[\u0000-\u001f\u007f]/.test(value)) fail('MINIMAX_ASSET_DOWNLOAD_QUERY_INVALID'); keys.add(key); values[key] = value }
    for (const [id, expiry] of assetProfiles) if (expiry <= clock()) { assetProfiles.delete(id); delete requestProfiles[id] }
    if (assetProfiles.size >= 128) fail('MINIMAX_ASSET_DOWNLOAD_CONCURRENCY_LIMIT')
    const id = `${context.accountRef.providerId}.asset-${randomUUID()}`, suffix = String(filename ?? target.pathname).split('.').at(-1).toLowerCase(), mimeType = kind === 'video' ? 'video/mp4' : ({ png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp' })[suffix]
    if (!mimeType) fail('MINIMAX_ASSET_MIME_REQUIRED')
    requestProfiles[id] = { providerId: context.accountRef.providerId, origin: target.origin, path: target.pathname, method: 'GET', queryValues: values, privateQuery: true, credentialBindings: [] }; assetProfiles.set(id, clock() + 300000)
    try { return await context.download({ plan: { requestId: 'minimax-asset-' + randomUUID(), transport: 'binary', url: target.href, method: 'GET' }, mimeType, options: { maxRedirects: 0, retry: { maxAttempts: 1 }, timeoutMs: 120000 } }) }
    finally { assetProfiles.delete(id); delete requestProfiles[id] }
  }
  const upstreamVideo = (handle, context) => { const id = context.upstreamJobId ?? handle.upstreamJobId, at = String(id ?? '').indexOf('::'), model = String(id ?? '').slice(0, at), task = String(id ?? '').slice(at + 2); if (at < 1 || !['MiniMax-H3', 'MiniMax-H3-Max', 'MiniMax-Hailuo-2.3'].includes(model) || !task || task.length > 1500) fail('MINIMAX_VIDEO_HANDLE_INVALID'); return { model, task_id: task } }
  const operations = { kinds: ['image', 'video'], async: true, adapter: {
    async create(request, context) {
      if (scope(request.accountRef) !== scope(context.accountRef)) fail('MINIMAX_ACCOUNT_SCOPE_MISMATCH'); await ensure(context)
      const result = await durable(request.input?.idempotencyKey ?? request.requestId, digest([request.kind, request.modelId, request.input]), context, () => media(request, context))
      if (request.kind === 'video') return { state: 'queued', upstreamJobId: `${result.model}::${result.id}`, progress: 0, extensions: { model: result.model, upstreamCancellation: 'not-supported' } }
      if (request.kind !== 'image') fail('MINIMAX_OPERATION_UNSUPPORTED')
      const images = []
      for (const row of result.data) { const resource = await downloadNode(row.node_id, row.file_name, 'image', context); images.push({ resourceId: resource.id, nodeId: row.node_id, fileName: row.file_name }); }
      return { state: 'succeeded', output: { created: result.created, images, ...(result.failed_items?.length ? { failedItems: result.failed_items } : {}) } }
    },
    async get(handle, context) {
      if (scope(handle.accountRef) !== scope(context.accountRef)) fail('MINIMAX_ACCOUNT_SCOPE_MISMATCH'); if (handle.kind !== 'video') fail('MINIMAX_OPERATION_POLL_UNSUPPORTED')
      const input = upstreamVideo(handle, context), result = await matrix('query_video_generation', input, context), status = String(result.status ?? result.task_status ?? result.state ?? result.taskStatus ?? '').toLowerCase()
      if (['failed', 'error'].includes(status)) return { state: 'failed', error: { code: 'UPSTREAM_FAILED' } }
      if (['cancelled', 'canceled'].includes(status)) return { state: 'cancelled' }
      if (status === 'expired') return { state: 'expired' }
      if (['succeeded', 'success', 'completed', 'done'].includes(status)) { const node = result.node_id ?? result.success_items?.[0]?.node_id; if (typeof node !== 'string' || !node) fail('MINIMAX_VIDEO_RESULT_INVALID'); const resource = await downloadNode(node, result.file_name ?? result.success_items?.[0]?.file_name ?? 'video.mp4', 'video', context); return { state: 'succeeded', progress: 1, output: { model: input.model, taskId: input.task_id, resourceId: resource.id, nodeId: node, ...(Number.isFinite(Number(result.duration)) ? { duration: Number(result.duration) } : {}) } } }
      const running = ['running', 'processing', 'in_progress', 'generating'].includes(status) || handle.state === 'running', value = Number(result.progress); return { state: running ? 'running' : 'queued', progress: Number.isFinite(value) && value >= 0 ? Math.min(0.99, value / 100) : running ? 0.5 : 0 }
    },
    async cancel(handle, context) { if (scope(handle.accountRef) !== scope(context.accountRef)) fail('MINIMAX_ACCOUNT_SCOPE_MISMATCH'); open(context.signal); return { state: 'cancelled', extensions: { upstreamCancellation: 'not-supported', upstreamMayContinue: true } } },
  } }
  return { adapter, operations, requestProfiles, credentialBindings: [], signers: { 'minimax-host': signer }, beforeRequest, services: { beforeRequest, execute, read: { methods: { 'models.list': models, 'models.refresh': (input, context) => models(input, context, true), 'usage.read': usage } }, actions: { invoke }, search: { async execute({ query, count, freshness }, context) { return searchPages(await perform('web-search', { query, ...(count ? { count } : {}), ...(freshness ? { freshness } : {}) }, context)) } }, tools: { async call({ toolId, input }, context) { scope(context.accountRef); const { idempotencyKey = randomUUID(), ...args } = input ?? {}, result = await durable(idempotencyKey, digest([toolId, args]), context, () => perform(toolId, args, context)); return { requestId: randomUUID(), kind: 'tool', accountRef: clone(context.accountRef), output: result } } } }, async close() { closed = true; for (const value of sessions.values()) clearTimeout(value.timer); sessions.clear(); for (const controller of controllers) controller.abort(); controllers.clear(); catalogs.clear(); renewing.clear(); renewed.clear(); uncertain.clear(); for (const id of assetProfiles.keys()) delete requestProfiles[id]; assetProfiles.clear() } }
}
