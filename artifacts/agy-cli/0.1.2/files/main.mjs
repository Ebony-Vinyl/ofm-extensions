import { VERSION, descriptor, fail } from './protocol.mjs'

export async function createPlugin(context) {
  if (!['ofm-native-mechanism/1', 'ofm-provider-api/3'].includes(context?.contract) || context.packageId !== 'agy-cli' || context.version !== VERSION) fail('AGY_FACTORY_CONTEXT')
  return { providers: { 'agy-cli': { describe: () => ({ packageId: 'agy-cli', version: VERSION, providers: [descriptor], contributes: { providers: [descriptor] } }), 'request.prepare': () => fail('AGY_TRUSTED_PROCESS_EXECUTION_REQUIRED') } } }
}
