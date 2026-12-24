import { PACKAGE_ID, providerDescriptor, accountKey, usageFromBilling, billingFailure } from './protocol.mjs'

const ORIGIN = 'https://api.v0.dev'
const clone = value => structuredClone(value)
const fail = code => { throw Object.assign(new Error(code), { code }) }
const record = value => value !== null && typeof value === 'object' && !Array.isArray(value)
const ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/

export const CREDENTIAL_BINDINGS = Object.freeze([
  Object.freeze({ target: 'header', name: 'authorization', secret: 'apiKey', prefix: 'Bearer ' }),
])

export const REQUEST_PROFILES = Object.freeze({
  chat: Object.freeze({
    origin: ORIGIN,
    path: '/v1/chats',
    method: 'POST',
    staticHeaders: Object.freeze({ accept: 'application/json', 'content-type': 'application/json' }),
    credentialBindings: CREDENTIAL_BINDINGS,
  }),
  billing: Object.freeze({
    origin: ORIGIN,
    path: '/v1/user/billing',
    method: 'GET',
    staticHeaders: Object.freeze({ accept: 'application/json' }),
    credentialBindings: CREDENTIAL_BINDINGS,
  }),
})

function validateAuthContext(context) {
  if (!record(context) || context.packageId !== PACKAGE_ID || context.providerId !== PACKAGE_ID ||
      context.method?.id !== 'api-key' || typeof context.transactionId !== 'string' || !ID.test(context.transactionId) ||
      typeof context.nonce !== 'string' || context.nonce.length < 16) fail('V0_AUTH_CONTEXT_INVALID')
  if (context.signal?.aborted) fail('V0_CANCELLED')
  return context
}

function readApiKey(input) {
  if (!record(input) || Object.keys(input).some(key => key !== 'key') || typeof input.key !== 'string' ||
      !input.key.trim() || input.key.length > 65536 || /[\u0000-\u001f\u007f]/.test(input.key)) fail('V0_API_KEY_INVALID')
  return input.key
}

function credentialReference(context) {
  const ref = context?.credentialRef
  if (!record(ref) || typeof ref.id !== 'string' || !ref.id || !Number.isSafeInteger(ref.revision) || ref.revision < 1) {
    fail('V0_CREDENTIAL_REFERENCE_REQUIRED')
  }
  return clone(ref)
}

function abortable(promise, signal) {
  if (!signal) return promise
  if (signal.aborted) return Promise.reject(Object.assign(new Error('V0_CANCELLED'), { code: 'V0_CANCELLED' }))
  return new Promise((resolve, reject) => {
    const abort = () => { cleanup(); reject(Object.assign(new Error('V0_CANCELLED'), { code: 'V0_CANCELLED' })) }
    const cleanup = () => signal.removeEventListener('abort', abort)
    signal.addEventListener('abort', abort, { once: true })
    Promise.resolve(promise).then(value => { cleanup(); resolve(value) }, error => { cleanup(); reject(error) })
  })
}

/** Package-owned auth adapter; raw input is returned only to the host vault. */
export function createV0HostServices({ authPorts = {}, clock = () => Date.now() } = {}) {
  if (typeof clock !== 'function') fail('V0_CLOCK_INVALID')
  let closed = false
  const active = new Set()
  const now = () => {
    const value = clock()
    if (!Number.isSafeInteger(value) || value < 0) fail('V0_CLOCK_INVALID')
    return value
  }
  const assertOpen = signal => {
    if (closed) fail('V0_HOST_CLOSED')
    if (signal?.aborted) fail('V0_CANCELLED')
  }
  const linkedSignal = signal => {
    const controller = new AbortController()
    const abort = () => controller.abort()
    if (signal?.aborted) controller.abort()
    else signal?.addEventListener('abort', abort, { once: true })
    active.add(controller)
    return {
      signal: controller.signal,
      release() { active.delete(controller); signal?.removeEventListener('abort', abort) },
    }
  }

  const adapter = Object.freeze({
    async begin(context) {
      validateAuthContext(context)
      assertOpen(context.signal)
      const apiKey = readApiKey(context.input)
      assertOpen(context.signal)
      return { state: 'completed', credential: { secrets: { apiKey } } }
    },
    async step(context) {
      validateAuthContext(context)
      assertOpen(context.signal)
      fail('V0_AUTH_RESTART_REQUIRED')
    },
  })

  const account = (input, context) => {
    accountKey(input?.accountRef)
    if (!context?.accountRef || accountKey(context.accountRef) !== accountKey(input.accountRef)) fail('V0_ACCOUNT_SCOPE_MISMATCH')
    return input.accountRef
  }

  // usage reads v0's monthly and Gift billing; a failed read says so instead of showing a zero balance (#1969, #1978).
  async function usage(input, context) {
    const accountRef = account(input, context)
    assertOpen(context?.signal)
    if (typeof context.transport?.requestJson !== 'function') fail('V0_JSON_PORT_REQUIRED')
    const credentialRef = credentialReference(context)
    const profile = REQUEST_PROFILES.billing
    const job = linkedSignal(context.signal)
    let response
    try {
      response = await abortable(context.transport.requestJson({
        requestId: 'v0-billing',
        transport: 'http',
        url: ORIGIN + profile.path,
        method: profile.method,
        headers: clone(profile.staticHeaders),
        credentialRef,
      }, { signal: job.signal, timeoutMs: 15000, retry: { maxAttempts: 1 }, maxJsonBytes: 1048576 }), job.signal)
      assertOpen(context?.signal)
    } catch (error) {
      assertOpen(context?.signal)
      if (error?.code === 'V0_CANCELLED' || error?.code === 'CANCELLED') throw error
      return billingFailure(accountRef, Number.isInteger(error?.status) ? error.status : 0, now())
    } finally {
      job.release()
    }
    const status = Number.isInteger(response?.status) ? response.status : 200
    if (status < 200 || status >= 300) return billingFailure(accountRef, status, now())
    const billing = record(response) && typeof response.billingType === 'string'
      ? response
      : record(response?.data) ? response.data : record(response?.body) ? response.body : response
    try { return usageFromBilling(billing, accountRef, now()) } catch (error) { assertOpen(context?.signal); return billingFailure(accountRef, 0, now()) }
  }

  return Object.freeze({
    adapter,
    requestProfiles: clone(REQUEST_PROFILES),
    credentialBindings: clone(CREDENTIAL_BINDINGS),
    providerDescriptor: clone(providerDescriptor),
    services: Object.freeze({ read: Object.freeze({ methods: Object.freeze({ 'usage.read': usage }) }) }),
    integrationStatus: Object.freeze({
      providerApi: 'ofm-provider-api/3',
      responseProtocol: 'v0-private-chat/1',
      credentialCheck: 'deferred-until-upstream-request',
      productionRegistration: 'NOT_RUN',
      usage: 'GET /v1/user/billing monthly and Gift credits; live NOT_RUN',
    }),
    async close() {
      closed = true
      for (const controller of active) controller.abort()
      active.clear()
    },
  })
}
