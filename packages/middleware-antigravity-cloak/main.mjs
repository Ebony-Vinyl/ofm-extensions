import { ID, VERSION, fail, createAntigravityCloakHandlers } from './protocol.mjs'

export async function createPlugin(context = {}) {
  if (context.packageId !== ID || context.version !== VERSION || context.contract !== 'ofm-native-mechanism/1') fail('CLOAK_FACTORY_IDENTITY_MISMATCH')
  return Object.freeze({ enhancements: createAntigravityCloakHandlers(context.config) })
}
