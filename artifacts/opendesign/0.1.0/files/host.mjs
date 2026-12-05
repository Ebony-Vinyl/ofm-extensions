import { PACKAGE_ID, CONTROL_ORIGIN, MODEL_ORIGIN, descriptor, clone, isRecord, fail, checkAbort, scoped, modelsFromCatalog, prepareRequest, responseEvents, usageFromBilling, errorOf } from './protocol.mjs'

const bearer = secret => ({ target: 'header', name: 'authorization', secret, prefix: 'Bearer ' })
const runtimeBinding = bearer('runtimeKey')
const controlBinding = bearer('controlKey')
const messagesBinding = { target: 'header', name: 'x-api-key', secret: 'runtimeKey' }
const deviceBinding = { target: 'body', path: ['deviceSecret'], secret: 'deviceSecret' }
const pathRule = { pattern: '^[A-Za-z0-9_-]{1,256}$' }
const token = value => typeof value === 'string' && value.trim() && value.length <= 65536 && !/[\u0000-\u0020\u007f]/.test(value)
const idValue = value => typeof value === 'string' && /^[A-Za-z0-9_-]{1,256}$/.test(value)
function profiles() {
  const row = (origin, path, method, bindings = [], extra = {}) => ({ providerId: PACKAGE_ID, origin, path, method, staticHeaders: { accept: 'application/json', 'user-agent': 'ofm-opendesign/0.1.0', ...(method === 'POST' ? { 'content-type': 'application/json' } : {}) }, credentialBindings: clone(bindings), ...extra })
  return {
    'opendesign.device': row(CONTROL_ORIGIN, '/api/v1/cli/device-authorizations', 'POST'),
    'opendesign.poll': row(CONTROL_ORIGIN, '/api/v1/cli/device-authorizations/{deviceId}/token', 'POST', [deviceBinding], { pathParams: { deviceId: pathRule }, acceptedStatuses: [400, 401, 403, 404, 429], responseEnvelope: true }),
    'opendesign.models': row(MODEL_ORIGIN, '/v1/models', 'GET', [runtimeBinding]),
    'opendesign.chat': row(MODEL_ORIGIN, '/v1/chat/completions', 'POST', [runtimeBinding]),
    'opendesign.responses': row(MODEL_ORIGIN, '/v1/responses', 'POST', [runtimeBinding]),
    'opendesign.messages': row(MODEL_ORIGIN, '/v1/messages', 'POST', [messagesBinding], { staticHeaders: { accept: 'text/event-stream', 'content-type': 'application/json', 'anthropic-version': '2023-06-01' } }),
    'opendesign.workspace': row(CONTROL_ORIGIN, '/api/v1/workspaces/current', 'GET', [controlBinding]),
    'opendesign.preflight': row(CONTROL_ORIGIN, '/api/v1/workspaces/{workspaceId}/billing/preflight', 'GET', [controlBinding], { pathParams: { workspaceId: pathRule } }),
    'opendesign.summary': row(CONTROL_ORIGIN, '/api/v1/billing/summary', 'GET', [controlBinding]),
  }
}
function validateAuth(context) {
  if (context?.packageId !== PACKAGE_ID || context.providerId !== PACKAGE_ID || !idValue(context.transactionId) || typeof context.nonce !== 'string' || context.nonce.length < 16 || !['api-key', 'device'].includes(context.method?.id)) fail('OPENDESIGN_AUTH_SCOPE')
}
function runtimeKey(value) { if (!token(value) || value.startsWith('vela_ctrl_')) fail('OPENDESIGN_AUTH_INPUT_INVALID'); return value }
function deviceCredential(value) {
  const runtime = value?.runtimeKey ?? value?.user?.runtimeKey, control = value?.controlKey ?? value?.user?.controlKey
  if (!token(runtime) || runtime.startsWith('vela_ctrl_') || !token(control) || !control.startsWith('vela_ctrl_')) fail('OPENDESIGN_DEVICE_RESPONSE_INVALID')
  return { secrets: { runtimeKey: runtime, controlKey: control } }
}
function loginUrl(value) {
  let url; try { url = new URL(value) } catch { fail('OPENDESIGN_ACTIVATION_URL_DENIED') }
  if (url.origin !== 'https://open-design.ai' || url.username || url.password || url.hash || url.pathname !== '/cloud/cli/activate') fail('OPENDESIGN_ACTIVATION_URL_DENIED')
  return url.href
}

