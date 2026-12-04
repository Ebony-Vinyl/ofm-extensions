import { ID, VERSION, fail } from './protocol.mjs'
import { createDejaHandlers } from './host.mjs'

export async function createPlugin(context = {}) {
  if (context.contract !== 'ofm-native-mechanism/1' || context.packageId !== ID || context.version !== VERSION) fail('DEJA_FACTORY_IDENTITY_MISMATCH')
  return Object.freeze({ enhancements: createDejaHandlers({ config: context.config, service: context.services?.deja, origin: context.origin, projectRoot: context.projectRoot, agent: context.agent }) })
}
