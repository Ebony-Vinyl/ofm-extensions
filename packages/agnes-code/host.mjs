import {ID,APP,VERSION,PROVIDER_IDS,BASE_PATH,descriptorOf,endpoint,bearer,configuration,copy,exact,safe,plain,fail,aborted,wait,accountKey,scoped,credentialRefOf,prepareRequest,parseModels,parseUsage,httpBody,responseEvents,errorOf,uuid,boundedPrompt,tabbitRunBody,checkinResult,walletFromHtml,number} from './protocol.mjs'
export function createAgnesCodeHostServices({providerId=ID,configuration:settings={},authPorts={},clock=Date.now,randomId=uuid,sleep=null}={}) {
  if(!PROVIDER_IDS.includes(providerId))fail('PROVIDER_SCOPE');settings=configuration(settings)
  let closed=false;const active=new Set(),rooms=new Map(),busy=new Set()
  function open(signal){if(closed)fail('CLOSED');aborted(signal)}
  async function pause(ms,signal){let timer;try{await wait(new Promise(resolve=>{timer=setTimeout(resolve,ms)}),signal)}finally{clearTimeout(timer)}}
  const nap=(ms,signal)=>typeof sleep==='function'?wait(Promise.resolve(sleep(ms)),signal):pause(ms,signal)
  async function job(signal,operation){open(signal);const ac=new AbortController(),relay=()=>ac.abort();active.add(ac);signal?.addEventListener('abort',relay,{once:true});if(signal?.aborted)relay();try{return await operation(ac.signal)}finally{active.delete(ac);signal?.removeEventListener('abort',relay)}}
  function hostScope(input,context){open(context?.signal);scoped(input,context);if(context.packageId!==ID||context.providerId!==providerId||input.accountRef.providerId!==providerId||!/^[a-f0-9]{64}$/.test(context.artifactDigest??'')||!Number.isSafeInteger(context.expectedRevision)||context.expectedRevision<1||context.credentialRef?.revision!==context.expectedRevision)fail('HOST_SCOPE');credentialRefOf(input,context)}
  const binding=secret=>secret==='cookie'?[{target:'header',name:'cookie',secret:'cookie',prefix:''}]:secret==='basicTicket'?[{target:'header',name:'authorization',secret:'basicTicket',prefix:''}]:bearer(secret)
  const origin=endpoint(providerId)
  const profiles={models:{origin,path:BASE_PATH+'/models',method:'GET',staticHeaders:{accept:'application/json'},credentialBindings:binding(ID==='agnes-code'?'accessToken':ID==='mclaw'?'llmKey':'apiKey')},chat:{origin,path:BASE_PATH+'/chat/completions',method:'POST',credentialBindings:binding(ID==='agnes-code'?'accessToken':ID==='mclaw'?'llmKey':'apiKey')}}
  async function request(context,url,method='GET',body,secret,extra={}){
    open(context.signal);if(typeof context.transport?.requestJson!=='function')fail('TRANSPORT_PORT_REQUIRED')
    const prepared={requestId:context.requestId??'read',transport:'http',url,method,headers:{accept:'application/json',...(method==='POST'?{'content-type':'application/json'}:{}),...extra},...(body!==undefined?{body}:{}),credentialRef:copy(context.credentialRef)}
    const response=await wait(context.transport.requestJson(prepared,{signal:context.signal,timeoutMs:20000,maxJsonBytes:2097152,retry:{maxAttempts:1}}),context.signal);open(context.signal);return httpBody(response)
  }
  async function bootstrap(url,method,body,credential,bindings,signal,headers={}){
    open(signal);if(typeof authPorts.bootstrapJson!=='function')fail('BOOTSTRAP_PORT_REQUIRED')
    const result=await wait(authPorts.bootstrapJson({requestId:'auth',transport:'http',url,method,headers:{accept:'application/json',...(method==='POST'?{'content-type':'application/json'}:{}),...headers},...(body!==undefined?{body}:{})},{credential:copy(credential),credentialBindings:copy(bindings),signal,timeoutMs:20000,redirect:'error'}),signal);open(signal);return httpBody(result)
  }
  async function privateRead(context,operation){if(typeof authPorts.withCredential!=='function')fail('PRIVATE_CREDENTIAL_PORT_REQUIRED');return wait(authPorts.withCredential(context.accountRef,async value=>{open(context.signal);return operation(value.credential?.secrets??{})},{signal:context.signal,expectedRevision:context.expectedRevision,credentialRef:copy(context.credentialRef)}),context.signal)}
  async function browser(context,spec){if(typeof authPorts.authorizeBrowser!=='function')fail('BROWSER_PORT_REQUIRED');const value=await wait(authPorts.authorizeBrowser({packageId:ID,providerId,transactionId:context.transactionId,nonce:context.nonce,isolatedProfile:true,...spec,signal:context.signal}),context.signal);open(context.signal);safe(value);return value}
  function token(v){if(typeof v!=='string'||!v.trim()||v.length>65536||/[\u0000-\u001f\u007f]/.test(v))fail('AUTH_INPUT_INVALID');return v.trim()}
  // Agnes Code desktop import can hold more than one record: 1.x sessions and
  // 2.x account files (several accounts per machine). One bad record (expired,
  // another site, an untrusted origin) must not hide a live account of this
  // site; only when none survives does the reason get reported, untrusted
  // first, then the other site, then expired.
  const SITES={intl:"https://api-agnes-code.agnes-ai.com",cn:"https://api-agnes-code.agnes-ai.cn"}
  const B64="ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_"
  function decodeB64Url(text){const clean=String(text??"").replace(/=+$/,"");let bits=0,acc=0,out="";for(const ch of clean){const i=B64.indexOf(ch);if(i<0)return "";acc=(acc<<6)|i;bits+=6;if(bits>=8){bits-=8;out+=String.fromCharCode((acc>>bits)&0xff)}}return out}
  function knownSite(value){if(typeof value!=="string"||!value)return null;try{const base=new URL(value).origin;if(base===SITES.intl||base===SITES.cn)return base}catch{}return null}
  function jwtExpired(text,now){const parts=String(text??"").split(".");if(parts.length!==3)return false;const payload=decodeB64Url(parts[1]);if(!payload)return false;let value;try{value=JSON.parse(payload)}catch{return false}return typeof value?.exp==="number"&&Number.isFinite(value.exp)&&value.exp*1000<=now}
  function desktopToken(result,expected){
    const rows=Array.isArray(result)?result:Array.isArray(result?.accounts)?result.accounts:[result]
    if(!rows.length)fail("AUTH_BROWSER_RESULT")
    let sawUntrusted=false,sawOther=false,sawExpired=false
    const now=clock()
    for(const row of rows){
      if(!plain(row))continue
      const rawBase=typeof row.bffPublicBaseUrl==="string"?row.bffPublicBaseUrl:""
      const site=rawBase?knownSite(rawBase):SITES.intl
      if(rawBase&&!site){sawUntrusted=true;continue}
      if(site!==expected){sawOther=true;continue}
      const value=typeof row.accessToken==="string"?row.accessToken:typeof row.token==="string"?row.token:""
      if(!value.trim())continue
      if(row.expired===true||jwtExpired(value,now)){sawExpired=true;continue}
      return token(value)
    }
    if(sawUntrusted)fail("AUTH_SESSION_UNTRUSTED")
    if(sawOther)fail("AUTH_SITE_MISMATCH")
    if(sawExpired)fail("AUTH_SESSION_EXPIRED")
    fail("AUTH_BROWSER_RESULT")
  }
  const adapter={
    async begin(raw){return job(raw?.signal,async signal=>{
      const context={...raw,signal};if(!localAuth(context))fail('AUTH_CONTEXT');const input=context.input??{};safe(input);let secrets
      if(ID==='agnes-code'){
        if(context.method.id==='access-token'){exact(input,['accessToken'],['accessToken']);secrets={accessToken:token(input.accessToken)}}
        else if(context.method.id==='browser'){
          exact(input,[]);const base=origin.replace('api-agnes-code.','app.'),r=await browser(context,{url:base+'/login',clientId:'agnes-cli',callbackPath:'/auth/callback',callbackMethods:['GET','POST'],corsOrigin:base,timeoutMs:180000})
          if(r.state!==context.nonce||!/^http:\/\/127\.0\.0\.1:\d+\/auth\/callback$/.test(r.redirectUri??''))fail('AUTH_CALLBACK_SCOPE')
          let data;for(const client of ['agnes-cli','agnes-code']){const body=await bootstrap(origin+'/api/v1/code/auth/exchange-code','POST',{code:token(r.code),redirect_uri:r.redirectUri,state:r.state,client_id:client},{secrets:{}},[],signal,{origin:base,'x-platform':'1'});if(['000000','0'].includes(String(body.code))&&body.data?.access_token){data=body.data;break}}
          if(!data)fail('AUTH_EXCHANGE_FAILED');secrets={accessToken:token(data.access_token)}
        }else if(context.method.id==='desktop-session'){
          exact(input,[]);if(typeof authPorts.importDesktopSession!=='function')fail('DESKTOP_PORT_REQUIRED');const r=await wait(authPorts.importDesktopSession({packageId:ID,providerId,consentRequired:true,expectedOrigin:origin,signal}),signal);safe(r);secrets={accessToken:desktopToken(r,origin)}
        }else fail('AUTH_METHOD')
        await bootstrap(origin+'/v1/models','GET',undefined,{secrets},binding('accessToken'),signal)
      }else if(ID==='tabbit'){
        if(context.method.id==='token'){exact(input,['token','site'],['token','site']);if(!['cn','intl'].includes(input.site))fail('AUTH_SITE');secrets={cookie:'token='+token(input.token).replace(/^token=/,''),site:input.site}}
        else if(context.method.id==='desktop-session'){exact(input,[]);if(typeof authPorts.importDesktopSession!=='function')fail('DESKTOP_PORT_REQUIRED');const r=await wait(authPorts.importDesktopSession({packageId:ID,providerId,consentRequired:true,platform:'darwin',signal}),signal);safe(r);if(!['cn','intl'].includes(r.site))fail('AUTH_SITE');secrets={cookie:token(r.cookie),site:r.site}}
        else fail('AUTH_METHOD')
        await bootstrap(tabbitSite(secrets)+'/api/commerce/quota/v1/usage','GET',undefined,{secrets},binding('cookie'),signal,tabbitHeaders(secrets))
      }else if(ID==='mclaw'){
        exact(input,[]);if(context.method.id!=='browser')fail('AUTH_METHOD');const r=await browser(context,{url:'https://yun.139.com',captureCookie:'authorization',allowedOrigins:['https://yun.139.com'],persistIsolatedProfile:true,timeoutMs:300000});secrets=await mclawCredential(r,signal)
      }else{
        if(context.method.id==='api-key'){exact(input,['apiKey'],['apiKey']);secrets={apiKey:token(input.apiKey)}}
        else if(context.method.id==='browser'){exact(input,[]);const r=await browser(context,{url:origin+'/auth/login?return_url=%2Fauth%2F',allowedOrigins:[origin],captureCookieDomain:'bailucode.com',timeoutMs:300000});secrets={portalCookie:token(r.cookie)};const list=await bootstrap(origin+'/api/api_keys','POST',{action:'get_keys'},{secrets},[{target:'header',name:'cookie',secret:'portalCookie',prefix:''}],signal);let key=list.keys?.find(k=>(k.is_active===true||k.is_active===1)&&typeof k.api_key_full==='string'&&k.api_key_full.startsWith('sk-'))?.api_key_full
          if(!key){const created=await bootstrap(origin+'/api/api_keys','POST',{action:'create_key',key_name:'ofm'},{secrets},[{target:'header',name:'cookie',secret:'portalCookie',prefix:''}],signal);key=created.key?.api_key_full??created.api_key_full}secrets.apiKey=token(key)
        }else fail('AUTH_METHOD')
        await bootstrap(origin+BASE_PATH+'/models','GET',undefined,{secrets},binding('apiKey'),signal,{'user-agent':'ofm-bailucode/0.1.0'})
      }
      return {state:'completed',credential:{secrets}}
    })},
    async refresh(raw){return job(raw?.signal,async signal=>{const secrets=raw.credential?.secrets;if(!plain(secrets))fail('REAUTH_REQUIRED');safe(secrets);if(ID==='mclaw'){if(typeof authPorts.refreshBrowser!=='function')fail('BROWSER_PORT_REQUIRED');const next=await wait(authPorts.refreshBrowser({packageId:ID,providerId,profileId:secrets.profileId,expectedSubject:secrets.subject,signal}),signal);if(next.subject!==secrets.subject)fail('REFRESH_ACCOUNT_MISMATCH');return {secrets:await mclawCredential(next,signal)}}return copy(raw.credential)})},
    async step(){fail('AUTH_RESTART_REQUIRED')},
  }
  function localAuth(context){return localIdValue(context.transactionId)&&typeof context.nonce==='string'&&context.nonce.length>=16&&descriptorOf(providerId).authMethods.some(m=>m.id===context.method?.id)}
  function localIdValue(v){return typeof v==='string'&&/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(v)}
  async function mclawCredential(r,signal){safe(r);const basicTicket=token(r.basicTicket);if(!basicTicket.startsWith('Basic ')||!localIdValue(r.profileId)||!localIdValue(r.subject))fail('AUTH_BROWSER_RESULT');const secrets={basicTicket,profileId:r.profileId,subject:r.subject};const result=await bootstrap(origin+'/api/llm/apikey/get','POST',{channelId:'102001'},{secrets},binding('basicTicket'),signal,{'x-yun-api-version':'v1'});if(result.success!==true||!result.data?.apikey)fail('AUTH_KEY_REQUIRED');return {...secrets,llmKey:token(result.data.apikey)}}
  function tabbitSite(secrets){if(!['cn','intl'].includes(secrets.site))fail('AUTH_SITE');return secrets.site==='intl'?'https://web.tabbit.ai':'https://web.tabbit.com'}
  function tabbitHeaders(secrets){const site=tabbitSite(secrets),id=randomId();if(!/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(id))fail('RANDOM_ID_INVALID');return {origin:site,referer:site+'/newtab','unique-uuid':id}}
  async function tabbitCall(context,secrets,path,method='GET',body){return request(context,tabbitSite(secrets)+path,method,body,'cookie',tabbitHeaders(secrets))}
  const methods={
    async 'models.list'(input,context){exact(input,['accountRef'],['accountRef']);hostScope(input,context);return job(context.signal,async signal=>{const c={...context,signal};let payload
      if(ID==='tabbit')payload=await privateRead(c,s=>tabbitCall(c,s,'/proxy/v1/model_config/models?a=0&scene=chat'))
      else if(ID==='mclaw'){const headers={'x-yun-api-version':'v1','x-yun-app-channel':'101',origin:'mcloudlocal://yun.139.com'};const agents=await request(c,origin+'/api/adapter/assistant/agent/list','POST',{sourceChannel:'101',sceneType:'homePage'},'basicTicket',headers);const rates=await request(c,origin+'/api/llm/apikey/get','POST',{channelId:'102001'},'basicTicket',{'x-yun-api-version':'v1'});payload={agents,rates}}
      else payload=await request(c,origin+BASE_PATH+'/models')
      return parseModels(payload,c.accountRef,settings)
    })},
    async 'usage.read'(input,context){exact(input,['accountRef'],['accountRef']);hostScope(input,context);return job(context.signal,async signal=>{const c={...context,signal};let raw
      if(ID==='agnes-code'){try{raw=await request(c,origin+'/api/v2/subscription/credits-balance')}catch(e){if(e.status!==404)throw e;raw=await request(c,origin.replace('api-agnes-code.','api.')+'/api/v2/subscription/credits-balance')}}
      else if(ID==='tabbit')raw=await privateRead(c,s=>tabbitCall(c,s,'/api/commerce/quota/v1/usage'))
      else if(ID==='mclaw')raw=await request(c,'https://ypqy.mcloud.139.com/isbo2/openApi/queryAvailableBenefitV2','POST',{account:{userDomainId:''}},'basicTicket')
      else raw=await privateRead(c,async s=>s.portalCookie?portal(c):{})
      return parseUsage(raw,c.accountRef,clock())
    })},
  }
  async function portal(context){if(typeof context.transport?.requestStream!=='function')fail('TRANSPORT_PORT_REQUIRED');const result=await wait(context.transport.requestStream({requestId:'portal',transport:'http',url:origin+'/auth/',method:'GET',headers:{accept:'text/html','user-agent':'ofm-bailucode/0.1.0'},credentialRef:copy(context.credentialRef)},{signal:context.signal,timeoutMs:20000,maxBytes:2097152}),context.signal);if(result.status!==200)throw Object.assign(Error('PORTAL_UNAVAILABLE'),{status:result.status});let text='';const decoder=new TextDecoder('utf-8',{fatal:true}),iterator=result.body?.[Symbol.asyncIterator]?.()??result.body?.[Symbol.iterator]?.();if(!iterator)fail('PORTAL_INVALID');try{for(;;){const step=await wait(iterator.next(),context.signal);if(step.done)break;const chunk=step.value;text+=typeof chunk==='string'?chunk:decoder.decode(chunk,{stream:true});if(text.length>2097152)fail('PORTAL_INVALID')}text+=decoder.decode();return walletFromHtml(text)}finally{try{Promise.resolve(iterator.return?.()).catch(()=>{})}catch{}}}
  // The daily grant is credited server-side; poll the balance a bounded number
  // of times and stop as soon as it moves (three tries, 800ms apart at most).
  // A read that fails keeps its status and words; only a 401 is a dead sign-in.
  async function agnesCheckin(c,signal){
    const balance=()=>methods["usage.read"]({accountRef:c.accountRef},c)
    const remaining=usage=>usage.windows.find(w=>w.id==="credits")?.remaining
    const failed=error=>{if(error?.status===401)throw error;const said=typeof error?.said==="string"?error.said:"";return {outcome:"failed",message:`积分余额读取失败（HTTP ${error?.status??"未知"}${said?`：${said}`:""}）`}}
    let before
    try{before=await balance()}catch(error){return failed(error)}
    try{await methods["models.list"]({accountRef:c.accountRef},c)}catch(error){if(error?.status===401)throw error}
    let after=before
    for(let attempt=0;attempt<3;attempt+=1){
      await nap(800,signal)
      try{after=await balance()}catch(error){return failed(error)}
      const moved=remaining(after),start=remaining(before)
      if(moved!==undefined&&start!==undefined&&moved>start)break
    }
    const a=remaining(after),b=remaining(before)
    return a!==undefined&&b!==undefined&&a>b?{outcome:"claimed",credit:a-b}:{outcome:"inactive"}
  }
  async function checkin(input,context){exact(input,['requestId','accountRef','actionId','input','idempotencyKey'],['requestId','accountRef','actionId','input','idempotencyKey']);exact(input.input,[]);hostScope(input,context);if(input.actionId!=='checkin'||!localIdValue(input.requestId)||!localIdValue(input.idempotencyKey)||ID==='mclaw')fail('ACTION_INVALID');return job(context.signal,async signal=>{const c={...context,signal};let result
    if(ID==='agnes-code')result=await agnesCheckin(c,signal)
    else if(ID==='tabbit')result=await privateRead(c,async s=>{const status=await tabbitCall(c,s,'/api/commerce/activity/v1/sign-in/status?scene_codes=desktop_pet');const pre=checkinResult(status);if(pre.outcome!=='failed')return pre;return checkinResult(status,await tabbitCall(c,s,'/api/commerce/activity/v1/sign-in','POST',{request_no:input.idempotencyKey,scene_codes:['desktop_pet']}))})
    else result=await privateRead(c,async s=>{if(!s.portalCookie)return {outcome:'ineligible'};const wallet=await portal(c);if(!Array.isArray(wallet.claims)||!wallet.claims.length)return {outcome:'failed'};const pending=wallet.claims.filter(v=>!v.claimed&&['checkin','anthropic','openclaw'].includes(v.id));if(!pending.length)return {outcome:'done'};if(typeof authPorts.captchaTicket!=='function')return {outcome:'captcha'};const ticket=await wait(authPorts.captchaTicket({accountRef:copy(c.accountRef),signal}),signal);if(!ticket)return {outcome:'captcha'};const outcomes=[];for(const claim of pending){const action={checkin:'claim_daily_checkin',anthropic:'claim_anthropic_promo',openclaw:'claim_openclaw_promo'}[claim.id];const r=await request(c,origin+(claim.id==='checkin'?'/api/auth':'/api/api_keys'),'POST',{action,captcha_ticket:token(ticket)},'portalCookie');if(!r.success&&!r.already_claimed)return {outcome:'failed',completed:outcomes};outcomes.push(claim.id)}return {outcome:'claimed',completed:outcomes}})
    return {requestId:input.requestId,accountRef:copy(input.accountRef),actionId:'checkin',input:{},idempotencyKey:input.idempotencyKey,state:result.outcome==='failed'?'failed':'succeeded',result,...(result.outcome==='failed'?{error:{code:APP.toUpperCase()+'_CHECKIN_FAILED',message:'CHECKIN_FAILED',stage:'checkin',retryable:true}}:{})}
  })}
  async function* execute(input,context={}){
    hostScope(input,context);const prepared=prepareRequest(input,context),ac=new AbortController(),relay=()=>ac.abort();active.add(ac);context.signal?.addEventListener('abort',relay,{once:true});if(context.signal?.aborted)relay();const c={...context,signal:ac.signal},deadline=setTimeout(()=>ac.abort(),300000);let iterator,room=null,site=null,complete=false,sequence=0,key=null
    try{
      open(ac.signal);yield {requestId:input.requestId,sequence:sequence++,type:'start',payload:{providerId}}
      let source
      if(ID==='tabbit'){
        key=JSON.stringify([accountKey(c.accountRef),c.expectedRevision,input.sessionId??input.requestId]);if(busy.has(key)){key=null;fail('SESSION_BUSY')}busy.add(key)
        const secret=await privateRead(c,s=>({site:s.site}));site=tabbitSite(secret);const headers=tabbitHeaders(secret)
        for(const [k,v] of rooms)if(clock()-v.at>=1800000)rooms.delete(k);while(rooms.size>=256)rooms.delete(rooms.keys().next().value)
        const history=prepared.body.messages,old=rooms.get(key);let parent=null,content=boundedPrompt(history)
        if(old&&old.model===prepared.body.model&&history.length===old.history.length+2&&old.history.every((v,i)=>JSON.stringify(v)===JSON.stringify(history[i]))&&history.at(-1).role==='user'){room=old.room;parent=old.parent;content=boundedPrompt([history.at(-1)])}
        if(!room){const data=await request(c,site+'/api/v3/chat/rooms','POST',{},'cookie',headers);if(!localIdValue(data.room_id))fail('ROOM_INVALID');room=data.room_id}
        await request(c,site+'/api/v3/chat/rooms/'+encodeURIComponent(room)+'/runs','POST',tabbitRunBody(content,prepared.body.model,parent,randomId),'cookie',tabbitHeaders(secret))
        const joined=await wait(c.transport.requestStream({requestId:input.requestId,transport:'sse',url:site+'/api/v3/chat/rooms/'+encodeURIComponent(room)+'/join',method:'POST',headers:{'content-type':'application/json',accept:'text/event-stream',...tabbitHeaders(secret)},body:{page_instance_id:randomId(),device_id_hash:'3713eb6543ed2726194a44f52cc053818ff123110f55cad8062070649ac9a40c',surface:'session',last_event_id:null},credentialRef:copy(c.credentialRef)},{signal:ac.signal,timeoutMs:300000}),ac.signal);if(joined.status!==200)throw Object.assign(Error('JOIN_FAILED'),{status:joined.status});source=joined.body
        // Keep only room-owned assistant identity, not old history snapshot text.
        let answerId=null
        const wire=source;source=(async function*(){for await(const f of framesForRoom(wire,ac.signal)){if(f.event==='assistant_message_finished')answerId=f.data?.payload?.message_id??answerId;yield f}if(answerId&&input.sessionId)rooms.set(key,{room,parent:answerId,history:copy(history),model:prepared.body.model,at:clock()})})()
      }else if(prepared.transport==='sse'){
        if(typeof c.transport?.requestStream!=='function')fail('TRANSPORT_PORT_REQUIRED');const response=await wait(c.transport.requestStream(prepared,{signal:ac.signal,timeoutMs:300000}),ac.signal);if(response.status!==200)throw Object.assign(Error('HTTP_FAILED'),{status:response.status});source=response.body
      }else{const data=await request(c,prepared.url,'POST',prepared.body,undefined,prepared.headers);source=[data]}
      iterator=responseEvents(source,{requestId:input.requestId,accountRef:input.accountRef,kind:input.kind,signal:ac.signal,now:clock})
      for await(const e of iterator){if(e.type==='finish')complete=true;yield {...e,sequence:sequence++}}
    }catch(e){yield ac.signal.aborted?{requestId:input.requestId,sequence:sequence++,type:'cancelled',reason:'CANCELLED'}:{requestId:input.requestId,sequence:sequence++,type:'error',error:errorOf(e)}}
    finally{if(ID==='tabbit'&&!complete&&room&&site){rooms.delete(key);const stop=new AbortController(),timer=setTimeout(()=>stop.abort(),5000);try{await wait(request({...context,signal:stop.signal},site+'/proxy/v0/chat/stop/','POST',{room_id:room},'cookie',{'unique-uuid':randomId()}),stop.signal)}catch{}finally{clearTimeout(timer)}}if(key)busy.delete(key);clearTimeout(deadline);ac.abort();active.delete(ac);context.signal?.removeEventListener('abort',relay);try{Promise.resolve(iterator?.return?.()).catch(()=>{})}catch{}}
  }
  // Every profile is fixed to reviewed origins; the host alone adds secrets.
  augmentProfiles(profiles,providerId)
  for(const profile of Object.values(profiles)){
    const streaming=profile.path.endsWith('/chat/completions')||profile.path.endsWith('/join')||profile.path.endsWith('/messages')||profile.path.endsWith('/responses')
    profile.staticHeaders={...(streaming?{}:{accept:profile.path==='/auth/'?'text/html':'application/json'}),...(profile.method==='POST'?{'content-type':'application/json'}:{}),...(ID==='bailucode'?{'user-agent':'ofm-bailucode/0.1.0'}:{}),...profile.staticHeaders}
    if(streaming){delete profile.staticHeaders.accept;profile.headers={...profile.headers,accept:{enum:['application/json','text/event-stream']}}}
    if(ID==='mclaw'&&profile.credentialBindings?.[0]?.secret==='basicTicket'){profile.staticHeaders['x-yun-api-version']='v1';if(profile.path.endsWith('/agent/list'))Object.assign(profile.staticHeaders,{'x-yun-app-channel':'101',origin:'mcloudlocal://yun.139.com'})}
    if(ID==='bailucode'&&profile.path.endsWith('/messages'))profile.staticHeaders['anthropic-version']='2023-06-01'
  }
  return {adapter,requestProfiles:profiles,credentialBindings:binding(ID==='agnes-code'?'accessToken':ID==='mclaw'?'llmKey':ID==='tabbit'?'cookie':'apiKey'),providerDescriptor:descriptorOf(providerId),services:{execute,read:{methods},...(ID!=='mclaw'?{actions:{invoke:checkin}}:{})},integrationStatus:{production:'NOT_CONNECTED',realUpstream:'NOT_RUN',browser:typeof authPorts.authorizeBrowser==='function'?'PORT_INJECTED_NOT_VERIFIED':'NOT_READY'},async close(){closed=true;for(const ac of active)ac.abort();rooms.clear();busy.clear()}}
}
import {frames as framesForRoom} from './protocol.mjs'
function augmentProfiles(profiles,providerId){
 const bind=secret=>secret==='basicTicket'?[{target:'header',name:'authorization',secret,prefix:''}]:secret==='portalCookie'||secret==='cookie'?[{target:'header',name:'cookie',secret,prefix:''}]:bearer(secret)
 const add=(id,origin,path,method,secret,extra={})=>{profiles[id]={origin,path,method,credentialBindings:bind(secret),...extra}}
 if(ID==='agnes-code'){const origin=endpoint(providerId);add('balance',origin,'/api/v2/subscription/credits-balance','GET','accessToken');add('balance-fallback',origin.replace('api-agnes-code.','api.'),'/api/v2/subscription/credits-balance','GET','accessToken');profiles.exchange={origin,path:'/api/v1/code/auth/exchange-code',method:'POST',credentialBindings:[],staticHeaders:{origin:origin.replace('api-agnes-code.','app.'),'x-platform':'1'}}}
 if(ID==='mclaw'){const origin=endpoint(providerId);add('agents',origin,'/api/adapter/assistant/agent/list','POST','basicTicket');add('rates',origin,'/api/llm/apikey/get','POST','basicTicket');add('benefit','https://ypqy.mcloud.139.com','/isbo2/openApi/queryAvailableBenefitV2','POST','basicTicket')}
 if(ID==='bailucode'){const origin=endpoint(providerId);for(const face of ['messages','responses','embeddings'])add(face,origin,BASE_PATH+'/'+face,'POST','apiKey');add('portal',origin,'/auth/','GET','portalCookie');add('keys',origin,'/api/api_keys','POST','portalCookie');add('checkin',origin,'/api/auth','POST','portalCookie')}
 if(ID==='tabbit'){delete profiles.models;delete profiles.chat;for(const [i,origin] of ['https://web.tabbit.com','https://web.tabbit.ai'].entries()){for(const [id,path,method] of [['models','/proxy/v1/model_config/models','GET'],['usage','/api/commerce/quota/v1/usage','GET'],['rooms','/api/v3/chat/rooms','POST'],['runs','/api/v3/chat/rooms/{room}/runs','POST'],['join','/api/v3/chat/rooms/{room}/join','POST'],['stop','/proxy/v0/chat/stop/','POST'],['status','/api/commerce/activity/v1/sign-in/status','GET'],['sign','/api/commerce/activity/v1/sign-in','POST']])add(id+'-'+i,origin,path,method,'cookie',{...(path.includes('{room}')?{pathParams:{room:{pattern:'^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$'}}}:{}),queryKeys:['a','scene','scene_codes','user_id'],headers:{'unique-uuid':{pattern:'^[0-9a-f-]{36}$'},origin:{enum:[origin]},referer:{enum:[origin+'/newtab']}}})}}
}
