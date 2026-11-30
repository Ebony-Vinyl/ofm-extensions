import {
  API_MODELS_PATH, API_ORIGIN, CHAT_ORIGIN, CHAT_PATH, PACKAGE_ID, VERSION,
  authMethod, classifyChatFailure, parseModels, providerDescriptor, unknownUsage,
} from './protocol.mjs'

const HOST_CONTRACT = 'ofm-gumloop-host/1'
const clone = value => structuredClone(value)
const record = value => value !== null && typeof value === 'object' && !Array.isArray(value)
const fail = code => { throw Object.assign(new Error(code), { code }) }
function mapSharedStatus(status, adapters) {
  return [401, 403, 429].includes(status)
    ? adapters?.errors?.map?.(Object.assign(new Error('HTTP status'), { status }), { status })
    : null
}
const CREDENTIAL_BINDINGS = Object.freeze([
  Object.freeze({ target: 'header', name: 'authorization', secret: 'apiKey', prefix: 'Bearer ' }),
  Object.freeze({ target: 'header', name: 'x-auth-key', secret: 'userId' }),
])

const REQUEST_PROFILES = Object.freeze({
  models: Object.freeze({
    origin: API_ORIGIN, path: API_MODELS_PATH, method: 'GET',
    staticHeaders: Object.freeze({ accept: 'application/json' }),
    credentialBindings: CREDENTIAL_BINDINGS,
  }),
  chat: Object.freeze({
    origin: CHAT_ORIGIN, path: CHAT_PATH, method: 'POST',
    staticHeaders: Object.freeze({ 'content-type': 'application/json' }),
    headers: Object.freeze({ accept: Object.freeze({ enum: ['application/json', 'text/event-stream'] }) }),
    credentialBindings: CREDENTIAL_BINDINGS,
    responsePolicy: 'trusted-json-error-classifier',
  }),
})

function exact(value, allowed, required = []) {
  if (!record(value) || Object.keys(value).some(key => !allowed.includes(key)) || required.some(key => !Object.hasOwn(value, key))) fail('GUMLOOP_INVALID_INPUT')
  return value
}

function safeField(value, maxLength, required = false) {
  if (value === undefined && !required) return undefined
  if (typeof value !== 'string' || value.length < (required ? 1 : 0) || value.length > maxLength || /[\u0000-\u001f\u007f]/.test(value)) fail('GUMLOOP_AUTH_INPUT_INVALID')
  return value
}

function readContext(input, context) {
  exact(input, ['accountRef'], ['accountRef'])
  const ref = input.accountRef
  if (!record(context) || context.packageId !== PACKAGE_ID || !record(context.accountRef) ||
      context.accountRef.packageId !== PACKAGE_ID || context.accountRef.providerId !== ref?.providerId ||
      context.accountRef.accountId !== ref?.accountId || ref?.packageId !== PACKAGE_ID || ref?.providerId !== 'gumloop' ||
      !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(ref.accountId) ||
      !/^[a-f0-9]{64}$/.test(context.artifactDigest ?? '') || !Number.isSafeInteger(context.expectedRevision) ||
      context.expectedRevision < 1 || !record(context.credentialRef) || typeof context.credentialRef.id !== 'string' ||
      context.credentialRef.revision !== context.expectedRevision) fail('GUMLOOP_HOST_SCOPE_REQUIRED')
  return ref
}

function payloadOf(response, adapters) {
  if (!record(response)) fail('GUMLOOP_INVALID_RESPONSE')
  const status = response.status
  if (Number.isInteger(status) && status >= 400) {
    const shared = mapSharedStatus(status, adapters)
    const credentialFailure = ['AUTH_EXPIRED', 'PERMISSION_DENIED'].includes(shared?.code) || status === 401 || status === 403
    fail(credentialFailure ? 'GUMLOOP_CREDENTIAL_REJECTED' : 'GUMLOOP_UPSTREAM_REJECTED')
  }
  const payload = response.data ?? response.body ?? response
  if (!record(payload)) fail('GUMLOOP_MODEL_CATALOG_INVALID')
  return payload
}

function bootstrapPort(authPorts, plan, context, credential) {
  if (typeof authPorts.bootstrapJson !== 'function') fail('GUMLOOP_BOOTSTRAP_PORT_NOT_READY')
  return authPorts.bootstrapJson(plan, {
    signal: context.signal,
    ...(credential ? { credential: clone(credential), credentialBindings: clone(CREDENTIAL_BINDINGS) } : {}),
  })
}

function requestPlan(endpoint, requestId, credentialRef) {
  const profile = REQUEST_PROFILES[endpoint]
  const path = endpoint === 'models' ? API_MODELS_PATH : CHAT_PATH
  const origin = endpoint === 'models' ? API_ORIGIN : CHAT_ORIGIN
  return {
    requestId,
    transport: 'http',
    url: `${origin}${path}`,
    method: profile.method,
    headers: clone(profile.staticHeaders),
    ...(credentialRef ? { credentialRef: clone(credentialRef) } : {}),
  }
}

function accountForAuth(context) {
  return { packageId: PACKAGE_ID, providerId: 'gumloop', accountId: context.transactionId }
}

