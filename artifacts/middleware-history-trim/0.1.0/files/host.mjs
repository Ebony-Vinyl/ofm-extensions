import { PACKAGE_ID, VERSION, createHistoryTrimHandlers, record, fail } from './protocol.mjs'

export function createHistoryTrimHostServices(ports = {}) {
  if (!record(ports.configuration)) fail('HISTORY_TRIM_CONFIGURATION_REQUIRED')
  const handler = createHistoryTrimHandlers(ports.configuration).trim
  let closed = false
  return Object.freeze({
    adapter: null,
    requestProfiles: Object.freeze({}),
    credentialBindings: Object.freeze([]),
    providerDescriptor: null,
    services: Object.freeze({ hooks: Object.freeze({ async handle(event, context = {}) {
      if (closed) fail('HISTORY_TRIM_HOST_CLOSED')
      return handler.handle(event, context)
    } }) }),
    integrationStatus: Object.freeze({ packageId: PACKAGE_ID, version: VERSION, kind: 'enhancement', realUpstream: 'NOT_RUN', productionRegistration: 'NOT_CONNECTED', network: 'not-required' }),
    async close() { closed = true },
  })
}
