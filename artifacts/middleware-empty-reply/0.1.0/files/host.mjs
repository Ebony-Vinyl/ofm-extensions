import { PACKAGE_ID, VERSION, createEmptyReplyHandlers, record, fail } from './protocol.mjs'

export function createEmptyReplyHostServices(ports = {}) {
  if (!record(ports.configuration)) fail('EMPTY_REPLY_CONFIGURATION_REQUIRED')
  const handler = createEmptyReplyHandlers(ports.configuration)['empty-reply']
  let closed = false
  return Object.freeze({
    adapter: null,
    requestProfiles: Object.freeze({}),
    credentialBindings: Object.freeze([]),
    providerDescriptor: null,
    services: Object.freeze({ hooks: Object.freeze({ async handle(event, context = {}) {
      if (closed) fail('EMPTY_REPLY_HOST_CLOSED')
      return handler.handle(event, context)
    } }) }),
    integrationStatus: Object.freeze({ packageId: PACKAGE_ID, version: VERSION, kind: 'enhancement', realUpstream: 'NOT_RUN', productionRegistration: 'NOT_CONNECTED', network: 'not-required' }),
    async close() { closed = true },
  })
}
