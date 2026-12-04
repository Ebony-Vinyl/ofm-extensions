import { ID, VERSION, TOOL } from './protocol.mjs'

export async function createPlugin(context) {
  if (context?.contract !== 'ofm-native-mechanism/1' || context.packageId !== ID || context.version !== VERSION) throw Object.assign(new Error('SEARCH_MIX_FACTORY_SCOPE'), { code: 'SEARCH_MIX_FACTORY_SCOPE' })
  const trustedHostRequired = () => { throw Object.assign(new Error('SEARCH_MIX_TRUSTED_HOST_REQUIRED'), { code: 'SEARCH_MIX_TRUSTED_HOST_REQUIRED' }) }
  return { tools: { [TOOL.id]: { call: trustedHostRequired } } }
}
