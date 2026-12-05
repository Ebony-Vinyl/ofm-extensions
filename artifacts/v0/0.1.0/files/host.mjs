import { PACKAGE_ID, VERSION, providerDescriptor } from './protocol.mjs'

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

/** Package-owned auth adapter; raw input is returned only to the host vault. */
export function createV0HostServices() {
  let closed = false
  const assertOpen = signal => {
    if (closed) fail('V0_HOST_CLOSED')
    if (signal?.aborted) fail('V0_CANCELLED')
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

  return Object.freeze({
    adapter,
    requestProfiles: clone(REQUEST_PROFILES),
    credentialBindings: clone(CREDENTIAL_BINDINGS),
    providerDescriptor: clone(providerDescriptor),
    services: Object.freeze({ read: Object.freeze({ methods: Object.freeze({}) }) }),
    integrationStatus: Object.freeze({
      providerApi: 'ofm-provider-api/3',
      responseProtocol: 'v0-private-chat/1',
      credentialCheck: 'deferred-until-upstream-request',
      productionRegistration: 'NOT_RUN',
    }),
    async close() { closed = true; },
  })
}
