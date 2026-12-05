import { PACKAGE_ID, VERSION, createSystemPromptHandlers, fail, record } from './protocol.mjs'

export function createSystemPromptHostServices(ports = {}) {
  if (!record(ports.configuration)) fail('SYSTEM_PROMPT_CONFIGURATION_REQUIRED')
  const handler = createSystemPromptHandlers(ports.configuration).inject
  let closed = false
  return Object.freeze({
    adapter: null, requestProfiles: {}, credentialBindings: [], providerDescriptor: null,
    services: Object.freeze({ hooks: Object.freeze({ async handle(event, context) {
      if (closed) fail('SYSTEM_PROMPT_HOST_CLOSED')
      return handler.handle(event, context)
    } }) }),
    integrationStatus: Object.freeze({ packageId: PACKAGE_ID, version: VERSION, realUpstream: 'NOT_RUN', productionRegistration: 'NOT_RUN', network: 'not-required', configuration: 'explicit host configuration; request metadata must be host-derived' }),
    async close() { closed = true },
  })
}
