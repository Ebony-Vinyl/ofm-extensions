import { PACKAGE_ID, PROVIDER_ID, VERSION, CLIENT_ID, HEADERS, authMethods, providerDescriptor, endpoints, normalizeDomain, parseModels, parseUsage, scope, fail, clone, record } from './protocol.mjs'
import { prepareDecision, normalizeDecisionReply } from './decision.mjs'
const inferenceBinding = [{ target: 'header', name: 'authorization', secret: 'copilotToken', prefix: 'Bearer ' }]
const exchangeBinding = [{ target: 'header', name: 'authorization', secret: 'githubToken', prefix: 'Bearer ' }]
const usageBinding = [{ target: 'header', name: 'authorization', secret: 'githubToken', prefix: 'token ' }]
const jsonHeaders = { ...HEADERS, accept: 'application/json' }
const decisionHeaders = { ...HEADERS, 'content-type': 'application/json', accept: 'application/json' }
function token(value) { if (typeof value !== 'string' || !value || value.length > 65536 || /[\u0000-\u0020\u007f]/.test(value)) fail('COPILOT_TOKEN_INVALID'); return value }
function payload(response) {
  if (!record(response)) fail('COPILOT_RESPONSE_INVALID')
  if (response.status >= 400) fail(response.status === 401 ? 'COPILOT_GITHUB_OAUTH_EXPIRED' : 'COPILOT_SEAT_OR_UPSTREAM_REFUSED')
  return Number.isInteger(response.status) && response.data !== undefined ? response.data : response
}
function readScope(input, context) {
  if (!record(input) || Object.keys(input).some(k => k !== 'accountRef') || scope(input.accountRef) !== scope(context?.accountRef) || context.packageId !== PACKAGE_ID || !/^[a-f0-9]{64}$/.test(context.artifactDigest ?? '') || !Number.isSafeInteger(context.expectedRevision) || context.expectedRevision < 1 || context.credentialRef?.revision !== context.expectedRevision || typeof context.credentialRef?.id !== 'string') fail('COPILOT_HOST_SCOPE_REQUIRED')
  return input.accountRef
}
export function createCopilotHostServices({ configuration = {}, authPorts = {}, clock = () => Date.now() } = {}) {
  const urls = endpoints(configuration.githubDomain ?? 'github.com')
  const modelCache = new Map()
  let closed = false
  const check = signal => { if (closed) fail('COPILOT_HOST_CLOSED'); if (signal?.aborted) fail('COPILOT_CANCELLED') }
  const time = () => { const value = clock(); if (!Number.isSafeInteger(value) || value < 0) fail('COPILOT_CLOCK_INVALID'); return value }
  const requestProfiles = {
    device: { origin: new URL(urls.device).origin, path: new URL(urls.device).pathname, method: 'POST', staticHeaders: { ...jsonHeaders, 'content-type': 'application/json' }, credentialBindings: [] },
    oauth: { origin: new URL(urls.oauth).origin, path: new URL(urls.oauth).pathname, method: 'POST', staticHeaders: { ...jsonHeaders, 'content-type': 'application/json' }, credentialBindings: [] },
    exchange: { origin: new URL(urls.exchange).origin, path: new URL(urls.exchange).pathname, method: 'GET', staticHeaders: jsonHeaders, credentialBindings: exchangeBinding },
    models: { origin: urls.inference, path: '/models', method: 'GET', staticHeaders: jsonHeaders, credentialBindings: inferenceBinding },
    usage: { origin: new URL(urls.usage).origin, path: new URL(urls.usage).pathname, method: 'GET', staticHeaders: jsonHeaders, credentialBindings: usageBinding },
    systemone: { providerId: PROVIDER_ID, origin: urls.inference, path: '/v1/systemone', method: 'POST', staticHeaders: decisionHeaders, credentialBindings: inferenceBinding },
    decisions: { providerId: PROVIDER_ID, origin: urls.inference, path: '/v1/decisions', method: 'POST', staticHeaders: decisionHeaders, credentialBindings: inferenceBinding },
    ...Object.fromEntries([['chat', '/chat/completions'], ['responses', '/responses']].map(([id, path]) => [id, { origin: urls.inference, path, method: 'POST', staticHeaders: { ...HEADERS, 'content-type': 'application/json', 'openai-intent': 'conversation-edits' }, headers: { accept: { enum: ['application/json', 'text/event-stream'] }, 'x-initiator': { enum: ['agent', 'user'] }, 'copilot-vision-request': { enum: ['true'] } }, credentialBindings: inferenceBinding }])),
  }
  async function bootstrap(url, method, body, credential, credentialBindings, signal) {
    check(signal); if (typeof authPorts.bootstrapJson !== 'function') fail('COPILOT_BOOTSTRAP_PORT_REQUIRED')
    try {
      const response = await authPorts.bootstrapJson({ requestId: 'copilot-auth', transport: 'http', url, method, headers: { ...jsonHeaders, ...(method === 'POST' ? { 'content-type': 'application/json' } : {}) }, ...(body ? { body: clone(body) } : {}) }, { signal, timeoutMs: 15000, redirect: 'error', ...(credential ? { credential: clone(credential), credentialBindings: clone(credentialBindings) } : {}) })
      check(signal); return payload(response)
    } catch (error) {
      if (signal?.aborted) fail('COPILOT_CANCELLED')
      if (error?.status === 401) fail('COPILOT_GITHUB_OAUTH_EXPIRED')
      if (error?.status >= 400) fail('COPILOT_SEAT_OR_UPSTREAM_REFUSED')
      if (typeof error?.code === 'string' && error.code.startsWith('COPILOT_')) throw error
      fail('COPILOT_AUTH_TRANSPORT_FAILED')
    }
  }
  async function exchange(githubToken, signal) {
    const result = await bootstrap(urls.exchange, 'GET', null, { secrets: { githubToken: token(githubToken) } }, exchangeBinding, signal)
    const expiresAt = result.expires_at * 1000
    if (!Number.isSafeInteger(expiresAt) || expiresAt <= time()) fail('COPILOT_INFERENCE_EXPIRY_INVALID')
    return { secrets: { githubToken, copilotToken: token(result.token), githubDomain: urls.domain }, expiresAt }
  }
  const authContext = context => {
    check(context?.signal)
    if (!context || context.method?.id !== 'device-code' || !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(context.transactionId ?? '') || typeof context.nonce !== 'string' || context.nonce.length < 16) fail('COPILOT_AUTH_CONTEXT_INVALID')
  }
  const waiting = state => ({ state: 'waiting', privateState: state, presentation: { verificationUrl: state.verificationUrl, userCode: state.userCode, pollAfterMs: Math.max(0, state.nextPollAt - time()), expiresAt: state.expiresAt } })
  const adapter = {
    async begin(context) {
      authContext(context); const input = context.input ?? {}
      if (!record(input) || Object.keys(input).some(k => k !== 'enterpriseUrl')) fail('COPILOT_AUTH_INPUT_INVALID')
      if (input.enterpriseUrl !== undefined && normalizeDomain(input.enterpriseUrl) !== urls.domain) fail('COPILOT_DEPLOYMENT_NOT_CONFIGURED')
      const result = await bootstrap(urls.device, 'POST', { client_id: CLIENT_ID, scope: 'read:user' }, null, [], context.signal)
      const verification = new URL(result.verification_uri ?? 'https://invalid.test')
      if (verification.origin !== `https://${urls.domain}` || verification.username || verification.password || typeof result.user_code !== 'string' || !result.user_code || result.user_code.length > 128 || /[\u0000-\u001f]/.test(result.user_code) || !Number.isFinite(result.expires_in) || result.expires_in <= 0 || result.expires_in > 1800) fail('COPILOT_DEVICE_RESPONSE_INVALID')
      const intervalMs = Math.max(1000, Math.min(60000, Number.isFinite(result.interval) && result.interval > 0 ? result.interval * 1000 : 5000))
      return waiting({ transactionId: context.transactionId, nonce: context.nonce, domain: urls.domain, deviceCode: token(result.device_code), verificationUrl: verification.href, userCode: result.user_code, intervalMs, nextPollAt: time() + intervalMs, expiresAt: time() + result.expires_in * 1000 })
    },
    async step(context) {
      authContext(context); const state = context.privateState
      if (!record(state) || state.transactionId !== context.transactionId || state.nonce !== context.nonce || state.domain !== urls.domain) fail('COPILOT_AUTH_CORRELATION_INVALID')
      if (!Number.isSafeInteger(state.expiresAt) || time() >= state.expiresAt) fail('COPILOT_DEVICE_EXPIRED')
      if (!Number.isSafeInteger(state.nextPollAt) || !Number.isSafeInteger(state.intervalMs)) fail('COPILOT_DEVICE_STATE_INVALID')
      if (time() < state.nextPollAt) return waiting(clone(state))
      const result = await bootstrap(urls.oauth, 'POST', { client_id: CLIENT_ID, device_code: token(state.deviceCode), grant_type: 'urn:ietf:params:oauth:grant-type:device_code' }, null, [], context.signal)
      if (result.access_token) return { state: 'completed', credential: await exchange(token(result.access_token), context.signal) }
      if (result.error === 'authorization_pending' || result.error === 'slow_down') {
        const intervalMs = state.intervalMs + (result.error === 'slow_down' ? 5000 : 0)
        return waiting({ ...state, intervalMs, nextPollAt: time() + intervalMs })
      }
      fail(result.error === 'expired_token' ? 'COPILOT_DEVICE_EXPIRED' : result.error === 'access_denied' ? 'COPILOT_DEVICE_DENIED' : 'COPILOT_DEVICE_RESPONSE_INVALID')
    },
    async refresh(context) {
      check(context?.signal); const old = context?.credential?.secrets
      if (!old?.githubToken || old.githubDomain !== urls.domain) fail('COPILOT_CREDENTIAL_DEPLOYMENT_MISMATCH')
      return exchange(old.githubToken, context.signal)
    },
  }
  const modelKey = context => scope(context.accountRef) + ':' + context.credentialRef.id + ':' + context.credentialRef.revision
  async function models(input, context) {
    check(context?.signal); const ref = readScope(input, context)
    if (typeof context.transport?.requestJson !== 'function') fail('COPILOT_TRANSPORT_REQUIRED')
    const key = modelKey(context), cached = modelCache.get(key)
    try {
      const response = await context.transport.requestJson({ requestId: context.requestId ?? 'copilot-models', transport: 'http', url: `${urls.inference}/models`, method: 'GET', headers: jsonHeaders, credentialRef: clone(context.credentialRef) }, { signal: context.signal, timeoutMs: 15000, maxJsonBytes: 2097152, retry: { maxAttempts: 1 } })
      check(context.signal)
      const list = parseModels(payload(response), ref, urls.domain)
      modelCache.set(key, { at: time(), models: clone(list) })
      while (modelCache.size > 64) modelCache.delete(modelCache.keys().next().value)
      return clone(list)
    } catch (error) {
      if (context.signal?.aborted) fail('COPILOT_CANCELLED')
      if (cached && !(error?.status === 401 || error?.code === 'COPILOT_GITHUB_OAUTH_EXPIRED' || error?.code === 'COPILOT_CANCELLED' || error?.code === 'COPILOT_HOST_CLOSED')) return clone(cached.models)
      throw error
    }
  }
  const methods = {
    async 'models.list'(input, context) { return models(input, context) },
    async 'models.refresh'(input, context) { return models(input, context) },
    async 'usage.read'(input, context) {
      check(context?.signal); const ref = readScope(input, context)
      if (typeof context.transport?.requestJson !== 'function') fail('COPILOT_TRANSPORT_REQUIRED')
      try {
        const response = await context.transport.requestJson({ requestId: context.requestId ?? 'copilot-usage', transport: 'http', url: urls.usage, method: 'GET', headers: jsonHeaders, credentialRef: clone(context.credentialRef) }, { signal: context.signal, timeoutMs: 15000, maxJsonBytes: 1048576, retry: { maxAttempts: 1 } })
        check(context.signal); return parseUsage(payload(response), ref, time())
      } catch (error) {
        if (context.signal?.aborted) fail('COPILOT_CANCELLED')
        const code = error?.status === 401 || error?.code === 'COPILOT_GITHUB_OAUTH_EXPIRED' ? 'COPILOT_GITHUB_OAUTH_EXPIRED' : 'COPILOT_USAGE_READ_FAILED'
        return { ...parseUsage({}, ref, time()), state: 'error', error: { code, message: code, stage: 'usage', retryable: code !== 'COPILOT_GITHUB_OAUTH_EXPIRED' } }
      }
    },
  }
  async function beforeRequest(input, context) {
    check(context?.signal); const ref = readScope(input, context)
    if (typeof authPorts.withCredential !== 'function' || typeof authPorts.refreshAccount !== 'function') fail('COPILOT_REFRESH_PORT_REQUIRED')
    let refresh
    try {
      refresh = await authPorts.withCredential(ref, ({ credential }) => {
        if (credential?.secrets?.githubDomain !== urls.domain) fail('COPILOT_CREDENTIAL_DEPLOYMENT_MISMATCH')
        return !Number.isSafeInteger(credential.expiresAt) || credential.expiresAt - time() <= 300000
      }, { signal: context.signal, expectedRevision: context.expectedRevision, credentialRef: clone(context.credentialRef) })
    } catch (error) { if (error?.code !== 'AUTH_ACCOUNT_UNAVAILABLE') throw error; refresh = true }
    if (!refresh) return null
    return authPorts.refreshAccount(ref, { signal: context.signal, expectedRevision: context.expectedRevision })
  }
  function decisionError(error) {
    if (error?.code === 'COPILOT_CANCELLED' || error?.code === 'COPILOT_GITHUB_OAUTH_EXPIRED' || error?.code === 'COPILOT_REFRESH_PORT_REQUIRED') throw error
    if (error?.status === 401) fail('COPILOT_DECISION_UNAUTHORIZED', 401)
    if (error?.status === 429) fail('COPILOT_DECISION_RATE_LIMITED', 429)
    if (Number.isInteger(error?.status) && error.status >= 400) fail('COPILOT_DECISION_REFUSED', error.status)
    if (typeof error?.code === 'string' && error.code.startsWith('COPILOT_')) throw error
    fail('COPILOT_DECISION_TRANSPORT_FAILED')
  }
  function decisionReply(response) {
    if (record(response) && Number.isInteger(response.status)) {
      if (response.status >= 400) decisionError({ status: response.status })
      if (Object.prototype.hasOwnProperty.call(response, 'data')) return response.data
    }
    return response
  }
  function decisionPlan(request, prepared, context) {
    return { requestId: request.requestId, transport: 'http', url: urls.inference + prepared.route.path, method: 'POST', headers: clone(decisionHeaders), body: clone(prepared.payload), credentialRef: clone(context.credentialRef) }
  }
  async function decisionCredential(context, strict = true) {
    if (typeof authPorts.withCredential !== 'function') fail('COPILOT_PRIVATE_CREDENTIAL_PORT_REQUIRED')
    const options = { signal: context.signal, ...(strict && context.expectedRevision ? { expectedRevision: context.expectedRevision } : {}), ...(strict && context.credentialRef ? { credentialRef: clone(context.credentialRef) } : {}) }
    const read = async readOptions => {
      const credential = await authPorts.withCredential(context.accountRef, ({ credential }) => clone(credential), readOptions)
      check(context.signal)
      if (!record(credential?.secrets)) fail('COPILOT_CREDENTIAL_INVALID')
      return credential
    }
    try { return await read(options) }
    catch (error) {
      if (error?.code !== 'AUTH_ACCOUNT_UNAVAILABLE') throw error
      if (typeof authPorts.refreshAccount !== 'function') fail('COPILOT_REFRESH_PORT_REQUIRED')
      await authPorts.refreshAccount(context.accountRef, { signal: context.signal, expectedRevision: context.expectedRevision })
      return read({ signal: context.signal })
    }
  }
  async function askDecision(request, prepared, context, credential) {
    check(context?.signal)
    const plan = decisionPlan(request, prepared, context)
    if (typeof authPorts.bootstrapJson === 'function' && typeof authPorts.withCredential === 'function') {
      const endpointId = prepared.route.wire === 'openai' ? 'decisions' : 'systemone'
      try {
        const reply = await authPorts.bootstrapJson({ endpointId, ...plan }, { credential, credentialBindings: clone(inferenceBinding), signal: context.signal, timeoutMs: 15000 })
        check(context.signal); return decisionReply(reply)
      } catch (error) { check(context.signal); decisionError(error) }
    }
    if (typeof context.requestJson !== 'function' && typeof context.transport?.requestJson !== 'function') fail('COPILOT_DECISION_PORT_REQUIRED')
    try {
      const reply = typeof context.requestJson === 'function'
        ? await context.requestJson(plan)
        : await context.transport.requestJson(plan, { signal: context.signal, timeoutMs: 15000, maxJsonBytes: 1048576, retry: { maxAttempts: 1 } })
      check(context.signal); return decisionReply(reply)
    } catch (error) { check(context.signal); decisionError(error) }
  }
  async function decisionCreate(request, context) {
    check(context?.signal)
    if (!record(request) || request.kind !== 'decision') fail('COPILOT_OPERATION_UNAVAILABLE')
    const ref = readScope({ accountRef: request.accountRef }, context)
    if (typeof request.requestId !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(request.requestId)) fail('COPILOT_DECISION_REQUEST_INVALID')
    const prepared = prepareDecision(request.modelId ?? (record(request.input) ? request.input.model : undefined), request.input)
    const viaBootstrap = typeof authPorts.bootstrapJson === 'function' && typeof authPorts.withCredential === 'function'
    let credential = viaBootstrap ? await decisionCredential(context) : null, reply
    try { reply = await askDecision(request, prepared, context, credential) }
    catch (error) {
      if (error?.code !== 'COPILOT_DECISION_UNAUTHORIZED') throw error
      if (typeof authPorts.refreshAccount !== 'function') fail('COPILOT_REFRESH_PORT_REQUIRED')
      const summary = await authPorts.refreshAccount(ref, { signal: context.signal, expectedRevision: context.expectedRevision })
      check(context.signal)
      if (viaBootstrap) {
        credential = await decisionCredential(context, false)
        try { reply = await askDecision(request, prepared, context, credential) }
        catch (retryError) { if (retryError?.code === 'COPILOT_DECISION_UNAUTHORIZED') fail('COPILOT_DECISION_UNAUTHORIZED', 401); throw retryError }
      } else {
        const nextRef = summary?.credential ?? summary?.credentialRef ?? context.credentialRef
        const plan = { ...decisionPlan(request, prepared, context), credentialRef: clone(nextRef) }
        if (typeof context.requestJson !== 'function' && typeof context.transport?.requestJson !== 'function') fail('COPILOT_DECISION_PORT_REQUIRED')
        try {
          const retryReply = typeof context.requestJson === 'function'
            ? await context.requestJson(plan)
            : await context.transport.requestJson(plan, { signal: context.signal, timeoutMs: 15000, maxJsonBytes: 1048576, retry: { maxAttempts: 1 } })
          check(context.signal); reply = decisionReply(retryReply)
        } catch (retryError) { check(context.signal); decisionError(retryError) }
      }
    }
    check(context.signal)
    return { state: 'succeeded', output: normalizeDecisionReply(reply, prepared) }
  }
  const operations = { kinds: ['decision'], adapter: { create: decisionCreate } }
  return Object.freeze({ contract: 'ofm-copilot-host/1', packageId: PACKAGE_ID, version: VERSION, providerDescriptor: clone(providerDescriptor), authMethods: clone(authMethods), adapter, requestProfiles, credentialBindings: clone(inferenceBinding), requiredNetworkOrigins: [...new Set([`https://${urls.domain}`, new URL(urls.exchange).origin, urls.inference])], operations, services: { read: { methods }, beforeRequest }, async close() { closed = true; modelCache.clear() } })
}
