import { ID, SITES, prepareRequest, VERSION } from './protocol.mjs'
export async function createPlugin(context) {
  if (!['ofm-native-mechanism/1', 'ofm-provider-api/3'].includes(context?.contract) || context.packageId !== ID || context.version !== VERSION) throw new Error('MINIMAX_DESIGN_FACTORY_SCOPE')
  return { providers: Object.fromEntries(Object.keys(SITES).map(id => [id, { 'request.prepare': (input, call) => prepareRequest(input, call) }])) }
}
