import { PACKAGE, prepareRequest, VERSION } from './protocol.mjs'
export async function createPlugin(context) {
  if (context?.contract !== 'ofm-native-mechanism/1' || context.packageId !== PACKAGE || context.version !== VERSION) throw new Error('JOYCODE_FACTORY_SCOPE')
  return { providers: { [PACKAGE]: { 'request.prepare': (input, call) => prepareRequest(input, call) } } }
}
