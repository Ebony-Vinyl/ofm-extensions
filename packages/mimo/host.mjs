import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { ID, PROVIDER, ACCOUNT, PLATFORM, BASES, PLAN_ORIGINS, APP_VERSION, SOURCE, UA, descriptor, clone, record, fail, scope, accountJson, credentialsOf, cookieHeader, serverTime, modelsOf, usageOf, prepareRequest } from './protocol.mjs'
import { Jar } from './cookies.mjs'
import { chatEvents } from './stream.mjs'
const digest = value => createHash('sha256').update(JSON.stringify(value)).digest('hex'), parse = value => { try { return typeof value === 'string' ? JSON.parse(value) : value } catch { fail('MIMO_JSON_INVALID') } }
export function createMimoHostServices({ authPorts = {}, approvedOrigins = [], clock = () => Date.now() } = {}) {
  let closed = false; const requestProfiles = {}, profiles = new Map(), logins = new Map(), renewals = new Map(), renewed = new Map(), platform = new Map(), planKeys = new Map(), onPlan = new Map(), controllers = new Set(), origins = new Set([ACCOUNT, PLATFORM, ...Object.values(BASES).map(base => new URL(base).origin), ...PLAN_ORIGINS, ...approvedOrigins])
  const open = signal => { if (closed) fail('MIMO_CLOSED'); if (signal?.aborted) fail('CANCELLED') }
  for (const [region, base] of Object.entries(BASES)) { const origin = new URL(base).origin; for (const [name, path] of [['chat', '/api/route/chat/completions'], ['usage', '/api/user/usage'], ['subscription', '/api/user/xiaomi/subscription/self']]) requestProfiles[`mimo.${region}.${name}`] = { providerId: PROVIDER, origin, path, method: name === 'chat' ? 'POST' : 'GET', credentialBindings: [], signerId: 'mimo-session' } }
  const snapshot = credential => { if (!record(credential?.secrets)) fail('MIMO_SIGN_IN_REQUIRED'); const creds = credentialsOf(parse(credential.secrets.xiaomi)), cookies = parse(credential.secrets.cookies || '{}'); cookieHeader(cookies); return { creds, cookies, expiresAt: credential.expiresAt ?? 0 } }
  const identity = credential => { const { creds } = snapshot(credential); return digest([creds.userId, creds.passToken]) }
  const activeCredential = credential => { const saved = renewed.get(identity(credential)); return saved && saved.expiresAt > credential.expiresAt && saved.expiresAt - clock() > 600000 ? clone(saved) : credential }
  function signer(draft, { credential, accountRef, signal }) {
    open(signal); scope(accountRef); const url = new URL(draft.url), profile = Object.values(requestProfiles).find(row => row.origin === url.origin && row.path === url.pathname && row.method === draft.method && !!row.transientSession === !!credential?.secrets?.jar && Object.entries(row.queryValues ?? {}).every(([name, value]) => url.searchParams.get(name) === value))
    if (!profile || url.hash || url.username || url.password) fail('MIMO_ENDPOINT_DENIED')
    const headers = { accept: 'application/json', 'user-agent': UA, 'x-client-version': APP_VERSION }
    if (profile.transientSession === true) { const jar = credential?.secrets?.jar ? new Jar(clock, parse(credential.secrets.jar)) : new Jar(clock), cookies = jar.header(url.href); if (cookies) headers.cookie = cookies; return { ...draft, headers } }
    const current = activeCredential(credential), { creds, cookies } = snapshot(current)
    if (profile.tokenPlan === true) { const plan = planKeys.get(identity(current)); if (!plan || new URL(plan.base).origin !== url.origin || !url.pathname.startsWith(new URL(plan.base).pathname.replace(/\/$/, '') + '/')) fail('MIMO_TOKEN_PLAN_KEY_REQUIRED'); return { ...draft, headers: { accept: 'text/event-stream', 'content-type': 'application/json', authorization: 'Bearer ' + plan.key } } }
    if (url.origin !== new URL(creds.base).origin) fail('MIMO_ACCOUNT_REGION_MISMATCH')
    headers.cookie = cookieHeader(cookies)
    if (draft.method === 'POST') { headers['content-type'] = 'application/json'; headers['x-mimo-source'] = SOURCE; headers['accept-encoding'] = 'identity' }
    return { ...draft, headers }
  }
  const exactTarget = (value, base, upgradeHost) => { let url; try { url = new URL(value, base) } catch { fail('MIMO_AUTH_URL_INVALID') }; if (url.protocol === 'http:' && url.host === upgradeHost) url.protocol = 'https:'; if (url.protocol !== 'https:' || !origins.has(url.origin) || url.username || url.password || url.hash) fail('MIMO_AUTH_ORIGIN_DENIED'); return url }
  async function text(urlValue, jar, signal, timeoutMs = 30000) {
    open(signal); if (typeof authPorts.bootstrapText !== 'function') fail('MIMO_PRIVATE_REDIRECT_PORT_REQUIRED'); const url = exactTarget(urlValue), query = {}, seen = new Set()
    for (const [name, value] of url.searchParams) { if (!name || name.length > 128 || seen.has(name) || value.length > 4096 || /[\u0000-\u001f\u007f]/.test(value)) fail('MIMO_AUTH_QUERY_INVALID'); seen.add(name); query[name] = value }
    for (const [id, at] of profiles) if (clock() - at > 120000) { profiles.delete(id); delete requestProfiles[id] }
    if (profiles.size >= 128) fail('MIMO_AUTH_CONCURRENCY_LIMIT')
    const id = 'mimo.redirect-' + randomUUID(); requestProfiles[id] = { providerId: PROVIDER, origin: url.origin, path: url.pathname, method: 'GET', queryValues: query, signerId: 'mimo-session', credentialBindings: [], redirectMode: 'manual', privateQuery: true, transientSession: true, acceptedStatuses: [200, 301, 302, 303, 307, 308, 400, 401, 403, 404, 429, 500, 502, 503, 504] }; profiles.set(id, clock())
    try { const response = await authPorts.bootstrapText({ endpointId: id }, { credential: { secrets: { jar: JSON.stringify(jar.cookies) } }, signal, timeoutMs }); open(signal); if (!Number.isInteger(response?.status) || typeof response.text !== 'string' || !record(response.headers)) fail('MIMO_PRIVATE_REDIRECT_RESPONSE_INVALID'); const cookies = response.headers['set-cookie'] ?? []; if (!Array.isArray(cookies) || cookies.length > 64 || cookies.some(value => typeof value !== 'string' || value.length > 65536)) fail('MIMO_COOKIE_RESPONSE_INVALID'); jar.take({ headers: { getSetCookie: () => cookies } }, url.href); return response }
    finally { profiles.delete(id); delete requestProfiles[id] }
  }
  function seed(creds) { const jar = new Jar(clock); for (const [name, value] of [['userId', creds.userId], ['passToken', creds.passToken], ['cUserId', creds.cUserId], ['deviceId', creds.deviceId], ['pass_ua', 'pc'], ['uLocale', 'zh_CN']]) if (value) jar.seed(ACCOUNT, name, value); return jar }
  async function walk(urlValue, jar, signal, upgradeHost) {
    let url = exactTarget(urlValue, undefined, upgradeHost)
    for (let hop = 0; hop <= 10; hop++) { const response = await text(url.href, jar, signal), location = response.headers.location; if (response.status < 300 || response.status >= 400 || !location) return { response, url: url.href }; if (typeof location !== 'string') fail('MIMO_REDIRECT_INVALID'); url = exactTarget(location, url.href, upgradeHost) }
    fail('MIMO_TOO_MANY_REDIRECTS')
  }
  // Only a clear refusal is a sign-in gone (plugins#2071): a 5xx page, a cut-off body or a dropped reply is unknown, and the saved sign-in is kept.
  const onAccount = value => { try { return new URL(value).host.toLowerCase() === new URL(ACCOUNT).host } catch { return false } }
  async function session(creds, signal) {
    creds = credentialsOf(creds); const jar = seed(creds), base = new URL(creds.base), { response, url: final } = await walk(creds.base + '/user/xiaomi/me', jar, signal, base.host); let answer
    try { answer = JSON.parse(response.text) } catch {}
    // Xiaomi kept the browser on its sign-in page rather than sending it back to the server: the passToken no longer signs the account on
    if (onAccount(final)) { if (response.status < 300 || response.status === 401 || response.status === 403) fail('MIMO_SIGN_IN_EXPIRED', 401); fail('MIMO_SIGN_IN_UNKNOWN', 502) }
    if (response.status === 403 || [403, 46109].includes(answer?.code)) fail('MIMO_ACCOUNT_REGION_UNSERVED', 403)
    // the server, back from /sts, says the account isn't signed in
    if (response.status === 401 || answer?.code === 401) fail('MIMO_SIGN_IN_EXPIRED', 401)
    if (response.status !== 200 || answer?.code !== 0 || !String(answer?.data?.userId ?? '')) fail('MIMO_SIGN_IN_UNKNOWN', 502)
    const cookies = Object.fromEntries(jar.for(base.href).map(row => [row.name, row.value])); if (!Object.keys(cookies).length) fail('MIMO_SESSION_COOKIES_MISSING'); cookieHeader(cookies); return { cookies, me: answer.data }
  }
  const makeCredential = (creds, cookies) => ({ secrets: { xiaomi: JSON.stringify(credentialsOf(creds)), cookies: JSON.stringify(cookies) }, expiresAt: clock() + 86400000 })
  async function finish(input, device, signal) {
    let creds = credentialsOf({ userId: String(input.userId ?? ''), cUserId: input.cUserId ?? '', passToken: input.passToken, deviceId: device, region: 'SGP', base: BASES.SGP }), result = await session(creds, signal), region = String(result.me.region ?? '').trim().toUpperCase()
    if (BASES[region] && region !== 'SGP') { try { const moved = await session({ ...creds, region, base: BASES[region] }, signal); result = moved; creds = { ...creds, region, base: BASES[region] } } catch { open(signal) } }
    creds.userId = String(result.me.userId || creds.userId); return { state: 'completed', credential: makeCredential(creds, result.cookies), label: String(result.me.nickName || result.me.nickname || result.me.name || creds.userId).slice(0, 128), region: creds.region.toLowerCase(), plan: null }
  }
  const waiting = value => ({ state: 'waiting', privateState: { loginId: value.transactionId }, presentation: { url: value.url, instructions: 'Sign in to your Xiaomi account, or scan the QR code with the Xiaomi phone app. Check completion after approval.', pollAfterMs: 1000, expiresAt: value.until } })
  const adapter = {
    async begin(context) {
      open(context.signal)
      if (context.method?.id === 'session-json') { const supplied = parse(context.input?.session); if (!record(supplied) || supplied.type !== 'oauth') fail('MIMO_IMPORT_INVALID'); const creds = credentialsOf(parse(supplied.refresh)); return finish(creds, creds.deviceId || 'pc_' + randomBytes(16).toString('hex'), context.signal) }
      if (context.method?.id !== 'xiaomi-browser' || logins.has(context.transactionId)) fail('MIMO_AUTH_METHOD')
      let sid = 'mimosgp', callback = BASES.SGP + '/sts'; try { const response = await text(BASES.SGP + '/user/xiaomi/me', new Jar(clock), context.signal, 15000); if (response.headers.location) { const location = exactTarget(response.headers.location, BASES.SGP); if (location.origin !== ACCOUNT) fail('MIMO_AUTH_ORIGIN_DENIED'); sid = location.searchParams.get('sid') || sid; callback = location.searchParams.get('callback') || callback } } catch (error) { open(context.signal); if (error.code === 'MIMO_AUTH_ORIGIN_DENIED') throw error }
      if (!/^[A-Za-z0-9._-]{1,128}$/.test(sid)) fail('MIMO_XIAOMI_SERVICE_INVALID'); const cb = exactTarget(callback); if (cb.origin !== new URL(BASES.SGP).origin) fail('MIMO_XIAOMI_CALLBACK_INVALID')
      const device = 'pc_' + randomBytes(16).toString('hex'), jar = new Jar(clock); for (const [key, value] of [['deviceId', device], ['pass_ua', 'pc'], ['uLocale', 'zh_CN']]) jar.seed(ACCOUNT, key, value)
      const url = new URL('/longPolling/loginUrl', ACCOUNT); url.search = new URLSearchParams({ _group: 'DEFAULT', _qrsize: '240', qs: '%3Fsid%3D' + encodeURIComponent(sid) + '%26_json%3Dtrue', callback, _hasLogo: 'false', sid, serviceParam: '', _locale: 'en_US' }).toString()
      const response = await text(url.href, jar, context.signal, 20000), result = accountJson(response.text); if (response.status !== 200 || result?.code !== 0 || typeof result.loginUrl !== 'string' || typeof result.lp !== 'string') fail('MIMO_XIAOMI_TICKET_INVALID')
      const login = exactTarget(result.loginUrl), poll = exactTarget(result.lp); if (login.origin !== ACCOUNT || poll.origin !== ACCOUNT) fail('MIMO_AUTH_ORIGIN_DENIED')
      const value = { transactionId: context.transactionId, nonce: context.nonce, url: login.href, lp: poll.href, device, jar, until: clock() + (Number(result.timeout) > 0 ? Math.min(600000, Number(result.timeout) * 1000) : 600000) }; value.timer = setTimeout(() => logins.delete(context.transactionId), Math.max(1, value.until - clock())); value.timer.unref?.(); logins.set(context.transactionId, value); return waiting(value)
    },
    async step(context) { open(context.signal); const value = logins.get(context.transactionId); if (!value || value.nonce !== context.nonce || context.privateState?.loginId !== context.transactionId) fail('MIMO_AUTH_RESTART_REQUIRED'); if (clock() >= value.until) { clearTimeout(value.timer); logins.delete(context.transactionId); fail('MIMO_XIAOMI_TICKET_EXPIRED') }; let response; try { response = await text(value.lp, value.jar, context.signal, Math.max(1, Math.min(70000, value.until - clock()))) } catch (error) { open(context.signal); if (['NETWORK_FAILED', 'TLS_FAILED', 'TIMEOUT'].includes(error.code)) return waiting(value); throw error }; const result = response.status === 200 ? accountJson(response.text) : null; if (!result?.passToken || !String(result.userId ?? '')) return waiting(value); clearTimeout(value.timer); logins.delete(context.transactionId); return finish(result, value.device, context.signal) },
    async cancel({ transactionId }) { const value = logins.get(transactionId); if (value) clearTimeout(value.timer); logins.delete(transactionId) },
    async refresh(context) { open(context.signal); const original = context.credential, latest = activeCredential(original); if (latest !== original) return clone(latest); const key = identity(original); if (renewals.has(key)) return clone(await renewals.get(key)); const task = (async () => { const { creds } = snapshot(original), result = await session(creds, context.signal), credential = makeCredential(creds, result.cookies); renewed.set(key, clone(credential)); while (renewed.size > 128) renewed.delete(renewed.keys().next().value); return credential })(); renewals.set(key, task); try { return clone(await task) } finally { renewals.delete(key) } },
  }
  async function storedCredential(context) { scope(context.accountRef); open(context.signal); if (typeof authPorts.withCredential !== 'function') fail('MIMO_PRIVATE_CREDENTIAL_PORT_REQUIRED'); return authPorts.withCredential(context.accountRef, ({ credential }) => clone(credential), { signal: context.signal }) }
  async function load(context) { return clone(activeCredential(await storedCredential(context))) }
  // A renewed session whose save failed is used while live, and saved again at its next use (plugins#1909): saving is the host's refresh account, tried three times.
  async function resave(context) {
    if (typeof authPorts.refreshAccount !== 'function') fail('MIMO_REFRESH_PORT_REQUIRED')
    for (let attempt = 0; attempt < 3; attempt++) {
      if (attempt) await new Promise(resolve => setTimeout(resolve, 100 * attempt))
      try { await authPorts.refreshAccount(context.accountRef, { signal: context.signal, expectedRevision: context.expectedRevision }); open(context.signal); return await load(context) } catch (error) { open(context.signal) }
    }
    return null
  }
  async function ensure(context, force = false) {
    let stored; try { stored = await storedCredential(context) } catch (error) { if (error.code !== 'AUTH_ACCOUNT_UNAVAILABLE') throw error }
    const fresh = stored ? activeCredential(stored) : undefined, unsaved = !!fresh && fresh !== stored
    if (fresh && !force && fresh.expiresAt - clock() >= 600000) { if (unsaved) { const saved = await resave(context); if (saved) return saved }; return clone(fresh) }
    if (typeof authPorts.refreshAccount !== 'function') fail('MIMO_REFRESH_PORT_REQUIRED')
    try { await authPorts.refreshAccount(context.accountRef, { signal: context.signal, expectedRevision: context.expectedRevision }); return await load(context) } catch (error) {
      open(context.signal)
      // the renewal itself may have worked while its save failed: the renewed session is used while live
      let after; try { after = await load(context) } catch (failure) { open(context.signal) }
      if (after && after.expiresAt > clock() && !force) return after
      if (fresh && fresh.expiresAt > clock() && !force) return clone(fresh)
      throw error
    }
  }
  async function beforeRequest(_input, context) { await ensure(context) }
  async function platformPage(credential, path, signal) {
    const { creds } = snapshot(credential), key = identity(credential), url = PLATFORM + '/api/v1' + path; let cookies = platform.get(key), jar = new Jar(clock)
    if (cookies) { for (const [name, value] of Object.entries(cookies)) jar.seed(PLATFORM, name, value); const response = await text(url, jar, signal, 20000); const result = accountJson(response.text); if (response.status === 200 && result?.code === 0) return result.data ?? null }
    jar = new Jar(clock); const initial = await text(url, jar, signal, 20000), data = accountJson(initial.text); if (initial.status === 200 && data?.code === 0) return data.data ?? null
    const login = typeof data?.loginUrl === 'string' ? exactTarget(data.loginUrl) : null; if (initial.status !== 401 || login?.origin !== ACCOUNT) fail('MIMO_PLATFORM_SIGN_IN_REQUIRED')
    jar = seed(creds); const { response, url: final } = await walk(login.href, jar, signal, new URL(PLATFORM).host), result = accountJson(response.text)
    if (new URL(final).origin !== PLATFORM || response.status !== 200 || result?.code !== 0) fail('MIMO_PLATFORM_SIGN_IN_FAILED')
    cookies = Object.fromEntries(jar.for(PLATFORM + '/').map(row => [row.name, row.value])); platform.set(key, cookies); while (platform.size > 128) platform.delete(platform.keys().next().value); return result.data ?? null
  }
  // page follows the MiMo server's redirects as a browser would, but never onto account.xiaomi.com: a page that sends the session there is turned away (toSignIn) (plugins#2071).
  async function page(urlValue, jar, signal) {
    const home = new URL(urlValue).host.toLowerCase()
    for (let hop = 0; hop <= 10; hop++) {
      const response = await text(urlValue, jar, signal, 20000), location = response.headers.location
      if (response.status < 300 || response.status >= 400 || !location) return { response, toSignIn: false }
      if (typeof location !== 'string') fail('MIMO_REDIRECT_INVALID')
      const next = exactTarget(location, urlValue); if (onAccount(next.href)) return { response, toSignIn: true }
      if (next.host.toLowerCase() !== home) fail('MIMO_AUTH_ORIGIN_DENIED')
      urlValue = next.href
    }
    fail('MIMO_TOO_MANY_REDIRECTS')
  }
  async function appPage(path, context, force = false) {
    const credential = await ensure(context, force), { creds, cookies } = snapshot(credential), jar = new Jar(clock); for (const [name, value] of Object.entries(cookies)) jar.seed(creds.base, name, value)
    const { response, toSignIn } = await page(creds.base + path, jar, context.signal), value = accountJson(response.text), bad = !record(value) || value.code !== undefined && !Number.isInteger(value.code) || value.msg !== undefined && typeof value.msg !== 'string'
    // a session gone stale, or a redirect to Xiaomi's sign-in; a page that can't be read (a 5xx, a cut-off body) is an error, the sign-in kept
    if (response.status === 401 || toSignIn) { if (!force) return appPage(path, context, true); fail('MIMO_SIGN_IN_EXPIRED', 401) }
    if (response.status !== 200 || bad || value.code !== undefined && value.code !== 0) fail('MIMO_ACCOUNT_PAGE_REJECTED', response.status)
    return value.data
  }
  async function tokenPlan(credential, signal) {
    try { const detail = await platformPage(credential, '/tokenPlan/detail', signal); if (typeof detail?.planName !== 'string' || !detail.planName.trim() || detail.expired !== false) return null; const result = { plan: 'Token Plan ' + detail.planName.trim(), until: serverTime(detail.currentPeriodEnd, true), renew: !!(detail.enableAutoRenew || detail.hasAutoRenewSubscribed) }; try { const usage = await platformPage(credential, '/tokenPlan/usage', signal), items = [...(usage?.monthUsage?.items ?? []), ...(usage?.usage?.items ?? [])], row = items.find(row => row?.name === 'month_total_token') ?? items.find(row => row?.name === 'plan_total_token'); if (Number.isFinite(row?.used) && Number(row.limit) > 0) result.window = { id: 'token-plan', state: 'known', unit: 'credits', used: Math.max(0, row.used), limit: Number(row.limit), remaining: Math.max(0, Number(row.limit) - row.used), resetsAt: result.until } } catch { open(signal) }; return result } catch { open(signal); return null }
  }
  async function planKey(credential, signal) {
    const key = identity(credential), cached = planKeys.get(key); if (cached && clock() - cached.at < 3600000) return cached; planKeys.delete(key)
    try { const detail = await platformPage(credential, '/tokenPlan/detail', signal); if (!detail?.planName || detail.expired !== false) return null; const config = await platformPage(credential, '/tokenPlan/apiKey', signal), base = typeof config?.openaiBaseUrl === 'string' ? config.openaiBaseUrl.replace(/\/+$/, '') : '', url = exactTarget(base); if (!/^token-plan-[a-z0-9-]+\.xiaomimimo\.com$/.test(url.hostname) || url.search || url.hash) fail('MIMO_TOKEN_PLAN_ENDPOINT_DENIED'); const raw = await platformPage(credential, '/tokenPlan/apiKey/raw', signal); if (typeof raw !== 'string' || !/^tp-[^\r\n\u0000]{1,8192}$/.test(raw)) return null; const value = { key: raw, base, at: clock() }; planKeys.set(key, value); while (planKeys.size > 128) planKeys.delete(planKeys.keys().next().value); const target = new URL(base + '/chat/completions'); requestProfiles['mimo.token-plan-' + digest(target.href)] = { providerId: PROVIDER, origin: target.origin, path: target.pathname, method: 'POST', credentialBindings: [], signerId: 'mimo-session', tokenPlan: true }; return value } catch { open(signal); platform.delete(key); return null }
  }
  async function models(input, context) { if (scope(input.accountRef) !== scope(context.accountRef)) fail('MIMO_ACCOUNT_SCOPE_MISMATCH'); const credential = await ensure(context); return modelsOf(context.accountRef, snapshot(credential).creds.region) }
  async function usage(input, context) { if (scope(input.accountRef) !== scope(context.accountRef)) fail('MIMO_ACCOUNT_SCOPE_MISMATCH'); const subscription = await appPage('/user/xiaomi/subscription/self', context), credential = await ensure(context), plan = await tokenPlan(credential, context.signal); let used, partial = false; try { used = await appPage('/user/usage', context) } catch { open(context.signal); partial = true }; const value = usageOf(subscription, used, plan, context.accountRef, clock()); value.extensions.partial = partial; return value }
  async function* execute(request, context) {
    if (scope(request.accountRef) !== scope(context.accountRef)) fail('MIMO_ACCOUNT_SCOPE_MISMATCH'); open(context.signal); let sequence = 0, stream; const controller = new AbortController(), abort = () => controller.abort(); controllers.add(controller); context.signal?.addEventListener('abort', abort, { once: true })
    try {
      const credential = await ensure(context), key = identity(credential), { creds } = snapshot(credential); let plan = onPlan.has(key) && clock() - onPlan.get(key) < 3600000 ? await planKey(credential, controller.signal) : null, triedPlan = !!plan
      yield { requestId: request.requestId, sequence: sequence++, type: 'start', payload: { providerId: PROVIDER, modelId: request.modelId } }
      for (let attempt = 0; attempt < 2; attempt++) {
        const prepared = prepareRequest({ ...request, extensions: { ...request.extensions, ofmCredentialRef: context.credentialRef, ofmModelMetadata: { region: creds.region } } }, context); if (plan) { prepared.url = plan.base + '/chat/completions'; prepared.body.model = { 'mimo-pro': 'mimo-v2.6-pro', 'mimo-flash': 'mimo-v2.6-flash' }[prepared.body.model] ?? prepared.body.model }
        let failure
        try { if (typeof context.transport?.requestStream !== 'function') fail('MIMO_PRIVATE_STREAM_PORT_REQUIRED'); stream = await context.transport.requestStream(prepared, { signal: controller.signal, timeoutMs: request.timeoutMs ?? 600000, maxRequestBytes: 64 * 1024 * 1024, retry: { maxAttempts: 1 }, trustedHttpFailure: { endpointId: 'mimo.chat', allowText: true, classify: input => { failure = input; return { code: input.status === 401 ? 'MIMO_SESSION_REJECTED' : input.status === 429 ? 'MIMO_RATE_LIMIT' : input.status === 403 ? 'MIMO_MEMBERSHIP_REQUIRED' : 'MIMO_UPSTREAM' } } } }) }
        catch (error) { open(controller.signal); if (plan && (failure?.status === 401 || error.status === 401)) planKeys.delete(key); const diagnostic = typeof failure?.diagnostic === 'string' ? accountJson(failure.diagnostic) : failure?.diagnostic; if (!triedPlan && !plan && attempt === 0 && failure?.status === 403 && diagnostic?.error?.code === 'membership_required') { triedPlan = true; plan = await planKey(credential, controller.signal); if (plan) { onPlan.set(key, clock()); continue } }; throw error }
        let terminal; for await (const event of chatEvents(stream.body, controller.signal)) { open(controller.signal); if (event.type === 'tokens') yield { requestId: request.requestId, sequence: sequence++, type: 'usage', usage: { accountRef: clone(request.accountRef), fetchedAt: clock(), state: 'known', windows: [], plan: null, credits: null, calls: 1, extensions: event.tokens } }; else if (event.type === 'finish') terminal = event; else yield { requestId: request.requestId, sequence: sequence++, ...event } }; await stream.completion; yield { requestId: request.requestId, sequence: sequence++, ...terminal }; return
      }
    } catch (error) { if (!sequence) yield { requestId: request.requestId, sequence: sequence++, type: 'start', payload: { providerId: PROVIDER } }; if (controller.signal.aborted || context.signal?.aborted) yield { requestId: request.requestId, sequence: sequence++, type: 'cancelled', reason: 'MIMO_CANCELLED' }; else { const code = /^[A-Z][A-Z0-9_]{1,100}$/.test(error.code ?? '') ? error.code : 'MIMO_REQUEST_FAILED'; yield { requestId: request.requestId, sequence: sequence++, type: 'error', error: { code, message: code, stage: 'request', retryable: error.retryable === true || error.status === 429 || error.status >= 500, ...(error.status ? { details: { status: error.status } } : {}) } } } }
    finally { await stream?.cancel(); controllers.delete(controller); context.signal?.removeEventListener('abort', abort) }
  }
  return { adapter, requestProfiles, credentialBindings: [], signers: { 'mimo-session': signer }, beforeRequest, services: { beforeRequest, execute, read: { methods: { 'models.list': models, 'models.refresh': models, 'usage.read': usage } } }, async close() { closed = true; for (const value of logins.values()) clearTimeout(value.timer); logins.clear(); for (const controller of controllers) controller.abort(); controllers.clear(); renewals.clear(); renewed.clear(); platform.clear(); planKeys.clear(); onPlan.clear(); for (const id of profiles.keys()) delete requestProfiles[id]; profiles.clear() } }
}
