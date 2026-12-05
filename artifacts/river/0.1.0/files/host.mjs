import * as P from './protocol.mjs'
const ID = P.ID, PID = P.PROVIDER_ID
const bindings = [{"target": "header", "name": "authorization", "secret": "apiKey", "prefix": "Bearer "}]
function lifetime() {
 let closed=false; const jobs=new Set()
 const open=signal=>{ if(closed) P.fail('CLOSED'); if(signal?.aborted) P.fail('CANCELLED') }
 function acquire(signal){ open(signal); const controller=new AbortController(),abort=()=>controller.abort(); signal?.addEventListener('abort',abort,{once:true});jobs.add(controller); if(signal?.aborted)abort(); return {signal:controller.signal,release(){jobs.delete(controller);signal?.removeEventListener('abort',abort)}} }
 async function run(signal,operation){const job=acquire(signal);try{const result=await P.waitAbort(Promise.resolve().then(()=>operation(job.signal)),job.signal);open(job.signal);return result}catch(error){open(job.signal); if(error?.code?.startsWith(ID.toUpperCase().replace(/-/g,'_')+'_'))throw error; P.fail(error?.status===401||error?.status===403?'AUTH_REJECTED':error?.status===429?'RATE_LIMITED':'HOST_REQUEST_FAILED',error?.status)}finally{job.release()}}
 async function sleep(ms,signal){let timer;try{await P.waitAbort(new Promise(resolve=>{timer=setTimeout(resolve,ms)}),signal)}finally{clearTimeout(timer)}}
 return {open,acquire,run,sleep,close(){closed=true;for(const job of jobs)job.abort();jobs.clear()}}
}
export function createRiverHostServices({configuration={},authPorts={},sapPort,mediaPort,clock=Date.now}={}){
 P.keys(configuration,[],'INVALID_CONFIGURATION')
 if(typeof clock!=='function') P.fail('CLOCK_PORT_REQUIRED')
 if(typeof authPorts.bootstrapJson!=='function') P.fail('BOOTSTRAP_PORT_REQUIRED')
 const rt=lifetime(),catalogs=new Map(),profiles={"river.chat": {"origin": "https://api.river.ai", "path": "/v1/chat/completions", "method": "POST", "staticHeaders": {"accept": "application/json", "content-type": "application/json"}, "credentialBindings": [{"target": "header", "name": "authorization", "secret": "apiKey", "prefix": "Bearer "}]}, "river.responses": {"origin": "https://api.river.ai", "path": "/v1/responses", "method": "POST", "staticHeaders": {"accept": "application/json", "content-type": "application/json"}, "credentialBindings": [{"target": "header", "name": "authorization", "secret": "apiKey", "prefix": "Bearer "}]}, "river.models": {"origin": "https://api.river.ai", "path": "/v1/models", "method": "GET", "staticHeaders": {"accept": "application/json"}, "credentialBindings": [{"target": "header", "name": "authorization", "secret": "apiKey", "prefix": "Bearer "}]}, "river.pricing": {"origin": "https://console.river.ai", "path": "/api/public/pricing", "method": "GET", "staticHeaders": {"accept": "application/json"}, "credentialBindings": []}}
 delete profiles['river.chat'].staticHeaders.accept
 profiles['river.chat'].headers={...profiles['river.chat'].headers,accept:{enum:['application/json','text/event-stream']}}
 delete profiles['river.responses'].staticHeaders.accept
 profiles['river.responses'].headers={...profiles['river.responses'].headers,accept:{enum:['application/json','text/event-stream']}}
 const cacheKey=context=>JSON.stringify([P.accountKey(context.accountRef),context.credentialRef?.id,context.credentialRef?.revision])
 const remember=(context,rows)=>{catalogs.set(cacheKey(context),P.clone(rows));while(catalogs.size>64)catalogs.delete(catalogs.keys().next().value);return rows}
 const privateCredential=async(context,signal)=>{if(typeof authPorts.withCredential!=='function')P.fail('PRIVATE_CREDENTIAL_PORT_REQUIRED');P.accountKey(context.accountRef);const result=await authPorts.withCredential(context.accountRef,({credential})=>P.clone(credential),{signal,expectedRevision:context.expectedRevision??context.credentialRef?.revision});rt.open(signal);if(!P.record(result?.secrets))P.fail('INVALID_CREDENTIAL');return result}
 const bootstrap=async(name,credential,signal,body,query)=>{rt.open(signal);if(typeof authPorts.bootstrapJson!=='function')P.fail('BOOTSTRAP_PORT_REQUIRED');const result=await authPorts.bootstrapJson({endpointId:ID+'.'+name,...(body===undefined?{}:{body:P.clone(body)}),...(query?{query:P.clone(query)}:{})},{signal,...(credential?{credential}:{}),timeoutMs:30000});rt.open(signal);return result}
 async function json(name,context,signal,body,query){
  const profile=profiles[ID+'.'+name];if(!profile || typeof context.transport?.requestJson!=='function')P.fail('JSON_PORT_REQUIRED')
  const target=new URL(profile.path,profile.origin);for(const [key,value]of Object.entries({...profile.queryValues,...query})){if(!(profile.queryKeys??[]).includes(key) && !Object.hasOwn(profile.queryValues??{},key))P.fail('QUERY_DENIED');target.searchParams.set(key,String(value))}
  const result=await context.transport.requestJson({requestId:ID+'-'+name,transport:'http',url:target.href,method:profile.method,headers:{},...(body===undefined?{}:{body:P.clone(body)}),...(profile.credentialBindings?.length||profile.signerId?{credentialRef:P.credential(context.credentialRef)}:{})},{signal,timeoutMs:30000,maxJsonBytes:4*1024*1024,retry:{maxAttempts:1}});rt.open(signal);return result
 }
 function authScope(context){if(!P.record(context)||typeof context.transactionId!=='string'||!context.transactionId||typeof context.nonce!=='string'||context.nonce.length<16||!P.descriptor.authMethods.some(method=>method.id===context.method?.id))P.fail('AUTH_CONTEXT_REQUIRED')}
 let priceCache=null,priceAt=null
const extraServices={},extraHost={},integration={},cleanup=async()=>{priceCache=null;priceAt=null}
async function beginAuth(context,signal){P.keys(context.input,['apiKey'],'INVALID_AUTH_INPUT');const credential={secrets:{apiKey:P.secret(context.input.apiKey)}};P.listModels(await bootstrap('models',credential,signal),{packageId:ID,providerId:PID,accountId:'bootstrap'},clock());return{state:'completed',credential}}
async function refreshAuth(context,signal){const credential={secrets:{apiKey:P.secret(context.credential?.secrets?.apiKey)}};P.listModels(await bootstrap('models',credential,signal),context.accountRef,clock());return credential}
async function readModels(context,signal,force=false){
 let payload
 try{payload=await json('models',context,signal)}catch(error){rt.open(signal);if([401,403].includes(error?.status)||/AUTH_REJECTED/.test(error?.code??''))throw error;const old=catalogs.get(cacheKey(context));return old?P.clone(old):P.listModels(undefined,context.accountRef,clock())}
 if(force||priceCache===null||priceAt===null||clock()-priceAt>=21600000){try{const prices=await json('pricing',context,signal);if(!Array.isArray(prices?.inference))P.fail('INVALID_PRICING');priceCache=P.clone(prices);priceAt=clock()}catch(error){rt.open(signal)}}
 return remember(context,P.listModels(payload,context.accountRef,clock(),priceCache))
}
async function readUsage(context,signal){P.listModels(await json('models',context,signal),context.accountRef,clock());return P.usageFromPayload({},context.accountRef,clock())}

 const adapter={
  async begin(context){return rt.run(context?.signal,async signal=>{authScope(context);return beginAuth(context,signal)})},
  async step(context){return rt.run(context?.signal,async()=>{P.fail('AUTH_RESTART_REQUIRED')})},
  async refresh(context){return rt.run(context?.signal,async signal=>{P.accountKey(context?.accountRef);if(!Number.isSafeInteger(context.expectedRevision)||context.expectedRevision<1)P.fail('REVISION_REQUIRED');return refreshAuth(context,signal)})},
 }
 const read={methods:{
  async 'models.list'(input,context){rt.open(context?.signal);P.scoped(input,context);return rt.run(context.signal,signal=>readModels(context,signal))},
  async 'models.refresh'(input,context){rt.open(context?.signal);P.scoped(input,context);catalogs.delete(cacheKey(context));return rt.run(context.signal,signal=>readModels(context,signal,true))},
  async 'usage.read'(input,context){rt.open(context?.signal);P.scoped(input,context);return rt.run(context.signal,signal=>readUsage(context,signal))},
 }}
 async function* execute(request,context){
  let job,response,sequence=0,releaseAccount
  try{
   P.scoped({accountRef:request?.accountRef},context);job=rt.acquire(context.signal);const signal=job.signal
   
   const rows=catalogs.get(cacheKey(context))??await readModels(context,signal),prepared=P.prepareRequest({...request,extensions:{...(request.extensions??{}),ofmCredentialRef:P.credential(context.credentialRef)}},{...context,catalogModels:rows,signal})
   if(typeof context.transport?.requestStream!=='function')P.fail('STREAM_PORT_REQUIRED');response=await context.transport.requestStream(prepared,{signal,timeoutMs:request.timeoutMs??120000,retry:{maxAttempts:1}})
   const body=response?.body??response
   for await(const event of P.responseEvents(body,request,{signal})){rt.open(signal);yield {...event,sequence:sequence++}}
  }catch(error){if(job?.signal.aborted||/CANCELLED/.test(error?.code??''))yield{requestId:request.requestId,sequence:sequence++,type:'cancelled',reason:'cancelled'};else yield{requestId:request.requestId,sequence:sequence++,type:'error',error:P.errorInfo(error,'execute')}}
  finally{try{const stopped=response?.cancel?.();stopped?.catch?.(()=>{})}catch{};job?.release();releaseAccount?.()}
 }
 return {adapter,requestProfiles:profiles,credentialBindings:P.clone(bindings),providerDescriptor:P.clone(P.descriptor),services:{read,execute,...extraServices},...extraHost,integrationStatus:{providerApi:'ofm-provider-api/3',realUpstream:'NOT_RUN',productionRegistration:'NOT_CONNECTED',...integration},async close(){rt.close();catalogs.clear();await cleanup()}}
}
