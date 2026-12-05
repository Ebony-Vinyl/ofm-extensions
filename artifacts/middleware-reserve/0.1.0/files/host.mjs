import { PACKAGE_ID, VERSION, record, fail, createReserveTools } from './protocol.mjs'

export function createMiddlewareReserveHostServices(ports = {}) {
  if (!record(ports) || !record(ports.configuration)) fail('RESERVE_CONFIGURATION_REQUIRED')
  let session = createReserveTools(ports.configuration)
  return Object.freeze({
    adapter: null,
    requestProfiles: Object.freeze({}),
    credentialBindings: Object.freeze([]),
    providerDescriptor: null,
    services: Object.freeze({ tools: Object.freeze({ async call(request, context = {}) {
      if (session === null) fail('RESERVE_CLOSED')
      if (!record(request) || request.toolId !== 'order') fail('RESERVE_TOOL_UNKNOWN')
      return session.tools.order.call({ input: request.input }, context)
    } }) }),
    integrationStatus: Object.freeze({ packageId: PACKAGE_ID, version: VERSION, kind: 'enhancement', realUpstream: 'NOT_RUN', productionRegistration: 'NOT_CONNECTED', routingStrategies: 'NOT_SUPPORTED', network: 'not-required' }),
    async close() {
      if (session !== null) session.cleanup()
      session = null
    },
  })
}
