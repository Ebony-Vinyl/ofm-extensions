import { API, PLATFORM, LOGIN, PACKAGE_ID, VERSION, authMethods, providerDescriptor, parseModels, parseUsage, fail, clone, record, scope } from './protocol.mjs'
const apiBinding = [{ target: 'header', name: 'authorization', secret: 'apiKey', prefix: 'Bearer ' }]
const consoleBinding = [{ target: 'header', name: 'authorization', secret: 'consoleToken', prefix: 'Bearer ' }]
const jsonHeaders = { accept: 'application/json' }
const consoleHeaders = { ...jsonHeaders, 'x-user-language': 'en-US' }
const consolePaths = { legacy: '/api/user/subscription', agent: '/api/user/agentplan/subscription', credits: '/api/user/agentplan/credits', balance: '/api/user/balance' }
export const REQUEST_PROFILES = {
  models: { origin: API, path: '/v1/models', method: 'GET', staticHeaders: jsonHeaders, credentialBindings: apiBinding },
  chat: { origin: API, path: '/v1/chat/completions', method: 'POST', staticHeaders: { 'content-type': 'application/json' }, headers: { accept: { enum: ['application/json', 'text/event-stream'] } }, credentialBindings: apiBinding },
  ...Object.fromEntries(Object.entries(consolePaths).map(([id, path]) => [id, { origin: PLATFORM, path, method: 'GET', staticHeaders: consoleHeaders, credentialBindings: consoleBinding }])),
  self: { origin: PLATFORM, path: '/api/user/self', method: 'GET', staticHeaders: consoleHeaders, credentialBindings: consoleBinding },
  agentReveal: { origin: PLATFORM, path: '/api/user/agentplan/key/reveal', method: 'POST', staticHeaders: { ...consoleHeaders, 'content-type': 'application/json' }, credentialBindings: consoleBinding },
  legacyReveal: { origin: PLATFORM, path: '/api/user/subscription/key/reveal', method: 'POST', staticHeaders: { ...consoleHeaders, 'content-type': 'application/json' }, credentialBindings: consoleBinding },
  tokens: { origin: PLATFORM, path: '/api/token', queryKeys: ['key_profile'], method: 'GET', staticHeaders: consoleHeaders, credentialBindings: consoleBinding },
  tokenKey: { origin: PLATFORM, path: '/api/token/{tokenId}/key', pathParams: { tokenId: { pattern: '^[0-9]{1,16}$' } }, method: 'POST', staticHeaders: { ...consoleHeaders, 'content-type': 'application/json' }, credentialBindings: consoleBinding },
}
function text(value, required = true) {
  if (typeof value !== 'string' || (required && !value.trim()) || value.length > 65536 || /[\u0000-\u001f\u007f]/.test(value)) fail('AGNES_AUTH_INPUT_INVALID')
  return value.trim()
}
function payload(response, adapters) {
  if (!record(response)) fail('AGNES_UPSTREAM_REJECTED')
  if (response.status >= 400) {
    const status = response.status
    const shared = [401, 403, 429].includes(status)
      ? adapters?.errors?.map?.(Object.assign(new Error('HTTP status'), { status }), { status })
      : null
    const credentialFailure = ['AUTH_EXPIRED', 'PERMISSION_DENIED'].includes(shared?.code) || status === 401 || status === 403
    fail(credentialFailure ? 'AGNES_CREDENTIAL_REJECTED' : 'AGNES_UPSTREAM_REJECTED')
  }
  return response.data !== undefined && Number.isInteger(response.status) ? response.data : response
}
function platformData(response, adapters) {
  const body = payload(response, adapters)
  if (body?.code === 401 || body?.code === 403) fail('AGNES_CONSOLE_REJECTED')
  if (body?.code === 404) return null
  if (body?.code !== 200) fail('AGNES_PLATFORM_RESPONSE_INVALID')
  return body.data ?? null
}
function readScope(input, context) {
  if (!record(input) || Object.keys(input).some(key => key !== 'accountRef') || scope(input.accountRef) !== scope(context?.accountRef) || context.packageId !== PACKAGE_ID || !/^[a-f0-9]{64}$/.test(context.artifactDigest ?? '') || !Number.isSafeInteger(context.expectedRevision) || context.expectedRevision < 1 || context.credentialRef?.revision !== context.expectedRevision || typeof context.credentialRef?.id !== 'string') fail('AGNES_HOST_SCOPE_REQUIRED')
  return input.accountRef
}
export function createAgnesHostServices({ authPorts = {}, adapters = {}, clock = () => Date.now() } = {}) {
  let closed = false
  const check = signal => { if (closed) fail('AGNES_HOST_CLOSED'); if (signal?.aborted) fail('AGNES_CANCELLED') }
  async function bootstrap(url, method, credential, bindings, signal) {
    check(signal); if (typeof authPorts.bootstrapJson !== 'function') fail('AGNES_BOOTSTRAP_PORT_REQUIRED')
    const response = await authPorts.bootstrapJson({ requestId: 'agnes-auth', transport: 'http', url, method, headers: url.startsWith(API + '/') ? jsonHeaders : { ...consoleHeaders, ...(method === 'POST' ? { 'content-type': 'application/json' } : {}) } }, { credential: clone(credential), credentialBindings: clone(bindings), signal, timeoutMs: 15000, redirect: 'error' })
    check(signal); return response
  }
  const validate = async (credential, signal) => {
    const body = payload(await bootstrap(`${API}/v1/models`, 'GET', credential, apiBinding, signal), adapters)
    const rows = parseModels(body, { packageId: PACKAGE_ID, providerId: PACKAGE_ID, accountId: 'auth' }, adapters.models?.normalize)
    if (!rows.length) fail('AGNES_NO_USABLE_MODELS')
    return credential
  }
  const adapter = {
    async begin(context) {
      check(context?.signal)
      if (!context || !authMethods.some(m => m.id === context.method?.id) || !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(context.transactionId ?? '') || typeof context.nonce !== 'string' || context.nonce.length < 16) fail('AGNES_AUTH_CONTEXT_INVALID')
      context = { ...context, input: context.input ?? {} }
      if (!record(context.input)) fail('AGNES_AUTH_INPUT_INVALID')
      let apiKey, consoleToken, keyProfile
      if (context.method.id === 'api-key') {
        if (Object.keys(context.input).some(k => !['apiKey', 'consoleToken', 'keyProfile'].includes(k))) fail('AGNES_AUTH_INPUT_INVALID')
        apiKey = text(context.input.apiKey); keyProfile = context.input.keyProfile ?? (/^(cpk|apk)-/i.test(apiKey) ? 'plan' : 'default')
        if (!['plan', 'default', 'enterprise'].includes(keyProfile)) fail('AGNES_KEY_PROFILE_INVALID')
        if (context.input.consoleToken) consoleToken = text(context.input.consoleToken).replace(/^Bearer\s+/i, '')
      } else {
        if (Object.keys(context.input).length) fail('AGNES_AUTH_INPUT_INVALID')
        if (typeof authPorts.authorizeBrowser !== 'function') fail('AGNES_BROWSER_PORT_REQUIRED')
        keyProfile = context.method.id.slice('browser-'.length)
        const result = await authPorts.authorizeBrowser({ packageId: PACKAGE_ID, transactionId: context.transactionId, nonce: context.nonce, url: LOGIN, allowedOrigins: ['https://platform.agnes-ai.com'], isolatedProfile: true, token: { storage: 'localStorage', key: 'token' }, timeoutMs: 300000, signal: context.signal })
        check(context.signal); consoleToken = text(result?.token).replace(/^Bearer\s+/i, '')
        const credential = { secrets: { consoleToken } }
        const platform = async (path, method = 'GET') => platformData(await bootstrap(`${PLATFORM}/api${path}`, method, credential, consoleBinding, context.signal), adapters)
        await platform('/user/self')
        if (keyProfile === 'plan') {
          const subscription = await platform('/user/agentplan/subscription')
          if (subscription) apiKey = (await platform('/user/agentplan/key/reveal', 'POST'))?.key
          if (!apiKey) apiKey = (await platform('/user/subscription/key/reveal', 'POST'))?.key
          if (!apiKey) apiKey = (await platform('/user/agentplan/key/reveal', 'POST'))?.key
        } else {
          const list = await platform(`/token?key_profile=${keyProfile}`)
          const active = list?.items?.find(item => item?.status === 1 && Number.isSafeInteger(item.id) && item.id > 0)
          if (!active) fail('AGNES_ACTIVE_KEY_NOT_FOUND')
          apiKey = (await platform(`/token/${active.id}/key`, 'POST'))?.key
        }
        apiKey = text(apiKey)
      }
      const credential = { secrets: { apiKey, keyProfile, ...(consoleToken ? { consoleToken } : {}) } }
      await validate(credential, context.signal)
      return { state: 'completed', credential }
    },
    async step(context) { check(context?.signal); fail('AGNES_AUTH_RESTART_REQUIRED') },
    async refresh(context) { check(context?.signal); if (!context?.credential?.secrets?.apiKey) fail('AGNES_CREDENTIAL_REQUIRED'); await validate(context.credential, context.signal); return clone(context.credential) },
  }
  const methods = {
    async 'models.list'(input, context) {
      check(context?.signal); const ref = readScope(input, context)
      if (typeof context.transport?.requestJson !== 'function') fail('AGNES_TRANSPORT_REQUIRED')
      const result = await context.transport.requestJson({ requestId: context.requestId ?? 'agnes-models', transport: 'http', url: `${API}/v1/models`, method: 'GET', headers: jsonHeaders, credentialRef: clone(context.credentialRef) }, { signal: context.signal, timeoutMs: 15000, maxJsonBytes: 2097152, retry: { maxAttempts: 1 } })
      check(context.signal); return parseModels(payload(result, adapters), ref, adapters.models?.normalize)
    },
    async 'models.refresh'(input, context) { return methods['models.list'](input, context) },
    async 'usage.read'(input, context) {
      check(context?.signal); const ref = readScope(input, context)
      if (typeof authPorts.withCredential !== 'function') fail('AGNES_PRIVATE_CREDENTIAL_PORT_REQUIRED')
      return authPorts.withCredential(ref, async ({ credential, signal }) => {
        check(signal)
        const empty = parseUsage({}, ref, clock())
        if (!credential?.secrets?.consoleToken) return { ...empty, extensions: { reason: 'CONSOLE_TOKEN_REQUIRED', apiCredentialKept: true } }
        const data = {}, failures = []
        const ids = credential.secrets.keyProfile === 'plan' ? ['legacy', 'agent'] : ['balance']
        const read = async id => {
          try { data[id] = platformData(await context.transport.requestJson({ requestId: context.requestId ?? `agnes-${id}`, transport: 'http', url: `${PLATFORM}${consolePaths[id]}`, method: 'GET', headers: consoleHeaders, credentialRef: clone(context.credentialRef) }, { signal, timeoutMs: 15000, maxJsonBytes: 1048576, retry: { maxAttempts: 1 } }), adapters) }
          catch (error) {
            if (signal?.aborted) fail('AGNES_CANCELLED')
            const status = error?.status
            const shared = [401, 403, 429].includes(status) ? adapters.errors?.map?.({ status }, { status }) : null
            failures.push(error?.code === 'AGNES_CONSOLE_REJECTED' || ['AUTH_EXPIRED', 'PERMISSION_DENIED'].includes(shared?.code) || status === 401 || status === 403
              ? 'AGNES_CONSOLE_REJECTED' : 'AGNES_USAGE_READ_FAILED')
          }
        }
        await Promise.all(ids.map(read)); if (data.agent) await read('credits'); check(signal)
        const result = parseUsage(data, ref, clock())
        if (failures.length) return { ...result, state: 'error', error: { code: failures[0], message: failures[0], stage: 'usage', retryable: false }, extensions: { apiCredentialKept: true } }
        return result
      }, { signal: context.signal, expectedRevision: context.expectedRevision, credentialRef: clone(context.credentialRef) })
    },
  }
  return Object.freeze({ contract: 'ofm-agnes-host/1', packageId: PACKAGE_ID, version: VERSION, providerDescriptor: clone(providerDescriptor), authMethods: clone(authMethods), adapter, requestProfiles: clone(REQUEST_PROFILES), credentialBindings: clone(apiBinding), services: { read: { methods } }, async close() { closed = true } })
}
