import { ID, VERSION, descriptor, prepareRequest, fail } from './protocol.mjs'
export async function createPlugin(context) {
  if (!['ofm-native-mechanism/1', 'ofm-provider-api/3'].includes(context?.contract) || context.packageId !== ID || context.version !== VERSION) fail('LOOMY_FACTORY_SCOPE')
  return { providers: { [ID]: { describe: () => ({ packageId: ID, version: VERSION, providers: [descriptor], contributes: { providers: [descriptor] } }), 'request.prepare': prepareRequest } } }
}
