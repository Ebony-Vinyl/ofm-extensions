import * as P from './protocol.mjs'
const ID = P.ID, PID = P.PROVIDER_ID
const bindings = [{"target": "header", "name": "authorization", "secret": "accessToken", "prefix": "Bearer "}, {"target": "header", "name": "ai-resource-group", "secret": "resourceGroup", "prefix": ""}]
function lifetime() {
 let closed=false; const jobs=new Set()
 const open=signal=>{ if(closed) P.fail('CLOSED'); if(signal?.aborted) P.fail('CANCELLED') }
 function acquire(signal){ open(signal); const controller=new AbortController(),abort=()=>controller.abort(); signal?.addEventListener('abort',abort,{once:true});jobs.add(controller); if(signal?.aborted)abort(); return {signal:controller.signal,release(){jobs.delete(controller);signal?.removeEventListener('abort',abort)}} }
 async function run(signal,operation){const job=acquire(signal);try{const result=await P.waitAbort(Promise.resolve().then(()=>operation(job.signal)),job.signal);open(job.signal);return result}catch(error){open(job.signal); if(error?.code?.startsWith(ID.toUpperCase().replace(/-/g,'_')+'_'))throw error; P.fail(error?.status===401||error?.status===403?'AUTH_REJECTED':error?.status===429?'RATE_LIMITED':'HOST_REQUEST_FAILED',error?.status)}finally{job.release()}}
 async function sleep(ms,signal){let timer;try{await P.waitAbort(new Promise(resolve=>{timer=setTimeout(resolve,ms)}),signal)}finally{clearTimeout(timer)}}
 return {open,acquire,run,sleep,close(){closed=true;for(const job of jobs)job.abort();jobs.clear()}}
}
export function createSapAICoreHostServices({configuration={},authPorts={},sapPort,mediaPort,clock=Date.now}={}){
 P.keys(configuration,[],'INVALID_CONFIGURATION')
 if(typeof clock!=='function') P.fail('CLOCK_PORT_REQUIRED')
 if(typeof sapPort?.exchange!=='function'||typeof sapPort?.discover!=='function'||typeof sapPort?.requestStream!=='function'||typeof authPorts.withCredential!=='function')P.fail('SAP_HOST_PORT_REQUIRED')
 const rt=lifetime(),catalogs=new Map(),profiles={}
 const cacheKey=context=>JSON.stringify([P.accountKey(context.accountRef),context.credentialRef?.id,context.credentialRef?.revision])
 const cachedRows=context=>{const key=cacheKey(context),hit=catalogs.get(key);if(!hit)return null;if(clock()-hit.at>=300000){catalogs.delete(key);return null}return P.clone(hit.rows)}
 const remember=(context,rows)=>{catalogs.set(cacheKey(context),{at:clock(),rows:P.clone(rows)});while(catalogs.size>64)catalogs.delete(catalogs.keys().next().value);return rows}
 const privateCredential=async(context,signal)=>{if(typeof authPorts.withCredential!=='function')P.fail('PRIVATE_CREDENTIAL_PORT_REQUIRED');P.accountKey(context.accountRef);const result=await authPorts.withCredential(context.accountRef,({credential})=>P.clone(credential),{signal,expectedRevision:context.expectedRevision??context.credentialRef?.revision});rt.open(signal);if(!P.record(result?.secrets))P.fail('INVALID_CREDENTIAL');return result}
 const bootstrap=async(name,credential,signal,body,query)=>{rt.open(signal);if(typeof authPorts.bootstrapJson!=='function')P.fail('BOOTSTRAP_PORT_REQUIRED');const result=await authPorts.bootstrapJson({endpointId:ID+'.'+name,...(body===undefined?{}:{body:P.clone(body)}),...(query?{query:P.clone(query)}:{})},{signal,...(credential?{credential}:{}),timeoutMs:30000});rt.open(signal);return result}
 async function json(name,context,signal,body,query){
  const profile=profiles[ID+'.'+name];if(!profile || typeof context.transport?.requestJson!=='function')P.fail('JSON_PORT_REQUIRED')
  const target=new URL(profile.path,profile.origin);for(const [key,value]of Object.entries({...profile.queryValues,...query})){if(!(profile.queryKeys??[]).includes(key) && !Object.hasOwn(profile.queryValues??{},key))P.fail('QUERY_DENIED');target.searchParams.set(key,String(value))}
  const result=await context.transport.requestJson({requestId:ID+'-'+name,transport:'http',url:target.href,method:profile.method,headers:{},...(body===undefined?{}:{body:P.clone(body)}),...(profile.credentialBindings?.length||profile.signerId?{credentialRef:P.credential(context.credentialRef)}:{})},{signal,timeoutMs:30000,maxJsonBytes:4*1024*1024,retry:{maxAttempts:1}});rt.open(signal);return result
 }
 function authScope(context){if(!P.record(context)||typeof context.transactionId!=='string'||!context.transactionId||typeof context.nonce!=='string'||context.nonce.length<16||!P.descriptor.authMethods.some(method=>method.id===context.method?.id))P.fail('AUTH_CONTEXT_REQUIRED')}
 const extraServices={},extraHost={},integration={dynamicOrigins:'REQUIRES_REVIEWED_SAP_PORT',hostPortContract:'ofm-sap-aicore/1'},cleanup=async()=>{}
async function exchange(input,signal){
 const service=P.serviceKey(input),response=await sapPort.exchange({url:service.authOrigin+'/oauth/token',method:'POST',encoding:'application/x-www-form-urlencoded',body:'grant_type=client_credentials',authentication:{kind:'basic',usernameSecret:'clientId',passwordSecret:'clientSecret'}},{credential:{secrets:service},signal,redirect:'error',timeoutMs:15000,maxResponseBytes:65536})
 rt.open(signal)
 if(typeof response?.access_token!=='string'||!response.access_token||P.amount(response.expires_in)===null||response.expires_in<=0||response.expires_in>86400000||response.token_type!==undefined&&String(response.token_type).toLowerCase()!=='bearer')P.fail('INVALID_TOKEN_RESPONSE')
 return{secrets:{...service,accessToken:P.secret(response.access_token)},expiresAt:clock()+response.expires_in*1000}
}
async function beginAuth(context,signal){return{state:'completed',credential:await exchange(context.input,signal)}}
async function refreshAuth(context,signal){const old=context.credential?.secrets;if(!old)P.fail('INVALID_CREDENTIAL');return exchange({authUrl:old.authOrigin,baseUrl:old.aiOrigin,clientId:old.clientId,clientSecret:old.clientSecret,resourceGroup:old.resourceGroup},signal)}
async function readModels(context,signal){
 const credential=await privateCredential(context,signal),secret=credential.secrets,origin=P.sapOrigin(secret.aiOrigin)
 P.secret(secret.accessToken);if(typeof secret.resourceGroup!=='string'||!/^[\x21-\x7e]{1,128}$/.test(secret.resourceGroup))P.fail('INVALID_SERVICE_KEY')
 const payload=await sapPort.discover({origin,resourceGroup:secret.resourceGroup,paths:{deployments:'/v2/lm/deployments',configurations:'/v2/lm/configurations/',catalog:'/v2/lm/scenarios/foundation-models/models'},limits:{maxPages:128,maxRows:4096,maxRequests:512,maxBytes:16777216}},{credential,signal,redirect:'error',timeoutMs:15000})
 rt.open(signal);if(new TextEncoder().encode(JSON.stringify(payload)).byteLength>16777216)P.fail('DISCOVERY_TOO_LARGE')
 return remember(context,P.listModels(payload,context.accountRef,clock(),{aiOrigin:origin,resourceGroup:secret.resourceGroup}))
}
async function readUsage(context){return P.usageFromPayload({},context.accountRef,clock())}

 const adapter={
  async begin(context){return rt.run(context?.signal,async signal=>{authScope(context);return beginAuth(context,signal)})},
  async step(context){return rt.run(context?.signal,async()=>{P.fail('AUTH_RESTART_REQUIRED')})},
  async refresh(context){return rt.run(context?.signal,async signal=>{P.accountKey(context?.accountRef);if(!Number.isSafeInteger(context.expectedRevision)||context.expectedRevision<1)P.fail('REVISION_REQUIRED');return refreshAuth(context,signal)})},
 }
 const read={methods:{
  async 'models.list'(input,context){rt.open(context?.signal);P.scoped(input,context);const hit=cachedRows(context);return hit??rt.run(context.signal,signal=>readModels(context,signal))},
  async 'models.refresh'(input,context){rt.open(context?.signal);P.scoped(input,context);catalogs.delete(cacheKey(context));return rt.run(context.signal,signal=>readModels(context,signal,true))},
  async 'usage.read'(input,context){rt.open(context?.signal);P.scoped(input,context);return rt.run(context.signal,signal=>readUsage(context,signal))},
 }}
 async function* execute(request,context){
  let job,response,sequence=0,releaseAccount
  try{
   P.scoped({accountRef:request?.accountRef},context);job=rt.acquire(context.signal);const signal=job.signal

   const rows=cachedRows(context)??await readModels(context,signal),prepared=P.prepareRequest({...request,extensions:{...(request.extensions??{}),ofmCredentialRef:P.credential(context.credentialRef)}},{...context,catalogModels:rows,signal})
   const credential=await privateCredential(context,signal);if(new URL(prepared.url).origin!==P.sapOrigin(credential.secrets.aiOrigin))P.fail('DESTINATION_DENIED');response=await sapPort.requestStream(prepared,{credential,signal,resourceGroup:credential.secrets.resourceGroup,redirect:'error',timeoutMs:request.timeoutMs??900000})
   const body=response?.body??response
   for await(const event of P.responseEvents(body,request,{signal})){rt.open(signal);yield {...event,sequence:sequence++}}
  }catch(error){if(job?.signal.aborted||/CANCELLED/.test(error?.code??''))yield{requestId:request.requestId,sequence:sequence++,type:'cancelled',reason:'cancelled'};else yield{requestId:request.requestId,sequence:sequence++,type:'error',error:P.errorInfo(error,'execute')}}
  finally{try{const stopped=response?.cancel?.();stopped?.catch?.(()=>{})}catch{};job?.release();releaseAccount?.()}
 }
 return {adapter,requestProfiles:profiles,credentialBindings:P.clone(bindings),providerDescriptor:P.clone(P.descriptor),services:{read,execute,...extraServices},...extraHost,integrationStatus:{providerApi:'ofm-provider-api/3',realUpstream:'NOT_RUN',productionRegistration:'NOT_CONNECTED',...integration},async close(){rt.close();catalogs.clear();await cleanup()}}
}
