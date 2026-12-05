// Independently authored OFM protocol primitives; all I/O belongs to host ports.
export const PACKAGE_ID = 'openai-decisions'
export const PROVIDER_ID = 'openai-decisions'
export const VERSION = '0.1.0'
export const SOURCE_VERSION = '0.1.1'
export const FLAVOR = 'openai-decisions'
export const descriptor = {"id": "openai-decisions", "name": "OpenAI Decisions", "regions": ["global"], "plans": [], "operationKinds": ["decision"], "authMethods": [{"id": "api-key", "label": "api-key sign-in", "kind": "api-key", "inputSchema": {"type": "object", "properties": {"apiKey": {"type": "string", "minLength": 1}}, "additionalProperties": false}, "resumable": false, "expiresInMs": 1800000}], "actions": [], "models": [], "requiredCapabilities": [], "optionalCapabilities": [], "evidence": {"version": "0.1.1", "source": "@magpie-community/opencode-openai-decisions-auth local source review at d065859462647722214164d5112279815d70d0c5", "verifiedAt": null, "evidenceRef": "source.json"}, "extensions": {"hostContract": "ofm-openai-decisions-host/1", "realUpstream": "NOT_RUN"}}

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
  if (!/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(request.requestId ?? '') || request.kind !== (FLAVOR === 'openai-decisions' ? 'decision' : 'chat')) fail('REQUEST_KIND')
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
export function prepared(request, url, body, credentialRef, responseProtocol = 'openai-chat') {
  return { requestId: request.requestId, transport: request.input.stream === false || FLAVOR === 'openai-decisions' ? 'http' : 'sse', url, method: 'POST',
    headers: { accept: request.input.stream === false || FLAVOR === 'openai-decisions' ? 'application/json' : 'text/event-stream', 'content-type': 'application/json' }, body, credentialRef, responseProtocol }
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
    for (const call of delta.tool_calls ?? []) parts.push({ type: 'tool-call', payload: copy(call) })
    if (choice.finish_reason !== null && choice.finish_reason !== undefined) { terminal = true; state.finishReason = String(choice.finish_reason) }
  }
  if (frame.usage) {
    const usage = unknownUsage(request.accountRef), input = numberOrNull(frame.usage.prompt_tokens), output = numberOrNull(frame.usage.completion_tokens)
    if (input !== null || output !== null) { usage.state = 'known'; usage.extensions = { tokenCounts: { input, output } }; parts.push({ type: 'usage', usage }) }
  }
  return { parts, terminal }
}
// PACKAGE_PROTOCOL

