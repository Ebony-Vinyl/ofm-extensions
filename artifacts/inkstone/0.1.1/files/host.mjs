import * as p from './protocol.mjs'

export function createInkstoneHostServices(ports = {}) {
  if (!p.record(ports) || Object.keys(ports).some(key => !['configuration','authPorts','clock','randomId'].includes(key))) p.fail('PORTS_INVALID')
  const { configuration = {}, authPorts = {}, clock = Date.now, randomId } = ports
  p.fields(configuration, configurationKeys, 'CONFIGURATION_UNKNOWN')
  if (!p.record(authPorts) || typeof clock !== 'function' || randomId !== undefined && typeof randomId !== 'function') p.fail('PORTS_INVALID')
  validateConfiguration(configuration)
  const config = p.copy(configuration), requestProfiles = {}, cache = new Map(), flights = new Map(), controllers = new Set(), sessions = new Map()
  let closed = false
  const ensure = signal => { if (closed) p.fail('CLOSED'); if (signal?.aborted) p.fail('CANCELLED') }
  const env = { config, authPorts, clock, randomId, sessions, requestProfiles, ensure }
  const bindings = credentialBindings()
  Object.assign(requestProfiles, profiles(config))
  async function scoped(context, work) {
    ensure(context?.signal)
    if (context?.accountRef) p.accountKey(context.accountRef)
    const controller = new AbortController(), abort = () => controller.abort()
    context?.signal?.addEventListener('abort', abort, { once: true }); controllers.add(controller)
    try { const value = await p.abortable(work({ ...context, signal: controller.signal }), controller.signal); ensure(controller.signal); return value }
    finally { context?.signal?.removeEventListener('abort', abort); controllers.delete(controller) }
  }
  async function json(plan, context = {}, credential) {
    ensure(context.signal)
    const request = context.transport?.requestJson
    const port = typeof request === 'function' ? request.bind(context.transport) : authPorts.requestJson
    if (typeof port !== 'function') p.fail('JSON_PORT_REQUIRED')
    let response
    try { response = await p.abortable(port(p.copy(plan), { signal: context.signal, timeoutMs: 20000, maxJsonBytes: 1048576, retry: { maxAttempts: plan.method === 'GET' ? 2 : 1 }, ...(credential ? { credential } : {}) }), context.signal) }
    catch (error) { if (context.signal?.aborted) p.fail('CANCELLED'); if (/^[A-Z][A-Z0-9_]+$/.test(error?.code ?? '')) throw error; p.fail('TRANSPORT_FAILED', Number.isInteger(error?.status) ? {status:error.status} : undefined) }
    ensure(context.signal)
    const envelope = p.record(response) && Number.isInteger(response.status) && Object.hasOwn(response, 'body')
    const status = envelope ? response.status : 200, body = envelope ? response.body : response
    p.safe(body)
    if (status < 200 || status >= 300) { const error=p.classifyFailure(status,body,clock()); p.fail(error.code.split(p.PACKAGE_ID.toUpperCase().replace(/-/g,'_')+'_').at(-1),error.details) }
    if (!p.record(body) && !Array.isArray(body)) p.fail('RESPONSE_INVALID')
    if (p.FLAVOR === 'inkstone' && typeof body.code === 'number' && body.code !== 0 || p.FLAVOR === 'catpaw' && typeof body.code === 'number' && ![0,200].includes(body.code) || body.success === false) p.fail('UPSTREAM_REJECTED', { vendorCode: typeof body.code === 'number' ? body.code : null })
    return body
  }
  env.json = json
  env.rawAuth = async (plan, context, credential) => {
    ensure(context?.signal)
    if (typeof authPorts.requestJson !== 'function') p.fail('AUTH_PORT_REQUIRED')
    let value
    try { value = await p.abortable(authPorts.requestJson(p.copy(plan), { signal: context?.signal, timeoutMs: 10000, maxJsonBytes: 1048576, retry: { maxAttempts: 1 }, ...(credential ? { credential } : {}) }), context?.signal) }
    catch { ensure(context?.signal); p.fail('AUTH_TRANSPORT_FAILED') }
    ensure(context?.signal); p.safe(value)
    return p.record(value) && Number.isInteger(value.status) && Object.hasOwn(value,'body') ? value : { status: 200, body: value }
  }
  async function route(context) {
    let result = p.copy(config)
    if (typeof authPorts.withCredential === 'function') {
      result = await authPorts.withCredential(context.accountRef, ({ credential }) => {
        const secrets = credential?.secrets ?? {}
        return { ...config, ...Object.fromEntries(['project','location','accountId','baseUrl'].filter(key => typeof secrets[key] === 'string').map(key => [key,secrets[key]])) }
      }, { signal: context.signal, credentialRef: context.credentialRef, expectedRevision: context.expectedRevision })
    }
    ensure(context.signal); validateConfiguration(result)
    Object.assign(requestProfiles, profiles(result))
    return result
  }
  function readContext(input, context) {
    p.fields(input, ['accountRef'], 'ACCOUNT_INPUT'); p.checkAccount(input, context)
    if (!context?.credentialRef || !Number.isSafeInteger(context.credentialRef.revision) || context.credentialRef.revision < 1) p.fail('CREDENTIAL_REQUIRED')
  }
  async function models(input, context, force = false) {
    ensure(context?.signal); readContext(input, context)
    const key = p.accountKey(context.accountRef) + ':' + context.credentialRef.id + ':' + context.credentialRef.revision
    const hit = cache.get(key)
    if (!force && hit && clock() - hit.at < modelTtl) return p.copy(hit.models)
    // Each invocation owns its cancellation; no account ever joins another's read.
    return scoped(context, async active => {
      try {
        const found = await readModels(env, active, await route(active))
        for (const model of found) p.accountKey(model.accountRef)
        cache.set(key, { at: clock(), models: p.copy(found) })
        updateProfiles(requestProfiles, await route(active), found)
        return found
      } catch (error) {
        ensure(active.signal)
        if (hit && staleModelsAllowed && !/AUTH_REJECTED|ACCOUNT|CREDENTIAL/.test(error?.code ?? '')) return hit.models.map(model => ({ ...p.copy(model), extensions: { ...(model.extensions ?? {}), stale: true } }))
        throw error
      }
    })
  }
  async function usage(input, context) { ensure(context?.signal); readContext(input, context); return scoped(context, async active => readUsage(env, active, await route(active))) }
  const adapter = {
    begin: raw => scoped(raw, active => beginAuth(env, active)),
    step: raw => scoped(raw, active => stepAuth(env, active)),
    refresh: raw => scoped(raw, active => refreshAuth(env, active)),
  }
  async function* execute(raw, context) {
    ensure(context?.signal); p.checkAccount(raw, context)
    const controller = new AbortController(), abort = () => controller.abort()
    context.signal?.addEventListener('abort', abort, { once: true }); controllers.add(controller)
    let response
    const active = { ...context, signal: controller.signal }
    try {
      const configuration = await route(active), key = p.accountKey(raw.accountRef)+':'+context.credentialRef.id+':'+context.credentialRef.revision
      const request = { ...p.copy(raw), extensions: { ...(raw.extensions ?? {}), ofmCredentialRef: p.copy(context.credentialRef) } }
      const preparedContext = { ...active, configuration, models: cache.get(key)?.models, randomId }
      const plan = p.prepareRequest(request, preparedContext)
      updateProfiles(requestProfiles, configuration, [{ id: raw.modelId }])
      if (p.FLAVOR === 'catpaw') {
        const plans = p.conversationPlans(request, preparedContext)
        const round = await json(plans.round, active)
        if (round.code !== 0) p.fail('ROUND_REJECTED')
        await json(plans.event, active)
        response = await stream(plans.turn, active)
      } else if (plan.transport === 'http') response = { body: await json(plan, active) }
      else response = await stream(plan, active)
      yield* p.responseEvents(response.body, request, { ...active, now: clock() })
    } finally {
      controller.abort(); context.signal?.removeEventListener('abort', abort); controllers.delete(controller)
      await response?.cancel?.()
    }
  }
  async function stream(plan, context) {
    if (typeof context.transport?.requestStream !== 'function') p.fail('STREAM_PORT_REQUIRED')
    const response = await p.abortable(context.transport.requestStream(plan, { signal: context.signal, timeoutMs: 900000, maxResponseBytes: 67108864, retry: { maxAttempts: 1 } }), context.signal)
    ensure(context.signal)
    if (!response?.body) p.fail('RESPONSE_EMPTY')
    if (response.status !== undefined && (response.status < 200 || response.status >= 300)) { await response.cancel?.(); p.fail('HTTP_REJECTED', { status: response.status }) }
    return response
  }
  const services = { requestProfiles, execute, read: { methods: { 'models.list': models, 'models.refresh': (input,context) => models(input,context,true), 'usage.read': usage } } }
  services.actions = { async invoke(raw, context) {
    ensure(context?.signal)
    p.fields(raw, ['actionId','requestId','idempotencyKey','accountRef','input'],'ACTION_INPUT')
    p.fields(raw.input, [], 'ACTION_INPUT');p.checkAccount(raw,context)
    if(raw.actionId!=='checkin' || !raw.requestId || !raw.idempotencyKey)p.fail('ACTION_INPUT')
    return scoped(context, async active => {
      // An account the console grants nothing is a state, not a fault: it is asked once a day, with the console's reason.
      let outcome='done',failure=false,reason=null
      const holdKey='checkin:'+p.accountKey(raw.accountRef),held=cache.get(holdKey)
      if(held && env.clock()<held.until){outcome='ineligible';reason=held.reason}
      else {
        try {
          const reply=await json(metadataPlan(consoleBase+'/users/free-grant','POST',active.credentialRef),active)
          const decided=p.checkinOutcome(reply)
          if(decided.outcome==='ineligible'){outcome='ineligible';reason=decided.reason;cache.set(holdKey,{until:env.clock()+86400000,reason:decided.reason})}
          else if(decided.outcome==='pending'){outcome='failed';failure=true}
        } catch(error){
          ensure(active.signal)
          if(error.details?.vendorCode===-15900){outcome='ineligible';cache.set(holdKey,{until:env.clock()+86400000,reason:null})}
          else {outcome='failed';failure=true}
        }
      }
      const result={outcome,...(reason?{reason}:{})}
      return {requestId:raw.requestId,actionId:'checkin',accountRef:p.copy(raw.accountRef),input:{},idempotencyKey:raw.idempotencyKey,state:failure?'failed':'succeeded',result,...(failure?{error:{code:'INKSTONE_GRANT_NOT_CONFIRMED',message:'The monthly credit grant was not confirmed.',stage:'checkin',retryable:false}}:{})}
    })
  } }
  return { adapter, requestProfiles, credentialBindings: bindings, providerDescriptor: p.copy(p.descriptor), services,
    integrationStatus: { protocol: 'IMPLEMENTED', productionWiring: 'NOT_CONNECTED', realUpstream: 'NOT_RUN' },
    async close() { if (closed) return; closed = true; for (const controller of controllers) controller.abort(); controllers.clear(); cache.clear(); flights.clear(); sessions.clear(); await authPorts.close?.() },
  }
}
export function metadataPlan(url, method = 'GET', credentialRef, body, requestId = 'provider-metadata') {
  return { requestId, transport: 'http', url, method, headers: {}, ...(body === undefined ? {} : { body: p.copy(body) }), ...(credentialRef ? { credentialRef: p.copy(credentialRef) } : {}) }
}
const bearer = secret => ({ target: 'header', name: 'authorization', secret, prefix: 'Bearer ' })
const profile = (url, method = 'GET', credentialBindings = [], extra = {}) => { const parsed = new URL(url); return { origin: parsed.origin, path: parsed.pathname, method, queryKeys: [...parsed.searchParams.keys()], staticHeaders: { ...(method === 'POST' ? { 'content-type': 'application/json' } : {}) }, headers: { accept: { enum: ['application/json','text/event-stream'] } }, credentialBindings, ...extra } }
const emptyStep = async () => p.fail('AUTH_STEP_NOT_SUPPORTED')
// PACKAGE_HOST

