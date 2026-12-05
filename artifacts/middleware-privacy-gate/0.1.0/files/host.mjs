import { ID, VERSION, record, fail, createPrivacyGateHandlers } from './protocol.mjs'

export function createPrivacyGateHostServices(ports = {}) {
  if (!record(ports.configuration)) fail('PRIVACY_GATE_CONFIGURATION_REQUIRED')
  const handlers = createPrivacyGateHandlers(ports.configuration)
  let closed = false
  return Object.freeze({
    adapter: null, requestProfiles: {}, credentialBindings: [], providerDescriptor: null,
    services: Object.freeze({ hooks: Object.freeze({ async handle(event, context = {}) {
      if (closed) fail('PRIVACY_GATE_HOST_CLOSED')
      return handlers['egress-gate'].handle(event, context)
    } }) }),
    integrationStatus: Object.freeze({ packageId: ID, version: VERSION, realUpstream: 'NOT_RUN', productionRegistration: 'NOT_RUN', network: 'not-required', hook: 'messages', finalProviderCheck: 'NOT_READY: requires trusted resolved provider/model at egress; absent evidence never exempts binary', textMasking: 'not-provided' }),
    async close() { closed = true },
  })
}
