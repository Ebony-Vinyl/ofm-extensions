import { VERSION, SITES, descriptor, prepare, fail } from './protocol.mjs'
export async function createPlugin(context) {
  if (!['ofm-native-mechanism/1', 'ofm-provider-api/3'].includes(context?.contract) || context.packageId !== 'qoder' || context.version !== VERSION) fail('QODER_FACTORY_CONTEXT')
  return { providers: Object.fromEntries(Object.keys(SITES).map(id => [id, { describe: () => ({ packageId: 'qoder', version: VERSION, providers: [descriptor(id)], contributes: { providers: [descriptor(id)] } }), 'request.prepare': prepare }])) }
}
