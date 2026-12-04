import { ID, VERSION, fail, createRequiredArrayHandlers } from './protocol.mjs'

export async function createPlugin(context = {}) {
  if (context.contract !== 'ofm-native-mechanism/1' || context.packageId !== ID || context.version !== VERSION) fail('REQUIRED_ARRAY_FACTORY_IDENTITY')
  return Object.freeze({ enhancements: createRequiredArrayHandlers(context.config) })
}
