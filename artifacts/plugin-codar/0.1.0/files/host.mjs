import { PACKAGE_ID, PROVIDER_ID, MODEL_ORIGIN, ACCOUNT_ORIGIN, descriptor, clone, record, fail, checkAbort, scoped, accountKey, credentialReference, prepareRequest, modelsFromCatalog, usageFromPoints, responseEvents, tokenClaims, unwrap, errorOf } from './protocol.mjs'
import { abortable } from './stream.mjs'

const access = { target: 'header', name: 'authorization', secret: 'accessToken', prefix: 'Bearer ' }
const user = { target: 'body', path: ['username'], secret: 'username' }
const keyText = value => typeof value === 'string' && /^[\x21-\x7e]{1,65536}$/.test(value)
const username = value => typeof value === 'string' && /^[\p{L}\p{N}._-]{1,64}$/u.test(value)
const pathFor = { chat: '/v1/chat/completions', messages: '/v1/messages', responses: '/v1/responses', models: '/v1/codar/models', points: '/v1/gettoken', login: '/v1/login', refresh: '/v1/token/refresh' }
const httpOptions = name => ({ maxRedirects: 0, trustedHttpFailure: { endpointId: 'codar.' + name, classify: ({ status, diagnostic }) => ({ code: errorOf({ status, code: diagnostic?.error?.code ?? diagnostic?.detail?.code ?? diagnostic?.code }).code }) } })
function profiles() {
  return Object.fromEntries(Object.entries(pathFor).map(([name, path]) => ['codar.' + name, {
    providerId: PROVIDER_ID, origin: ['points', 'login', 'refresh'].includes(name) ? ACCOUNT_ORIGIN : MODEL_ORIGIN, path, method: name === 'models' ? 'GET' : 'POST',
    staticHeaders: { accept: ['chat', 'messages', 'responses'].includes(name) ? 'text/event-stream' : 'application/json', 'content-type': 'application/json', 'user-agent': 'ofm-codar/0.1.0', ...(name === 'messages' ? { 'anthropic-version': '2023-06-01' } : {}) },
    credentialBindings: name === 'login' ? [user, { target: 'body', path: ['password'], secret: 'password' }] : name === 'points' ? [access, user] : [access],
  }]))
}

