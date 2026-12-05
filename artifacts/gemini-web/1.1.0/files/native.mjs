import { ID, prepareRequest, VERSION } from './protocol.mjs'
export { default } from './legacy-main.mjs'
export async function createPlugin(context) {
  if (context?.contract !== 'ofm-native-mechanism/1' || context.packageId !== ID || context.version !== VERSION) throw new Error('GEMINI_WEB_FACTORY_SCOPE')
  return { providers: { [ID]: { 'request.prepare': (input, call) => prepareRequest(input, call) } } }
}
