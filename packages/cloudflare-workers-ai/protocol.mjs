// Independently authored OFM protocol primitives; all I/O belongs to host ports.
export const PACKAGE_ID = 'cloudflare-workers-ai'
export const PROVIDER_ID = 'cloudflare-workers-ai'
export const VERSION = '0.1.1'
export const SOURCE_VERSION = '0.0.8'
export const FLAVOR = 'cloudflare-workers-ai'
export const descriptor = {"id": "cloudflare-workers-ai", "name": "Cloudflare Workers AI", "regions": ["global"], "plans": [], "operationKinds": ["chat", "embedding"], "authMethods": [{"id": "api-token", "label": "api-token sign-in", "kind": "api-key", "inputSchema": {"type": "object", "properties": {"token": {"type": "string", "minLength": 1}, "accountId": {"type": "string"}}, "additionalProperties": false}, "resumable": false, "expiresInMs": 1800000}], "actions": [], "models": [], "requiredCapabilities": [], "optionalCapabilities": [], "evidence": {"version": "0.0.8", "source": "@magpie-community/opencode-cloudflare-workers-ai-auth local source review at d065859462647722214164d5112279815d70d0c5", "verifiedAt": null, "evidenceRef": "source.json"}, "extensions": {"hostContract": "ofm-cloudflare-workers-ai-host/1", "realUpstream": "NOT_RUN", "embeddingLane": "ai-run-or-embeddings"}}