const configurationKeys=['createKey','pruneKeys'],modelTtl=21600000,staleModelsAllowed=true
function validateConfiguration(config){for(const key of configurationKeys)if(config[key]!==undefined && typeof config[key]!=='boolean')p.fail('CONFIGURATION_BOOLEAN')}
function credentialBindings(){return [bearer('apiKey')]}
const consoleBase='https://discovery.intern-ai.org.cn/api/tokenplan/v1'
const hints={'user-agent':'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/152.0.0.0 Safari/537.36','accept-language':'zh-CN',origin:'https://discovery.intern-ai.org.cn',referer:'https://discovery.intern-ai.org.cn/token-plan/home','sec-fetch-site':'same-origin','sec-fetch-mode':'cors','sec-fetch-dest':'empty','sec-ch-ua':'"Chromium";v="152", "Not;A=Brand";v="24", "Google Chrome";v="152"','sec-ch-ua-mobile':'?0','sec-ch-ua-platform':'"Windows"'}
function profiles(){const result={chat:profile('https://discovery-api.intern-ai.org.cn/v1/chat/completions','POST',credentialBindings(),{bodySchema:{type:'object'}}),models:profile('https://discovery-api.intern-ai.org.cn/v1/models','GET',credentialBindings()),public:profile(consoleBase+'/public/models?page=1&page_size=50','GET',[],{staticHeaders:hints})}
 for(const route of ['credits/balance','credits/packages','users/validate'])result[route.replace('/','.')]=profile(consoleBase+'/'+route,'GET',[bearer('consoleToken')],{staticHeaders:hints})
 result.claim=profile(consoleBase+'/users/free-grant','POST',[bearer('consoleToken')],{staticHeaders:{...hints,'content-type':'application/json'}})
 return result}
