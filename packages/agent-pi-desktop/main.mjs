import { ID, VERSION, APP, descriptor, copy, validateConfig, fail, onSessionEvent } from './protocol.mjs'

export async function createPlugin(context) {
  if (context?.packageId !== ID || context.version !== VERSION || !['ofm-native-mechanism/1', 'ofm-provider-api/3'].includes(context.contract)) fail('FACTORY_SCOPE')
  validateConfig(context.config)
  return { agents: { [APP]: { describe: () => copy(descriptor), onEvent: onSessionEvent } } }
}