export function fail(code, details) {
  const error = new Error(`${PACKAGE_ID.toUpperCase().replace(/-/g, '_')}_${code}`)
  error.code = error.message
  if (details) error.details = details
  throw error
}
export const record = value => value !== null && typeof value === 'object' && !Array.isArray(value)
export const copy = value => structuredClone(value)
export function safe(value, depth = 0, ancestors = new Set()) {
  if (depth > 40) fail('UNSAFE_DEPTH')
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return value
  if (typeof value === 'number' && Number.isFinite(value)) return value
  if (typeof value !== 'object' || ancestors.has(value)) fail('UNSAFE_VALUE')
  const proto = Object.getPrototypeOf(value)
  if (!Array.isArray(value) && proto !== null && Object.getPrototypeOf(proto) !== null) fail('UNSAFE_PROTOTYPE')
  ancestors.add(value)
  for (const key of Object.keys(value)) {
    if (['__proto__', 'prototype', 'constructor'].includes(key)) fail('UNSAFE_KEY')
    const property = Object.getOwnPropertyDescriptor(value, key)
    if (!property || !Object.hasOwn(property, 'value')) fail('UNSAFE_ACCESSOR')
    safe(property.value, depth + 1, ancestors)
  }
  ancestors.delete(value)
  return value
}
export function fields(value, allowed, code = 'INPUT_FIELDS') {
  safe(value)
  if (!record(value) || Object.keys(value).some(key => !allowed.includes(key))) fail(code)
  return value
}
export function text(value, code = 'INPUT_TEXT', maximum = 8192) {
  if (typeof value !== 'string' || !value.trim() || value.length > maximum || /[\u0000\r\n]/.test(value)) fail(code)
  return value.trim()
}
export function accountKey(ref) {
  fields(ref, ['packageId', 'providerId', 'accountId'], 'ACCOUNT_SCOPE')
  if (ref.packageId !== PACKAGE_ID || ref.providerId !== PROVIDER_ID || !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(ref.accountId ?? '')) fail('ACCOUNT_SCOPE')
  return JSON.stringify([ref.packageId, ref.providerId, ref.accountId])
}
export function checkAccount(input, context) {
  if (accountKey(input.accountRef) !== accountKey(context?.accountRef ?? input.accountRef)) fail('ACCOUNT_SCOPE')
}
export function numberOrNull(value) {
  if (value === null || value === undefined || typeof value === 'string' && !value.trim() || typeof value === 'boolean') return null
  const n = Number(value)
  return Number.isFinite(n) && n >= 0 ? n : null
}
export function instant(value) {
  if (value === null || value === undefined || value === '') return null
  const n = /^\d+(?:\.\d+)?$/.test(String(value)) ? Number(value) : Date.parse(value)
  return Number.isFinite(n) && n > 0 ? (n < 1e12 ? n * 1000 : n) : null
}
export function modelRow(id, accountRef, meta = {}) {
  accountKey(accountRef); text(id, 'MODEL_ID', 256)
  const integer = n => Number.isSafeInteger(Number(n)) && Number(n) > 0 ? Number(n) : null
  return { id, name: String(meta.name ?? id).slice(0, 200), providerId: PROVIDER_ID, accountRef: copy(accountRef), upstreamId: id, region: null,
    wire: FLAVOR === 'gcp-ai' ? 'gemini' : FLAVOR === 'openai-decisions' ? 'openai-decisions' : 'openai-chat', operationKinds: [FLAVOR === 'openai-decisions' ? 'decision' : 'chat'],
    contextWindow: integer(meta.contextWindow), maxOutput: integer(meta.maxOutput), inputModalities: meta.inputModalities ?? ['text'], outputModalities: ['text'], tools: meta.tools ?? false,
    pricing: meta.pricing ?? null, source: { version: SOURCE_VERSION, source: 'Local upstream protocol review; real upstream NOT_RUN', verifiedAt: null }, extensions: meta.extensions ?? {} }
}
export function unknownUsage(accountRef, now = Date.now()) {
  accountKey(accountRef)
  return { accountRef: copy(accountRef), fetchedAt: now, state: 'unknown', windows: [], plan: null, credits: null, calls: null }
}
export function usageWindow(id, unit, used, limit, remaining, resetsAt = null) {
  const known = [used, limit, remaining].some(value => value !== null)
  return { id, state: known ? 'known' : 'unknown', unit, used, limit, remaining, resetsAt }
}
export function baseRequest(request, context = {}) {
  safe(request)
  fields(request, ['requestId','accountRef','kind','modelId','sessionId','turnId','timeoutMs','input','protocol','extensions'], 'REQUEST_FIELDS')
  checkAccount(request, context)
  if (!/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(request.requestId ?? '') || !(FLAVOR === 'openai-decisions' ? ['decision'] : FLAVOR === 'cloudflare-workers-ai' ? ['chat', 'embedding'] : ['chat']).includes(request.kind)) fail('REQUEST_KIND')
  if (context.signal?.aborted) fail('CANCELLED')
  const reference = request.extensions?.ofmCredentialRef
  if (!record(reference)) fail('CREDENTIAL_REQUIRED')
  fields(reference, ['id','revision'], 'CREDENTIAL_REQUIRED')
  if (!/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(reference.id ?? '') || !Number.isSafeInteger(reference.revision) || reference.revision < 1) fail('CREDENTIAL_REQUIRED')
  if (context.credentialRef && (context.credentialRef.id !== reference.id || context.credentialRef.revision !== reference.revision)) fail('CREDENTIAL_SCOPE')
  if (!record(request.input)) fail('INPUT_REQUIRED')
  const model = text(request.modelId ?? request.input.model, 'MODEL_REQUIRED', 256)
  if (request.input.model !== undefined && request.input.model !== model) fail('MODEL_MISMATCH')
  return { model, credentialRef: copy(reference), body: copy(request.input) }
}
export function prepared(request, url, body, credentialRef, responseProtocol = 'openai-chat', transport) {
  const mode = transport ?? (request.input.stream === false || FLAVOR === 'openai-decisions' ? 'http' : 'sse')
  return { requestId: request.requestId, transport: mode, url, method: 'POST',
    headers: { accept: mode === 'http' ? 'application/json' : 'text/event-stream', 'content-type': 'application/json' }, body, credentialRef, responseProtocol }
}
export function chatInput(body) {
  const allowed = ['model','messages','stream','stream_options','tools','tool_choice','parallel_tool_calls','temperature','top_p','max_tokens','max_completion_tokens','stop','seed','presence_penalty','frequency_penalty','response_format','reasoning','reasoning_effort','thinking','output_config','user','logprobs','top_logprobs','n']
  fields(body, allowed)
  if (!Array.isArray(body.messages) || !body.messages.length || body.messages.length > 10000) fail('INPUT_MESSAGES')
  if (body.stream !== undefined && typeof body.stream !== 'boolean') fail('INPUT_STREAM')
  for (const message of body.messages) {
    if (!record(message) || !['system','developer','user','assistant','tool'].includes(message.role)) fail('INPUT_MESSAGE')
    if (message.content !== null && typeof message.content !== 'string' && !Array.isArray(message.content) && message.content !== undefined) fail('INPUT_CONTENT')
  }
  return body
}
export function decodeBase64Url(value) {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'
  let bits = 0, held = 0; const bytes = []
  for (const c of value.replace(/-/g, '+').replace(/_/g, '/').replace(/=+$/, '')) {
    const n = alphabet.indexOf(c); if (n < 0) fail('TOKEN_ENCODING')
    held = held * 64 + n; bits += 6
    if (bits >= 8) { bits -= 8; bytes.push((held >>> bits) & 255); held &= (1 << bits) - 1 }
  }
  return new TextDecoder('utf-8', { fatal: true }).decode(new Uint8Array(bytes))
}
export function jwtClaims(token) {
  try { const parts = token.split('.'); if (parts.length !== 3 || parts.some(part => !part)) return {}; const value = JSON.parse(decodeBase64Url(parts[1])); safe(value); return record(value) ? value : {} } catch { return {} }
}
export function abortable(promise, signal) {
  if (!signal) return Promise.resolve(promise)
  if (signal.aborted) return Promise.reject(new Error('CANCELLED'))
  return new Promise((resolve, reject) => {
    const cancel = () => { signal.removeEventListener('abort', cancel); reject(new Error('CANCELLED')) }
    signal.addEventListener('abort', cancel, { once: true })
    Promise.resolve(promise).then(value => { signal.removeEventListener('abort', cancel); resolve(value) }, error => { signal.removeEventListener('abort', cancel); reject(error) })
  })
}
export async function* frames(source, signal) {
  if (record(source) && typeof source[Symbol.asyncIterator] !== 'function') { safe(source); yield source; return }
  if (!source || typeof source[Symbol.asyncIterator] !== 'function') fail('RESPONSE_SOURCE')
  const iterator = source[Symbol.asyncIterator](), decoder = new TextDecoder('utf-8', { fatal: true })
  let pending = '', lines = []
  const parse = () => { const data = lines.join('\n'); lines = []; if (!data) return undefined; if (data === '[DONE]') return data; try { const value = JSON.parse(data); safe(value); return value } catch { fail('RESPONSE_JSON') } }
  try {
    for (;;) {
      const next = await abortable(iterator.next(), signal)
      if (next.done) { pending += decoder.decode(); break }
      pending += typeof next.value === 'string' ? next.value : decoder.decode(next.value, { stream: true })
      if (pending.length > 4 * 1024 * 1024) fail('RESPONSE_TOO_LARGE')
      let newline
      while ((newline = pending.indexOf('\n')) >= 0) {
        const line = pending.slice(0, newline).replace(/\r$/, ''); pending = pending.slice(newline + 1)
        if (!line) { const value = parse(); if (value !== undefined) yield value }
        else if (line.startsWith('data:')) lines.push(line.slice(5).replace(/^ /, ''))
      }
    }
    if (pending) { if (pending.startsWith('data:')) lines.push(pending.slice(5).trimStart()); else if (pending.trim()) fail('RESPONSE_TRUNCATED') }
    const value = parse(); if (value !== undefined) yield value
  } finally { if (typeof iterator.return === 'function') Promise.resolve(iterator.return()).catch(() => {}) }
}
export function classifyFailure(status, payload = {}, now = Date.now()) {
  const body = record(payload) ? payload : {}, raw = body.error?.code ?? body.code
  let code = status === 401 || status === 403 ? 'AUTH_REJECTED' : status === 402 ? 'QUOTA' : status === 429 ? 'RATE_LIMIT' : 'UPSTREAM'
  const details = Number.isInteger(status) && status >= 400 && status <= 599 ? { status } : {}
  if (FLAVOR === 'cloudflare-workers-ai' && status === 429 && body.errors?.some(row => row?.code === 3036)) {
    code = 'DAILY_ALLOCATION'; details.retryAfterSeconds = Math.max(1, Math.ceil(((Math.floor(now / 86400000) + 1) * 86400000 - now) / 1000))
  }
  if (FLAVOR === 'inkstone' && ['invalid_media','media_fetch_failed','unsupported_media_type'].includes(raw)) { code = 'REQUEST_SHAPE'; details.status = 400 }
  return { code: `${PACKAGE_ID.toUpperCase().replace(/-/g, '_')}_${code}`, message: 'Upstream request was refused.', stage: 'request', retryable: code === 'RATE_LIMIT' || status >= 500, details }
}
export async function* responseEvents(source, request, context = {}) {
  let sequence = 0, done = false, sentinel = false, observed = false
  const state = { text: '', reasoning: '', toolUses: new Map() }
  const event = (type, payload) => ({ requestId: request.requestId, sequence: sequence++, type, payload })
  try {
    checkAccount(request, context)
    if (context.signal?.aborted) { yield { requestId: request.requestId, sequence: sequence++, type: 'cancelled', reason: 'CANCELLED' }; return }
    yield event('start', {})
    for await (const frame of frames(source, context.signal)) {
      if (sentinel) fail('DUPLICATE_FINISH')
      if (frame === '[DONE]') { sentinel = true; done = true; continue }
      if (!record(frame)) fail('RESPONSE_SHAPE')
      if (frame.error || frame.success === false) { const error = classifyFailure(frame.status ?? 502, frame, context.now ?? Date.now()); yield { requestId: request.requestId, sequence: sequence++, type: 'error', error }; return }
      const decoded = decodePayload(frame, state, request)
      if (decoded.terminal) { if (done) fail('DUPLICATE_FINISH'); done = true }
      for (const part of decoded.parts ?? []) {
        if (done && !decoded.terminal && part.type !== 'usage') fail('DATA_AFTER_FINISH')
        observed = true
        if (part.type === 'usage') yield { requestId: request.requestId, sequence: sequence++, type: 'usage', usage: part.usage }
        else yield event(part.type, part.payload)
      }
      if (decoded.output !== undefined) { state.output = decoded.output; observed = true }
    }
    if (context.signal?.aborted) { yield { requestId: request.requestId, sequence: sequence++, type: 'cancelled', reason: 'CANCELLED' }; return }
    if (!done || !observed) fail('INCOMPLETE_RESPONSE')
    yield { requestId: request.requestId, sequence: sequence++, type: 'finish', reason: state.finishReason ?? 'stop', ...(state.output === undefined ? {} : { result: { requestId: request.requestId, kind: request.kind, accountRef: copy(request.accountRef), output: state.output } }) }
  } catch (error) {
    if (context.signal?.aborted || /CANCELLED/.test(error?.message ?? '')) yield { requestId: request.requestId, sequence: sequence++, type: 'cancelled', reason: 'CANCELLED' }
    else yield { requestId: request.requestId, sequence: sequence++, type: 'error', error: { code: typeof error?.code === 'string' ? error.code : `${PACKAGE_ID.toUpperCase().replace(/-/g, '_')}_RESPONSE_INVALID`, message: 'Provider response could not be completed.', stage: 'response', retryable: false } }
  }
}
export function openaiPayload(frame, state, request) {
  const parts = [], choices = frame.choices
  if (!Array.isArray(choices)) fail('RESPONSE_CHOICES')
  let terminal = false
  for (const choice of choices) {
    if (choice.index !== undefined && choice.index !== 0) fail('RESPONSE_MULTIPLE_CHOICES')
    const delta = choice.delta ?? choice.message ?? {}
    if (typeof delta.content === 'string' && delta.content) parts.push({ type: 'text', payload: { text: delta.content } })
    if (typeof delta.reasoning_content === 'string' && delta.reasoning_content) parts.push({ type: 'reasoning', payload: { text: delta.reasoning_content } })
    for (const [index, call] of (delta.tool_calls ?? []).entries()) parts.push({ type: 'tool-call', payload: { ...copy(call), toolId: call.id ?? null, name: call.function?.name ?? null, fragment: call.function?.arguments ?? '', index: call.index ?? index } })
    if (choice.finish_reason !== null && choice.finish_reason !== undefined) { terminal = true; state.finishReason = String(choice.finish_reason) }
  }
  if (frame.usage) {
    const usage = unknownUsage(request.accountRef), input = numberOrNull(frame.usage.prompt_tokens), output = numberOrNull(frame.usage.completion_tokens)
    usage.windows = [['input_tokens', input], ['output_tokens', output], ['cache_read_tokens', numberOrNull(frame.usage.prompt_tokens_details?.cached_tokens)], ['reasoning_tokens', numberOrNull(frame.usage.completion_tokens_details?.reasoning_tokens)]].map(([id, used]) => usageWindow(id, 'tokens', used, null, null))
    usage.state = usage.windows.some(row => row.state === 'known') ? 'known' : 'unknown'
    usage.extensions = { tokenCounts: { input, output } }; parts.push({ type: 'usage', usage })
  }
  return { parts, terminal }
}
// PACKAGE_PROTOCOL

