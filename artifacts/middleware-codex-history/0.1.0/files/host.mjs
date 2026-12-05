import { ID, VERSION, descriptor, models, usage, prepareRequest, responseEvents, CREDENTIAL_BINDINGS, createCodexHistoryHandlers, record, fail } from './protocol.mjs'

export function createCodexHistoryHostServices(ports = {}) {
  if (!record(ports.configuration)) fail('CODEX_HISTORY_CONFIGURATION_REQUIRED')
  const configuration = structuredClone(ports.configuration), handlers = createCodexHistoryHandlers(configuration)
  let closed = false
  return Object.freeze({
    adapter: Object.freeze({ id: ID, version: VERSION, descriptor, models, usage, prepareRequest: (input, context) => prepareRequest(input, configuration, context), responseEvents }),
    requestProfiles: Object.freeze({}), credentialBindings: CREDENTIAL_BINDINGS, providerDescriptor: null,
    services: Object.freeze({ hooks: Object.freeze({ async handle(event, context = {}) {
      if (closed) fail('CODEX_HISTORY_HOST_CLOSED')
      return handlers['portable-history'].handle(event, context)
    } }) }),
    integrationStatus: Object.freeze({ packageId: ID, version: VERSION, kind: 'enhancement', network: 'not-required', realUpstream: 'NOT_RUN', productionWiring: 'NOT_CONNECTED', requiredContext: 'trusted Responses messages hook at request or final-provider phase', rejection: 'fail-closed for non-portable context, including group attempts' }),
    async close() { closed = true },
  })
}
