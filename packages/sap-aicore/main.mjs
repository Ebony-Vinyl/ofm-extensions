import { ID,PROVIDER_ID,VERSION,fail,scoped,listModels,prepareRequest } from './protocol.mjs'
import { createSapAICoreHostServices } from './host.mjs'
export async function createPlugin(context){
 if(context?.packageId!==ID||context?.version!==VERSION||!['ofm-provider-api/3','ofm-native-mechanism/1'].includes(context.contract))fail('FACTORY_IDENTITY')
 return Object.freeze({providers:Object.freeze({[PROVIDER_ID]:Object.freeze({'request.prepare':(raw,call)=>prepareRequest(raw,call),'models.list':(input,call)=>{scoped(input,call);return listModels(undefined,call.accountRef,null)}})})})
}
export function createSapAICoreProviderRegistration({artifactDigest,...ports}={}){
 if(typeof artifactDigest!=='string'||!/^[a-f0-9]{64}$/.test(artifactDigest))fail('ARTIFACT_BINDING_REQUIRED')
 const host=createSapAICoreHostServices(ports)
 return {packageId:ID,providerId:PROVIDER_ID,artifactDigest,...host}
}
