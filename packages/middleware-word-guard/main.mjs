import { PACKAGE_ID, VERSION, createWordGuardRuntime, fail } from './protocol.mjs'

export async function createPlugin(context = {}) {
  if (!context || context.contract !== 'ofm-native-mechanism/1' || context.packageId !== PACKAGE_ID || context.version !== VERSION) fail('WORD_GUARD_FACTORY_IDENTITY')
  return Object.freeze({ enhancements: createWordGuardRuntime(context.config ?? {}).enhancements })
}
