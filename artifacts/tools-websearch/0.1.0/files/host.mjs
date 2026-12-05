import { PACKAGE_ID, VERSION, fail, record, validId, providerFor, providerDescriptors, credentialBindings, requestProfiles, accountScope, toolArguments, prepareRequest, parseSearchResponse, rpcMessage, readWire, headerValue, waitFor, checkAbort, unknownUsage } from './protocol.mjs'
const versions = ['2024-11-05','2025-03-26','2025-06-18','2025-11-25']
function publicFailure(error, signal, timedOut = false) {
  if(timedOut)fail('WEBSEARCH_TIMEOUT',{retryable:true})
  if(signal?.aborted)fail('CANCELLED')
  const status=Number.isInteger(error?.status)?error.status:null
  if(status>=400&&status<=599){const retryAfter=typeof error.retryAfter==='string'&&/^\d{1,8}$/.test(error.retryAfter)?error.retryAfter:undefined;fail(`WEBSEARCH_HTTP_${status}`,{status,retryable:status===429||status>=500,...(retryAfter===undefined?{}:{retryAfter})})}
  if(typeof error?.code==='string'&&/^WEBSEARCH_[A-Z_0-9]{1,80}$/.test(error.code))fail(error.code,{retryable:false})
  fail('WEBSEARCH_UNAVAILABLE',{retryable:true})
}
function validateKey(input) {
  if(!record(input)||Object.keys(input).some(key=>key!=='apiKey')||typeof input.apiKey!=='string')fail('WEBSEARCH_AUTH_INVALID')
  const apiKey=input.apiKey.trim()
  if(!apiKey||apiKey.length>8192||/\s|[\u0000-\u001f\u007f]/.test(apiKey))fail('WEBSEARCH_AUTH_INVALID')
  return apiKey
}
export function createWebsearchHostServices({ providerId = 'anysearch', transport, useContextTransport = false } = {}) {
  const provider=providerFor(providerId)
  if(!transport&&!useContextTransport||transport&&(!record(transport)||typeof transport.requestJson!=='function'&&typeof transport.requestStream!=='function'))fail('WEBSEARCH_TRANSPORT_REQUIRED')
  const descriptor=providerDescriptors.find(row=>row.id===providerId),active=new Set()
  let closed=false
  const open=()=>{if(closed)fail('WEBSEARCH_CLOSED')}
  async function authenticate(context, waiting) {
    open();checkAbort(context?.signal)
    if(context?.packageId!==PACKAGE_ID||context.providerId!==providerId||context.method?.id!==(provider.anonymous?'anonymous':'api-key'))fail('WEBSEARCH_AUTH_SCOPE')
    if(provider.anonymous){if(!record(context.input)||Object.keys(context.input).length)fail('WEBSEARCH_AUTH_INVALID');return {state:'completed',credential:{secrets:{}}}}
    if(waiting&&record(context.input)&&!Object.keys(context.input).length)return {state:'waiting',privateState:null}
    return {state:'completed',credential:{secrets:{apiKey:validateKey(context.input)}}}
  }
  async function call(envelope, context = {}) {
    open();accountScope(envelope,context,providerId);checkAbort(context.signal)
    if(!record(envelope)||envelope.toolId!=='websearch')fail('WEBSEARCH_TOOL_UNKNOWN')
    const args=toolArguments(envelope.input,providerId),port=transport??(useContextTransport?context.transport:undefined)
    const mcp=provider.session||provider.anonymous&&['parallel','tinyfish'].includes(provider.engine)
    if(typeof port?.[mcp?'requestStream':'requestJson']!=='function')fail('WEBSEARCH_TRANSPORT_REQUIRED')
    const requestId=validId(context.requestId)?context.requestId:'websearch-call'
    const prepared=prepareRequest({requestId,kind:'tool',accountRef:context.accountRef,input:{toolId:'websearch',input:envelope.input}},context,providerId)
    const controller=new AbortController(),abort=()=>controller.abort()
    context.signal?.addEventListener('abort',abort,{once:true})
    if(context.signal?.aborted)abort()
    active.add(controller)
    let timedOut=false
    const timer=setTimeout(()=>{timedOut=true;controller.abort()},25000)
    const signal=controller.signal
    const options={signal,timeoutMs:25000,maxResponseBytes:1048576,maxJsonBytes:1048576}
    async function stream(plan, rpcId, notification = false, override = options) {
      const response=await waitFor(port.requestStream(plan,override),override.signal)
      try{
        if(!Number.isInteger(response?.status)||response.status<200||response.status>=300){const status=response?.status,retryAfter=headerValue(response?.headers,'retry-after');throw Object.assign(new Error('WEBSEARCH_HTTP_FAILURE'),{status,retryAfter})}
        if(notification)return null
        return await readWire(response,{signal:override.signal,rpcId})
      }finally{try{await response?.cancel?.()}catch{}}
    }
    let sessionId,negotiated
    try{
      let payload
      if(provider.session){
        const response=await waitFor(port.requestStream(prepared,options),signal)
        let initialized
        try{
          if(response?.status!==200)throw Object.assign(new Error('WEBSEARCH_HTTP_FAILURE'),{status:response?.status,retryAfter:headerValue(response?.headers,'retry-after')})
          const candidate=headerValue(response.headers,'mcp-session-id')
          if(typeof candidate!=='string'||!candidate||candidate.length>256||!/^[\x21-\x7e]+$/.test(candidate))fail('WEBSEARCH_MCP_SESSION')
          sessionId=candidate
          initialized=await readWire(response,{signal,rpcId:prepared.body.id})
        }finally{try{await response?.cancel?.()}catch{}}
        negotiated=initialized?.protocolVersion
        if(!versions.includes(negotiated))fail('WEBSEARCH_MCP_VERSION')
        const nextPlan=(id,method,params)=>({...prepared,headers:{...prepared.headers,'mcp-session-id':sessionId,'mcp-protocol-version':negotiated},body:rpcMessage(id,method,params)})
        await stream(nextPlan(undefined,'notifications/initialized'),undefined,true)
        const listId=requestId+'.list',listed=await stream(nextPlan(listId,'tools/list',{}),listId)
        if(!Array.isArray(listed?.tools))fail('WEBSEARCH_MCP_SCHEMA')
        const tool=['web_search_prime','webSearchPrime'].map(name=>listed.tools.find(row=>row?.name===name)).find(Boolean)
        if(!tool)fail('WEBSEARCH_MCP_TOOL_MISSING')
        const schema=tool.inputSchema,properties=schema?.properties
        if(!record(schema)||!record(properties)||!Object.hasOwn(properties,'search_query')||properties.search_query?.type!=='string'||schema.required!==undefined&&(!Array.isArray(schema.required)||schema.required.some(key=>!['search_query','count'].includes(key))))fail('WEBSEARCH_MCP_SCHEMA')
        if(properties.search_query.minLength!==undefined&&args.query.length<properties.search_query.minLength||properties.search_query.maxLength!==undefined&&args.query.length>properties.search_query.maxLength)fail('WEBSEARCH_MCP_SCHEMA')
        const input={search_query:args.query}
        if(Object.hasOwn(properties,'count')){const rule=properties.count;if(!['integer','number'].includes(rule?.type))fail('WEBSEARCH_MCP_SCHEMA');input.count=Math.min(args.count,Number.isInteger(rule.maximum)?rule.maximum:args.count);if(input.count<1||rule.minimum!==undefined&&input.count<rule.minimum)fail('WEBSEARCH_MCP_SCHEMA')}
        if(schema.required?.some(key=>!Object.hasOwn(input,key)))fail('WEBSEARCH_MCP_SCHEMA')
        const callId=requestId+'.call'
        payload=await stream(nextPlan(callId,'tools/call',{name:tool.name,arguments:input}),callId)
      }else if(mcp)payload=await stream(prepared,prepared.body.id)
      else payload=await waitFor(port.requestJson(prepared,options),signal)
      checkAbort(signal)
      return {results:parseSearchResponse(providerId,payload,args.count)}
    }catch(error){publicFailure(error,signal,timedOut)}
    finally{
      clearTimeout(timer);context.signal?.removeEventListener('abort',abort);active.delete(controller)
      if(sessionId){
        const cleanup=new AbortController(),limit=setTimeout(()=>cleanup.abort(),1000)
        try{await stream({...prepared,method:'DELETE',headers:{...prepared.headers,'mcp-session-id':sessionId,...(versions.includes(negotiated)?{'mcp-protocol-version':negotiated}:{})},body:undefined},undefined,true,{signal:cleanup.signal,timeoutMs:1000,maxResponseBytes:1024})}catch{}finally{clearTimeout(limit)}
      }
    }
  }
  const scopedModels=(input,context)=>{open();accountScope(input,context,providerId);return []}
  return {
    adapter:{begin:context=>authenticate(context,true),step:context=>authenticate(context,false)},
    requestProfiles:requestProfiles(providerId),credentialBindings:credentialBindings(providerId),providerDescriptor:structuredClone(descriptor),
    services:{tools:{call},search:{async execute(input,context){return (await call({toolId:'websearch',input},context)).results}},read:{methods:{'models.list':scopedModels,'models.refresh':scopedModels,'usage.read':(input,context)=>{open();return unknownUsage(input,context,providerId)}}}},
    integrationStatus:{providerApi:'ofm-provider-api/3',realUpstream:'NOT_RUN',productionRegistration:'NOT_RUN',network:'host transport only; fixed profiles',credentials:'host credential bindings only'},
    async close(){closed=true;for(const controller of active)controller.abort();active.clear()},
  }
}
export async function executeSearch(envelope,context={}){
  const account=accountScope(envelope,context),host=createWebsearchHostServices({providerId:account.providerId,useContextTransport:true})
  try{return await host.services.tools.call(envelope,context)}finally{await host.close()}
}
