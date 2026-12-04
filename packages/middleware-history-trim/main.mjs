import { PACKAGE_ID, VERSION, createHistoryTrimHandlers, fail } from './protocol.mjs'

export async function createPlugin(context = {}) {
  if (context.contract !== 'ofm-native-mechanism/1' || context.packageId !== PACKAGE_ID || context.version !== VERSION) fail('HISTORY_TRIM_FACTORY_IDENTITY')
  return Object.freeze({ enhancements: createHistoryTrimHandlers(context.config ?? {}) })
}
