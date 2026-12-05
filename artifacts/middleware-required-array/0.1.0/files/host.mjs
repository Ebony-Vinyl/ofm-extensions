import { ID, VERSION, record, fail, createRequiredArrayHandlers } from './protocol.mjs'

export function createRequiredArrayHostServices(ports = {}) {
  if (!record(ports.configuration)) fail('REQUIRED_ARRAY_CONFIGURATION_REQUIRED')
  const handlers = createRequiredArrayHandlers(ports.configuration)
  let closed = false
  return Object.freeze({
    adapter: null, requestProfiles: {}, credentialBindings: [], providerDescriptor: null,
    services: Object.freeze({ hooks: Object.freeze({ async handle(event, context = {}) {
      if (closed) fail('REQUIRED_ARRAY_HOST_CLOSED')
      return handlers['fill-required'].handle(event, context)
    } }) }),
    integrationStatus: Object.freeze({ packageId: ID, version: VERSION, realUpstream: 'NOT_RUN', productionRegistration: 'NOT_RUN', network: 'not-required', hook: 'messages', streamParser: 'not-applicable' }),
    async close() { closed = true },
  })
}
