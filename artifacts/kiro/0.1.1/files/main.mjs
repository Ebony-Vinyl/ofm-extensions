import { VERSION, descriptor, prepare, fail } from './protocol.mjs'

export async function createPlugin(context) {
  if (!['ofm-native-mechanism/1', 'ofm-provider-api/3'].includes(context?.contract) || context.packageId !== 'kiro' || context.version !== VERSION) fail('KIRO_FACTORY_CONTEXT')
  return { providers: { kiro: { describe: () => ({ packageId: 'kiro', version: VERSION, providers: [descriptor], contributes: { providers: [descriptor] } }), 'request.prepare': prepare } } }
}
