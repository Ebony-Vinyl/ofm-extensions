import { PACKAGE_ID, VERSION, createWordGuardRuntime, record, fail } from './protocol.mjs'

export function createMiddlewareWordGuardHostServices(ports = {}) {
  if (!record(ports?.configuration)) fail('WORD_GUARD_CONFIGURATION_REQUIRED')
  const runtime = createWordGuardRuntime(ports.configuration)
  return Object.freeze({
    adapter: null,
    requestProfiles: Object.freeze({}),
    credentialBindings: Object.freeze([]),
    providerDescriptor: null,
    services: Object.freeze({ hooks: Object.freeze({ async handle(event, context = {}) {
      const handler = event?.type === 'messages' ? runtime.enhancements.guard : runtime.enhancements['mask-replies']
      return handler.handle(event, context)
    } }) }),
    integrationStatus: Object.freeze({ packageId: PACKAGE_ID, version: VERSION, kind: 'enhancement', realUpstream: 'NOT_RUN', productionRegistration: 'NOT_CONNECTED', network: 'not-required' }),
    async close() { runtime.close() },
  })
}