function updateProfiles(){}
async function readModels(env,context){
 const live=await env.json(metadataPlan('https://discovery-api.intern-ai.org.cn/v1/models','GET',context.credentialRef),context)
 let meta={};try{meta=await env.json(metadataPlan(consoleBase+'/public/models?page=1&page_size=50'),context)}catch{env.ensure(context.signal)}
 return p.modelsFromResponse(live,context.accountRef,meta)
}
async function readUsage(env,context){
 const balance=await env.json(metadataPlan(consoleBase+'/credits/balance','GET',context.credentialRef),context)
 let packages={};try{packages=await env.json(metadataPlan(consoleBase+'/credits/packages','GET',context.credentialRef),context)}catch{env.ensure(context.signal)}
 return p.usageFromResponse({...balance,packages},context.accountRef,env.clock())
}
async function consoleAuth(env,raw,path,method='GET',body,token,extra={}){
 const plan=metadataPlan(consoleBase+path,method,undefined,body)
 plan.headers={...hints,...(body?{'content-type':'application/json'}:{}),...extra}
 plan.credentialBindings=[{target:'header',name:path.startsWith('/keys')?'cookie':'authorization',secret:'consoleToken',prefix:path.startsWith('/keys')?'uaa-token=':'Bearer '}]
 const result=await env.rawAuth(plan,raw,{secrets:{consoleToken:token}})
 const reply=result.body
 if(result.status<200||result.status>=300||typeof reply?.code==='number' && reply.code!==0){const error=new Error('INKSTONE_CONSOLE_REFUSED');error.code=error.message;error.vendorCode=reply?.code;error.status=result.status;throw error}
 return reply
}
async function beginAuth(env,raw){
 const method=raw.method?.id
 if(method==='api-key'){p.fields(raw.input,['apiKey']);return {state:'completed',credential:{secrets:{apiKey:p.normalizeKey(raw.input.apiKey)}}}}
 if(method==='console-token'){
  p.fields(raw.input,['apiKey','consoleToken'])
  return {state:'completed',credential:{secrets:{apiKey:p.normalizeKey(raw.input.apiKey),consoleToken:p.text(raw.input.consoleToken,'AUTH_CONSOLE_TOKEN')}}}}
 if(method!=='browser')p.fail('AUTH_METHOD')
 p.fields(raw.input ?? {},['apiKey'])
 if(typeof env.authPorts.browserLogin!=='function')p.fail('BROWSER_PORT_REQUIRED')
 let login
 try{
  login=await env.authPorts.browserLogin({origin:'https://discovery.intern-ai.org.cn',transactionId:raw.transactionId,nonce:raw.nonce,signal:raw.signal,timeoutMs:480000})
  const consoleToken=p.text(login?.consoleToken,'AUTH_CONSOLE_TOKEN')
  const apiKey=raw.input?.apiKey?p.normalizeKey(raw.input.apiKey):await provisionKey(env,raw,consoleToken,login.accountId ?? login.username)
  return {state:'completed',credential:{secrets:{apiKey,consoleToken}}}
 }finally{await login?.close?.()}
}
const stepAuth=emptyStep
async function refreshAuth(env,raw){
 if(typeof env.authPorts.browserRenew!=='function')p.fail('BROWSER_RENEW_PORT_REQUIRED')
 p.accountKey(raw.accountRef)
 const result=await env.authPorts.browserRenew({accountRef:p.copy(raw.accountRef),credentialRef:raw.credentialRef,expectedRevision:raw.expectedRevision,signal:raw.signal})
 return {secrets:{...p.copy(raw.credential.secrets),consoleToken:p.text(result?.consoleToken,'AUTH_CONSOLE_TOKEN')}}
}