const paid=new Set(['@cf/moonshotai/kimi-k2.6','@cf/moonshotai/kimi-k2.7-code','@cf/zai-org/glm-5.2','@cf/zai-org/glm-5.3','@cf/zai-org/glm-5.3-flash','@cf/deepseek-ai/deepseek-v4-flash-0731','@cf/deepseek-ai/deepseek-v4.1-flash-1017','@cf/deepseek-ai/deepseek-v4-pro-0813','@cf/thinkingmachines/inkling-2-small'])
export function seedModels(ref){accountKey(ref);return []}
export function modelsFromResponse(payload,ref){
 safe(payload);const models=payload?.['cloudflare-workers-ai']?.models
 if(!record(models))fail('MODEL_CATALOG')
 return Object.entries(models).map(([id,meta])=>modelRow(id,ref,{name:(meta.name ?? id)+(paid.has(id)?' (Paid)':''),contextWindow:meta.limit?.context,maxOutput:meta.limit?.output,tools:meta.tool_call===true,inputModalities:meta.modalities?.input ?? ['text'],pricing:meta.cost?copy(meta.cost):null,extensions:{paidOnly:paid.has(id),reasoning:meta.reasoning===true,reasoningOptions:meta.reasoning_options ?? []}}))
}
export function cloudflareAccount(config){const id=config?.accountId;if(typeof id!=='string'||!/^[0-9a-f]{32}$/i.test(id))fail('CONFIGURATION_ACCOUNT_REQUIRED');return id}
export function cloudflareBase(configuration){return 'https://api.cloudflare.com/client/v4/accounts/'+cloudflareAccount(configuration)+'/ai/v1'}
// models.dev catalogs chat models only, so the guard covers chat alone; Cloudflare decides every other lane.
export function catalogGuard(models,model){if(!Array.isArray(models)||!models.length)return;if(!models.some(row=>row.id===model))fail('MODEL_UNKNOWN')}
export const EMBEDDING_RUN=new Set(['@cf/google/embeddinggemma-2'])
// Cloudflare's OpenAI embeddings endpoint refuses this model (400, 5006); /ai/run takes the same payload and wraps the reply in result.
export function runEndpoint(base,model){return EMBEDDING_RUN.has(model)?base.replace(/\/v1$/,'')+'/run/'+model:null}
export function unwrapRunPayload(value){return record(value)&&value.success!==false&&record(value.result)?value.result:value}
export function embeddingInput(body){
 fields(body,['model','input','encoding_format','dimensions','user'])
 if(!(typeof body.input==='string'&&body.input.trim()!==''||Array.isArray(body.input)&&body.input.length>0))fail('INPUT_EMBEDDING')
 return body
}
export function openaiEmbedding(frame,state,request){
 const payload=unwrapRunPayload(frame)
 if(!record(payload)||!Array.isArray(payload.data))fail('RESPONSE_EMBEDDINGS')
 if(state.terminal)fail('DUPLICATE_FINISH')
 state.terminal=true
 if(payload.data.some(row=>!record(row)||!Array.isArray(row.embedding)||row.embedding.some(value=>typeof value!=='number'||!Number.isFinite(value))))fail('RESPONSE_EMBEDDINGS')
 const parts=[]
 if(record(payload.usage)){
  const usage=unknownUsage(request.accountRef),prompt=numberOrNull(payload.usage.prompt_tokens),total=numberOrNull(payload.usage.total_tokens)
  usage.windows=[['prompt_tokens',prompt],['total_tokens',total]].map(([id,used])=>usageWindow(id,'tokens',used,null,null))
  usage.state=usage.windows.some(row=>row.state==='known')?'known':'unknown'
  usage.extensions={tokenCounts:{input:prompt,total}}
  parts.push({type:'usage',usage})
 }
 return {parts,terminal:true,output:{object:'list',data:payload.data.map(row=>({index:Number.isSafeInteger(row.index)?row.index:null,embedding:[...row.embedding]}))}}
}
export function prepareRequest(request,context={}){
 const {model,body,credentialRef}=baseRequest(request,context),base=cloudflareBase(context.configuration)
 if(request.kind==='embedding'){
  embeddingInput(body)
  const run=runEndpoint(base,model)
  return prepared(request,run??base+'/embeddings',{...body,model},credentialRef,'openai-embedding','http')
 }
 chatInput(body);catalogGuard(context.models,model)
 return prepared(request,base+'/chat/completions',{...body,model},credentialRef)
}
export const decodePayload=(frame,state,request)=>request.kind==='embedding'?openaiEmbedding(frame,state,request):openaiPayload(frame,state,request)
export function analyticsBody(accountId,now=Date.now()){
 cloudflareAccount({accountId});const end=(Math.floor(now/86400000)+1)*86400000,start=end-86400000
 return {query:'query { viewer { accounts(filter: {accountTag: "'+accountId+'"}) { aiInferenceAdaptiveGroups(limit: 100, filter: {datetimeHour_geq: "'+new Date(start).toISOString()+'", datetimeHour_lt: "'+new Date(end).toISOString()+'"}) { sum { totalNeurons } } } } }'}
}
export function usageFromResponse(payload,ref,now=Date.now()){
 const result=unknownUsage(ref,now),info=payload.analytics ?? payload
 const rows=info?.data?.viewer?.accounts?.[0]?.aiInferenceAdaptiveGroups
 let used=null
 if(Array.isArray(rows) && !info.errors?.length){const values=rows.map(row=>numberOrNull(row?.sum?.totalNeurons));if(values.every(value=>value!==null))used=values.reduce((a,b)=>a+b,0)}
 const plan=payload.account?.result?.plan?.name ?? payload.account?.result?.plan
 if(used===null){result.extensions={allowance:10000,resetsAt:(Math.floor(now/86400000)+1)*86400000};return result}
 result.state='known';result.plan=typeof plan==='string'?plan:null
 result.windows=[usageWindow('daily-neurons','neurons',used,10000,Math.max(0,10000-used),(Math.floor(now/86400000)+1)*86400000)]
 result.extensions={hardCap:typeof plan==='string' && /free/i.test(plan)};return result
}
