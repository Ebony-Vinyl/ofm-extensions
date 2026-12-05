import * as P from './protocol.mjs'
const ID = P.ID, PID = P.PROVIDER_ID
const bindings = []
function lifetime() {
 let closed=false; const jobs=new Set()
 const open=signal=>{ if(closed) P.fail('CLOSED'); if(signal?.aborted) P.fail('CANCELLED') }
 function acquire(signal){ open(signal); const controller=new AbortController(),abort=()=>controller.abort(); signal?.addEventListener('abort',abort,{once:true});jobs.add(controller); if(signal?.aborted)abort(); return {signal:controller.signal,release(){jobs.delete(controller);signal?.removeEventListener('abort',abort)}} }
 async function run(signal,operation){const job=acquire(signal);try{const result=await P.waitAbort(Promise.resolve().then(()=>operation(job.signal)),job.signal);open(job.signal);return result}catch(error){open(job.signal); if(error?.code?.startsWith(ID.toUpperCase().replace(/-/g,'_')+'_'))throw error; P.fail(error?.status===401||error?.status===403?'AUTH_REJECTED':error?.status===429?'RATE_LIMITED':'HOST_REQUEST_FAILED',error?.status)}finally{job.release()}}
 async function sleep(ms,signal){let timer;try{await P.waitAbort(new Promise(resolve=>{timer=setTimeout(resolve,ms)}),signal)}finally{clearTimeout(timer)}}
 return {open,acquire,run,sleep,close(){closed=true;for(const job of jobs)job.abort();jobs.clear()}}
}
export function createOrcaTermHostServices({configuration={},authPorts={},sapPort,mediaPort,clock=Date.now}={}){
 P.keys(configuration,[],'INVALID_CONFIGURATION')
 if(typeof clock!=='function') P.fail('CLOCK_PORT_REQUIRED')
 if(typeof authPorts.bootstrapJson!=='function') P.fail('BOOTSTRAP_PORT_REQUIRED')
 const rt=lifetime(),catalogs=new Map(),profiles={"orcaterm.chat": {"origin": "https://lightai.cloud.tencent.com", "path": "/assistant/chat", "method": "POST", "staticHeaders": {"accept": "application/json", "content-type": "application/json"}, "credentialBindings": [], "signerId": "orcaterm-auth-v1", "queryValues": {"name": "orcaterm", "mode": "0"}, "privateQuery": true, "headers": {"x-seqid": {}}, "bodySchema": {"type": "object"}}, "orcaterm.billing-cookie": {"origin": "https://api.orcaterm.cloud.tencent.com", "path": "/cgi/api", "method": "POST", "staticHeaders": {"accept": "application/json", "content-type": "application/json"}, "credentialBindings": [], "signerId": "orcaterm-auth-v1", "queryValues": {"action": "DescribeUserBillingStatus"}, "privateQuery": true, "bodySchema": {"type": "object"}}, "orcaterm.billing-token": {"origin": "https://orcaterm.com", "path": "/cgi/api", "method": "POST", "staticHeaders": {"accept": "application/json", "content-type": "application/json"}, "credentialBindings": [], "signerId": "orcaterm-auth-v1", "queryValues": {"action": "DescribeUserBillingStatus"}, "privateQuery": true, "bodySchema": {"type": "object"}}, "orcaterm.refresh": {"origin": "https://orcaterm.com", "path": "/cgi/api", "method": "POST", "staticHeaders": {"accept": "application/json", "content-type": "application/json"}, "credentialBindings": [], "signerId": "orcaterm-auth-v1", "queryValues": {"action": "OAuthRefreshToken"}, "privateQuery": true, "bodySchema": {"type": "object"}}, "orcaterm.wechat-config": {"origin": "https://orcaterm.com", "path": "/oauth/wechat/config", "method": "GET", "staticHeaders": {"accept": "application/json"}, "credentialBindings": []}, "orcaterm.wechat-exchange": {"origin": "https://orcaterm.com", "path": "/oauth/wechat/exchange", "method": "POST", "staticHeaders": {"accept": "application/json", "content-type": "application/json"}, "credentialBindings": [{"target": "body", "path": ["code"], "secret": "authCode"}]}}
 delete profiles['orcaterm.chat'].staticHeaders.accept
 profiles['orcaterm.chat'].headers={...profiles['orcaterm.chat'].headers,accept:{enum:['application/json','text/event-stream']}}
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
 const active=new Set(),nextAllowed=new Map()
const integration={maxConcurrency:1,refreshLeadMs:5400000,wechat:'REQUIRES_SCOPED_CALLBACK_PORT',streamSafety:'buffered-envelope-validation'},extraServices={},cleanup=async()=>{active.clear();nextAllowed.clear()}
function fromToken(value,refreshToken){const secrets={accessToken:P.secret(value)};if(refreshToken)secrets.refreshToken=P.secret(refreshToken);return{secrets}}
function fromCookie(value){
 if(typeof value!=='string'||value.length>16384||/[\r\n]/.test(value))P.fail('INVALID_COOKIE')
 const selected=new Map();for(const part of value.split(';')){const index=part.indexOf('=');if(index<1)continue;const key=part.slice(0,index).trim(),data=part.slice(index+1).trim();if(['uin','skey','p_uin','p_skey'].includes(key)){if(selected.has(key)||!data||/[\s;\x00-\x1f\x7f]/.test(data))P.fail('INVALID_COOKIE');selected.set(key,data)}}
 const uin=selected.get('uin')??selected.get('p_uin'),skey=selected.get('skey')??selected.get('p_skey');if(!uin||!skey)P.fail('COOKIE_PAIR_REQUIRED')
 const parts=['uin='+uin,'skey='+skey];for(const name of ['p_uin','p_skey'])if(selected.has(name))parts.push(name+'='+selected.get(name))
 return{secrets:{sessionCookie:parts.join('; '),skey}}
}
async function beginAuth(context,signal){
 if(context.method.id==='token'){P.keys(context.input,['accessToken','refreshToken'],'INVALID_AUTH_INPUT');return{state:'completed',credential:fromToken(context.input.accessToken,context.input.refreshToken)}}
 if(context.method.id==='cookie'){P.keys(context.input,['cookie'],'INVALID_AUTH_INPUT');return{state:'completed',credential:fromCookie(context.input.cookie)}}
 P.keys(context.input,[],'INVALID_AUTH_INPUT')
 if(typeof authPorts.wechat?.authorize!=='function')P.fail('WECHAT_CALLBACK_PORT_REQUIRED')
 const envelope=await bootstrap('wechat-config',undefined,signal),data=envelope?.data
 if(Number(envelope?.code)!==0||!data)P.fail('WECHAT_CONFIG_FAILED')
 for(const key of ['appid','redirect_uri','state','scope'])P.secret(data[key])
 const redirect=new URL(data.redirect_uri);if(redirect.protocol!=='https:'||redirect.origin!=='https://orcaterm.com')P.fail('WECHAT_REDIRECT_DENIED')
 const url=new URL('https://open.weixin.qq.com/connect/qrconnect');for(const [key,value]of Object.entries({appid:data.appid,redirect_uri:data.redirect_uri,response_type:'code',scope:data.scope,state:data.state}))url.searchParams.set(key,value)
 const result=await authPorts.wechat.authorize({packageId:ID,transactionId:context.transactionId,nonce:context.nonce,url:url.href,expectedState:data.state,isolatedProfile:true,signal})
 rt.open(signal);if(result?.state!==data.state||result?.nonce!==context.nonce)P.fail('WECHAT_TRANSACTION_MISMATCH')
 const exchanged=await bootstrap('wechat-exchange',{secrets:{authCode:P.secret(result.code)}},signal,{state:data.state,client:'desktop'}),token=exchanged?.data
 if(Number(exchanged?.code)!==0||!token?.userId)P.fail('WECHAT_EXCHANGE_FAILED')
 const credential=fromToken(token.accessToken,token.refreshToken);if(P.amount(token.expiresIn)>0)credential.expiresAt=clock()+token.expiresIn*1000
 return{state:'completed',credential}
}
async function refreshAuth(context,signal){
 const old=context.credential;if(old?.secrets?.sessionCookie)return P.clone(old)
 P.secret(old?.secrets?.accessToken)
 try{const payload=await bootstrap('refresh',old,signal,{action:'OAuthRefreshToken',data:{}}),data=payload?.data?.Response??payload?.data;if(!data)P.fail('REFRESH_FAILED');const credential=fromToken(data.accessToken??data.AccessToken,data.refreshToken??data.RefreshToken??old.secrets.refreshToken);const seconds=data.expiresIn??data.ExpiresIn;if(P.amount(seconds)>0)credential.expiresAt=clock()+seconds*1000;return credential}catch(error){rt.open(signal);if(old.expiresAt>clock()+60000)P.fail('RENEWAL_FAILED_TOKEN_STILL_VALID');throw error}
}
async function readModels(context){return remember(context,P.listModels(undefined,context.accountRef,clock()))}
async function readUsage(context,signal){const credential=await privateCredential(context,signal),name=credential.secrets.sessionCookie?'billing-cookie':'billing-token',payload=await bootstrap(name,credential,signal,{action:'DescribeUserBillingStatus',data:{}});return P.usageFromPayload(payload,context.accountRef,clock())}
function signer(draft,{credential,accountRef,signal}={}){
 rt.open(signal);if(accountRef)P.accountKey(accountRef)
 const target=new URL(draft.url),secret=credential?.secrets,query=[...target.searchParams.keys()]
 if(!secret||target.username||target['pass'+'word']||target.hash||draft.method!=='POST')P.fail('SIGNER_SCOPE_DENIED')
 const chat=target.origin==='https://lightai.cloud.tencent.com'&&target.pathname==='/assistant/chat'&&target.searchParams.get('name')==='orcaterm'&&target.searchParams.get('mode')==='0'&&query.every(key=>['name','mode'].includes(key))
 const billing=['https://orcaterm.com','https://api.orcaterm.cloud.tencent.com'].includes(target.origin)&&target.pathname==='/cgi/api'&&query.every(key=>key==='action')&&['DescribeUserBillingStatus','OAuthRefreshToken'].includes(target.searchParams.get('action'))
 if(!chat&&!billing)P.fail('SIGNER_SCOPE_DENIED')
 const headers={...draft.headers,origin:'https://orcaterm.cloud.tencent.com',referer:'https://orcaterm.cloud.tencent.com/terminal'}
 let body=draft.body
 if(target.searchParams.get('action')==='OAuthRefreshToken'){
  if(target.origin!=='https://orcaterm.com')P.fail('SIGNER_SCOPE_DENIED')
  body=new TextEncoder().encode(JSON.stringify({action:'OAuthRefreshToken',data:secret.refreshToken?{refreshToken:P.secret(secret.refreshToken)}:{accessToken:P.secret(secret.accessToken)}}))
 }else if(secret.sessionCookie){
  if(!chat&&target.origin!=='https://api.orcaterm.cloud.tencent.com')P.fail('SIGNER_SCOPE_DENIED')
  headers.cookie=secret.sessionCookie;const csrf=P.csrfCode(P.secret(secret.skey));if(chat)target.searchParams.set('csrfCode',csrf);else headers['x-csrfcode']=csrf
 }else{
  const token=P.secret(secret.accessToken);if(chat){headers.authorization='Bearer '+token;headers['x-product']='orcaterm'}else{if(target.origin!=='https://orcaterm.com')P.fail('SIGNER_SCOPE_DENIED');headers.cookie='ot_session='+token;headers.origin=target.origin;headers.referer=target.origin+'/terminal';headers['x-referer']=headers.referer}
 }
 return{...draft,url:target.href,headers,body}
}
const extraHost={signers:{'orcaterm-auth-v1':signer}}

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
   const account=cacheKey(context);if(active.has(account))P.fail('ACCOUNT_BUSY');active.add(account);releaseAccount=()=>active.delete(account);const delay=Math.max(0,(nextAllowed.get(account)??0)-clock());if(delay)await rt.sleep(delay,signal);nextAllowed.set(account,clock()+6000);while(nextAllowed.size>128)nextAllowed.delete(nextAllowed.keys().next().value)
   const rows=catalogs.get(cacheKey(context))??await readModels(context,signal),prepared=P.prepareRequest({...request,extensions:{...(request.extensions??{}),ofmCredentialRef:P.credential(context.credentialRef)}},{...context,catalogModels:rows,signal})
   if(typeof context.transport?.requestStream!=='function')P.fail('STREAM_PORT_REQUIRED');response=await context.transport.requestStream(prepared,{signal,timeoutMs:request.timeoutMs??120000,retry:{maxAttempts:1}})
   const body=response?.body??response
   for await(const event of P.responseEvents(body,request,{signal})){rt.open(signal);yield {...event,sequence:sequence++}}
  }catch(error){if(job?.signal.aborted||/CANCELLED/.test(error?.code??''))yield{requestId:request.requestId,sequence:sequence++,type:'cancelled',reason:'cancelled'};else yield{requestId:request.requestId,sequence:sequence++,type:'error',error:P.errorInfo(error,'execute')}}
  finally{try{const stopped=response?.cancel?.();stopped?.catch?.(()=>{})}catch{};job?.release();releaseAccount?.()}
 }
 return {adapter,requestProfiles:profiles,credentialBindings:P.clone(bindings),providerDescriptor:P.clone(P.descriptor),services:{read,execute,...extraServices},...extraHost,integrationStatus:{providerApi:'ofm-provider-api/3',realUpstream:'NOT_RUN',productionRegistration:'NOT_CONNECTED',...integration},async close(){rt.close();catalogs.clear();await cleanup()}}
}