export function createOpenDesignHostServices({ authPorts = {}, hostname, configuration = {}, clock = () => Date.now() } = {}) {
  if (typeof authPorts.bootstrapJson !== 'function') fail('OPENDESIGN_BOOTSTRAP_PORT_REQUIRED')
  if (typeof authPorts.withCredential !== 'function') fail('OPENDESIGN_PRIVATE_CREDENTIAL_PORT_REQUIRED')
  let closed = false, requestSequence = 0
  const controllers = new Set(), polling = new Set(), requestProfiles = profiles()
  const open = signal => { if (closed) fail('OPENDESIGN_HOST_CLOSED'); checkAbort(signal) }
  function lease(signal) {
    open(signal)
    const controller = new AbortController(), abort = () => controller.abort()
    signal?.addEventListener('abort', abort, { once: true }); controllers.add(controller)
    if (signal?.aborted) abort()
    return { signal: controller.signal, release() { signal?.removeEventListener('abort', abort); controllers.delete(controller) } }
  }
  async function run(signal, operation) {
    const active = lease(signal)
    try { const result = await operation(active.signal); open(active.signal); return result }
    finally { active.release() }
  }
  async function bootstrap(name, raw, options) {
    open(options.signal)
    try { return await authPorts.bootstrapJson({ endpointId: 'opendesign.' + name, ...raw }, { ...options, timeoutMs: 20000 }) }
    catch (error) { checkAbort(options.signal); const failure = errorOf(error, 'auth'); throw Object.assign(new Error(failure.code), { code: failure.code, status: error.status }) }
  }
  const waiting = state => ({ state: 'waiting', privateState: clone(state), presentation: { url: state.url, userCode: state.userCode, pollIntervalMs: state.intervalMs, expiresAt: state.expiresAt, message: 'Approve the Open Design CLI sign-in in the browser, then continue.' } })
  const adapter = {
    async begin(context) {
      validateAuth(context)
      return run(context.signal, async signal => {
        const input = context.input ?? {}
        if (!isRecord(input)) fail('OPENDESIGN_AUTH_INPUT_INVALID')
        if (context.method.id === 'api-key') {
          if (Object.keys(input).some(key => key !== 'key')) fail('OPENDESIGN_AUTH_INPUT_INVALID')
          return { state: 'completed', credential: { secrets: { runtimeKey: runtimeKey(input.key) } }, region: 'global' }
        }
        if (Object.keys(input).length) fail('OPENDESIGN_AUTH_INPUT_INVALID')
        let host; try { host = typeof hostname === 'function' ? hostname() : configuration.deviceHost } catch { fail('OPENDESIGN_HOSTNAME_REQUIRED') }
        if (typeof host !== 'string' || !host.trim() || host.length > 255 || /[\u0000-\u001f\u007f]/.test(host)) fail('OPENDESIGN_HOSTNAME_REQUIRED')
        const response = await bootstrap('device', { body: { cliVersion: '0.1.4', host: host.trim(), profile: 'prod' } }, { signal })
        if (!idValue(response?.deviceId) || !token(response?.deviceSecret)) fail('OPENDESIGN_DEVICE_RESPONSE_INVALID')
        const url = loginUrl(response.activationUrl), now = clock(), parsedExpiry = typeof response.expiresAt === 'string' ? Date.parse(response.expiresAt) : NaN
        if (!Number.isFinite(parsedExpiry)) fail('OPENDESIGN_DEVICE_RESPONSE_INVALID')
        if (parsedExpiry <= now) fail('OPENDESIGN_DEVICE_EXPIRED')
        const intervalMs = Math.max(1000, Math.min(60000, Number(response.pollIntervalSeconds) * 1000 || 2000))
        return waiting({ transactionId: context.transactionId, nonce: context.nonce, deviceId: response.deviceId, deviceSecret: response.deviceSecret, url, userCode: typeof response.userCode === 'string' ? response.userCode.slice(0, 128) : '', intervalMs, nextPollAt: now + intervalMs, expiresAt: Math.min(parsedExpiry, now + 600000) })
      })
    },
    async step(context) {
      validateAuth(context)
      return run(context.signal, async signal => {
        const state = clone(context.privateState)
        if (context.method.id !== 'device' || !state || state.transactionId !== context.transactionId || state.nonce !== context.nonce || !idValue(state.deviceId) || !token(state.deviceSecret) || !Number.isFinite(state.expiresAt) || !Number.isFinite(state.nextPollAt) || !Number.isFinite(state.intervalMs) || state.intervalMs < 1000 || state.intervalMs > 60000) fail('OPENDESIGN_AUTH_TRANSACTION_MISMATCH')
        loginUrl(state.url)
        if (clock() >= state.expiresAt) fail('OPENDESIGN_DEVICE_EXPIRED')
        if (clock() < state.nextPollAt || polling.has(context.transactionId)) return waiting(state)
        state.nextPollAt = clock() + state.intervalMs; polling.add(context.transactionId)
        try {
          let response
          try { response = await bootstrap('poll', { pathParams: { deviceId: state.deviceId } }, { credential: { secrets: { deviceSecret: state.deviceSecret } }, signal }) }
          catch (error) { checkAbort(signal); if (error.status >= 500 || !error.status) return waiting(state); throw error }
          const body = response?.body ?? response, status = response?.status, phase = typeof body?.status === 'string' ? body.status.toLowerCase() : ''
          if ([400, 401, 403, 404].includes(status) || ['expired', 'canceled', 'cancelled', 'denied', 'rejected'].includes(phase)) fail('OPENDESIGN_DEVICE_REJECTED', Number.isInteger(status) ? status : 401)
          if (status === 429) { state.intervalMs = Math.min(60000, state.intervalMs + 1000); state.nextPollAt = clock() + state.intervalMs; return waiting(state) }
          if (body?.runtimeKey || body?.controlKey || body?.user?.runtimeKey || body?.user?.controlKey) {
            return { state: 'completed', credential: deviceCredential(body), region: 'global', ...(typeof body.user?.email === 'string' ? { label: body.user.email.slice(0, 128) } : {}) }
          }
          return waiting(state)
        } finally { polling.delete(context.transactionId) }
      })
    },
  }
  async function json(name, context, params = {}) {
    open(context.signal)
    if (typeof context.transport?.requestJson !== 'function') fail('OPENDESIGN_JSON_PORT_REQUIRED')
    const profile = requestProfiles['opendesign.' + name]; let path = profile.path
    for (const [key, value] of Object.entries(params)) { if (!idValue(value) || !profile.pathParams?.[key]) fail('OPENDESIGN_PATH_DENIED'); path = path.replace(`{${key}}`, value) }
    if (/[{}]/.test(path)) fail('OPENDESIGN_PATH_DENIED')
    try { const result = await context.transport.requestJson({ requestId: 'opendesign-' + name + '-' + (++requestSequence), transport: 'http', url: profile.origin + path, method: profile.method, credentialRef: clone(context.credentialRef) }, { signal: context.signal, retry: { maxAttempts: 1 }, timeoutMs: 20000 }); open(context.signal); return result }
    catch (error) { checkAbort(context.signal); const failure = errorOf(error); throw Object.assign(new Error(failure.code), { code: failure.code, status: error.status }) }
  }
  async function list(input, context) {
    scoped(input, context)
    return run(context.signal, async signal => modelsFromCatalog(await json('models', { ...context, signal }), context.accountRef, clock()))
  }
  async function usage(input, context) {
    scoped(input, context)
    return run(context.signal, async signal => {
      const active = { ...context, signal }
      const hasControl = await authPorts.withCredential(context.accountRef, ({ credential }) => token(credential?.secrets?.controlKey) && credential.secrets.controlKey.startsWith('vela_ctrl_'), { credentialRef: context.credentialRef, expectedRevision: context.expectedRevision, signal })
      if (!hasControl) return { ...usageFromBilling({}, {}, context.accountRef, clock()), extensions: { reason: 'control-key-required' } }
      const workspace = await json('workspace', active), workspaceId = workspace?.activeWorkspaceId ?? workspace?.workspaceId
      if (!idValue(workspaceId)) fail('OPENDESIGN_WORKSPACE_INVALID')
      const preflight = await json('preflight', active, { workspaceId })
      let summary, partial = false
      try { summary = await json('summary', active) } catch (error) { checkAbort(signal); if (error.code === 'OPENDESIGN_AUTH_REJECTED') throw error; partial = true }
      const snapshot = usageFromBilling(preflight, summary, context.accountRef, clock())
      if (partial) { snapshot.state = 'error'; snapshot.error = { code: 'OPENDESIGN_USAGE_PARTIAL', message: 'OPENDESIGN_USAGE_PARTIAL', stage: 'usage', retryable: true } }
      return snapshot
    })
  }
  function completionOrAbort(completion, signal) {
    checkAbort(signal)
    return new Promise((resolve, reject) => {
      const abort = () => { signal.removeEventListener('abort', abort); reject(Object.assign(new Error('OPENDESIGN_CANCELLED'), { code: 'OPENDESIGN_CANCELLED' })) }
      signal.addEventListener('abort', abort, { once: true })
      completion.then(value => { signal.removeEventListener('abort', abort); resolve(value) }, error => { signal.removeEventListener('abort', abort); reject(error) })
      if (signal.aborted) abort()
    })
  }
  async function* execute(request, context) {
    let active, stream, sequence = 0, pendingFinish, completion
    const event = value => ({ ...value, requestId: request.requestId, sequence: sequence++ })
    try {
      scoped(request, context); active = lease(context.signal)
      const current = { ...context, signal: active.signal }, plan = prepareRequest(request, current)
      const catalog = await list({ accountRef: request.accountRef }, current)
      if (!catalog.some(row => row.upstreamId === plan.body.model)) fail('OPENDESIGN_MODEL_UNAVAILABLE', 403)
      if (typeof context.transport?.requestStream !== 'function') fail('OPENDESIGN_STREAM_PORT_REQUIRED')
      stream = await context.transport.requestStream(plan, { signal: active.signal, retry: { maxAttempts: 1 }, timeoutMs: request.timeoutMs ?? 600000 })
      // Observe completion immediately, but expose finish only after the transport
      // confirms the request was fully delivered.
      completion = Promise.resolve(stream.completion).then(() => null, error => error)
      for await (const item of responseEvents(stream.body, { request, signal: active.signal, at: clock() })) {
        if (item.type === 'finish') pendingFinish = item
        else yield event(item)
      }
      if (pendingFinish) { const error = await completionOrAbort(completion, active.signal); if (error) throw error; checkAbort(active.signal); yield event(pendingFinish) }
    } catch (error) {
      if (!sequence) yield event({ type: 'start', payload: { providerId: PACKAGE_ID } })
      if (active?.signal.aborted || context.signal?.aborted || error.code === 'OPENDESIGN_CANCELLED') yield event({ type: 'cancelled', reason: 'OPENDESIGN_CANCELLED' })
      else yield event({ type: 'error', error: errorOf(error) })
    } finally {
      try { await stream?.cancel?.() } catch {}
      active?.release()
    }
  }
  return {
    adapter, requestProfiles, credentialBindings: [clone(runtimeBinding)], providerDescriptor: clone(descriptor),
    services: { execute, read: { methods: { 'models.list': list, 'models.refresh': list, 'usage.read': usage } } },
    integrationStatus: { providerApi: 'ofm-provider-api/3', productionRegistration: 'NOT_RUN', realUpstream: 'NOT_RUN', credentials: 'host-vault-only; endpoint-specific bindings', inputProtocols: 'native chat/responses/messages; no cross-protocol translation' },
    async close() { if (closed) return; closed = true; for (const controller of controllers) controller.abort(); polling.clear() },
  }
}
