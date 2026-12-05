import { PACKAGE_ID, VERSION, record, fail, createRuntime } from './protocol.mjs'
export function createMiddlewareOutputStrategyHostServices(ports = {}) {
 if (!record(ports?.configuration)) fail('CONFIGURATION_REQUIRED')
 const runtime = createRuntime(ports.configuration, ports)
 return Object.freeze({
  adapter: null, providerDescriptor: null, requestProfiles: Object.freeze({}), credentialBindings: Object.freeze([]),
  services: Object.freeze({ hooks: Object.freeze({ async handle(event, context = {}) {
   const handler = Object.values(runtime.enhancements).find(h => h.event === event?.type)
   if (!handler) fail('EVENT_INVALID')
   return handler.handle(event, context)
  } }) }),
  integrationStatus: Object.freeze({ packageId: PACKAGE_ID, version: VERSION, kind: 'enhancement', realUpstream: 'NOT_RUN', productionRegistration: 'NOT_CONNECTED', delivery: 'local-only', network: 'not-required' }),
  async close() { runtime.close() },
 })
}
