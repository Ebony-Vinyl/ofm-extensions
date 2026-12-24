import { ID, ORIGIN, CHAT_PATH, descriptor, models, modelsFromPayload, dataOf, prepareRequest, responseEvents, usageFromPayload } from './protocol.mjs'
import { clone, fail, secret, record, accountKey, scoped, assertKeys, authScope, createHostRuntime, executeStream, errorOf } from './runtime.mjs'
const bodyBinding = (secret, path) => ({ target: 'body', path: [path], secret })
export const CREDENTIAL_BINDINGS = [{ target: 'header', name: 'authorization', secret: 'accessToken', prefix: 'Bearer ' }]
const clientHeaders = {
  'x-lobsterai-client-version': '2026.11.16',
  'x-lobsterai-client-capabilities': 'virtual-models-v1,kimi-k3-agentic-v1,thinking-level-control-v1,upstream-error-details-v1,context-window-selection-v1',
}
const attribution = { keyfrom: 'magpie', firstKeyfrom: 'magpie', latestKeyfrom: 'magpie', version: '2026.11.16' }
function profiles() {
  const row = (path, method, credentialBindings = CREDENTIAL_BINDINGS) => ({ providerId: ID, origin: ORIGIN, path, method, staticHeaders: { ...clientHeaders, accept: 'application/json', ...(method === 'POST' ? { 'content-type': 'application/json' } : {}) }, credentialBindings: clone(credentialBindings) })
  return {
    'lobsterai.exchange': row('/api/auth/exchange', 'POST', [bodyBinding('authCode', 'authCode')]),
    'lobsterai.refresh': row('/api/auth/refresh', 'POST', [bodyBinding('refreshToken', 'refreshToken')]),
    'lobsterai.models': { ...row('/api/models/available', 'GET'), queryValues: { keyfrom: 'magpie' } },
    'lobsterai.quota': { ...row('/api/user/quota', 'GET'), queryValues: { keyfrom: 'magpie' } },
    'lobsterai.profile': { ...row('/api/user/profile-summary', 'GET'), queryValues: { keyfrom: 'magpie' } },
    'lobsterai.chat': { ...row(CHAT_PATH, 'POST'), staticHeaders: { ...clientHeaders, accept: 'text/event-stream', 'content-type': 'application/json' }, headers: { traceparent: {}, 'x-lobster-turn-id': {}, 'x-lobster-session-id': {} } },
  }
}
function callbackUri(value) {
  let url; try { url = new URL(value) } catch { fail('CALLBACK_URI_INVALID') }
  if (url.protocol !== 'http:' || url.hostname !== '127.0.0.1' || !url.port || url.pathname !== '/auth/callback' || url.search || url.hash || url.username || url.password) fail('CALLBACK_URI_INVALID')
  return url.href
}
function appendLogin(fields) { return 'https://lobsterai.youdao.com/portal#/login?' + new URLSearchParams(fields).toString() }
function credentialFrom(payload, oldRefresh) {
  const data = dataOf(payload)
  if (!record(data)) fail('AUTH_RESPONSE_INVALID')
  if (data.enterpriseContext || data.accountMode === 'enterprise') fail('ENTERPRISE_UNSUPPORTED')
  const accessToken = secret(data.accessToken), refreshToken = secret(data.refreshToken ?? oldRefresh)
  return { secrets: { accessToken, refreshToken } }
}
export function createLobsterAIHostServices({ authPorts = {}, clock = () => Date.now() } = {}) {
  if (typeof authPorts.bootstrapJson !== 'function') fail('BOOTSTRAP_PORT_REQUIRED')
  const runtime = createHostRuntime(), requestProfiles = profiles(), catalogs = new Map()
  let sequence = 0
  const key = context => JSON.stringify([accountKey(context.accountRef), context.credentialRef?.id ?? null, context.credentialRef?.revision ?? null])
  const bootstrap = async (name, body, signal, credential) => {
    try { return await authPorts.bootstrapJson({ endpointId: 'lobsterai.' + name, ...(body ? { body } : { query: { keyfrom: 'magpie' } }) }, { signal, credential, timeoutMs: 30000 }) }
    catch (error) { runtime.open(signal); const safe = errorOf(error); throw Object.assign(new Error(safe.code), safe) }
  }
  const adapter = {
    async begin(context) {
      runtime.open(context?.signal); authScope(context, ['browser', 'token'])
      return runtime.run(context.signal, async signal => {
        if (context.method.id === 'token') {
          assertKeys(context.input, ['accessToken', 'refreshToken'], 'AUTH_INPUT_INVALID')
          const accessToken = secret(context.input.accessToken), refreshToken = context.input.refreshToken ? secret(context.input.refreshToken) : null
          const credential = { secrets: { accessToken, ...(refreshToken ? { refreshToken } : {}) } }
          const catalog = await bootstrap('models', undefined, signal, credential)
          runtime.open(signal); modelsFromPayload(catalog, { packageId: ID, providerId: ID, accountId: 'bootstrap' })
          return { state: 'completed', credential }
        }
        assertKeys(context.input ?? {}, [], 'AUTH_INPUT_INVALID')
        if (typeof authPorts.prepareLoopback !== 'function' || typeof authPorts.authorizeLoopback !== 'function') fail('CALLBACK_PORT_REQUIRED')
        const prepared = await authPorts.prepareLoopback({ flowId: 'lobsterai-browser', transactionId: context.transactionId, callbackPath: '/auth/callback', callbackPorts: [0], callbackMethod: 'GET', responseFields: ['state', 'code', 'error'], requiredFields: ['state'], correlation: { field: 'state', value: context.nonce }, signal })
        runtime.open(signal)
        const redirect = new URL(callbackUri(prepared?.navigateUri))
        redirect.searchParams.set('return_to', appendLogin({ source: 'electron', electronLogin: 'success' }))
        const url = appendLogin({ source: 'electron', redirect_uri: redirect.href, state: context.nonce })
        const result = await authPorts.authorizeLoopback({ flowId: 'lobsterai-browser', transactionId: context.transactionId, authorizationUrl: url, navigateUri: prepared.navigateUri, expectedState: context.nonce, signal })
        runtime.open(signal)
        if (result?.state !== context.nonce || result.error || typeof result.code !== 'string' || !result.code) fail('CALLBACK_REJECTED')
        const payload = await bootstrap('exchange', clone(attribution), signal, { secrets: { authCode: secret(result.code) } })
        runtime.open(signal)
        const data = dataOf(payload), credential = credentialFrom(payload)
        return { state: 'completed', credential, ...(typeof data.user?.email === 'string' ? { label: data.user.email.slice(0, 128) } : {}) }
      })
    },
    async step(context) { runtime.open(context?.signal); fail('AUTH_RESTART_REQUIRED') },
    async refresh(context) {
      accountKey(context?.accountRef)
      return runtime.run(context.signal, async signal => {
        const rawRefresh = context.credential?.secrets?.refreshToken
        if (typeof rawRefresh !== 'string' || !rawRefresh) fail('REAUTH_REQUIRED')
        const refreshToken = secret(rawRefresh)
        const payload = await bootstrap('refresh', clone(attribution), signal, { secrets: { refreshToken } })
        runtime.open(signal); return credentialFrom(payload, refreshToken)
      })
    },
  }
  async function json(name, context, signal) {
    if (typeof context.transport?.requestJson !== 'function') fail('JSON_PORT_REQUIRED')
    const profile = requestProfiles['lobsterai.' + name]
    let answer
    try {
      answer = await context.transport.requestJson({ requestId: 'lobsterai-' + name + '-' + (++sequence), transport: 'http', url: profile.origin + profile.path + '?keyfrom=magpie', method: 'GET', credentialRef: clone(context.credentialRef) }, { signal, timeoutMs: 20000, retry: { maxAttempts: 1 } })
    } catch (error) {
      runtime.open(signal)
      const safe = errorOf(error)
      throw Object.assign(new Error(safe.code), safe, Number.isInteger(error?.status) ? { status: error.status } : {})
    }
    runtime.open(signal); dataOf(answer); return answer
  }
  async function list(input, context) {
    scoped(input, context)
    return runtime.run(context.signal, async signal => {
      const rows = modelsFromPayload(await json('models', context, signal), context.accountRef, clock())
      catalogs.set(key(context), clone(rows)); while (catalogs.size > 128) catalogs.delete(catalogs.keys().next().value)
      return rows
    })
  }
  async function usage(input, context) {
    scoped(input, context)
    return runtime.run(context.signal, async signal => {
      const quota = await json('quota', context, signal)
      let profile, partial = false
      try { profile = await json('profile', context, signal) }
      catch (error) { runtime.open(signal); if (error.code === 'LOBSTERAI_AUTH_REJECTED' || [401, 403].includes(error.status)) throw error; partial = true }
      const result = usageFromPayload(quota, context.accountRef, clock(), profile)
      if (partial) result.extensions = { campaignBalance: 'unknown', profileRead: 'failed' }
      return result
    })
  }
  function execute(request, context) {
    // Trace identifiers correlate calls; they are not credentials or OAuth state.
    const randomHex = length => Array.from({ length }, () => Math.floor(Math.random() * 16).toString(16)).join('')
    const trace = randomHex(32)
    const prepare = (input, call) => ({ ...prepareRequest(input, { ...call, catalogModels: catalogs.get(key(call)) ?? models }), headers: { traceparent: `00-${trace}-${randomHex(16)}-01`, 'x-lobster-turn-id': trace, ...(input.sessionId ? { 'x-lobster-session-id': input.sessionId.replace(/[^a-zA-Z0-9_.:-]/g, '_').slice(0, 128) } : {}) } })
    return executeStream(request, context, runtime, prepare, responseEvents)
  }
  return {
    adapter, requestProfiles, credentialBindings: clone(CREDENTIAL_BINDINGS), providerDescriptor: clone(descriptor), services: { execute, read: { methods: { 'models.list': list, 'models.refresh': list, 'usage.read': usage } } },
    integrationStatus: { providerApi: 'ofm-provider-api/3', realUpstream: 'NOT_RUN', productionRegistration: 'NOT_RUN', accountMode: 'personal-only' },
    async close() { runtime.close(); catalogs.clear() },
  }
}
