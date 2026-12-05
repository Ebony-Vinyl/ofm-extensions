import { ID, VERSION, fail } from './protocol.mjs'
import { createOpenVikingHandlers } from './host.mjs'

export async function createPlugin(context = {}) {
  if (context.contract !== 'ofm-native-mechanism/1' || context.packageId !== ID || context.version !== VERSION) fail('OPENVIKING_FACTORY_IDENTITY_MISMATCH')
  return Object.freeze({ enhancements: createOpenVikingHandlers({ config: context.config, service: context.services?.openViking, origin: context.origin }) })
}
