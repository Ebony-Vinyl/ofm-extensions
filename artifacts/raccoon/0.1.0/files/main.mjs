import { PACKAGE_ID, VERSION, provider } from './descriptors.mjs'
import { copy, fail, prepareChat } from './protocol.mjs'

export async function createPlugin(context) {
  if (context?.contract !== 'ofm-native-mechanism/1' || context.packageId !== PACKAGE_ID || context.version !== VERSION) fail('RACCOON_FACTORY_IDENTITY')
  return { providers: { raccoon: {
    describe() { return { packageId: PACKAGE_ID, version: VERSION, providers: [copy(provider)], contributes: { providers: [copy(provider)] } } },
    'request.prepare': (input, call) => prepareChat(input, call),
  } } }
}
