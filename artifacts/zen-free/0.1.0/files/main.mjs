import { PACKAGE_ID, PROVIDER_ID, VERSION, descriptor, prepare, fail, usage } from './protocol.mjs'

export async function createPlugin(context) {
  if (!['ofm-native-mechanism/1', 'ofm-provider-api/3'].includes(context?.contract) || context.packageId !== PACKAGE_ID || context.version !== VERSION) fail('ZEN_FREE_FACTORY_CONTEXT')
  return { providers: { [PROVIDER_ID]: {
    describe: () => ({ packageId: PACKAGE_ID, version: VERSION, providers: [structuredClone(descriptor)], contributes: { providers: [structuredClone(descriptor)] } }),
    'request.prepare': prepare,
    'models.list': () => { fail('ZEN_FREE_HOST_MODELS_REQUIRED') },
    'models.refresh': () => { fail('ZEN_FREE_HOST_MODELS_REQUIRED') },
    'usage.read': input => usage(input.accountRef, null),
  } } }
}
