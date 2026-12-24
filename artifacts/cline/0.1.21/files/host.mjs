import { createHash, randomUUID } from 'node:crypto'
import { ID, API, BASE, WORKOS, CLIENT_ID, VERIFICATION_ORIGINS, clientHeaders, clone, record, fail, scope, when, unwrap, modelsOf, usageOf, prepareRequest } from './protocol.mjs'
import { pieces, errorOf, tokenUsage } from './stream.mjs'
const required = value => { if (typeof value !== 'string' || !value.trim() || value.length > 65536 || /[\r\n\u0000]/.test(value)) fail('CLINE_AUTH_INPUT_INVALID'); return value.trim() }
const identity = value => { const id = String(value?.clineUserId ?? value?.subject ?? value?.id ?? ''); if (!/^[A-Za-z0-9_-]{1,256}$/.test(id)) fail('CLINE_IDENTITY_INVALID'); return id }
export function createClineHostServices({ authPorts = {}, configuration = {}, clock = () => Date.now(), settleMs = [250, 500, 750] } = {}) {
  let closed = false; const cache = new Map(), flights = new Map(), rotations = new Map(), renewals = new Map(), lastReads = new Map(), refreshing = new Map(), controllers = new Set()
  const requestProfiles = Object.fromEntries([['recommended', '/api/v1/ai/cline/recommended-models', 'GET'], ['models', '/api/v1/ai/cline/models', 'GET'], ['me', '/api/v1/users/me', 'GET'], ['limits', '/api/v1/users/me/plan/usage-limits', 'GET'], ['balance', '/api/v1/users/{userId}/balance', 'GET'], ['register', '/api/v1/auth/register', 'POST'], ['refresh', '/api/v1/auth/refresh', 'POST'], ['chat', '/api/v1/chat/completions', 'POST']].map(([name, path, method]) => [`cline.${name}`, { providerId: ID, origin: API, path, method, signerId: 'cline-account', ...(name === 'balance' ? { pathParams: { userId: { pattern: '^[A-Za-z0-9_-]{1,256}$' } } } : {}), ...(name === 'refresh' ? { acceptedStatuses: [400, 401, 403], responseEnvelope: true } : {}) }]))
  requestProfiles['cline.device'] = { providerId: ID, origin: WORKOS, path: '/user_management/authorize/device', method: 'POST', signerId: 'cline-form' }
  requestProfiles['cline.poll'] = { providerId: ID, origin: WORKOS, path: '/user_management/authenticate', method: 'POST', signerId: 'cline-form', acceptedStatuses: [400, 401, 403, 429], responseEnvelope: true }
  requestProfiles['cline.chat'].headers = { 'x-task-id': {} }
  const open = signal => { if (closed) fail('CLINE_CLOSED'); if (signal?.aborted) fail('CANCELLED') }
  const bootstrap = (name, { body, credential, signal, pathParams } = {}) => { open(signal); if (typeof authPorts.bootstrapJson !== 'function') fail('CLINE_BOOTSTRAP_PORT_REQUIRED'); return authPorts.bootstrapJson({ endpointId: 'cline.' + name, ...(body === undefined ? {} : { body }), ...(pathParams ? { pathParams } : {}) }, { credential, signal }) }
  const privateAccount = (context, operation) => { open(context.signal); scope(context.accountRef); if (typeof authPorts.withCredential !== 'function') fail('CLINE_PRIVATE_CREDENTIAL_PORT_REQUIRED'); return authPorts.withCredential(context.accountRef, ({ credential }) => operation(credential), { expectedRevision: context.expectedRevision, credentialRef: context.credentialRef, signal: context.signal }) }
  function credentialOf(answer, previous = {}) {
    const data = unwrap(answer), old = previous.secrets ?? {}, accessToken = required(data?.accessToken), refreshToken = required(data?.refreshToken ?? old.refreshToken), user = data.userInfo ?? {}, userId = user.clineUserId ?? user.subject ?? old.userId ?? ''
    return { secrets: { accessToken, refreshToken, authType: 'oauth', ...(userId ? { userId: required(String(userId)) } : {}), label: String(user.email ?? user.name ?? old.label ?? 'Cline').slice(0, 128) }, expiresAt: when(data.expiresAt) > clock() ? when(data.expiresAt) : clock() + 3600000 }
  }
  async function complete(credential, signal) {
    const me = unwrap(await bootstrap('me', { credential, signal })); credential.secrets.userId = identity(me); credential.secrets.label = String(me.email ?? me.name ?? credential.secrets.label ?? 'Cline').slice(0, 128)
    return { state: 'completed', credential, label: credential.secrets.label, region: 'global', plan: typeof me.plan === 'string' ? me.plan : null }
  }
  const waiting = state => ({ state: 'waiting', privateState: state, presentation: { url: state.verificationUri, userCode: state.userCode, pollIntervalMs: state.intervalMs, message: 'Approve Cline sign-in in the browser, then continue.', expiresAt: state.expiresAt } })
  const adapter = {
    async begin(context) {
      open(context.signal)
      if (context.method?.id === 'api-key') return complete({ secrets: { apiKey: required(context.input?.apiKey), authType: 'api-key' } }, context.signal)
      if (context.method?.id !== 'device') fail('CLINE_AUTH_METHOD')
      const data = await bootstrap('device', { body: { client_id: CLIENT_ID }, signal: context.signal }); required(data?.device_code)
      let url; try { url = new URL(data.verification_uri_complete ?? data.verification_uri) } catch { fail('CLINE_DEVICE_RESPONSE_INVALID') }
      if (url.protocol !== 'https:' || url.username || url.password) fail('CLINE_DEVICE_RESPONSE_INVALID')
      if (!VERIFICATION_ORIGINS.includes(url.origin)) fail('CLINE_VERIFICATION_ORIGIN_UNSUPPORTED')
      const state = { transactionId: context.transactionId, nonce: context.nonce, deviceCode: data.device_code, verificationUri: url.href, userCode: typeof data.user_code === 'string' ? data.user_code : '', intervalMs: Math.max(1000, Math.min(60000, Number(data.interval ?? 5) * 1000)), expiresAt: clock() + Math.min(600, Math.max(1, Number(data.expires_in) || 300)) * 1000, nextPollAt: clock() }
      return waiting(state)
    },
    async step(context) {
      open(context.signal); const state = clone(context.privateState)
      if (context.method?.id !== 'device' || !state || state.transactionId !== context.transactionId || state.nonce !== context.nonce || !state.deviceCode) fail('CLINE_AUTH_TRANSACTION_MISMATCH')
      if (clock() >= state.expiresAt) fail('CLINE_DEVICE_EXPIRED'); if (clock() < state.nextPollAt) return waiting(state)
      state.nextPollAt = clock() + state.intervalMs; let result
      try { result = await bootstrap('poll', { body: { client_id: CLIENT_ID, grant_type: 'urn:ietf:params:oauth:grant-type:device_code', device_code: state.deviceCode }, signal: context.signal }) }
      catch (error) { open(context.signal); if (!error.status || error.status >= 500) return waiting(state); throw error }
      const value = result?.body ?? result
      if (value.error === 'slow_down') { state.intervalMs += 1000; state.nextPollAt = clock() + state.intervalMs; return waiting(state) }
      if (value.error === 'authorization_pending' || result?.status === 429) return waiting(state)
      if (value.error || result?.status >= 400) fail('CLINE_DEVICE_REJECTED', result?.status)
      const minted = await bootstrap('register', { body: { accessToken: required(value.access_token), refreshToken: typeof value.refresh_token === 'string' ? value.refresh_token : '' }, signal: context.signal })
      return complete(credentialOf(minted, { secrets: { refreshToken: value.refresh_token } }), context.signal)
    },
    async refresh(context) {
      open(context.signal); const old = context.credential
      if (old?.secrets?.authType === 'api-key') return (await complete(clone(old), context.signal)).credential
      const key = createHash('sha256').update(required(old?.secrets?.refreshToken)).digest('hex')
      if (rotations.has(key)) return clone(rotations.get(key)); if (renewals.has(key)) return clone(await renewals.get(key))
      const spend = async credential => {
        const response = await bootstrap('refresh', { body: { refreshToken: credential.secrets.refreshToken, grantType: 'refresh_token' }, signal: context.signal }), data = response?.body ?? response
        if (response?.status >= 400) { const text = JSON.stringify(data); if ([400, 401, 403].includes(response.status) && /invalid|expired|revoked|unauthorized/i.test(text)) fail('CLINE_REFRESH_REJECTED', 401); fail('CLINE_REFRESH_FAILED', response.status) }
        const next = credentialOf(data, credential); rotations.set(key, clone(next)); while (rotations.size > 128) rotations.delete(rotations.keys().next().value); return next
      }
      // A refresh token turned away may have been spent by another process that saved a newer pair a moment later (#1909).
      const storedNewer = async spent => {
        if (!context.accountRef || typeof authPorts.withCredential !== 'function') return null
        for (const ms of [0, ...settleMs]) {
          if (ms) await new Promise(resolve => setTimeout(resolve, ms))
          open(context.signal)
          try {
            const stored = await authPorts.withCredential(context.accountRef, ({ credential }) => clone(credential), { signal: context.signal })
            const refresh = stored?.secrets?.refreshToken
            if (stored?.secrets?.authType !== 'api-key' && refresh && !spent.includes(refresh)) return stored
          } catch (error) { if (closed || context.signal?.aborted) throw error }
        }
        return null
      }
      const task = (async () => {
        try {
          return await spend(old)
        } catch (error) {
          open(context.signal)
          if (error.code === 'CLINE_REFRESH_REJECTED') {
            const spent = [old.secrets.refreshToken]
            for (let again = 0; again < 3; again++) {
              const stored = await storedNewer(spent)
              if (!stored) break
              spent.push(stored.secrets.refreshToken)
              if (stored.expiresAt && stored.expiresAt - clock() > 30000) { const adopted = clone(stored); rotations.set(key, clone(adopted)); return adopted }
              try { return await spend(stored) } catch (next) { if (next.code !== 'CLINE_REFRESH_REJECTED') throw next; error = next }
            }
          }
          if (error.code !== 'CLINE_REFRESH_REJECTED' && old.expiresAt - clock() > 30000) return clone(old)
          throw error
        }
      })(); renewals.set(key, task); try { return clone(await task) } finally { renewals.delete(key) }
    },
  }
  async function beforeRequest(input, context) {
    if (scope(input.accountRef) !== scope(context.accountRef)) fail('CLINE_ACCOUNT_SCOPE_MISMATCH'); let refresh
    try { refresh = await privateAccount(context, credential => credential.secrets.authType !== 'api-key' && (!credential.expiresAt || credential.expiresAt - clock() < 600000)) } catch (error) { if (error.code !== 'AUTH_ACCOUNT_UNAVAILABLE') throw error; refresh = true }
    if (!refresh) return
    if (typeof authPorts.refreshAccount !== 'function') fail('CLINE_REFRESH_PORT_REQUIRED')
    const key = scope(context.accountRef)
    let task = refreshing.get(key)
    if (!task) { task = Promise.resolve().then(() => authPorts.refreshAccount(context.accountRef, { expectedRevision: context.expectedRevision, signal: context.signal })).finally(() => { refreshing.delete(key) }); refreshing.set(key, task) }
    await task; open(context.signal)
  }
  const accountSigner = (draft, { credential, signal }) => {
    open(signal); const url = new URL(draft.url), profile = Object.values(requestProfiles).find(row => row.origin === url.origin && row.method === draft.method && (row.path === url.pathname || row.path === '/api/v1/users/{userId}/balance' && /^\/api\/v1\/users\/[A-Za-z0-9_-]{1,256}\/balance$/.test(url.pathname)))
    if (!profile || profile.signerId !== 'cline-account' || url.search || url.hash) fail('CLINE_ENDPOINT_DENIED')
    const publicRoute = ['/api/v1/ai/cline/recommended-models', '/api/v1/ai/cline/models', '/api/v1/auth/register', '/api/v1/auth/refresh'].includes(url.pathname), secrets = credential?.secrets, headers = { accept: 'application/json', ...clientHeaders(), ...(draft.body ? { 'content-type': 'application/json' } : {}) }
    if (!publicRoute) { const access = secrets?.authType === 'api-key' ? required(secrets.apiKey) : required(secrets?.accessToken), bearer = secrets?.authType === 'api-key' || /^workos:/i.test(access) ? access : 'workos:' + access; headers.authorization = 'Bearer ' + bearer }
    if (draft.headers?.['x-task-id']) headers['x-task-id'] = draft.headers['x-task-id']
    return { ...draft, headers }
  }
  function formSigner(draft, { signal }) { open(signal); const url = new URL(draft.url); if (url.origin !== WORKOS || !['/user_management/authorize/device', '/user_management/authenticate'].includes(url.pathname) || draft.method !== 'POST' || url.search || url.hash) fail('CLINE_ENDPOINT_DENIED'); let body; try { body = JSON.parse(Buffer.from(draft.body).toString()) } catch { fail('CLINE_FORM_INVALID') }; return { ...draft, headers: { accept: 'application/json', 'content-type': 'application/x-www-form-urlencoded' }, body: Buffer.from(new URLSearchParams(body).toString()) } }
  const jsonRequest = async (name, context, pathParams) => {
    open(context.signal); if (typeof context.transport?.requestJson !== 'function') fail('CLINE_JSON_PORT_REQUIRED')
    const profile = requestProfiles['cline.' + name], path = pathParams ? profile.path.replace('{userId}', pathParams.userId) : profile.path
    return unwrap(await context.transport.requestJson({ requestId: 'cline-' + randomUUID(), transport: 'http', url: API + path, method: 'GET', credentialRef: clone(context.credentialRef) }, { retry: { maxAttempts: 1 }, timeoutMs: 15000 }))
  }
  const keyOf = context => JSON.stringify([scope(context.accountRef), context.expectedRevision, context.artifactDigest])
  async function models(input, context, fresh = false) {
    if (scope(input.accountRef) !== scope(context.accountRef)) fail('CLINE_ACCOUNT_SCOPE_MISMATCH'); open(context.signal); const key = keyOf(context), old = cache.get(key), account = scope(context.accountRef)
    if (!fresh && old && clock() - old.at < 600000) return clone(old.models); if (flights.has(key)) return clone(await flights.get(key))
    const task = (async () => {
      try {
        const values = await Promise.allSettled([bootstrap('recommended', { signal: context.signal }), bootstrap('models', { signal: context.signal })]); open(context.signal); if (values.every(row => row.status === 'rejected')) throw values[0].reason
        const result = modelsOf(values[0].status === 'fulfilled' ? values[0].value : {}, values[1].status === 'fulfilled' ? values[1].value : [], context.accountRef, clock())
        cache.set(key, { at: clock(), models: clone(result) }); while (cache.size > 128) cache.delete(cache.keys().next().value)
        lastReads.delete(account); lastReads.set(account, clone(result)); while (lastReads.size > 32) lastReads.delete(lastReads.keys().next().value)
        return result
      } catch (error) {
        if (closed || context.signal?.aborted) throw error
        // A failed re-read keeps this account's own last list, never another account's (#1642).
        const previous = lastReads.get(account)
        if (previous) return clone(previous)
        throw error
      }
    })()
    flights.set(key, task); try { return clone(await task) } finally { flights.delete(key) }
  }
  async function usage(input, context) {
    if (scope(input.accountRef) !== scope(context.accountRef)) fail('CLINE_ACCOUNT_SCOPE_MISMATCH'); const saved = await privateAccount(context, credential => clone(credential.secrets)), results = await Promise.allSettled([jsonRequest('me', context), jsonRequest('limits', context)]); open(context.signal)
    if (results[0].status === 'rejected' && results[0].reason.status === 401) throw results[0].reason
    const me = results[0].status === 'fulfilled' ? results[0].value : {}, errors = [], limits = results[1].status === 'fulfilled' ? results[1].value : null
    if (results[1].status === 'rejected' && results[1].reason.status !== 404) errors.push('clinePassLimits')
    let balance; const ids = [...new Set([me?.clineUserId, me?.subject, me?.id, saved.userId].filter(value => typeof value === 'string' && /^[A-Za-z0-9_-]{1,256}$/.test(value)))]
    for (const userId of ids) { try { balance = await jsonRequest('balance', context, { userId }); break } catch (error) { open(context.signal); if (error.status === 401) throw error } }
    if (!balance) errors.push('balance'); if (results[0].status === 'rejected') errors.push('identity'); return usageOf(me, balance, limits, context.accountRef, clock(), errors)
  }
  async function* execute(request, context) {
    if (scope(request.accountRef) !== scope(context.accountRef)) fail('CLINE_ACCOUNT_SCOPE_MISMATCH'); let sequence = 0, stream, tokens, refusal
    const controller = new AbortController(), abort = () => controller.abort(); controllers.add(controller); context.signal?.addEventListener('abort', abort, { once: true }); if (context.signal?.aborted) abort()
    try {
      open(controller.signal); const id = String(request.modelId ?? '').replace(/^cline\//, ''), available = await models({ accountRef: request.accountRef }, context), model = available.find(row => row.upstreamId === id); if (!model) fail('CLINE_MODEL_UNAVAILABLE', 403)
      const plan = prepareRequest({ ...request, extensions: { ...request.extensions, ofmCredentialRef: context.credentialRef, ofmModelMetadata: { ...model, pinUpstream: configuration.pinUpstream === true } } }, context)
      if (request.sessionId && !/^magpie-[0-9a-f]{24}$/.test(request.sessionId)) { const bytes = createHash('sha256').update('cline task\0' + scope(context.accountRef) + '\0' + request.sessionId.slice(0, 128)).digest().subarray(0, 16); bytes[6] = bytes[6] & 15 | 64; bytes[8] = bytes[8] & 63 | 128; const s = bytes.toString('hex'); plan.headers = { 'x-task-id': `${s.slice(0, 8)}-${s.slice(8, 12)}-${s.slice(12, 16)}-${s.slice(16, 20)}-${s.slice(20)}` } }
      yield { requestId: request.requestId, sequence: sequence++, type: 'start', payload: { providerId: ID, modelId: request.modelId } }
      if (typeof context.transport?.requestStream !== 'function') fail('CLINE_STREAM_PORT_REQUIRED')
      stream = await context.transport.requestStream(plan, { signal: controller.signal, retry: { maxAttempts: 1 }, timeoutMs: request.timeoutMs ?? 600000, trustedHttpFailure: { endpointId: 'cline.chat', allowText: true, classify: value => { refusal = errorOf(value.status, value.diagnostic); return refusal } } })
      let terminal; for await (const event of pieces(stream.body, controller.signal)) { if (event.type === 'tokens') tokens = event.tokens; else if (event.type === 'finish') terminal = event; else yield { requestId: request.requestId, sequence: sequence++, ...event } }
      await stream.completion; if (tokens) yield { requestId: request.requestId, sequence: sequence++, type: 'usage', usage: tokenUsage(context.accountRef, tokens, clock()) }; yield { requestId: request.requestId, sequence: sequence++, ...terminal }
    } catch (error) {
      if (!sequence) yield { requestId: request.requestId, sequence: sequence++, type: 'start', payload: { providerId: ID } }
      if (controller.signal.aborted) yield { requestId: request.requestId, sequence: sequence++, type: 'cancelled', reason: 'CLINE_CANCELLED' }
      else { const code = /^CLINE_[A-Z_]+$/.test(error.code ?? '') ? error.code : 'CLINE_REQUEST_FAILED'; yield { requestId: request.requestId, sequence: sequence++, type: 'error', error: error.failure ?? refusal ?? { code, message: code, stage: 'request', retryable: error.retryable === true, ...(Number.isInteger(error.status) && error.status >= 400 && error.status <= 599 ? { details: { status: error.status } } : {}) } } }
    } finally { await stream?.cancel(); controllers.delete(controller); context.signal?.removeEventListener('abort', abort) }
  }
  return { adapter, beforeRequest, requestProfiles, credentialBindings: [], signers: { 'cline-account': accountSigner, 'cline-form': formSigner }, services: { execute, read: { methods: { 'models.list': models, 'models.refresh': (input, context) => models(input, context, true), 'usage.read': usage } } }, async close() { closed = true; for (const controller of controllers) controller.abort(); cache.clear(); flights.clear(); rotations.clear(); renewals.clear(); lastReads.clear(); refreshing.clear() } }
}
