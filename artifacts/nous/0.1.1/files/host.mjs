import * as p from './protocol.mjs'

export function createNousHostServices(ports = {}) {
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

const configurationKeys=['baseUrl'],modelTtl=0,staleModelsAllowed=false
function validateConfiguration(config){if(config.baseUrl!==undefined && p.inferenceBase(config.baseUrl)!==config.baseUrl)p.fail('CONFIGURATION_BASE')}
function credentialBindings(){return [bearer('accessToken')]}
function profiles(){const result={};for(const [tag,base] of [['inference','https://inference-api.nousresearch.com/v1'],['welcome','https://welcome-api.nousresearch.com/v1']]){
 result[tag+'.chat']=profile(base+'/chat/completions','POST',credentialBindings(),{bodySchema:{type:'object'},recoveryStatuses:[401]})
 result[tag+'.models']=profile(base+'/models','GET',credentialBindings())
 }return result}
function updateProfiles(){}
async function readModels(env,context,config){return p.modelsFromResponse(await env.json(metadataPlan(p.inferenceBase(config.baseUrl)+'/models','GET',context.credentialRef),context),context.accountRef)}
async function readUsage(env,context){return p.unknownUsage(context.accountRef,env.clock())}
const form=(path,body)=>({...metadataPlan(p.PORTAL+path,'POST'),headers:{accept:'application/json','content-type':'application/x-www-form-urlencoded'},body:new URLSearchParams(body).toString()})
async function beginAuth(env,raw){
 if(raw.method?.id!=='device-code')p.fail('AUTH_METHOD')
 p.fields(raw.input ?? {},[])
 const response=await env.rawAuth(form('/api/oauth/device/code',{client_id:'hermes-cli',scope:'inference:invoke'}),raw)
 if(response.status!==200 || response.body?.error)throw p.oauthError(response.body,response.status)
 const body=response.body
 if(typeof body.device_code!=='string'||!body.device_code||typeof body.user_code!=='string'||!body.user_code||typeof body.expires_in!=='number'||!Number.isFinite(body.expires_in)||body.expires_in<=0||body.interval!==undefined && (!(body.interval>0)||!Number.isFinite(body.interval)))p.fail('AUTH_DEVICE_RESPONSE')
 const url=new URL(body.verification_uri_complete ?? body.verification_uri)
 if(url.origin!==p.PORTAL||url.username||url.href.includes('@')||url.hash)p.fail('AUTH_VERIFICATION_URL')
 const interval=(body.interval ?? 5)*1000,now=env.clock()
 return {state:'waiting',privateState:{transactionId:raw.transactionId,nonce:raw.nonce,deviceCode:body.device_code,expiresAt:now+Math.min(body.expires_in*1000,1800000),interval,nextPollAt:now+interval,wait:interval},presentation:{url:url.href,userCode:body.user_code,message:'Confirm the device code in Nous Portal.'}}
}
async function stepAuth(env,raw){
 const state=raw.privateState
 if(!p.record(state)||state.transactionId!==raw.transactionId||state.nonce!==raw.nonce)p.fail('AUTH_TRANSACTION_MISMATCH')
 const now=env.clock()
 if(now>=state.expiresAt)return {state:'expired'}
 if(now<state.nextPollAt)return {state:'waiting',privateState:p.copy(state)}
 let response
 try{response=await env.rawAuth(form('/api/oauth/token',{client_id:'hermes-cli',grant_type:'urn:ietf:params:oauth:grant-type:device_code',device_code:state.deviceCode}),raw)}
 catch(error){env.ensure(raw.signal);return {state:'waiting',privateState:{...state,wait:Math.max(state.interval,state.wait*2),nextPollAt:now+Math.max(state.interval,state.wait*2)}}}
 if(response.status>=200 && response.status<300 && !response.body?.error){const credential=p.tokenFromResponse(response.body,undefined,now);if(credential.expiresAt<=now+120000)p.fail('AUTH_UNUSABLE_JWT');return {state:'completed',credential}}
 if(response.body?.error==='authorization_pending')return {state:'waiting',privateState:{...state,wait:state.interval,nextPollAt:now+state.interval}}
 if(response.body?.error==='slow_down')return {state:'waiting',privateState:{...state,interval:state.interval+5000,wait:state.interval+5000,nextPollAt:now+state.interval+5000}}
 if([408,429].includes(response.status)||response.status>=500){const retry=Number(response.headers?.['retry-after'])*1000||0,wait=Math.max(state.interval,state.wait*2,retry);return {state:'waiting',privateState:{...state,wait,nextPollAt:now+wait}}}
 throw p.oauthError(response.body,response.status)
}
// One renewal at a time per account: a refresh token spent twice is refresh_token_reused and the sign-in is gone (plugins#332, #2156).
// A sign-in this account already renewed is adopted rather than spent again; a failed renewal is shared, never retried on the side.
async function refreshAuth(env,raw){
 p.accountKey(raw.accountRef)
 const old=raw.credential
 if(!p.record(old?.secrets)||!old.secrets.refreshToken || !Number.isSafeInteger(raw.expectedRevision) || raw.expectedRevision<1)p.fail('AUTH_REFRESH_CONTEXT')
 const account=p.accountKey(raw.accountRef)
 let state=env.sessions.get(account)
 if(!state){state={latest:null,pending:null,revision:null};env.sessions.set(account,state)}
 for(;;){
  const known=state.latest
  if(known && (known.revision>raw.expectedRevision || known.revision===raw.expectedRevision && known.spent===old.secrets.refreshToken))return p.copy(known.credential)
  if(state.pending){
   if(state.revision===raw.expectedRevision)return state.pending
   try{await state.pending}catch(error){}
   continue
  }
  env.ensure(raw.signal)
  const flight=(async()=>{
   const plan=form('/api/oauth/token',{grant_type:'refresh_token',client_id:'hermes-cli'})
   plan.credentialBindings=[{target:'header',name:'x-nous-refresh-token',secret:'refreshToken'}]
   const reply=await env.rawAuth(plan,raw,old)
   if(reply.status<200||reply.status>=300||reply.body?.error)throw p.oauthError(reply.body,reply.status)
   const credential=p.tokenFromResponse(reply.body,old,env.clock())
   state.latest={revision:raw.expectedRevision,spent:old.secrets.refreshToken,credential}
   return p.copy(credential)
  })()
  state.pending=flight;state.revision=raw.expectedRevision
  try{return await flight}finally{if(state.pending===flight){state.pending=null;state.revision=null}}
 }
}