export function createCodarHostServices({ authPorts = {}, clock = () => Date.now() } = {}) {
  if (typeof authPorts.bootstrapJson !== 'function') fail('CODAR_BOOTSTRAP_PORT_REQUIRED')
  if (typeof authPorts.withCredential !== 'function') fail('CODAR_PRIVATE_CREDENTIAL_PORT_REQUIRED')
  let closed = false, sequence = 0
  const active = new Set(), requestProfiles = profiles()
  const open = signal => { if (closed) fail('CODAR_HOST_CLOSED'); checkAbort(signal) }
  function lease(signal) {
    open(signal)
    const controller = new AbortController(), abort = () => controller.abort()
    signal?.addEventListener('abort', abort, { once: true }); if (signal?.aborted) abort(); active.add(controller)
    return { signal: controller.signal, release() { active.delete(controller); signal?.removeEventListener('abort', abort) } }
  }
  async function run(signal, fn) { const scope = lease(signal); try { const value = await abortable(Promise.resolve().then(() => fn(scope.signal)), scope.signal, 'CODAR_CANCELLED'); open(scope.signal); return value } finally { scope.release() } }
  const validAuth = context => {
    if (context?.packageId !== PACKAGE_ID || context.providerId !== PROVIDER_ID || !/^[A-Za-z0-9._:-]{1,128}$/.test(context.transactionId ?? '') || typeof context.nonce !== 'string' || context.nonce.length < 16 || !['api-key', 'password'].includes(context.method?.id)) fail('CODAR_AUTH_SCOPE')
  }
  function credential(key, suppliedUsername) {
    if (!keyText(key)) fail('CODAR_AUTH_INPUT_INVALID')
    const claims = tokenClaims(key), name = claims?.username ?? suppliedUsername
    if (suppliedUsername !== undefined && !username(suppliedUsername) || name !== undefined && !username(name) || claims?.username && suppliedUsername && claims.username !== suppliedUsername) fail('CODAR_AUTH_INPUT_INVALID')
    let expiresAt
    if (claims && Object.hasOwn(claims, 'exp')) {
      const exp = typeof claims.exp === 'number' || typeof claims.exp === 'string' && claims.exp.trim() ? Number(claims.exp) * 1000 : NaN
      if (!Number.isSafeInteger(exp) || exp <= clock()) fail('CODAR_TOKEN_EXPIRED')
      expiresAt = exp
    }
    return { secrets: { accessToken: key, ...(name ? { username: name } : {}) }, ...(expiresAt !== undefined ? { expiresAt } : {}) }
  }
  async function bootstrap(name, secrets, signal) {
    try {
      const answer = await authPorts.bootstrapJson({ endpointId: 'codar.' + name, body: {} }, { credential: { secrets }, signal, timeoutMs: 20000 })
      checkAbort(signal); return unwrap(answer?.body ?? answer)
    } catch (error) { checkAbort(signal); fail(errorOf(error, 'auth').code) }
  }
  const adapter = {
    async begin(context) {
      validAuth(context)
      return run(context.signal, async signal => {
        const input = context.input
        if (!record(input)) fail('CODAR_AUTH_INPUT_INVALID')
        if (context.method.id === 'api-key') {
          if (Object.keys(input).some(key => !['key', 'username'].includes(key))) fail('CODAR_AUTH_INPUT_INVALID')
          return { state: 'completed', credential: credential(input.key, input.username) }
        }
        if (Object.keys(input).some(key => !['username', 'password'].includes(key)) || !username(input.username) || typeof input.password !== 'string' || !input.password || input.password.length > 4096) fail('CODAR_AUTH_INPUT_INVALID')
        const result = await bootstrap('login', { username: input.username, password: input.password }, signal)
        return { state: 'completed', credential: credential(result?.token, result?.username ?? input.username) }
      })
    },
    async step(context) { validAuth(context); open(context.signal); fail('CODAR_AUTH_RESTART_REQUIRED') },
    async refresh(context) {
      accountKey(context?.accountRef)
      return run(context.signal, async signal => {
        const old = context.credential ?? await authPorts.withCredential(context.accountRef, ({ credential }) => clone(credential), { credentialRef: context.credentialRef, expectedRevision: context.expectedRevision, signal })
        credential(old?.secrets?.accessToken, old?.secrets?.username)
        const result = await bootstrap('refresh', old.secrets, signal)
        return credential(result?.token, result?.username ?? old.secrets.username)
      })
    },
  }
  async function json(name, body, context) {
    open(context.signal)
    if (typeof context.transport?.requestJson !== 'function') fail('CODAR_JSON_PORT_REQUIRED')
    const profile = requestProfiles['codar.' + name]
    try {
      return await context.transport.requestJson({ requestId: 'codar-read-' + (++sequence), transport: 'http', url: profile.origin + profile.path, method: profile.method, ...(body === undefined ? {} : { body }), credentialRef: credentialReference({}, context) }, { ...httpOptions(name), signal: context.signal, retry: { maxAttempts: 1 }, timeoutMs: 15000 })
    } catch (error) { checkAbort(context.signal); fail(errorOf(error).code) }
  }
  async function list(input, context) {
    scoped(input, context)
    return run(context.signal, async signal => modelsFromCatalog(await json('models', undefined, { ...context, signal }), context.accountRef))
  }
  async function usage(input, context) {
    scoped(input, context)
    return run(context.signal, async signal => {
      const hasUsername = await authPorts.withCredential(context.accountRef, ({ credential }) => username(credential?.secrets?.username), { credentialRef: context.credentialRef, expectedRevision: context.expectedRevision, signal })
      if (!hasUsername) return usageFromPoints({}, context.accountRef)
      return usageFromPoints(await json('points', { token: 0 }, { ...context, signal }), context.accountRef, clock())
    })
  }
  async function* execute(request, context) {
    let scope, stream, sequence = 0, pendingFinish
    const event = row => ({ ...row, requestId: request.requestId, sequence: sequence++ })
    try {
      scoped(request, context); scope = lease(context.signal)
      const plan = prepareRequest(request, { ...context, signal: scope.signal })
      if (typeof context.transport?.requestStream !== 'function') fail('CODAR_STREAM_PORT_REQUIRED')
      stream = await abortable(context.transport.requestStream(plan, { ...httpOptions(request.kind), signal: scope.signal, retry: { maxAttempts: 1 }, timeoutMs: request.timeoutMs ?? 600000 }), scope.signal, 'CODAR_CANCELLED')
      const completion = Promise.resolve(stream.completion).then(() => null, error => error)
      for await (const row of responseEvents(stream.body, { request, signal: scope.signal })) {
        if (row.type === 'finish') pendingFinish = row
        else yield event(row)
      }
      if (pendingFinish) {
        const error = await abortable(completion, scope.signal, 'CODAR_CANCELLED'); if (error) throw error
        checkAbort(scope.signal); yield event(pendingFinish)
      }
    } catch (error) {
      if (!sequence) yield event({ type: 'start', payload: { providerId: PROVIDER_ID } })
      if (context.signal?.aborted || scope?.signal.aborted || error.code === 'CODAR_CANCELLED') yield event({ type: 'cancelled', reason: 'CODAR_CANCELLED' })
      else yield event({ type: 'error', error: errorOf(error) })
    } finally { try { await stream?.cancel?.() } catch {} scope?.release() }
  }
  return {
    adapter, requestProfiles, credentialBindings: [clone(access)], providerDescriptor: clone(descriptor),
    services: { execute, read: { methods: { 'models.list': list, 'models.refresh': list, 'usage.read': usage } } },
    integrationStatus: { providerApi: 'ofm-provider-api/3', productionRegistration: 'NOT_RUN', realUpstream: 'NOT_RUN', credentials: 'host-vault-only; explicit user input', clientIdentity: 'OFM User-Agent; no desktop impersonation or native sidecar' },
    async close() { if (closed) return; closed = true; for (const controller of active) controller.abort() },
  }
}
