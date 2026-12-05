import { PACKAGE_ID, VERSION, fail } from './protocol.mjs'
import { createThinkTagsController } from './host.mjs'

export async function createPlugin(context = {}) {
  if (context.contract !== 'ofm-native-mechanism/1' || context.packageId !== PACKAGE_ID || context.version !== VERSION) fail('THINK_TAGS_FACTORY_IDENTITY')
  return Object.freeze({ enhancements: createThinkTagsController(context.config ?? {}).enhancements })
}
