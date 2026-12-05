import * as P from './protocol.mjs'
const ID = P.ID, PID = P.PROVIDER_ID
const bindings = [{"target": "header", "name": "authorization", "secret": "modelBearerToken", "prefix": "Bearer "}]
function lifetime() {
 let closed=false; const jobs=new Set()
 const open=signal=>{ if(closed) P.fail('CLOSED'); if(signal?.aborted) P.fail('CANCELLED') }
 function acquire(signal){ open(signal); const controller=new AbortController(),abort=()=>controller.abort(); signal?.addEventListener('abort',abort,{once:true});jobs.add(controller); if(signal?.aborted)abort(); return {signal:controller.signal,release(){jobs.delete(controller);signal?.removeEventListener('abort',abort)}} }
 async function run(signal,operation){const job=acquire(signal);try{const result=await P.waitAbort(Promise.resolve().then(()=>operation(job.signal)),job.signal);open(job.signal);return result}catch(error){open(job.signal); if(error?.code?.startsWith(ID.toUpperCase().replace(/-/g,'_')+'_'))throw error; P.fail(error?.status===401||error?.status===403?'AUTH_REJECTED':error?.status===429?'RATE_LIMITED':'HOST_REQUEST_FAILED',error?.status)}finally{job.release()}}
 async function sleep(ms,signal){let timer;try{await P.waitAbort(new Promise(resolve=>{timer=setTimeout(resolve,ms)}),signal)}finally{clearTimeout(timer)}}
 return {open,acquire,run,sleep,close(){closed=true;for(const job of jobs)job.abort();jobs.clear()}}
}
export function createAStudioHostServices({configuration={},authPorts={},sapPort,mediaPort,clock=Date.now}={}){
 P.keys(configuration,[],'INVALID_CONFIGURATION')
 if(typeof clock!=='function') P.fail('CLOCK_PORT_REQUIRED')
 if(typeof authPorts.bootstrapJson!=='function') P.fail('BOOTSTRAP_PORT_REQUIRED')
 const rt=lifetime(),catalogs=new Map(),profiles={"astudio.responses": {"origin": "https://astronstudio-api-volces-prod.xf-yun.com", "path": "/model-gateway/v1/responses", "method": "POST", "staticHeaders": {"accept": "application/json", "content-type": "application/json"}, "credentialBindings": [{"target": "header", "name": "authorization", "secret": "modelBearerToken", "prefix": "Bearer "}]}, "astudio.models": {"origin": "https://astronstudio-api-volces-prod.xf-yun.com", "path": "/api/v1/model-manager/models", "method": "GET", "staticHeaders": {"accept": "application/json"}, "credentialBindings": [{"target": "header", "name": "authorization", "secret": "modelBearerToken", "prefix": "Bearer "}]}, "astudio.token": {"origin": "https://agent.xfyun.cn", "path": "/xingchen-studio/auth/bearer-token", "method": "POST", "staticHeaders": {"accept": "application/json", "content-type": "application/json", "clientType": "21", "studioVersion": "3.5.5"}, "credentialBindings": [{"target": "header", "name": "cookie", "secret": "sessionCookie", "prefix": ""}]}, "astudio.membership": {"origin": "https://agent.xfyun.cn", "path": "/xingchen-studio/membership/me", "method": "GET", "staticHeaders": {"accept": "application/json", "clientType": "21", "studioVersion": "3.5.5"}, "credentialBindings": [{"target": "header", "name": "cookie", "secret": "sessionCookie", "prefix": ""}]}, "astudio.balance": {"origin": "https://agent.xfyun.cn", "path": "/xingchen-studio/points/balance", "method": "GET", "staticHeaders": {"accept": "application/json", "clientType": "21", "studioVersion": "3.5.5"}, "credentialBindings": [{"target": "header", "name": "cookie", "secret": "sessionCookie", "prefix": ""}]}, "astudio.ledger": {"origin": "https://agent.xfyun.cn", "path": "/xingchen-studio/points/details", "method": "GET", "staticHeaders": {"accept": "application/json", "clientType": "21", "studioVersion": "3.5.5"}, "credentialBindings": [{"target": "header", "name": "cookie", "secret": "sessionCookie", "prefix": ""}], "queryKeys": ["pageNum", "pageSize", "direction", "startTime", "endTime"]}, "astudio.plan": {"origin": "https://agent.xfyun.cn", "path": "/xingchen-studio/membership/plan-config", "method": "GET", "staticHeaders": {"accept": "application/json", "clientType": "21", "studioVersion": "3.5.5"}, "credentialBindings": [{"target": "header", "name": "cookie", "secret": "sessionCookie", "prefix": ""}]}, "astudio.pending": {"origin": "https://agent.xfyun.cn", "path": "/xingchen-studio/client-popups/pending", "method": "GET", "staticHeaders": {"accept": "application/json", "clientType": "21", "studioVersion": "3.5.5"}, "credentialBindings": [{"target": "header", "name": "cookie", "secret": "sessionCookie", "prefix": ""}]}, "astudio.complete": {"origin": "https://agent.xfyun.cn", "path": "/xingchen-studio/client-popups/complete", "method": "POST", "staticHeaders": {"accept": "application/json", "content-type": "application/json", "clientType": "21", "studioVersion": "3.5.5"}, "credentialBindings": [{"target": "header", "name": "cookie", "secret": "sessionCookie", "prefix": ""}]}}
 delete profiles['astudio.responses'].staticHeaders.accept
 profiles['astudio.responses'].headers={...profiles['astudio.responses'].headers,accept:{enum:['application/json','text/event-stream']}}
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
 const receipts=new Map(),acting=new Set()
const integration={browser:'REQUIRES_SCOPED_COOKIE_CAPTURE_PORT',desktopImport:'HOST_SELECTED_ONLY',balances:'model-scoped pools in UsageSnapshot.extensions'},extraHost={},cleanup=async()=>{receipts.clear();acting.clear()}
function loginCredential(input){
 P.keys(input,['modelBearerToken','uid','sessionToken','accountId','ssoSessionId'],'INVALID_AUTH_INPUT')
 const secrets={modelBearerToken:P.secret(input.modelBearerToken)}
 if(input.uid!==undefined) secrets.uid=P.secret(input.uid)
 if(input.sessionToken!==undefined||input.ssoSessionId!==undefined||input.accountId!==undefined){
  const accountId=P.secret(input.accountId),parts=['account_id='+accountId]
  if(!input.sessionToken&&!input.ssoSessionId)P.fail('SESSION_MATERIAL_REQUIRED')
  if(input.sessionToken)parts.push('token='+P.secret(input.sessionToken))
  if(input.ssoSessionId){const s=P.secret(input.ssoSessionId);parts.push('ssoSessionId='+s,'sso_sessionid='+s)}
  if(parts.some(value=>/[;\r\n]/.test(value)))P.fail('INVALID_SESSION')
  secrets.sessionCookie=parts.join('; ');secrets.accountId=accountId
 }
 return {secrets}
}
async function beginAuth(context,signal){
 if(context.method.id==='token')return{state:'completed',credential:loginCredential(context.input)}
 let source
 if(context.method.id==='desktop-import'){
  P.keys(context.input,['selection'],'INVALID_AUTH_INPUT');P.secret(context.input.selection)
  if(typeof authPorts.desktopImport?.readSelected!=='function')P.fail('DESKTOP_IMPORT_PORT_REQUIRED')
  source=await authPorts.desktopImport.readSelected({selection:context.input.selection,maximumBytes:65536,signal})
 }else{
  P.keys(context.input,[],'INVALID_AUTH_INPUT')
  if(typeof authPorts.astudioBrowser?.capture!=='function')P.fail('BROWSER_COOKIE_PORT_NOT_READY')
  let capture
  try{
   capture=await authPorts.astudioBrowser.capture({packageId:ID,transactionId:context.transactionId,nonce:context.nonce,url:'https://agent.xfyun.cn/studio-credits',allowedOrigins:['https://agent.xfyun.cn'],isolatedProfile:true,timeoutMs:600000,signal})
   rt.open(signal)
   if(capture?.nonce!==context.nonce||!capture.session)P.fail('BROWSER_TRANSACTION_MISMATCH')
   source={session:capture.session}
  }finally{await capture?.close?.()}
 }
 rt.open(signal)
 const session=source?.session
 if(source?.modelBearerToken||source?.key){const credential=loginCredential({modelBearerToken:source.modelBearerToken??source.key,...(source.uid?{uid:String(source.uid)}:{}),...(session?{accountId:session.accountId,...(session.token?{sessionToken:session.token}:{}),...(session.ssoSessionId?{ssoSessionId:session.ssoSessionId}:{})}:{})});return{state:'completed',credential}}
 const temporary=loginCredential({modelBearerToken:'temporary',accountId:session?.accountId,...(session?.token?{sessionToken:session.token}:{}),...(session?.ssoSessionId?{ssoSessionId:session.ssoSessionId}:{})})
 const membership=P.studioData(await bootstrap('membership',temporary,signal)),uid=String(membership?.uid??'')
 if(!uid)P.fail('ACCOUNT_IDENTITY_REQUIRED')
 const exchanged=P.studioData(await bootstrap('token',temporary,signal))
 temporary.secrets.modelBearerToken=P.secret(exchanged?.modelBearerToken);temporary.secrets.uid=uid
 return{state:'completed',credential:temporary}
}
async function refreshAuth(context,signal){const credential=P.clone(context.credential);P.secret(credential?.secrets?.modelBearerToken);if(credential.secrets.sessionCookie){const result=P.studioData(await bootstrap('token',credential,signal));credential.secrets.modelBearerToken=P.secret(result?.modelBearerToken)}else P.listModels(await bootstrap('models',credential,signal),context.accountRef,clock());return credential}
async function readModels(context,signal){let payload;try{payload=await json('models',context,signal)}catch(error){rt.open(signal);if([401,403].includes(error?.status)||/AUTH_REJECTED/.test(error?.code??''))throw error;return P.clone(catalogs.get(cacheKey(context))??P.listModels(undefined,context.accountRef,clock()))}return remember(context,P.listModels(payload,context.accountRef,clock()))}
const studio=async(name,credential,signal,body,query)=>P.studioData(await bootstrap(name,credential,signal,body,query))
async function readExpiry(credential,signal,cap){const now=clock(),rows=[];for(let page=1;page<=10;page++){const value=await studio('ledger',credential,signal,undefined,{pageNum:String(page),pageSize:'50',direction:'CREDIT',startTime:P.cstTime(now-60*86400000),endTime:P.cstTime(now)});if(!Array.isArray(value?.items))P.fail('INVALID_LEDGER');rows.push(...value.items);if(value.items.length<50)break}return P.sparkExpiry(rows,cap,now)}
async function readUsage(context,signal){
 const credential=await privateCredential(context,signal)
 if(!credential.secrets.sessionCookie){await json('models',context,signal);return P.usageFromPayload({},context.accountRef,clock())}
 const tolerate=async name=>{try{return await studio(name,credential,signal)}catch(error){rt.open(signal);if(/AUTH_REJECTED/.test(error.code??''))throw error;return null}}
 const balance=await tolerate('balance'),membership=await tolerate('membership');let expiry=null
 if(P.amount(balance?.sparkTotalBalance)!==null)try{expiry=await readExpiry(credential,signal,balance.sparkTotalBalance)}catch(error){rt.open(signal);if(/AUTH_REJECTED/.test(error.code??''))throw error}
 return P.usageFromPayload({balance:balance??{},membership,expiry,models:catalogs.get(cacheKey(context))??P.listModels(undefined,context.accountRef,clock())},context.accountRef,clock())
}
async function dailyReward(input,context,signal){
 const credential=await privateCredential(context,signal)
 if(!credential.secrets.sessionCookie)return{outcome:'ineligible',credit:null}
 const config=await studio('plan',credential,signal);if(config?.dailyLoginEnabled===false)return{outcome:'inactive',credit:null}
 const read=async()=>P.grantFromLedger(await studio('ledger',credential,signal,undefined,P.dailyQuery(clock())))
 let grant=await read();if(grant)return{outcome:'done',credit:P.amount(grant.amount)}
 const pending=await studio('pending',credential,signal),popup=Array.isArray(pending)?pending.find(row=>row.componentType==='DAILY_REWARD_DIALOG'&&Number.isSafeInteger(row.popupId)&&row.popupId>0&&typeof row.instanceKey==='string'&&row.instanceKey.trim()):null
 if(!popup)return{outcome:'inactive',credit:null}
 await studio('complete',credential,signal,{popupId:popup.popupId,instanceKey:popup.instanceKey})
 grant=await read();if(!grant){await rt.sleep(1500,signal);grant=await read()}
 return{outcome:grant?'claimed':'unconfirmed',credit:grant?P.amount(grant.amount):null}
}
const extraServices={actions:{async invoke(input,context){
 rt.open(context?.signal);P.keys(input,['requestId','actionId','accountRef','input','idempotencyKey'],'INVALID_ACTION');P.scoped({accountRef:input.accountRef},context);P.keys(input.input,[],'INVALID_ACTION');if(input.actionId!=='checkin'||!/^[-A-Za-z0-9._:]{1,128}$/.test(input.requestId??'')||!/^[-A-Za-z0-9._:]{1,128}$/.test(input.idempotencyKey??''))P.fail('INVALID_ACTION')
 const scope=cacheKey(context),key=scope+':'+input.idempotencyKey;if(receipts.has(key))return{...P.clone(receipts.get(key)),requestId:input.requestId};if(acting.has(scope))P.fail('ACTION_BUSY');acting.add(scope)
 try{return await rt.run(context.signal,async signal=>{const result=await dailyReward(input,context,signal),failed=result.outcome==='unconfirmed',response={requestId:input.requestId,actionId:'checkin',accountRef:P.clone(context.accountRef),input:{},idempotencyKey:input.idempotencyKey,state:failed?'failed':'succeeded',progress:null,result,...(failed?{error:P.errorInfo({code:'UNCONFIRMED'},'checkin')}:{})};receipts.set(key,P.clone(response));while(receipts.size>128)receipts.delete(receipts.keys().next().value);return response})}finally{acting.delete(scope)}
}}}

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