export function seedModels(ref){return [modelRow('gpt-6-luna',ref,{name:'GPT-6 Luna · Decisions',pricing:{input:0.1,output:0,currency:'USD',per:1000000},extensions:{decides:true}})]}
export function modelsFromResponse(_payload,ref){return seedModels(ref)}
export function usageFromResponse(_payload,ref,now){return unknownUsage(ref,now)}
function describe(value){return typeof value==='string'?value:JSON.stringify(value)}
export function decisionBody(input,model='gpt-6-luna'){
 fields(input,['model','state','questions'])
 if(model!=='gpt-6-luna' || input.model!==undefined && input.model!==model)fail('MODEL_UNKNOWN')
 if(!Object.hasOwn(input,'state') || input.state===null || !record(input.questions))fail('INPUT_STATE_QUESTIONS')
 const entries=Object.entries(input.questions)
 if(entries.length<1 || entries.length>400)fail('INPUT_QUESTION_COUNT')
 const questions=entries.map(([name,q])=>{
  if(!name)fail('INPUT_QUESTION_ID');fields(q,['type','instructions','criteria','choices'])
  if(q.instructions!=null && typeof q.instructions!=='string' && typeof q.instructions!=='object')fail('INPUT_INSTRUCTIONS')
  const instructions=q.instructions!=null && describe(q.instructions).trim()?describe(q.instructions):'Answer this question using the supplied input and criteria.'
  const common={name,type:q.type,instructions}
  if(q.type==='choice'){
   if(q.choices!==undefined && q.criteria!==undefined)fail('INPUT_CHOICES')
   let choices
   if(q.choices!==undefined){if(!Array.isArray(q.choices)||q.choices.some(v=>typeof v!=='string')||new Set(q.choices).size!==q.choices.length)fail('INPUT_CHOICES');choices=q.choices.map(value=>[value,null])}
   else{if(!record(q.criteria))fail('INPUT_CHOICES');choices=Object.entries(q.criteria)}
   if(choices.length<2 || choices.length>255 || choices.some(([value])=>!value))fail('INPUT_CHOICES')
   return {...common,choices:choices.map(([value,description])=>({value,...(description==null?{}:{description:describe(description)})}))}
  }
  if(q.type==='score'){
   if(q.choices!==undefined || !Array.isArray(q.criteria)||q.criteria.length<2||q.criteria.length>10)fail('INPUT_LEVELS')
   return {...common,levels:q.criteria.map((value,index)=>({label:String(index),...(value==null?{}:{description:describe(value)})}))}
  }
  if(q.type==='noul'){
   if(q.choices!==undefined || q.criteria!=null && (!record(q.criteria)||Object.keys(q.criteria).some(k=>!['true','false'].includes(k))))fail('INPUT_PREDICATE')
   return {...common,type:'predicate',instructions:record(q.criteria)?JSON.stringify({instructions,criteria:q.criteria}):instructions}}
  fail('INPUT_QUESTION_TYPE')
 })
 return {model,input:typeof input.state==='string'?input.state:typeof input.state==='object'?[{role:'user',content:[{type:'input_json',data:copy(input.state)}]}]:JSON.stringify(input.state),questions}
}
export function prepareRequest(request,context={}){const {model,body,credentialRef}=baseRequest(request,context);return prepared(request,'https://api.openai.com/v1/decisions',decisionBody(body,model),credentialRef,'openai-decisions')}
const probability=value=>{if(typeof value!=='number'||!Number.isFinite(value)||value<0||value>1)fail('RESPONSE_PROBABILITY');return value}
function probabilities(rows,keys,score){
 if(!Array.isArray(rows)||rows.length!==keys.length)fail('RESPONSE_DISTRIBUTION')
 const out=new Map()
 for(const row of rows){const key=String(row?.value);if(!record(row)||!keys.includes(key)||out.has(key)||(score?!Number.isInteger(row.value):typeof row.value!=='string'))fail('RESPONSE_DISTRIBUTION');out.set(key,probability(row.probability))}
 if(Math.abs([...out.values()].reduce((a,b)=>a+b,0)-1)>0.02)fail('RESPONSE_DISTRIBUTION_SUM')
 return Object.fromEntries(out)
}
export function decisionResponse(payload,input){
 safe(payload);const body=decisionBody(input)
 if(typeof payload.model!=='string'||!Array.isArray(payload.answers)||payload.answers.length!==body.questions.length)fail('RESPONSE_ANSWERS')
 const byName=new Map(body.questions.map(q=>[q.name,q])),answers=new Map(),seen=new Set()
 for(const answer of payload.answers){
  const q=byName.get(answer?.name);if(!q||seen.has(answer.name))fail('RESPONSE_ANSWER_ID');seen.add(answer.name)
  if(answer.type==='refusal')continue
  if(answer.type!==q.type)fail('RESPONSE_ANSWER_TYPE')
  if(q.type==='predicate')answers.set(q.name,{type:'noul',noul:probability(answer.probability)})
  else if(q.type==='choice'){
   const keys=q.choices.map(v=>v.value);if(!keys.includes(answer.choice))fail('RESPONSE_CHOICE')
   answers.set(q.name,{type:'choice',choice:answer.choice,probabilities:probabilities(answer.probabilities,keys,false),confidence:probability(answer.confidence)})
  }else{
   if(typeof answer.score!=='number'||!Number.isFinite(answer.score)||answer.score<0||answer.score>q.levels.length-1)fail('RESPONSE_SCORE')
   answers.set(q.name,{type:'score',score:answer.score,legend:Object.fromEntries(q.levels.map((level,index)=>[String(index),level.description ?? level.label])),probabilities:probabilities(answer.probabilities,q.levels.map((_,i)=>String(i)),true),confidence:probability(answer.confidence)})
  }
 }
 return {model:payload.model,...(typeof payload.id==='string'?{id:payload.id}:{}),answers:Object.fromEntries(body.questions.filter(q=>answers.has(q.name)).map(q=>[q.name,answers.get(q.name)]))}
}
export function decodePayload(frame,_state,request){return {parts:[],terminal:true,output:decisionResponse(frame,request.input)}}
