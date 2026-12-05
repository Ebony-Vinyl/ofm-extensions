import {ID,APP,HOST_CONTRACT,descriptor,copy,configuration,commandOf,owner,prepareRequest,onSessionEvent,receiptOf,responseEvents,aborted,wait,fail} from './protocol.mjs'
/** authorize and native configuration are mandatory. The port must resolve fixed
 * targets safely (no symlinks), check application/version/owner, bind gatewayKey
 * privately, atomically CAS all writes with durable recovery, preserve unowned
 * data/comments, and restore only unchanged owned entries. Status is read-only.
 * Library hints need separate per-resource authorization, never shell execution.
 */
export function createMeowcodeHostServices({configuration:settings={},authorize,native}={}) {
  configuration(settings)
  if(typeof authorize!=='function')fail('AUTHORIZATION_PORT_REQUIRED')
  if(typeof native?.apply!=='function'||typeof native?.gateway!=='function')fail('CONFIGURATION_PORT_REQUIRED')
  let closed=false,active=null
  function open(signal){if(closed)fail('CLOSED');aborted(signal)}
  async function run(value,context={}) {
    open(context.signal);const input=commandOf(value),accountRef=owner(input,context);if(active)fail('BUSY')
    const ac=new AbortController(),relay=()=>ac.abort();active=ac;context.signal?.addEventListener('abort',relay,{once:true});if(context.signal?.aborted)relay()
    const scope={packageId:ID,agentId:APP,accountRef,signal:ac.signal}
    async function permit(){open(ac.signal);if(await wait(authorize({permission:APP+'.configure',action:input.action,...scope},scope),ac.signal)!==true)fail('PERMISSION_DENIED')}
    try {
      await permit();const gateway=input.action==='connect'?await wait(native.gateway(scope),ac.signal):undefined
      const request=prepareRequest(input,{...scope,...(gateway?{gateway}:{})});await permit();open(ac.signal)
      const result=await wait(native.apply(copy(request),{...scope,credentialBindings:copy(request.body.privateBindings)}),ac.signal);open(ac.signal);return receiptOf(result,input.action)
    }catch(e){if(ac.signal.aborted)fail('CANCELLED');const suffix=typeof e?.code==='string'&&e.code.startsWith(APP.toUpperCase()+'_')?e.code.slice(APP.length+1):'';fail(['PERMISSION_DENIED','CONCURRENT_EDIT','RECOVERY_CONFLICT','NOT_INSTALLED','INVALID_RECEIPT','INVALID_GATEWAY','CLOSED','BUSY'].includes(suffix)?suffix:'HOST_FAILED')}
    finally{context.signal?.removeEventListener('abort',relay);active=null}
  }
  return {adapter:{async invoke(call={}){open(call.signal);if(call.packageId!==ID||call.kind!=='agents'||call.id!==APP||!['describe','onEvent'].includes(call.method))fail('INVOCATION_SCOPE');return call.method==='describe'?copy(descriptor):onSessionEvent(call.input,{accountRef:call.accountRef,signal:call.signal})}},requestProfiles:{},credentialBindings:[{target:'native-configuration',name:APP,secret:'gatewayKey',prefix:''}],providerDescriptor:null,services:{run,execute:(input,context={})=>responseEvents(run(input,context).then(r=>[{type:'finish',...r}]),{signal:context.signal})},integrationStatus:{contract:HOST_CONTRACT,production:'NOT_CONNECTED',nativeConfiguration:'NOT_READY',realUpstream:'NOT_RUN'},async close(){closed=true;active?.abort()}}
}
