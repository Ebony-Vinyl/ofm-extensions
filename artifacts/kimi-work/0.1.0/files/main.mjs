import { ID, prepareRequest, VERSION } from './protocol.mjs'
export async function createPlugin(context) {
  if (context?.contract !== 'ofm-native-mechanism/1' || context.packageId !== ID || context.version !== VERSION) throw new Error('KIMI_WORK_FACTORY_SCOPE')
  return { providers: { [ID]: { 'request.prepare': (input, call) => prepareRequest(input, call) } } }
}
