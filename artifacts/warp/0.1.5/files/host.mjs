import { createHash } from 'node:crypto'
import { release } from 'node:os'
import { ID, SERVER, GOOGLE, FIREBASE_KEY, CLIENT_VERSION, MODELS_QUERY, LIMIT_QUERY, record, fail, clone, claims, token, scope, userOf, modelsOf, usageOf, prepareRequest } from './protocol.mjs'
import { buildRequest, turnEvents, endFinish, END_STATUS, usageOf as contextUsage } from './wire.mjs'
const hash = value => createHash('sha256').update(JSON.stringify(value)).digest('hex')
const usable = (credential, now) => credential?.secrets?.accessToken && Number.isSafeInteger(credential.expiresAt) && credential.expiresAt - now > 300000
const waitFor = (task, signal) => new Promise((resolve, reject) => {
  const cancel = () => reject(Object.assign(new Error('CANCELLED'), { code: 'CANCELLED' }))
  signal?.addEventListener('abort', cancel, { once: true }); if (signal?.aborted) cancel()
  task.then(resolve, reject).finally(() => signal?.removeEventListener('abort', cancel))
})
export function createWarpHostServices({ authPorts = {}, configuration = {}, clock = () => Date.now(), settleMs = [250, 500, 750] } = {}) {
  if (Object.keys(configuration).some(key => key !== 'clientVersion') || configuration.clientVersion !== undefined && (typeof configuration.clientVersion !== 'string' || !/^v?0\.\d{4}\.\d{2}\.\d{2}\.\d{2}\.\d{2}\.[\w.-]{1,64}$/.test(configuration.clientVersion))) fail('WARP_OPTIONS_INVALID')
  const clientVersion = configuration.clientVersion ?? CLIENT_VERSION, category = ({ win32: 'Windows', darwin: 'macOS', linux: 'Linux' })[process.platform] ?? process.platform
  const requestContext = () => ({ clientContext: { version: clientVersion }, osContext: { category, name: category, version: release() } })
  let closed = false
  const refreshed = new Map(), pending = new Map(), catalogs = new Map(), renewing = new Map(), controllers = new Set()
  const check = signal => { if (closed || signal?.aborted) fail(signal?.aborted ? 'CANCELLED' : 'WARP_CLOSED') }
  const requestProfiles = {
    'warp.refresh': { origin: GOOGLE, path: '/v1/token', method: 'POST', signerId: 'warp-token', acceptedStatuses: [200, 400, 401, 403, 429, 500, 502, 503, 504], responseEnvelope: true },
    'warp.proxy': { origin: SERVER, path: '/proxy/token', method: 'POST', signerId: 'warp-token', acceptedStatuses: [200, 400, 401, 403, 429, 500, 502, 503, 504], responseEnvelope: true },
    'warp.custom': { origin: SERVER, path: '/proxy/customToken', method: 'POST', signerId: 'warp-token', acceptedStatuses: [200, 400, 401, 403, 429, 500, 502, 503, 504], responseEnvelope: true },
    'warp.models': { origin: SERVER, path: '/graphql/v2', method: 'POST', queryValues: { op: 'GetWorkspacesMetadataForUser' }, signerId: 'warp-account' },
    'warp.usage': { origin: SERVER, path: '/graphql/v2', method: 'POST', queryValues: { op: 'GetRequestLimitInfo' }, signerId: 'warp-account' },
    'warp.agent': { origin: SERVER, path: '/ai/multi-agent', method: 'POST', signerId: 'warp-agent', httpVersion: '2' },
  }
  const call = async (endpointId, body, credential, signal) => {
    check(signal); if (typeof authPorts.bootstrapJson !== 'function') fail('WARP_AUTH_TRANSPORT_REQUIRED')
    return authPorts.bootstrapJson({ endpointId, ...(body === undefined ? {} : { body }) }, { ...(credential ? { credential } : {}), signal, timeoutMs: 20000 })
  }
  // A 401 from Warp's GraphQL account query marks the sign-in expired (#2749).
  const markAuth = error => { if (error && typeof error === 'object' && error.status === 401) { error.signIn = 'expired'; error.retryable = false } return error }
  const graph = async (kind, credential, signal) => {
    try { return await call('warp.' + kind, { query: kind === 'models' ? MODELS_QUERY : LIMIT_QUERY, variables: { requestContext: requestContext() }, operationName: kind === 'models' ? 'GetWorkspacesMetadataForUser' : 'GetRequestLimitInfo' }, credential, signal) }
    catch (error) { throw markAuth(error) }
  }
  async function exchange(raw, signal, currentAccess) {
    const refreshToken = token(raw), key = hash(refreshToken), cached = refreshed.get(key)
    if (cached && cached.credential.expiresAt - clock() > 300000 && cached.credential.secrets.accessToken !== currentAccess) return clone(cached)
    if (pending.has(key)) return waitFor(pending.get(key), signal)
    if (pending.size >= 64) fail('WARP_REFRESH_BUSY', 503)
    const controller = new AbortController(); controllers.add(controller)
    const task = (async () => {
      const decoded = claims(refreshToken), custom = typeof decoded.uid === 'string' && decoded.aud === 'https://identitytoolkit.googleapis.com/google.identity.identitytoolkit.v1.IdentityToolkit', endpoints = custom ? ['warp.custom'] : ['warp.refresh', 'warp.proxy']
      let lastStatus = 503
      for (const endpoint of endpoints) {
        try {
          const answer = await call(endpoint, { mode: custom ? 'custom' : 'refresh' }, { secrets: { refreshToken } }, controller.signal)
          if (!record(answer) || !Number.isInteger(answer.status) || !record(answer.body)) fail('WARP_TOKEN_ENVELOPE_REQUIRED', 502)
          const data = answer.body, accessToken = data.id_token ?? data.idToken, nextRefresh = data.refresh_token ?? data.refreshToken ?? (custom ? '' : refreshToken)
          if (answer.status >= 200 && answer.status < 300 && accessToken && nextRefresh) {
            const head = claims(token(accessToken)), uid = head.sub ?? head.user_id
            if (typeof uid !== 'string' || !uid || uid.length > 256) fail('WARP_TOKEN_IDENTITY_MISSING', 502)
            const duration = Number(data.expires_in ?? data.expiresIn ?? 3600)
            if (!Number.isFinite(duration) || duration <= 0 || duration > 86400) fail('WARP_TOKEN_EXPIRY_INVALID', 502)
            const credential = { secrets: { accessToken, refreshToken: token(nextRefresh), uid, ...(typeof head.email === 'string' && head.email ? { email: head.email.slice(0, 256) } : {}), ...(head.firebase?.sign_in_provider === 'anonymous' ? { anonymous: 'true' } : {}) }, expiresAt: clock() + Math.floor(duration * 1000) }
            const value = { credential }; refreshed.set(key, value); refreshed.set(hash(nextRefresh), value)
            while (refreshed.size > 256) refreshed.delete(refreshed.keys().next().value)
            return clone(value)
          }
          const code = typeof data.error === 'string' ? data.error : data.error?.message ?? ''
          if (/invalid_grant|token_expired|invalid[ _]refresh|invalid_custom_token|custom_token_mismatch|user_disabled|user_not_found/i.test(code)) fail('WARP_REAUTH_REQUIRED', 401)
          lastStatus = answer.status >= 400 && answer.status <= 599 ? answer.status : 502
        } catch (error) { if (error.code === 'WARP_REAUTH_REQUIRED' || controller.signal.aborted || closed) throw error; lastStatus = error.status ?? lastStatus }
      }
      fail('WARP_TOKEN_SERVICE_UNAVAILABLE', lastStatus)
    })()
    pending.set(key, task)
    task.finally(() => { pending.delete(key); controllers.delete(controller) }).catch(() => {})
    return waitFor(task, signal)
  }
  async function selected(selection, signal) {
    if (typeof selection !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(selection) || typeof authPorts.desktopImport?.readSelected !== 'function') fail('WARP_EXPLICIT_IMPORT_REQUIRED')
    let user = await authPorts.desktopImport.readSelected({ selection, maximumBytes: 262144, signal })
    if (typeof user === 'string') { try { user = JSON.parse(user) } catch { fail('WARP_IMPORT_INVALID') } }
    if (!record(user) || !record(user.id_token)) fail('WARP_IMPORT_INVALID')
    const accessToken = token(user.id_token.id_token), head = claims(accessToken), uid = user.local_id ?? head.sub ?? head.user_id
    if (typeof uid !== 'string' || !uid || uid.length > 256) fail('WARP_IMPORT_IDENTITY_MISSING')
    if (typeof head.sub === 'string' && head.sub !== uid || typeof head.uid === 'string' && head.uid !== uid) fail('WARP_IMPORT_IDENTITY_MISMATCH')
    const savedExpiry = Date.parse(user.id_token.expiration_time), expiry = Number.isSafeInteger(head.exp) && head.exp > 0 ? head.exp * 1000 : 0
    const expiresAt = Number.isFinite(savedExpiry) && savedExpiry > 0 ? savedExpiry : expiry
    return { secrets: { accessToken, refreshToken: token(user.id_token.refresh_token, true), uid, importSelection: selection, ...(typeof user.email === 'string' && user.email ? { email: user.email.slice(0, 256) } : {}), ...(user.anonymous_user_type && !user.linked_at || head.firebase?.sign_in_provider === 'anonymous' ? { anonymous: 'true' } : {}) }, expiresAt }
  }
  async function finish(credential, signal, verify = true) {
    if (verify) userOf(await graph('models', credential, signal))
    check(signal)
    return { state: 'completed', credential, label: String(credential.secrets.anonymous ? 'Anonymous Warp account' : credential.secrets.email ?? credential.secrets.uid).slice(0, 128), region: 'global', plan: null }
  }
  const authInput = context => { check(context.signal); if (!context.transactionId || typeof context.nonce !== 'string' || context.nonce.length < 16) fail('WARP_AUTH_TRANSACTION_INVALID') }
  const adapter = {
    async begin(context) {
      authInput(context)
      if (context.method?.id === 'refresh-token') {
        if (!context.input?.refreshToken) return { state: 'waiting', privateState: { method: 'refresh-token', transactionId: context.transactionId, nonce: context.nonce } }
        const result = await exchange(token(context.input.refreshToken.trim()), context.signal); return finish(result.credential, context.signal)
      }
      if (context.method?.id !== 'selected-import') fail('WARP_AUTH_METHOD_INVALID')
      if (!context.input?.selection) return { state: 'waiting', privateState: { method: 'selected-import', transactionId: context.transactionId, nonce: context.nonce } }
      let credential = await selected(context.input.selection, context.signal)
      const importedClaims = claims(credential.secrets.accessToken), custom = typeof importedClaims.uid === 'string' && importedClaims.aud === 'https://identitytoolkit.googleapis.com/google.identity.identitytoolkit.v1.IdentityToolkit'
      if (!usable(credential, clock()) || custom) { const fresh = await exchange(custom ? credential.secrets.accessToken : credential.secrets.refreshToken || credential.secrets.accessToken, context.signal); if (fresh.credential.secrets.uid !== credential.secrets.uid) fail('WARP_ACCOUNT_IDENTITY_MISMATCH'); credential = { ...fresh.credential, secrets: { ...fresh.credential.secrets, importSelection: credential.secrets.importSelection } } }
      return finish(credential, context.signal)
    },
    async step(context) { authInput(context); const state = context.privateState; if (state?.transactionId !== context.transactionId || state.nonce !== context.nonce || state.method !== context.method?.id) fail('WARP_AUTH_TRANSACTION_MISMATCH'); return adapter.begin(context) },
    async refresh(context) {
      check(context.signal); const old = context.credential
      if (!old?.secrets?.refreshToken && !old?.secrets?.importSelection) fail('WARP_REAUTH_REQUIRED', 401)
      const fromApp = async () => { if (!old.secrets.importSelection) return null; try { const value = await selected(old.secrets.importSelection, context.signal); return value.secrets.uid === old.secrets.uid ? value : null } catch { check(context.signal); return null } }
      // A refresh token turned away may have been spent by another process that saved a newer pair a moment later (#1909).
      const storedNewer = async spent => {
        if (!context.accountRef || typeof authPorts.withCredential !== 'function') return null
        for (const ms of [0, ...settleMs]) {
          if (ms) await new Promise(resolve => setTimeout(resolve, ms))
          check(context.signal)
          try {
            const stored = await authPorts.withCredential(context.accountRef, ({ credential }) => clone(credential), { signal: context.signal })
            const refresh = stored?.secrets?.refreshToken
            if (refresh && !spent.includes(refresh)) return stored
          } catch (error) { if (closed || context.signal?.aborted) throw error }
        }
        return null
      }
      let adopted = await fromApp(), credential
      if (adopted && adopted.expiresAt > old.expiresAt && usable(adopted, clock())) credential = adopted
      else {
        try { credential = (await exchange(old.secrets.refreshToken, context.signal, old.secrets.accessToken)).credential }
        catch (error) {
          if (error.code !== 'WARP_REAUTH_REQUIRED') throw error
          const spent = [old.secrets.refreshToken]
          let handled = false
          for (let again = 0; again < 3 && !handled; again++) {
            adopted = await fromApp()
            const candidate = adopted?.secrets?.refreshToken && !spent.includes(adopted.secrets.refreshToken) ? adopted : await storedNewer(spent)
            if (!candidate) break
            spent.push(candidate.secrets.refreshToken)
            if (usable(candidate, clock())) { credential = candidate; handled = true; break }
            try { credential = (await exchange(candidate.secrets.refreshToken, context.signal)).credential; handled = true } catch (next) { if (next.code !== 'WARP_REAUTH_REQUIRED') throw next; error = next }
          }
          if (!handled) throw error
        }
      }
      if (credential.secrets.uid !== old.secrets.uid) fail('WARP_ACCOUNT_IDENTITY_MISMATCH', 401)
      if (old.secrets.importSelection) credential = { ...credential, secrets: { ...credential.secrets, importSelection: old.secrets.importSelection } }
      return finish(credential, context.signal)
    },
  }
  const withAccount = (context, operation, latest = false) => {
    scope(context.accountRef); check(context.signal)
    if (typeof authPorts.withCredential !== 'function') fail('WARP_PRIVATE_CREDENTIAL_PORT_REQUIRED')
    return authPorts.withCredential(context.accountRef, ({ credential }) => operation(credential), { signal: context.signal, ...(!latest ? { expectedRevision: context.expectedRevision, credentialRef: context.credentialRef } : {}) })
  }
  async function ensure(context) {
    let refresh = false
    try { refresh = await withAccount(context, credential => !usable(credential, clock())) } catch (error) { if (error.code !== 'AUTH_ACCOUNT_UNAVAILABLE') throw error; refresh = true }
    if (!refresh) return false
    if (typeof authPorts.refreshAccount !== 'function') fail('WARP_REFRESH_PORT_REQUIRED')
    const key = scope(context.accountRef)
    let task = renewing.get(key)
    if (!task) { task = Promise.resolve().then(() => authPorts.refreshAccount(context.accountRef, { signal: context.signal, expectedRevision: context.expectedRevision })).finally(() => { renewing.delete(key) }); renewing.set(key, task) }
    await task; check(context.signal)
    return refresh
  }
  async function models(_input, context, force = false) {
    const changed = await ensure(context)
    return withAccount(context, async credential => {
      const key = hash([context.accountRef, credential.secrets.accessToken]), cached = catalogs.get(key)
      if (!force && cached && clock() - cached.at < 600000) return clone(cached.value)
      try {
        const value = modelsOf(await graph('models', credential, context.signal), context.accountRef, clock()); catalogs.set(key, { at: clock(), value }); while (catalogs.size > 128) catalogs.delete(catalogs.keys().next().value); return value
      } catch (error) { if (cached && ![401, 403].includes(error.status) && !context.signal?.aborted) return clone(cached.value); throw error }
    }, changed)
  }
  async function usage(_input, context) {
    const changed = await ensure(context)
    return withAccount(context, async credential => {
      try { return usageOf(await graph('usage', credential, context.signal), context.accountRef, clock()) }
      catch (error) {
        if (closed || context.signal?.aborted || error.code === 'CANCELLED') throw error
        const status = Number.isInteger(error.status) && error.status >= 400 && error.status <= 599 ? error.status : 502
        const expired = status === 401 || error.signIn === 'expired'
        return { accountRef: clone(context.accountRef), fetchedAt: clock(), state: 'error', windows: [], plan: null, credits: null, calls: null, error: { code: expired ? 'WARP_AUTH_EXPIRED' : 'WARP_USAGE_UNAVAILABLE', message: String(error.message ?? error).slice(0, 1000), stage: 'usage', retryable: !expired && status >= 500, details: { status, ...(expired ? { signIn: 'expired' } : {}) } }, extensions: { signIn: expired ? 'expired' : 'kept' } }
      }
    }, changed)
  }
  function signer(kind, draft, { credential, signal } = {}) {
    check(signal)
    const url = new URL(draft.url), profile = Object.values(requestProfiles).find(row => row.signerId === kind && row.origin === url.origin && row.path === url.pathname && row.method === draft.method && (!row.queryValues || Object.entries(row.queryValues).every(([key, value]) => url.searchParams.get(key) === value)))
    if (!profile || url.hash || url.username || url.password || [...url.searchParams.keys()].some(key => !Object.hasOwn(profile.queryValues ?? {}, key))) fail('WARP_SIGNER_SCOPE_DENIED')
    let body; try { body = draft.body ? JSON.parse(Buffer.from(draft.body).toString('utf8')) : {} } catch { fail('WARP_BODY_INVALID') }
    if (kind === 'warp-token') {
      const custom = url.pathname === '/proxy/customToken'
      if (!record(body) || body.mode !== (custom ? 'custom' : 'refresh') || Object.keys(body).length !== 1) fail('WARP_TOKEN_BODY_INVALID')
      url.searchParams.set('key', FIREBASE_KEY)
      const refreshToken = token(credential?.secrets?.refreshToken), form = new URLSearchParams(custom ? { returnSecureToken: 'true', token: refreshToken } : { grant_type: 'refresh_token', refresh_token: refreshToken })
      return { ...draft, url: url.href, headers: { accept: 'application/json', 'content-type': 'application/x-www-form-urlencoded' }, body: Buffer.from(form.toString()) }
    }
    const headers = { authorization: 'Bearer ' + token(credential?.secrets?.accessToken), 'x-warp-client-version': clientVersion, 'x-warp-os-category': category }
    if (kind === 'warp-account') return { ...draft, headers: { ...headers, accept: 'application/json', 'content-type': 'application/json' } }
    if (!record(body) || !Array.isArray(body.messages)) fail('WARP_CHAT_BODY_INVALID')
    return { ...draft, headers: { ...headers, 'content-type': 'application/x-protobuf', accept: 'text/event-stream' }, body: buildRequest(body).body }
  }
  async function* execute(request, context) {
    if (scope(request?.accountRef) !== scope(context?.accountRef)) fail('WARP_ACCOUNT_SCOPE_MISMATCH')
    check(context.signal)
    let sequence = 0, response
    const event = value => ({ requestId: request.requestId, sequence: sequence++, ...value })
    try {
      const plan = prepareRequest({ ...request, extensions: { ...request.extensions, ofmCredentialRef: context.credentialRef } }, context)
      const list = await models({}, context), requested = plan.body.model, effort = plan.body.reasoning_effort
      let chosen = list.find(row => row.upstreamId === requested)
      if (!chosen && typeof effort === 'string') chosen = list.find(row => row.upstreamId === requested + '-' + effort)
      if (!chosen) fail('WARP_MODEL_UNAVAILABLE', 400)
      plan.body.model = chosen.upstreamId
      if (typeof context.transport?.requestStream !== 'function') fail('WARP_STREAM_PORT_REQUIRED')
      response = await context.transport.requestStream(plan, { signal: context.signal, timeoutMs: request.timeoutMs ?? 120000, maxResponseBytes: 256 * 1024 * 1024, retry: { maxAttempts: 1 } })
      if (response.status !== 200) fail('WARP_UPSTREAM_REJECTED', response.status >= 400 && response.status <= 599 ? response.status : 502)
      yield event({ type: 'start', payload: { model: requested, upstreamModel: chosen.upstreamId, contextWindow: chosen.contextWindow } })
      let ended = false
      for await (const value of turnEvents(response.body)) {
        check(context.signal)
        if (value.text) yield event({ type: 'text', payload: { text: value.text, index: 0 } })
        else if (value.reasoning) yield event({ type: 'reasoning', payload: { text: value.reasoning, index: 0 } })
        else if (value.tool) yield event({ type: 'tool-call', payload: { index: value.tool.index, toolId: value.tool.id, name: value.tool.name, fragment: JSON.stringify(value.tool.args) } })
        else if (value.end) {
          const finish = endFinish(value.end)
          if (!finish) fail('WARP_' + ({ quota: 'QUOTA_EXHAUSTED', context: 'CONTEXT_LENGTH_EXCEEDED', unavailable: 'MODEL_UNAVAILABLE', invalid_key: 'REAUTH_REQUIRED', subscription: 'SUBSCRIPTION_REQUIRED' }[value.end.reason] ?? 'UPSTREAM_FAILED'), END_STATUS[value.end.reason] ?? 502)
          if (value.end.usage) {
            const u = value.end.usage, estimate = contextUsage(u, chosen.contextWindow), counts = { input_tokens: u.input, output_tokens: u.output }, windows = Object.entries(counts).map(([id, count]) => ({ id, unit: 'tokens', state: Number.isSafeInteger(count) && count >= 0 ? 'known' : 'unknown', used: Number.isSafeInteger(count) && count >= 0 ? count : null, limit: null, remaining: null, resetsAt: null }))
            yield event({ type: 'usage', usage: { accountRef: clone(request.accountRef), fetchedAt: clock(), state: windows.some(row => row.state === 'known') ? 'known' : 'unknown', windows, plan: null, credits: null, calls: null, extensions: { ...(typeof u.contextWindowUsage === 'number' ? { contextWindowUsage: u.contextWindowUsage } : {}), ...(estimate?.prompt_tokens_details?.estimated ? { estimatedInputTokens: estimate.prompt_tokens, estimateSource: 'warp_context_window_usage', contextWindow: chosen.contextWindow } : {}) } } })
          }
          ended = true; yield event({ type: 'finish', reason: finish }); break
        }
      }
      if (!ended) fail('WARP_STREAM_TRUNCATED', 502)
    } catch (error) {
      if (context.signal?.aborted || error.code === 'CANCELLED') { yield event({ type: 'cancelled', reason: 'cancelled' }); return }
      const code = /^WARP_[A-Z_]+$/.test(error.code ?? '') ? error.code : 'WARP_UPSTREAM_FAILED', status = error.status >= 400 && error.status <= 599 ? error.status : 502
      yield event({ type: 'error', error: { code, message: code, stage: 'request', retryable: status === 429 || status >= 500, requestId: request.requestId, details: { status } } })
    } finally { await response?.cancel?.() }
  }
  return { adapter, requestProfiles, credentialBindings: [], signers: Object.fromEntries(['warp-token', 'warp-account', 'warp-agent'].map(kind => [kind, (draft, context) => signer(kind, draft, context)])), beforeRequest: (_input, context) => ensure(context), services: { execute, read: { methods: { 'models.list': models, 'models.refresh': (input, context) => models(input, context, true), 'usage.read': usage } } }, async close() { closed = true; for (const controller of controllers) controller.abort(); await Promise.allSettled([...pending.values()]); refreshed.clear(); pending.clear(); catalogs.clear(); renewing.clear() } }
}
