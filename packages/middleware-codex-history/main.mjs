import { ID, VERSION, fail, createCodexHistoryHandlers } from './protocol.mjs'

export async function createPlugin(context = {}) {
  if (context.packageId !== ID || context.version !== VERSION || context.contract !== 'ofm-native-mechanism/1') fail('CODEX_HISTORY_FACTORY_IDENTITY_MISMATCH')
  return Object.freeze({ enhancements: createCodexHistoryHandlers(context.config) })
}
