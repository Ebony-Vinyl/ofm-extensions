import { ID, prepareRequest, VERSION } from './protocol.mjs'
export async function createPlugin(context) {
  if (context?.contract !== 'ofm-native-mechanism/1' || context.packageId !== ID || context.version !== VERSION) throw new Error('FACTORY_FACTORY_SCOPE')
  const required = () => { throw new Error('FACTORY_TRUSTED_HOST_SERVICE_REQUIRED') }
  return { providers: { [ID]: { 'request.prepare': (input, call) => prepareRequest(input, call) } }, pages: { settings: { 'settings.load': required, 'settings.save': required } } }
}
