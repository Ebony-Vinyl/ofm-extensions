import { VERSION, descriptor, fail } from './protocol.mjs'
export async function createPlugin(context) {
  if (!['ofm-native-mechanism/1', 'ofm-provider-api/3'].includes(context?.contract) || context.packageId !== 'cursor' || context.version !== VERSION) fail('CURSOR_FACTORY_CONTEXT')
  return { providers: { cursor: { describe: () => ({ packageId: 'cursor', version: VERSION, providers: [descriptor], contributes: { providers: [descriptor] } }), 'request.prepare': () => fail('CURSOR_TRUSTED_CONNECT_EXECUTION_REQUIRED') } } }
}
