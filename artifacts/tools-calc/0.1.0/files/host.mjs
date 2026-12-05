import { executeTool, accountScope, providerDescriptor, unknownUsage } from './protocol.mjs'
import { calcError } from './arithmetic.mjs'
export function createCalcHostServices({ clock = () => Date.now() } = {}) {
  if (typeof clock !== 'function') calcError('CALC_CLOCK_PORT_INVALID')
  let closed = false
  const open = () => { if (closed) calcError('CALC_CLOSED') }
  return {
    adapter: null, requestProfiles: {}, credentialBindings: [], providerDescriptor: structuredClone(providerDescriptor),
    services: {
      tools: { async call({ toolId, input }, context = {}) { open(); accountScope({}, context, false); return executeTool(toolId, input, { ...context, clock }) } },
      read: { methods: {
        'models.list': (input, context) => { open(); accountScope(input, context); return [] },
        'models.refresh': (input, context) => { open(); accountScope(input, context); return [] },
        'usage.read': (input, context) => { open(); return unknownUsage(input, context) },
      } },
    },
    integrationStatus: { execution: 'local', network: 'not-required', realUpstream: 'NOT_RUN', productionRegistration: 'NOT_RUN' },
    async close() { closed = true },
  }
}
