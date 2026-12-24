import { ID, VERSION, PROVIDER, descriptor, prepareRequest, fail } from './protocol.mjs'
export async function createPlugin(context) {
  if (!['ofm-native-mechanism/1', 'ofm-provider-api/3'].includes(context?.contract) || context.packageId !== ID || context.version !== VERSION) fail('COMMANDCODE_FACTORY_CONTEXT')
  return { providers: { [PROVIDER]: { describe: () => ({ packageId: ID, version: VERSION, providers: [descriptor] }), 'request.prepare': prepareRequest } } }
}
