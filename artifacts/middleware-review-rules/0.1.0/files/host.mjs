import { PACKAGE_ID, VERSION, createReviewRulesHandlers, fail, record } from './protocol.mjs'

export function createReviewRulesHostServices(ports = {}) {
  if (!record(ports.configuration)) fail('REVIEW_RULES_CONFIGURATION_REQUIRED')
  const configuration = structuredClone(ports.configuration)
  const handlers = createReviewRulesHandlers(configuration, ports.ruleExecutor)
  const active = new Set()
  let closed = false
  return Object.freeze({
    adapter: null, requestProfiles: {}, credentialBindings: [], providerDescriptor: null,
    services: Object.freeze({ hooks: Object.freeze({ async handle(event, context = {}) {
      if (closed) fail('REVIEW_RULES_HOST_CLOSED')
      const controller = new AbortController(), abort = () => controller.abort()
      context.signal?.addEventListener('abort', abort, { once: true }); if (context.signal?.aborted) abort()
      active.add(controller)
      try {
        if (controller.signal.aborted) fail('CANCELLED')
        const handler = event?.type === 'messages' ? handlers['select-reviewer'] : event?.type === 'parameters' ? handlers['model-rules'] : null
        return handler ? await handler.handle(event, { ...context, signal: controller.signal }) : { payload: event?.payload }
      } finally { active.delete(controller); context.signal?.removeEventListener('abort', abort); controller.abort() }
    } }) }),
    integrationStatus: Object.freeze({ packageId: PACKAGE_ID, version: VERSION, realUpstream: 'NOT_RUN', productionRegistration: 'NOT_RUN', network: 'not-required', customRules: 'requires ofm-review-rules-evaluator/1 isolated host port', providerPhase: 'requires a parameters hook with trusted final provider/model and Claude Desktop Anthropic metadata' }),
    async close() { closed = true; for (const controller of active) controller.abort(); active.clear() },
  })
}
