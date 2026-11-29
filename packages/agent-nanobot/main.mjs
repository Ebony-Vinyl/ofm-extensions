import { ID, VERSION, AGENT_ID, descriptor, copy, onSessionEvent, fail, errorCode } from './protocol.mjs'

export async function createPlugin(context) {
  if (context?.contract !== 'ofm-native-mechanism/1' || context.packageId !== ID || context.version !== VERSION) fail(errorCode('FACTORY_SCOPE'))
  return { agents: { [AGENT_ID]: { describe: () => copy(descriptor), onEvent: onSessionEvent } } }
}
