import { ID, VERSION, AGENT_ID, descriptor, copy, fail, errorCode, onSessionEvent } from './protocol.mjs'

export async function createPlugin(context) {
  if (context?.packageId !== ID || context.version !== VERSION || !['ofm-native-mechanism/1', 'ofm-provider-api/3'].includes(context.contract)) fail(errorCode('FACTORY_SCOPE'))
  return { agents: { [AGENT_ID]: { describe: () => copy(descriptor), onEvent: onSessionEvent } } }
}
