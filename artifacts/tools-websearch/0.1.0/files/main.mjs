import { PACKAGE_ID, VERSION, fail, providerDescriptors, accountScope, prepareRequest, unknownUsage, responseEvents } from './protocol.mjs'
import { createWebsearchHostServices, executeSearch } from './host.mjs'
export async function createPlugin(context){
  if(!['ofm-native-mechanism/1','ofm-provider-api/3'].includes(context?.contract)||context.packageId!==PACKAGE_ID||context.version!==VERSION)fail('WEBSEARCH_FACTORY_SCOPE')
  return {
    providers:Object.fromEntries(providerDescriptors.map(descriptor=>{
      const id=descriptor.id,models=(input,call)=>{accountScope(input,call,id);return []}
      return [id,{
        'models.list':models,'models.refresh':models,'usage.read':(input,call)=>unknownUsage(input,call,id),
        'request.prepare':(input,call)=>prepareRequest(input,call,id),
        'request.execute':(input,call)=>{
          const plan=prepareRequest(input,call,id)
          const source=(async function*(){try{yield {type:'tool-result',output:await executeSearch(input.input,{...call,requestId:plan.requestId})};yield {type:'finish'}}catch(error){yield {type:'error',code:error.code}}})()
          return responseEvents(source,{...call,requestId:plan.requestId})
        },
      }]
    })),
    tools:{websearch:{async call(envelope,call){accountScope(envelope,call);return executeSearch({toolId:'websearch',input:envelope?.input},call)}}},
  }
}
export function createWebsearchProviderRegistration({providerId,artifactDigest,...ports}={}){
  if(typeof artifactDigest!=='string'||!/^[a-f0-9]{64}$/.test(artifactDigest))fail('WEBSEARCH_ARTIFACT_BINDING_REQUIRED')
  return {packageId:PACKAGE_ID,providerId,artifactDigest,...createWebsearchHostServices({providerId,useContextTransport:true,...ports})}
}
