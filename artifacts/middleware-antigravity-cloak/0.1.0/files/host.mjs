import { ID, VERSION, descriptor, models, usage, prepareRequest, responseEvents, CREDENTIAL_BINDINGS, createAntigravityCloakHandlers, record, fail } from './protocol.mjs'

export function createAntigravityCloakHostServices(ports = {}) {
  if (!record(ports.configuration)) fail('CLOAK_CONFIGURATION_REQUIRED')
  const configuration = structuredClone(ports.configuration), handlers = createAntigravityCloakHandlers(configuration)
  let closed = false
  return Object.freeze({
    adapter: Object.freeze({ id: ID, version: VERSION, descriptor, models, usage, prepareRequest: (input, context) => prepareRequest(input, configuration, context), responseEvents }),
    requestProfiles: Object.freeze({}), credentialBindings: CREDENTIAL_BINDINGS, providerDescriptor: null,
    services: Object.freeze({ hooks: Object.freeze({ async handle(event, context = {}) {
      if (closed) fail('CLOAK_HOST_CLOSED')
      return handlers.cloak.handle(event, context)
    } }) }),
    integrationStatus: Object.freeze({ packageId: ID, version: VERSION, kind: 'enhancement', network: 'not-required', realUpstream: 'NOT_RUN', productionWiring: 'NOT_CONNECTED', requiredContext: 'trusted messages event at provider phase with protocol and final provider.account' }),
    async close() { closed = true },
  })
}
