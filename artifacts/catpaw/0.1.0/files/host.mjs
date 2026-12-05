import * as p from './protocol.mjs'

export function createCatPawHostServices(ports = {}) {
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
    if ([4010,4011].includes(body.code)) p.fail('AUTH_REJECTED',{status:401})
    if (typeof body.code==='number' && body.code!==0 && /余额不足/.test(body.msg ?? body.message ?? '')) p.fail('QUOTA',{status:402})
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
      yield* catpawExecution(request, active, preparedContext)
      return
      yield* p.responseEvents(response.body, request, { ...active, now: clock() })
    } finally {
      controller.abort(); context.signal?.removeEventListener('abort', abort); controllers.delete(controller)
      await response?.cancel?.()
    }
  }
  async function* catpawExecution(request, active, preparedContext) {
    let current=request
    const tools=Array.isArray(request.input.tools) && request.input.tools.length && p.toolMode(request.input.tool_choice).mode!=='none'
    for(let attempt=0;attempt<2;attempt++) {
      const plans=p.conversationPlans(current,preparedContext)
      const round=await json(plans.round,active)
      if(round.code!==0)p.fail('ROUND_REJECTED')
      await json(plans.event,active)
      const response=await stream(plans.turn,active)
      try {
        if(!tools){yield* p.responseEvents(response.body,current,active);return}
        const events=[]
        for await(const event of p.responseEvents(response.body,current,active))events.push(event)
        const last=events.at(-1)
        if(attempt===0 && last?.type==='error' && /TOOL_CHOICE_REQUIRED/.test(last.error.code)) {
          current={...request,input:{...request.input,messages:[...request.input.messages,{role:'user',content:'The previous answer did not contain the required tool invocation. Respond only with valid JSON tool_calls using the selected tool and all required arguments.'}]}}
          continue
        }
        yield* events;return
      } finally {await response.cancel?.()}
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

const configurationKeys=[],modelTtl=300000,staleModelsAllowed=true
function validateConfiguration(){}
function credentialBindings(){return [{target:'header',name:'cookie',secret:'accessToken',prefix:'X-Passport-Token='}]}
function profiles(){
 const result={}
 for(const route of ['round','event','turn'])result[route]=profile('https://ai.catpaw.meituan.com/api/agent/conversation/'+route,'POST',credentialBindings(),{staticHeaders:{'content-type':'application/json','user-agent':'axios/1.19.0','m-appkey':'com.sankuai.mcopilot.cli','m-debug':'true','x-agent-version':'1.2.0-beta.6','m-spanid':route==='round'?'0.2':route==='event'?'0.3':'0.4.1','m-spanname':'conversation.'+route,...(route==='turn'?{enableheartbeat:'true'}:{})},bodySchema:{type:'object'}})
 result.models=profile('https://ai.catpaw.meituan.com/api/agent/maas/model-types','POST',credentialBindings(),{staticHeaders:{'content-type':'application/json','user-agent':'axios/1.19.0','m-appkey':'com.sankuai.mcopilot.cli','x-agent-version':'1.2.0-beta.6'}})
 result.balance=profile('https://catx.nocode.cn/api/gateway/credit/balance','GET',[{target:'header',name:'x-auth-token',secret:'accessToken'}],{staticHeaders:{accept:'application/json','gray-set':'new-agent-sdk'}})
 return result
}
function updateProfiles(){}
async function readModels(env,context){
 try{return p.modelsFromResponse(await env.json(metadataPlan('https://ai.catpaw.meituan.com/api/agent/maas/model-types','POST',context.credentialRef,{tenant:'CatDesk',scene:'CATX_APP',env:'EXTERNAL'}),context),context.accountRef)}
 catch(error){env.ensure(context.signal);if(/AUTH_REJECTED/.test(error.code ?? ''))throw error;return p.seedModels(context.accountRef)}
}
async function readUsage(env,context){return p.usageFromResponse(await env.json(metadataPlan('https://catx.nocode.cn/api/gateway/credit/balance','GET',context.credentialRef),context),context.accountRef,env.clock())}
const passport='/api/gateway/passport/'
async function beginAuth(env,raw){
 const method=raw.method?.id
 if(method==='token'){p.fields(raw.input,['token']);return {state:'completed',credential:{secrets:{accessToken:p.text(raw.input.token,'AUTH_TOKEN')}}}}
 if(method==='desktop'){
  p.fields(raw.input ?? {},['selection'])
  if(typeof env.authPorts.readSelected!=='function')p.fail('DESKTOP_PORT_REQUIRED')
  const selected=await env.authPorts.readSelected({selection:raw.input?.selection,signal:raw.signal,maximumBytes:262144})
  return {state:'completed',credential:{secrets:{accessToken:p.text(selected?.accessToken ?? selected?.token,'AUTH_TOKEN')}}}
 }
 if(method!=='web')p.fail('AUTH_METHOD')
 p.fields(raw.input ?? {},[])
 if(!raw.transactionId||!raw.nonce)p.fail('AUTH_TRANSACTION_REQUIRED')
 const reply=await env.rawAuth(metadataPlan('https://catx.nocode.cn'+passport+'login-config'),raw)
 const entry=reply.body?.data?.loginEntryUrl
 let url;try{url=new URL(entry)}catch{p.fail('AUTH_LOGIN_URL')}
 if(url.protocol!=='https:'||url.username||/^https:\/\/[^/]*@/.test(url.href)||url.port||!/(^|\.)(meituan\.com|sankuai\.com|nocode\.cn)$/.test(url.hostname))p.fail('AUTH_LOGIN_URL')
 const sid=p.text(raw.nonce,'AUTH_NONCE',256)
 url.searchParams.set('sid',sid);url.searchParams.set('state',p.text(raw.transactionId,'AUTH_TRANSACTION',128));url.searchParams.set('redirect','http://127.0.0.1:9/catpaw-callback')
 return {state:'waiting',privateState:{transactionId:raw.transactionId,nonce:raw.nonce,sid,expiresAt:env.clock()+180000,nextPollAt:env.clock()+1000},presentation:{url:url.href,message:'Complete CatPaw web sign-in.'}}
}
async function stepAuth(env,raw){
 const state=raw.privateState
 if(!p.record(state)||state.transactionId!==raw.transactionId||state.nonce!==raw.nonce)p.fail('AUTH_TRANSACTION_MISMATCH')
 if(env.clock()>=state.expiresAt)return {state:'expired'}
 if(env.clock()<state.nextPollAt)return {state:'waiting',privateState:p.copy(state)}
 let reply
 try{reply=await env.rawAuth(metadataPlan('https://catx.nocode.cn'+passport+'poll-token?sid='+encodeURIComponent(state.sid)),raw)}catch{env.ensure(raw.signal);return {state:'waiting',privateState:{...state,nextPollAt:env.clock()+1000}}}
 const token=typeof reply.body?.data==='string'?reply.body.data.trim():''
 if(!token)return {state:'waiting',privateState:{...state,nextPollAt:env.clock()+1000}}
 return {state:'completed',credential:{secrets:{accessToken:p.text(token,'AUTH_TOKEN')}}}
}
async function refreshAuth(){p.fail('AUTH_RELOGIN_REQUIRED')}
