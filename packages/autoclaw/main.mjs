import { FALLBACK_MODELS, PACKAGE_ID, PROVIDERS, VERSION, modelDescriptor, provider, shapeChatBody } from './protocol.mjs'

const clone = value => structuredClone(value)
const fail = code => { throw Object.assign(new Error(code), { code }) }
const CHECKIN_ACTION = Object.freeze({ id: 'checkin', label: 'Daily check-in', kind: 'checkin', inputSchema: { type: 'object', properties: {} }, outputSchema: { type: 'object', properties: {} }, idempotent: true, reentrant: false, sideEffects: ['daily-checkin', 'campaign-account-activity'], requiredCapabilities: ['private-provider-services'] })

function methodsFor(providerId) {
  const config = PROVIDERS[providerId]
  return config.authKind === 'sms'
    ? [{ id: 'sms', label: 'Mainland China SMS code', kind: 'form', inputSchema: { type: 'object', properties: { phone: { type: 'string', minLength: 11, maxLength: 11 } }, required: ['phone'] }, resumable: false, expiresInMs: 600000, scopes: ['network'], extensions: { countryCode: '+86' } }]
    : ['google', 'zai'].map(vendor => ({ id: `${vendor}-oauth`, label: `${vendor === 'zai' ? 'z.ai' : 'Google'} browser sign-in`, kind: 'browser', inputSchema: { type: 'object', properties: {} }, resumable: false, expiresInMs: 600000, scopes: ['network', 'browser', 'presentation'], extensions: { vendor } }))
}

function descriptor(providerId) {
  const p = provider(providerId)
  return {
    packageId: PACKAGE_ID, version: VERSION,
    providers: [{
      id: providerId, name: providerId === 'autoclaw-cn' ? 'AutoClaw China' : 'AutoClaw International',
      regions: [providerId === 'autoclaw-cn' ? 'cn' : 'international'], plans: [], operationKinds: ['chat'],
      authMethods: methodsFor(providerId), actions: [clone(CHECKIN_ACTION)], models: [], requiredCapabilities: ['private-provider-services'],
      optionalCapabilities: providerId === 'autoclaw' ? ['browser', 'presentation'] : [],
      evidence: { version: VERSION, source: 'frozen AutoClaw protocol review', verifiedAt: null, evidenceRef: null },
      extensions: { chatOrigin: p.origin, modelCatalog: 'dynamic-per-account', accountScope: 'provider-and-account' },
    }],
    contributes: { providers: [{ id: providerId, name: providerId === 'autoclaw-cn' ? 'AutoClaw China' : 'AutoClaw International', regions: [providerId === 'autoclaw-cn' ? 'cn' : 'international'], plans: [], operationKinds: ['chat'], authMethods: methodsFor(providerId), actions: [clone(CHECKIN_ACTION)], models: [], requiredCapabilities: ['private-provider-services'], optionalCapabilities: providerId === 'autoclaw' ? ['browser', 'presentation'] : [], extensions: {} }] },
  }
}

function safeInput(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) fail('AUTOCLAW_INVALID_REQUEST')
  return input
}
function requestModel(providerId, requested) {
  const value = typeof requested === 'string' ? requested : ''
  const prefix = `${providerId}/`
  const id = value.startsWith(prefix) ? value.slice(prefix.length) : value
  if (!id || id.length > 256 || /[\u0000-\u001f\u007f]/.test(id)) fail('AUTOCLAW_MODEL_ID_INVALID')
  return id
}
function requestEnvelope(input, context, providerId) {
  const requestId = input.requestId ?? context?.requestId
  const accountRef = context?.accountRef
  if (!accountRef || accountRef.packageId !== PACKAGE_ID || accountRef.providerId !== providerId) fail('AUTOCLAW_ACCOUNT_SCOPE_MISMATCH')
  if (typeof requestId !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(requestId)) fail('AUTOCLAW_REQUEST_ID_INVALID')
  return { requestId, accountRef }
}
function prepareChat(providerId, input, context) {
  const value = safeInput(input)
  const { requestId, accountRef } = requestEnvelope(value, context, providerId)
  const payload = value.input && typeof value.input === 'object' ? value.input : value
  if (!Array.isArray(payload.messages)) fail('AUTOCLAW_CHAT_MESSAGES_REQUIRED')
  const model = requestModel(providerId, payload.model ?? value.modelId)
  const body = shapeChatBody({ ...clone(payload), model })
  const streaming = body.stream === true
  const p = provider(providerId)
  const credentialRef = value.extensions?.ofmCredentialRef ?? context.credentialRef
  if (!credentialRef || !Number.isSafeInteger(credentialRef.revision)) fail('AUTOCLAW_CREDENTIAL_REF_REQUIRED')
  return {
    requestId, transport: streaming ? 'sse' : 'http', url: `${p.origin}${p.chatPath}`, method: 'POST',
    headers: { accept: streaming ? 'text/event-stream' : 'application/json', 'content-type': 'application/json', 'x-request-model': model },
    body, credentialRef: clone(credentialRef), responseProtocol: 'openai-chat',
  }
}

export async function createPlugin({ contract, packageId, version } = {}) {
  if (!['ofm-native-mechanism/1', 'ofm-provider-api/3'].includes(contract) || packageId !== PACKAGE_ID || version !== VERSION) fail('AUTOCLAW_CONTRACT_MISMATCH')
  const providers = Object.create(null)
  for (const providerId of Object.keys(PROVIDERS)) {
    providers[providerId] = Object.freeze({
      describe: () => descriptor(providerId),
      'request.prepare': (input, context) => prepareChat(providerId, input, context),
      // This summary is a discovery baseline only. Actual access always comes
      // from host-scoped models.list/models.refresh; no static entitlement is
      // inferred from it.
      'models.fallback': (_input, context) => {
        const accountRef = context?.accountRef
        if (!accountRef || accountRef.packageId !== PACKAGE_ID || accountRef.providerId !== providerId) fail('AUTOCLAW_ACCOUNT_SCOPE_MISMATCH')
        return Object.entries(FALLBACK_MODELS[providerId]).map(([id, row]) => modelDescriptor(providerId, { id, ...row }, accountRef, { version: VERSION, source: 'frozen display baseline; not live entitlement', verifiedAt: null, evidenceRef: 'autoclaw-frozen-catalog-observation' }))
      },
    })
  }
  return Object.freeze({ providers: Object.freeze(providers) })
}

export { descriptor as describeProvider, prepareChat as prepareChatRequest }
