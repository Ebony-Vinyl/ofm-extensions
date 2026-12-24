import { VERSION, descriptor, prepare, fail } from './protocol.mjs'
export async function createPlugin(context) {
  if (!['ofm-native-mechanism/1', 'ofm-provider-api/3'].includes(context?.contract) || context.packageId !== 'grok' || context.version !== VERSION) fail('GROK_FACTORY_CONTEXT')
  return { providers: { grok: { describe: () => ({ packageId: 'grok', version: VERSION, providers: [descriptor], contributes: { providers: [descriptor] } }), 'request.prepare': prepare } } }
}