async function provisionKey(env,raw,token,accountId){
 if(env.config.createKey===false)p.fail('AUTH_API_KEY_REQUIRED')
 if(typeof env.authPorts.fingerprint!=='function' || typeof env.authPorts.machineTag!=='function' || typeof env.randomId!=='function')p.fail('KEY_IDENTITY_PORT_REQUIRED')
 const machine=await env.authPorts.machineTag(),tag=await env.authPorts.fingerprint(String(accountId ?? token))
 if(!/^[a-f0-9]{4,64}$/i.test(machine)||!/^[a-f0-9]{4,64}$/i.test(tag))p.fail('KEY_IDENTITY_PORT_INVALID')
 const prefix='ink-'+machine.slice(0,4)+'-'+tag.slice(0,4)+'-'
 const listed=await consoleAuth(env,raw,'/keys','GET',undefined,token)
 const items=Array.isArray(listed?.data?.items)?listed.data.items:[]
 let count=Math.max(p.numberOrNull(listed?.data?.total ?? listed?.data?.total_count) ?? 0,items.length)
 const ours=items.filter(item=>typeof item.name==='string'&&item.name.startsWith(prefix)&&p.instant(item.created_at)!==null).sort((a,b)=>p.instant(b.created_at)-p.instant(a.created_at))
 if(count>=10 && env.config.pruneKeys===true){
  for(const item of ours.slice(2).reverse()){
   if(count<10)break
   await consoleAuth(env,raw,'/keys/'+encodeURIComponent(item.id),'DELETE',undefined,token);count--
  }
 }
 if(count>=10)p.fail('KEY_LIMIT')
 const removeNamed=async name=>{
  try{const list=await consoleAuth(env,raw,'/keys','GET',undefined,token);const item=list.data?.items?.find(item=>item.name===name);if(item){await consoleAuth(env,raw,'/keys/'+encodeURIComponent(item.id),'DELETE',undefined,token);return true}}catch{env.ensure(raw.signal)}
  return false
 }
 for(let attempt=0;attempt<4;attempt++){
  const suffix=env.randomId().replace(/-/g,'').slice(-4)
  if(!/^[a-f0-9]{4}$/i.test(suffix))p.fail('KEY_IDENTITY_PORT_INVALID')
  const name=prefix+suffix,idempotencyKey=p.text(env.randomId(),'KEY_IDENTITY_PORT_INVALID',128)
  let reply
  try{reply=await consoleAuth(env,raw,'/keys','POST',{name},token,{'Idempotency-Key':idempotencyKey})}
  catch(error){
   if(error.vendorCode===-15109)continue
   if([-15108,-15100].includes(error.vendorCode)){await removeNamed(name);if(attempt<3)continue;p.fail('KEY_PLAINTEXT_UNAVAILABLE')}
   throw error
  }
  const key=typeof reply.data?.key==='string'?reply.data.key.trim():''
  if(!key){await removeNamed(name);if(attempt<3)continue;p.fail('KEY_PLAINTEXT_UNAVAILABLE')}
  let refused=false
  for(const delay of [0,1500,3000,4500,6000]){
   if(delay)await p.abortable(new Promise(resolve=>setTimeout(resolve,delay)),raw.signal)
   const plan=metadataPlan('https://discovery-api.intern-ai.org.cn/v1/models');plan.credentialBindings=[bearer('apiKey')]
   let result
   try{result=await env.rawAuth(plan,raw,{secrets:{apiKey:key}})}catch{env.ensure(raw.signal);break}
   refused=[401,403].includes(result.status);if(!refused)break
  }
  if(refused){await removeNamed(name);p.fail('AUTH_KEY_REJECTED')}
  if(env.config.pruneKeys===true)for(const item of ours.slice(1)){
   if(item.name===name)continue
   try{await consoleAuth(env,raw,'/keys/'+encodeURIComponent(item.id),'DELETE',undefined,token)}catch{env.ensure(raw.signal)}
  }
  return key
 }
 p.fail('KEY_CREATE_CONFLICT')
}