export function createGumloopHostServices({ authPorts = {}, adapters = {}, clock = () => Date.now() } = {}) {
  let closed = false
  const now = () => {
    if (closed) fail('GUMLOOP_HOST_CLOSED')
    if (typeof clock !== 'function') fail('GUMLOOP_CLOCK_NOT_READY')
    const value = clock()
    if (!Number.isSafeInteger(value) || value < 0) fail('GUMLOOP_CLOCK_INVALID')
    return value
  }
  const open = signal => {
    now()
    if (signal?.aborted) fail('GUMLOOP_CANCELLED')
  }

  const adapter = {
    async begin(context) {
      open(context?.signal)
      if (!record(context) || context.packageId !== PACKAGE_ID || context.providerId !== 'gumloop' ||
          context.method?.id !== authMethod.id || typeof context.transactionId !== 'string' ||
          !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(context.transactionId) ||
          typeof context.nonce !== 'string' || context.nonce.length < 16) fail('GUMLOOP_AUTH_CONTEXT_INVALID')
      const input = exact(context.input, ['apiKey', 'userId', 'email'], ['apiKey', 'userId'])
      const apiKey = safeField(input.apiKey, 65536, true)
      const userId = safeField(input.userId, 256, true)
      const email = safeField(input.email, 320)
      const credential = { secrets: { apiKey, userId, ...(email ? { accountEmail: email } : {}) } }
      const response = await bootstrapPort(authPorts, { endpointId: 'models' }, context, credential)
      open(context.signal)
      const payload = payloadOf(response, adapters)
      // Do not save credentials when the service rejects the key or presents an
      // empty/unsupported catalog. This is the source package's login check.
      parseModels(payload, accountForAuth(context), adapters.models?.normalize)
      return { state: 'completed', credential }
    },
    async step(context) {
      open(context?.signal)
      fail('GUMLOOP_AUTH_RESTART_REQUIRED')
    },
  }

  const readMethods = {
    async 'models.list'(input, context) {
      open(context?.signal)
      const accountRef = readContext(input, context)
      if (typeof context.transport?.requestJson !== 'function') fail('GUMLOOP_TRANSPORT_NOT_READY')
      try {
        const payload = await context.transport.requestJson(requestPlan('models', context.requestId, context.credentialRef), {
          signal: context.signal, timeoutMs: 20000, maxJsonBytes: 2 * 1024 * 1024, retry: { maxAttempts: 1 },
        })
        open(context.signal)
        return parseModels(payload, accountRef, adapters.models?.normalize)
      } catch (error) {
        if (context.signal?.aborted || error?.code === 'CANCELLED') fail('GUMLOOP_CANCELLED')
        const status = error?.status
        const shared = mapSharedStatus(status, adapters)
        if (error?.code === 'GUMLOOP_MODEL_CATALOG_INVALID' || error?.code === 'GUMLOOP_NO_USABLE_MODELS') throw error
        fail(['AUTH_EXPIRED', 'PERMISSION_DENIED'].includes(shared?.code) || status === 401 || status === 403
          ? 'GUMLOOP_CREDENTIAL_REJECTED' : 'GUMLOOP_MODEL_LIST_FAILED')
      }
    },
    async 'models.refresh'(input, context) { return readMethods['models.list'](input, context) },
    async 'usage.read'(input, context) {
      const accountRef = readContext(input, context)
      open(context.signal)
      // The pinned source explicitly says Gumloop exposes no balance endpoint.
      // A separate local estimate needs a completion-accounting hook absent in
      // the current provider host, so never substitute a fabricated zero.
      return unknownUsage(accountRef, now())
    },
  }

  return Object.freeze({
    contract: HOST_CONTRACT,
    packageId: PACKAGE_ID,
    version: VERSION,
    providerDescriptor: clone(providerDescriptor),
    authMethods: [clone(authMethod)],
    requestProfiles: clone(REQUEST_PROFILES),
    credentialBindings: clone(CREDENTIAL_BINDINGS),
    bootstrapProfiles: Object.freeze({ models: clone(REQUEST_PROFILES.models) }),
    adapter,
    services: { read: { methods: readMethods } },
    onHttpFailure({ endpointId, status, diagnostic, signal } = {}) {
      open(signal)
      if (endpointId !== 'chat' || !Number.isInteger(status) || status < 400 || status > 599) fail('GUMLOOP_HTTP_DIAGNOSTIC_INVALID')
      const shared = mapSharedStatus(status, adapters)
      const categoryCodes = {
        AUTH_EXPIRED: 'GUMLOOP_CHAT_FAILED',
        PERMISSION_DENIED: classifyChatFailure(status, diagnostic),
        RATE_LIMITED: 'GUMLOOP_CHAT_FAILED',
      }
      const providerCode = classifyChatFailure(status, diagnostic)
      const code = status === 402 || status === 403 && providerCode === 'GUMLOOP_CREDITS_EXHAUSTED'
        ? providerCode
        : categoryCodes[shared?.code] ?? providerCode
      return { code, status, retryable: false }
    },
    integrationStatus: Object.freeze({ authValidation: 'HOST_BOOTSTRAP_PORT_REQUIRED', liveAuth: 'NOT_RUN', usage: 'UNKNOWN_NO_GUMLOOP_BALANCE_ENDPOINT' }),
    async close() { closed = true },
  })
}

export { HOST_CONTRACT, REQUEST_PROFILES, CREDENTIAL_BINDINGS }
