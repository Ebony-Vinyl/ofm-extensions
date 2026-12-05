import { ID, VERSION, fail, createPrivacyGateHandlers } from './protocol.mjs'

export async function createPlugin(context = {}) {
  if (context.contract !== 'ofm-native-mechanism/1' || context.packageId !== ID || context.version !== VERSION) fail('PRIVACY_GATE_FACTORY_IDENTITY')
  return Object.freeze({ enhancements: createPrivacyGateHandlers(context.config) })
}
