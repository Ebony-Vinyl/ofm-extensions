import {ID,VERSION,APP,descriptor,copy,configuration,onSessionEvent,fail} from './protocol.mjs'
export async function createPlugin(context) {
  if(context?.packageId!==ID||context.version!==VERSION||!['ofm-native-mechanism/1','ofm-provider-api/3'].includes(context.contract))fail('FACTORY_IDENTITY')
  configuration(context.config)
  return {agents:{[APP]:{describe:()=>copy(descriptor),onEvent:onSessionEvent}}}
}
