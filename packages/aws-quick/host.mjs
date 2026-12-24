import { correlationId as randomUUID, decodeJwtExpiry, sha256 } from './codec.mjs'
import { PACKAGE_ID, VERSION, TENANT_ORIGIN, WS_ORIGIN, WS_PATH, OIDC_ORIGIN, SURFACE, APP_VERSION, providerDescriptor, models, clone, record, safeId, fail, checkSignal, scopedAccount, credentialReference, prepareRequest, encodeInputEvent, responseEvents, tokenUsageSnapshot, parseEntitlements } from './protocol.mjs'

export const CREDENTIAL_BINDINGS = Object.freeze([Object.freeze({ target: 'query', name: 'token', secret: 'idToken' })])
const usageBindings = [{ target: 'header', name: 'authorization', secret: 'idToken', prefix: 'Bearer ' }]
const refreshBindings = ['clientId', 'clientSecret', 'refreshToken'].map(secret => ({ target: 'body', path: [secret], secret }))
export const REQUEST_PROFILES = Object.freeze({
  'aws-quick.chat': { providerId: PACKAGE_ID, origin: WS_ORIGIN, path: WS_PATH, method: 'GET', queryKeys: ['surfaceType', 'channel', 'workingSessionId', 'outpostId', 'token'], privateQuery: true, credentialBindings: CREDENTIAL_BINDINGS },
  'aws-quick.usage': { providerId: PACKAGE_ID, origin: TENANT_ORIGIN, path: '/integration/quick-work/qbs-event', method: 'POST', fixedHeaders: { accept: 'application/json', 'content-type': 'application/json' }, credentialBindings: usageBindings },
  'aws-quick.refresh': { providerId: PACKAGE_ID, origin: OIDC_ORIGIN, path: '/token', method: 'POST', fixedHeaders: { accept: 'application/json', 'content-type': 'application/json' }, credentialBindings: refreshBindings },
})
const uuid = value => typeof value === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value)
const secret = (value, empty = false) => { if (typeof value !== 'string' || (!empty && !value.length) || value.length > 65536 || /[\u0000-\u0020\u007f]/.test(value)) fail('AWS_QUICK_SESSION_INVALID'); return value }
function normalizeSession(input, now, allowExpired = false) {
  if (!record(input)) fail('AWS_QUICK_SESSION_INVALID')
  if (input.provider !== undefined && !['social', 'aidp'].includes(input.provider)) fail('AWS_QUICK_ENTERPRISE_SIGNING_UNSUPPORTED')
  if (Object.keys(input).some(key => !['provider', 'idToken', 'actorArn', 'awsAccountId', 'outpostId', 'expiresAt', 'refreshToken', 'clientId', 'clientSecret'].includes(key))) fail('AWS_QUICK_SESSION_INVALID')
  const idToken = secret(input.idToken), actorArn = secret(input.actorArn)
  if (!/^\d{12}$/.test(input.awsAccountId ?? '') || !actorArn.startsWith(`arn:aws:quicksight:us-east-1:${input.awsAccountId}:user/`) || !/^arn:aws:quicksight:us-east-1:[0-9]{12}:user\/[A-Za-z0-9+=,.@_:/-]+$/.test(actorArn) || !uuid(input.outpostId)) fail('AWS_QUICK_SESSION_INVALID')
  if (!Number.isSafeInteger(input.expiresAt) || input.expiresAt < 1) fail('AWS_QUICK_SESSION_INVALID')
  if (!allowExpired && input.expiresAt <= now) fail('AWS_QUICK_AUTH_EXPIRED')
  const secrets = { provider: input.provider ?? 'social', idToken, actorArn, awsAccountId: input.awsAccountId, outpostId: input.outpostId }
  const renewable = input.refreshToken !== undefined || input.clientId !== undefined || input.clientSecret !== undefined
  if (renewable) { secrets.refreshToken = secret(input.refreshToken); secrets.clientId = secret(input.clientId); secrets.clientSecret = secret(input.clientSecret ?? '', true) }
  return { secrets, expiresAt: input.expiresAt }
}
function authScope(context) {
  if (!record(context) || context.packageId !== PACKAGE_ID || context.providerId !== PACKAGE_ID || context.method?.id !== 'session-import' || !safeId(context.transactionId) || typeof context.nonce !== 'string' || context.nonce.length < 16 || context.nonce.length > 256) fail('AWS_QUICK_AUTH_CONTEXT')
}
const safeFailure = error => { const code = /^AWS_QUICK_[A-Z_]+$/.test(error?.code ?? '') ? error.code : 'AWS_QUICK_UPSTREAM'; return { code, message: code, stage: 'request', retryable: code === 'AWS_QUICK_THROTTLED' } }
async function untilAborted(task, signal) {
  checkSignal(signal); let abort
  try {
    const cancelled = new Promise((_, reject) => { abort = () => reject(Object.assign(new Error('AWS_QUICK_CANCELLED'), { code: 'AWS_QUICK_CANCELLED' })); signal.addEventListener('abort', abort, { once: true }); if (signal.aborted) abort() })
    return await Promise.race([task, cancelled])
  } finally { signal.removeEventListener('abort', abort) }
}

