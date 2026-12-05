import * as p from './protocol.mjs'

export function createCloudflareWorkersAiHostServices(ports = {}) {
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

const configurationKeys=['accountId'],modelTtl=3600000,staleModelsAllowed=true
function validateConfiguration(config){if(config.accountId!==undefined)p.cloudflareAccount(config)}
function credentialBindings(){return [bearer('apiKey')]}
function profiles(config){
 const result={catalog:profile('https://models.dev/api.json')}
 if(config.accountId){const base='https://api.cloudflare.com/client/v4/accounts/'+p.cloudflareAccount(config)
 result.chat=profile(base+'/ai/v1/chat/completions','POST',credentialBindings(),{bodySchema:{type:'object'}})
 result.account=profile(base,'GET',credentialBindings())
 result.analytics=profile('https://api.cloudflare.com/client/v4/graphql','POST',credentialBindings(),{bodySchema:{type:'object'}})}
 return result
}
function updateProfiles(target,config){Object.assign(target,profiles(config))}
async function readModels(env,context){return p.modelsFromResponse(await env.json(metadataPlan('https://models.dev/api.json'),context),context.accountRef)}
async function readUsage(env,context,config){
 const accountId=p.cloudflareAccount(config);let account={},analytics={}
 try{account=await env.json(metadataPlan('https://api.cloudflare.com/client/v4/accounts/'+accountId,'GET',context.credentialRef),context)}catch{env.ensure(context.signal)}
 try{analytics=await env.json(metadataPlan('https://api.cloudflare.com/client/v4/graphql','POST',context.credentialRef,p.analyticsBody(accountId,env.clock())),context)}catch{env.ensure(context.signal)}
 return p.usageFromResponse({account,analytics},context.accountRef,env.clock())
}
async function beginAuth(env,raw){
 if(raw.method?.id!=='api-token')p.fail('AUTH_METHOD')
 p.fields(raw.input,['token','accountId']);const accountId=p.cloudflareAccount({accountId:raw.input.accountId ?? env.config.accountId})
 return {state:'completed',credential:{secrets:{apiKey:p.text(raw.input.token,'AUTH_TOKEN'),accountId}}}
}
const stepAuth=emptyStep
async function refreshAuth(){p.fail('AUTH_RELOGIN_REQUIRED')}
