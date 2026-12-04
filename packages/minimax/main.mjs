import { ID, VERSION, descriptors, actions, prepareRequest, fail } from './protocol.mjs'
export async function createPlugin(context) {
  if (!['ofm-native-mechanism/1', 'ofm-provider-api/3'].includes(context?.contract) || context.packageId !== ID || context.version !== VERSION) fail('MINIMAX_FACTORY_CONTEXT')
  const required = () => fail('MINIMAX_TRUSTED_HOST_SERVICE_REQUIRED')
  return { providers: Object.fromEntries(descriptors.map(descriptor => [descriptor.id, { describe: () => ({ packageId: ID, version: VERSION, providers: [descriptor] }), 'request.prepare': prepareRequest }])), tools: Object.fromEntries(actions.map(row => [row.id, { call: required }])) }
}