/** Trusted-host ports only; no global network, files, local credentials or helpers. */
export function createAwsQuickHostServices({ authPorts = {}, webSocket = {}, clock = () => Date.now(), handshakeTimeoutMs = 30000 } = {}) {
  if (typeof authPorts.withCredential !== 'function') fail('AWS_QUICK_CREDENTIAL_PORT_REQUIRED')
  if (typeof webSocket.open !== 'function') fail('AWS_QUICK_WEBSOCKET_PORT_REQUIRED')
  if (typeof clock !== 'function' || !Number.isSafeInteger(handshakeTimeoutMs) || handshakeTimeoutMs < 1 || handshakeTimeoutMs > 30000) fail('AWS_QUICK_HOST_OPTIONS_INVALID')
  let closed = false
  const operations = new Set(), renewals = new Map(), rotated = new Map()
  const open = signal => { if (closed) fail('AWS_QUICK_HOST_CLOSED'); checkSignal(signal) }
  function lifetime(signal) {
    open(signal)
    const controller = new AbortController(), abort = () => controller.abort()
    signal?.addEventListener('abort', abort, { once: true }); if (signal?.aborted) abort()
    operations.add(controller)
    return { controller, signal: controller.signal, dispose() { operations.delete(controller); signal?.removeEventListener('abort', abort) } }
  }
  async function metadata(context) {
    open(context?.signal); scopedAccount({ accountRef: context?.accountRef }, context); credentialReference(context.credentialRef)
    return authPorts.withCredential(context.accountRef, ({ credential }) => {
      const valid = normalizeSession({ ...credential?.secrets, expiresAt: credential?.expiresAt }, clock())
      return { actorArn: valid.secrets.actorArn, outpostId: valid.secrets.outpostId, awsAccountId: valid.secrets.awsAccountId }
    }, { credentialRef: context.credentialRef, expectedRevision: context.expectedRevision ?? context.credentialRef.revision, signal: context.signal })
  }
  const adapter = {
    async begin(context) {
      authScope(context); open(context.signal)
      const credential = normalizeSession(context.input, clock())
      return { state: 'completed', credential, label: 'Amazon Quick', region: 'us-east-1', plan: null }
    },
    async step(context) { authScope(context); open(context.signal); fail('AWS_QUICK_AUTH_RESTART_REQUIRED') },
    async refresh(context) {
      open(context?.signal)
      const previous = context?.credential, saved = previous?.secrets
      if (!saved?.refreshToken || !saved?.clientId) fail('AWS_QUICK_REAUTH_REQUIRED')
      normalizeSession({ ...saved, expiresAt: previous.expiresAt ?? 1 }, clock(), true)
      if (typeof authPorts.bootstrapJson !== 'function') fail('AWS_QUICK_BOOTSTRAP_PORT_REQUIRED')
      const key = sha256(JSON.stringify([saved.actorArn, saved.outpostId, saved.refreshToken]))
      const cached = rotated.get(key); if (cached && cached.expiresAt > clock() + 30000) return clone(cached)
      // Do not share pending refreshes across callers: their cancellation lifetimes differ.
      if (renewals.has(key)) fail('AWS_QUICK_REFRESH_IN_PROGRESS')
      const operation = lifetime(context.signal); renewals.set(key, true)
      try {
        const privateCredential = saved.clientSecret === undefined ? { ...previous, secrets: { ...saved, clientSecret: '' } } : previous
        let response
        try { response = await authPorts.bootstrapJson({ endpointId: 'aws-quick.refresh', body: { grantType: 'refresh_token' } }, { credential: privateCredential, signal: operation.signal }) } catch (error) { checkSignal(operation.signal); fail([400, 401, 403].includes(error?.status) ? 'AWS_QUICK_REAUTH_REQUIRED' : 'AWS_QUICK_REFRESH_FAILED') }
        checkSignal(operation.signal); open(operation.signal)
        const value = response?.body ?? response
        if (response?.status >= 400) fail('AWS_QUICK_REAUTH_REQUIRED')
        if (!record(value)) fail('AWS_QUICK_REFRESH_INVALID')
        const idToken = value.idToken ?? value.id_token ?? value.accessToken ?? value.access_token
        const refreshToken = value.refreshToken ?? value.refresh_token ?? saved.refreshToken
        const rawExpires = value.expiresIn ?? value.expires_in
        const expiresIn = typeof rawExpires === 'string' && /^\d+$/.test(rawExpires.trim()) ? Number(rawExpires) : rawExpires
        const expiresAt = Number.isSafeInteger(expiresIn) && expiresIn > 0 && expiresIn <= 86400 ? clock() + expiresIn * 1000 : decodeJwtExpiry(idToken)
        if (typeof idToken !== 'string' || !idToken || typeof refreshToken !== 'string' || !refreshToken || !expiresAt || expiresAt <= clock()) fail('AWS_QUICK_REFRESH_INVALID')
        const next = normalizeSession({ ...saved, idToken, refreshToken, expiresAt }, clock())
        rotated.set(key, clone(next)); while (rotated.size > 128) rotated.delete(rotated.keys().next().value)
        return next
      } finally { renewals.delete(key); operation.dispose() }
    },
  }
  function listModels(input, context) { open(context?.signal); scopedAccount(input, context); return models.map(model => ({ ...clone(model), accountRef: clone(context.accountRef) })) }
  async function readUsage(input, context) {
    open(context?.signal); scopedAccount(input, context)
    if (typeof context.transport?.requestJson !== 'function') fail('AWS_QUICK_JSON_PORT_REQUIRED')
    const operation = lifetime(context.signal)
    try {
      const info = await metadata({ ...context, signal: operation.signal }); checkSignal(operation.signal)
      const response = await context.transport.requestJson({ requestId: 'quick-usage-' + randomUUID(), transport: 'http', url: TENANT_ORIGIN + REQUEST_PROFILES['aws-quick.usage'].path, method: 'POST', credentialRef: credentialReference(context.credentialRef), body: { eventType: 'getAvailableEntitlementUnits', eventBody: { getAvailableEntitlementUnits: { awsAccountId: info.awsAccountId } } } }, { signal: operation.signal, timeoutMs: 15000, retry: { maxAttempts: 1 } })
      checkSignal(operation.signal)
      const status = Number.isInteger(response?.status) ? response.status : 200
      if (status >= 400) fail([401, 403].includes(status) ? 'AWS_QUICK_AUTH_EXPIRED' : status === 429 ? 'AWS_QUICK_THROTTLED' : 'AWS_QUICK_UPSTREAM')
      return parseEntitlements(response?.body ?? response, context.accountRef, clock())
    } finally { operation.dispose() }
  }
  async function* execute(request, context) {
    let sequence = 0, operation, channel, channelClosed = false, messageSent = false, stopSent = false, terminal = false, threadId, handshakeTimer, turnTimer, pingTimer, timedOut, onCancel
    const event = value => ({ requestId: request.requestId, sequence: sequence++, ...value })
    const closeChannel = async () => { if (channel && !channelClosed) { channelClosed = true; try { await channel.close() } catch {} } }
    const send = value => channel.send(encodeInputEvent(value))
    const stop = async () => { if (messageSent && !stopSent && channel && !channelClosed) { stopSent = true; try { Promise.resolve(send({ type: 'stop_generation', payload: { thread_id: threadId } })).catch(() => {}) } catch {} } }
    try {
      open(context?.signal); scopedAccount(request, context)
      const plan = prepareRequest(request, context)
      operation = lifetime(context.signal)
      yield event({ type: 'start', payload: { providerId: PACKAGE_ID, modelId: request.modelId } })
      const info = await metadata({ ...context, signal: operation.signal }); open(operation.signal)
      threadId = randomUUID()
      const target = new URL(plan.url); target.searchParams.set('outpostId', info.outpostId); target.searchParams.set('workingSessionId', randomUUID())
      const expire = code => { timedOut = code; operation.controller.abort() }
      handshakeTimer = setTimeout(() => expire('AWS_QUICK_HANDSHAKE_TIMEOUT'), handshakeTimeoutMs)
      turnTimer = setTimeout(() => expire('AWS_QUICK_TIMEOUT'), request.timeoutMs ?? 300000)
      onCancel = () => { void stop().finally(closeChannel) }
      operation.signal.addEventListener('abort', onCancel, { once: true })
      // The host port applies query credentials privately, validates the exact
      // profile, rejects redirects and never logs credential-bearing URLs.
      const opening = Promise.resolve().then(() => webSocket.open({ ...plan, url: target.href }, { signal: operation.signal, credentialBindings: clone(CREDENTIAL_BINDINGS), profile: clone(REQUEST_PROFILES['aws-quick.chat']) }))
      opening.then(late => { if (operation.signal.aborted && late !== channel) { try { Promise.resolve(late?.close?.()).catch(() => {}) } catch {} } }, () => {})
      channel = await untilAborted(opening, operation.signal)
      if (!channel || typeof channel.send !== 'function' || typeof channel.close !== 'function' || !channel.events?.[Symbol.asyncIterator]) fail('AWS_QUICK_WEBSOCKET_PORT_INVALID')
      open(operation.signal)
      await untilAborted(send({ type: 'session_connect', payload: { actor_id: info.actorArn, surfaceType: SURFACE, outpostId: info.outpostId, appVersion: APP_VERSION } }), operation.signal)
      for await (const item of responseEvents(channel.events, { signal: operation.signal, threadId })) {
        if (item.type === 'session-ready') {
          if (messageSent) continue
          clearTimeout(handshakeTimer); handshakeTimer = undefined
          messageSent = true
          await untilAborted(send({ type: 'user_message', payload: { ...plan.body, thread_id: threadId, message_id: randomUUID() } }), operation.signal)
          const ping = () => {
            if (operation.signal.aborted || channelClosed) return
            Promise.resolve().then(() => send({ type: 'ping', payload: { timestamp: clock() } })).then(() => { if (!operation.signal.aborted && !channelClosed) pingTimer = setTimeout(ping, 25000) }, () => expire('AWS_QUICK_UPSTREAM'))
          }
          pingTimer = setTimeout(ping, 25000)
          continue
        }
        if (!messageSent && !['error', 'cancelled'].includes(item.type)) fail('AWS_QUICK_HANDSHAKE_REQUIRED')
        if (item.type === 'token-usage') yield event({ type: 'usage', usage: tokenUsageSnapshot(item.tokens, context.accountRef, clock()) })
        else { if (['finish', 'error', 'cancelled'].includes(item.type)) terminal = true; yield event(item) }
        if (terminal) break
      }
    } catch (error) {
      if (!sequence) yield event({ type: 'start', payload: { providerId: PACKAGE_ID } })
      if (timedOut) yield event({ type: 'error', error: safeFailure({ code: timedOut }) })
      else if (operation?.signal.aborted || context?.signal?.aborted) yield event({ type: 'cancelled', reason: 'AWS_QUICK_CANCELLED' })
      else yield event({ type: 'error', error: safeFailure(error) })
    } finally {
      clearTimeout(handshakeTimer); clearTimeout(turnTimer); clearTimeout(pingTimer)
      operation?.signal.removeEventListener('abort', onCancel)
      if (!terminal || operation?.signal.aborted) await stop()
      operation?.controller.abort()
      await closeChannel(); operation?.dispose()
    }
  }
  return {
    adapter, requestProfiles: clone(REQUEST_PROFILES), credentialBindings: clone(CREDENTIAL_BINDINGS), providerDescriptor: clone(providerDescriptor),
    services: { execute, read: { methods: { 'models.list': listModels, 'models.refresh': listModels, 'usage.read': readUsage } } },
    integrationStatus: { providerApi: 'ofm-provider-api/3', responseProtocol: 'aws-quick-eventstream/1', productionRegistration: 'NOT_RUN', realUpstream: 'NOT_RUN', credentialCheck: 'deferred-until-upstream-request', transport: 'REQUIRES_CREDENTIAL_BOUND_WEBSOCKET_PORT', refresh: 'host-vault adapter refresh; no automatic retry of user turns' },
    async close() { closed = true; for (const controller of operations) controller.abort(); rotated.clear(); renewals.clear() },
  }
}
