import { PACKAGE_ID, VERSION, createEmptyReplyHandlers, fail } from './protocol.mjs'

export async function createPlugin(context = {}) {
  if (context.contract !== 'ofm-native-mechanism/1' || context.packageId !== PACKAGE_ID || context.version !== VERSION) fail('EMPTY_REPLY_FACTORY_IDENTITY')
  return Object.freeze({ enhancements: createEmptyReplyHandlers(context.config ?? {}) })
}
