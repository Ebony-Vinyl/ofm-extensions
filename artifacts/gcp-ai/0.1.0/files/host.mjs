import * as p from './protocol.mjs'

export function createGcpAiHostServices(ports = {}) {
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

const configurationKeys=['project','location'],modelTtl=21600000,staleModelsAllowed=true
function validateConfiguration(config){if(config.project!==undefined)p.googleEndpoint(config);else if(config.location!==undefined && !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(config.location))p.fail('CONFIGURATION_LOCATION')}
function credentialBindings(){return [bearer('accessToken')]}
function profiles(config){const result={catalog:profile('https://aiplatform.googleapis.com/v1beta1/publishers/google/models?pageSize=200','GET',credentialBindings(),{queryKeys:['pageSize','pageToken'],staticHeaders:{accept:'application/json'},...(config.project?{dynamicHeaders:undefined}:{})})};if(config.project)updateProfiles(result,config,p.googleSeeds.map(id=>({id})));return result}
function updateProfiles(target,config,models){
 if(!config.project)return
 const base=p.googleEndpoint(config)
 for(const row of models){if(!p.isChatModel(row.id)||!/^[A-Za-z0-9._-]+$/.test(row.id))continue
 for(const operation of ['generateContent','streamGenerateContent','countTokens']){
 const url=base+'/models/'+row.id+':'+operation+(operation==='streamGenerateContent'?'?alt=sse':'')
 target[row.id+'.'+operation]=profile(url,'POST',credentialBindings(),{staticHeaders:{'content-type':'application/json','x-goog-user-project':config.project},bodySchema:{type:'object'}})
 }}
}
async function readModels(env,context,config){
 p.googleEndpoint(config);const rows=[];let pageToken=''
 for(let page=0;page<20;page++){
  const url='https://aiplatform.googleapis.com/v1beta1/publishers/google/models?pageSize=200'+(pageToken?'&pageToken='+encodeURIComponent(pageToken):'')
  const reply=await env.json(metadataPlan(url,'GET',context.credentialRef),context)
  if(!Array.isArray(reply.publisherModels))p.fail('MODEL_CATALOG');rows.push(...reply.publisherModels)
  pageToken=reply.nextPageToken ?? '';if(!pageToken)break;if(page===19)p.fail('MODEL_CATALOG_INCOMPLETE')
 }
 const models=p.modelsFromResponse({publisherModels:rows},context.accountRef)
 if(!models.length)p.fail('MODEL_CATALOG_EMPTY')
 updateProfiles(env.requestProfiles,config,models)
 const absent=Array(models.length).fill(false);let next=0
 await Promise.all(Array.from({length:Math.min(6,models.length)},async()=>{
  for(let i=next++;i<models.length;i=next++){
   try{await env.json(metadataPlan(p.googleEndpoint(config)+'/models/'+models[i].id+':countTokens','POST',context.credentialRef,{contents:[{role:'user',parts:[{text:'x'}]}]}),context)}
   catch(error){env.ensure(context.signal);absent[i]=error.details?.status===404}
  }
 }))
 if(absent.every(Boolean))p.fail('MODEL_LOCATION_NOT_FOUND')
 return models.filter((_,index)=>!absent[index])
}
async function readUsage(env,context,config){
 if(typeof env.authPorts.googleCredits!=='function')return p.unknownUsage(context.accountRef,env.clock())
 const result=await env.authPorts.googleCredits({accountRef:p.copy(context.accountRef),project:config.project,credentialRef:p.copy(context.credentialRef),expectedRevision:context.expectedRevision,signal:context.signal})
 env.ensure(context.signal);p.safe(result)
 return p.usageFromResponse(result,context.accountRef,env.clock())
}
async function beginAuth(env,raw){
 if(raw.method?.id!=='gcloud')p.fail('AUTH_METHOD');p.fields(raw.input ?? {},[])
 if(typeof env.authPorts.gcloudLogin!=='function')p.fail('GCLOUD_PORT_REQUIRED')
 let login
 try{
  login=await env.authPorts.gcloudLogin({configuration:p.copy(env.config),transactionId:raw.transactionId,nonce:raw.nonce,signal:raw.signal})
  const value=login?.credential ?? login;p.safe(value)
  const secrets=value?.secrets ?? value,project=secrets.project ?? env.config.project,location=secrets.location ?? env.config.location ?? 'global'
  p.googleEndpoint({project,location})
  return {state:'completed',credential:{secrets:{accessToken:p.text(secrets.accessToken,'AUTH_TOKEN'),project,location,...(secrets.googleSubject?{googleSubject:p.text(secrets.googleSubject,'AUTH_SUBJECT')}: {})},...(Number.isSafeInteger(value.expiresAt)?{expiresAt:value.expiresAt}:{})}}
 }finally{await login?.close?.()}
}
const stepAuth=emptyStep
async function refreshAuth(env,raw){
 if(typeof env.authPorts.googleToken!=='function')p.fail('GOOGLE_TOKEN_PORT_REQUIRED')
 p.accountKey(raw.accountRef)
 const result=await env.authPorts.googleToken({accountRef:p.copy(raw.accountRef),credential:raw.credential,expectedRevision:raw.expectedRevision,signal:raw.signal})
 env.ensure(raw.signal)
 return {secrets:{...p.copy(raw.credential.secrets),accessToken:p.text(result?.accessToken,'AUTH_TOKEN')},...(Number.isSafeInteger(result?.expiresAt)?{expiresAt:result.expiresAt}:{})}
}
