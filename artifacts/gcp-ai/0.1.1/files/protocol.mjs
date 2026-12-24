// Independently authored OFM protocol primitives; all I/O belongs to host ports.
export const PACKAGE_ID = 'gcp-ai'
export const PROVIDER_ID = 'gcp-ai'
export const VERSION = '0.1.1'
export const SOURCE_VERSION = '0.2.18'
export const FLAVOR = 'gcp-ai'
export const descriptor = {"id": "gcp-ai", "name": "GCP AI", "regions": ["global"], "plans": [], "operationKinds": ["chat"], "authMethods": [{"id": "gcloud", "label": "gcloud sign-in", "kind": "browser", "inputSchema": {"type": "object", "properties": {}, "additionalProperties": false}, "resumable": true, "expiresInMs": 1800000}], "actions": [], "models": [], "requiredCapabilities": [], "optionalCapabilities": [], "evidence": {"version": "0.2.18", "source": "@magpie-community/opencode-gcp-ai-auth local source review at d065859462647722214164d5112279815d70d0c5", "verifiedAt": null, "evidenceRef": "source.json"}, "extensions": {"hostContract": "ofm-gcp-ai-host/1", "realUpstream": "NOT_RUN"}}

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

export const googleSeeds=['gemini-4-neon','gemini-4-argon','gemini-3.8-flash','gemini-3.7-flash','gemini-3.6-flash','gemini-3.5-flash-lite','gemini-3.5-flash','gemini-3.1-flash-lite','gemini-3.1-pro-preview','gemini-3-flash-preview','gemini-2.5-flash-lite','gemini-2.5-flash','gemini-2.5-pro']
export const isChatModel=id=>typeof id==='string' && id.startsWith('gemini-') && !/tts|embedding|transcribe|live|translate|image|nano-banana|omni/.test(id)
export function seedModels(ref){return googleSeeds.map(id=>modelRow(id,ref,{contextWindow:1048576,maxOutput:65536,tools:true,inputModalities:['text','image','video','audio','pdf']}))}
export function modelsFromResponse(payload,ref){
 safe(payload);if(!Array.isArray(payload?.publisherModels))fail('MODEL_CATALOG')
 const ids=[...new Set(payload.publisherModels.map(row=>String(row.name ?? '').split('/').at(-1)).filter(isChatModel))]
 return ids.reverse().map(id=>modelRow(id,ref))
}
export function googleEndpoint(config){
 if(!record(config) || !/^(?:[a-z][a-z0-9-]{4,61}[a-z0-9]|[0-9]{6,20})$/.test(config.project ?? ''))fail('CONFIGURATION_PROJECT_REQUIRED')
 const location=config.location ?? 'global'
 if(!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(location))fail('CONFIGURATION_LOCATION')
 const origin=location==='global'?'https://aiplatform.googleapis.com':`https://${location}-aiplatform.googleapis.com`
 return `${origin}/v1beta1/projects/${config.project}/locations/${location}/publishers/google`
}
// Magpie 0.2.16 (plugins#2900): a Gemini model is asked to think the way it takes.
// A Gemini 3 or later model takes a level, a 2.5 a budget in its own range, and a
// model that does not think (older, image, speech, live, non-Gemini) is left as it came.
const THINKING_RANK=['minimal','low','medium','high','xhigh','max']
const THINKING_BUDGETS={low:4096,medium:10000,high:24000,xhigh:32000,max:32000}
const THINKING_ROOM=16
const THINKING_LEVELS={
 'gemini-4-neon':['low','medium','high','xhigh'],'gemini-4-argon':['low','medium','high'],
 'gemini-3.8-flash':['low','medium','high'],'gemini-3.7-flash':['low','medium','high'],
 'gemini-3.6-flash':['minimal','low','medium','high'],'gemini-3.5-flash-lite':['minimal','low','medium','high'],
 'gemini-3.5-flash':['minimal','low','medium','high'],'gemini-3.1-flash-lite':['minimal','low','medium','high'],
 'gemini-3.1-pro-preview':['low','medium','high'],'gemini-3-flash-preview':['minimal','low','medium','high'],
}
export function seedLevels(model){return THINKING_LEVELS[model]}
function levelsOf(model){
 const known=seedLevels(model)
 if(known?.length)return known
 const generation=Number(/^gemini-(\d+)/.exec(model)?.[1] ?? 0)
 return generation>=4?['low','medium','high','xhigh']:['low','medium','high']
}
function fitLevel(level,levels){
 const at=THINKING_RANK.indexOf(level)
 if(at<0)return null
 if(levels.includes(level))return level
 return at<THINKING_RANK.indexOf(levels[0])?levels[0]:levels[levels.length-1]
}
function levelOfBudget(budget){
 if(budget<=THINKING_BUDGETS.low)return 'low'
 if(budget<=THINKING_BUDGETS.medium)return 'medium'
 return 'high'
}
function budgetsOf(model){
 if(model.startsWith('gemini-2.5-pro'))return {off:128,least:128,most:32768}
 if(model.startsWith('gemini-2.5-flash-lite'))return {off:0,least:512,most:24576}
 return {off:0,least:1,most:24576}
}
export function thinkingFor(model){
 const m=String(model ?? '').toLowerCase()
 if(!m.startsWith('gemini-'))return null
 if(m.startsWith('gemini-1') || m.startsWith('gemini-2.0'))return null
 if(m.startsWith('gemini-2.5') && /-(image|tts|live|native-audio)/.test(m))return null
 if(m.startsWith('gemini-2.5'))return {kind:'budget',...budgetsOf(m)}
 return {kind:'level',levels:levelsOf(m)}
}
function clampBudget(budget,want){
 if(budget<0)return budget
 if(budget===0)return want.off
 return Math.min(Math.max(budget,want.least),want.most)
}
function noThinkingRoom(generationConfig){
 const tokens=generationConfig?.maxOutputTokens
 return typeof tokens==='number' && tokens<=THINKING_ROOM
}
function levelConfig(said,level,budget,want,room){
 const out={}
 if(said?.includeThoughts!==undefined)out.includeThoughts=said.includeThoughts
 if(level){const l=fitLevel(level,want.levels);if(!l)return null;out.thinkingLevel=l;return out}
 if(budget!==null && budget>=0){out.thinkingLevel=budget===0?want.levels[0]:levelOfBudget(budget);return out}
 if(room)out.thinkingLevel=want.levels[0]
 else if(budget===null)return null
 return out
}
function budgetConfig(said,level,budget,want,room){
 const out={}
 if(level){
  const b=level==='minimal'?want.least:clampBudget(THINKING_BUDGETS[level] ?? THINKING_BUDGETS.medium,want)
  if(said?.includeThoughts!==undefined)out.includeThoughts=said.includeThoughts
  out.thinkingBudget=b;return out
 }
 if(budget!==null){
  const b=clampBudget(budget,want)
  if(said?.includeThoughts!==undefined && b!==0)out.includeThoughts=said.includeThoughts
  out.thinkingBudget=b;return out
 }
 if(!room)return null
 out.thinkingBudget=want.off;return out
}
function sameThinking(said,next){
 if(!said)return Object.keys(next).length===0
 const keys=Object.keys(said)
 if(keys.length!==Object.keys(next).length)return false
 return keys.every(key=>said[key]===next[key])
}
// prepareThinking returns the body with the thinking configuration the model in
// the path takes; the caller's body is never changed.
export function prepareThinking(body,model){
 const want=thinkingFor(model)
 if(!want || !body || typeof body!=='object' || Array.isArray(body))return {body,changed:false}
 const gen=body.generationConfig && typeof body.generationConfig==='object' ? body.generationConfig : null
 if(gen?.thinking_config || body.generation_config)return {body,changed:false}
 const said=gen?.thinkingConfig && typeof gen.thinkingConfig==='object' ? gen.thinkingConfig : null
 const budget=typeof said?.thinkingBudget==='number'?said.thinkingBudget:null
 const level=typeof said?.thinkingLevel==='string'?said.thinkingLevel.trim().toLowerCase():null
 const room=noThinkingRoom(gen)
 const next=want.kind==='level'?levelConfig(said,level,budget,want,room):budgetConfig(said,level,budget,want,room)
 if(!next || sameThinking(said,next))return {body,changed:false}
 const {thinkingConfig:_,...rest}=gen ?? {}
 return {body:{...body,generationConfig:Object.keys(next).length?{...rest,thinkingConfig:next}:rest},changed:true}
}
function chatThinking(body){
 const effort=typeof body.reasoning_effort==='string'?body.reasoning_effort.trim().toLowerCase():''
 const said=record(body.thinking)?body.thinking:null
 const out={}
 const level=typeof said?.thinkingLevel==='string'?said.thinkingLevel:typeof said?.thinking_level==='string'?said.thinking_level:''
 const budget=typeof said?.thinkingBudget==='number'?said.thinkingBudget:typeof said?.thinking_budget==='number'?said.thinking_budget:null
 const include=typeof said?.includeThoughts==='boolean'?said.includeThoughts:typeof said?.include_thoughts==='boolean'?said.include_thoughts:null
 if(include!==null)out.includeThoughts=include
 if(said?.type==='disabled')out.thinkingBudget=0
 else if(budget!==null)out.thinkingBudget=budget
 else if(level)out.thinkingLevel=level
 else if(effort)out.thinkingLevel=effort
 return Object.keys(out).length?out:null
}
export function hardenHistory(body){
 const contents=[]
 for(const turn of body.contents){
  if(!record(turn) || !Array.isArray(turn.parts))fail('INPUT_CONTENTS')
  const user=turn.role!=='model',hasTool=turn.parts.some(part=>part.functionResponse!=null || part.function_response!=null),said=part=>typeof part.text==='string' && part.thought!==true
  if(user && hasTool && turn.parts.some(said)){contents.push({...turn,parts:turn.parts.filter(part=>!said(part))},{role:'user',parts:turn.parts.filter(said)})}
  else contents.push(turn)
 }
 if(contents[0]?.role==='model')contents.unshift({role:'user',parts:[{text:'[Continuing from previous AI thoughts...]'}]})
 if(contents.at(-1)?.role==='model'){
  const system=(body.systemInstruction ?? body.system_instruction)?.parts?.map(part=>part.text ?? '').join('\n') ?? ''
  const compact=/summariz|compacting|compaction|distilling chat history|context window|UPDATING an existing conversation summary/.test(system.slice(0,2200))
  contents.push({role:'user',parts:[{text:compact?'Write the summary of the conversation above that the system prompt asks for.':'Continue.'}]})
 }
 return {...body,contents}
}
function geminiParts(value){
 if(value===null || value===undefined)return []
 if(typeof value==='string')return [{text:value}]
 if(!Array.isArray(value))fail('INPUT_CONTENT')
 return value.map(part=>{
  if(typeof part==='string')return {text:part}
  if(!record(part))fail('INPUT_PART')
  if(part.type==='image_url'){
   const url=typeof part.image_url==='string'?part.image_url:part.image_url?.url
   const image=typeof url==='string' && /^data:(image\/[a-z0-9.+-]+);base64,([A-Za-z0-9+/]+={0,2})$/i.exec(url)
   if(!image)fail('INPUT_IMAGE')
   return {inlineData:{mimeType:image[1],data:image[2]}}
  }
  if(typeof part.text==='string'){const {type,...native}=part;return native}
  if(part.inlineData || part.inline_data || part.fileData || part.file_data || part.functionCall || part.functionResponse)return copy(part)
  fail('INPUT_PART')
 })
}
function geminiChatBody(body){
 chatInput(body)
 const result={contents:[],stream:body.stream!==false},system=[],names=new Map()
 for(const message of body.messages){
  const parts=geminiParts(message.parts ?? message.content)
  if(['system','developer'].includes(message.role)){system.push(...parts);continue}
  if(message.role==='tool'){
   const name=names.get(message.tool_call_id) ?? message.name
   if(typeof name!=='string' || !name)fail('INPUT_TOOL_NAME')
   result.contents.push({role:'user',parts:[{functionResponse:{name,response:{result:message.content ?? message.parts ?? null}}}]})
   continue
  }
  for(const call of message.tool_calls ?? []){
   if(message.role!=='assistant' || !record(call.function))fail('INPUT_TOOL_CALL')
   let args=call.function.arguments ?? {}
   if(typeof args==='string'){try{args=JSON.parse(args)}catch{fail('INPUT_TOOL_ARGUMENTS')}}
   safe(args);if(!record(args))fail('INPUT_TOOL_ARGUMENTS')
   const name=text(call.function.name,'INPUT_TOOL_NAME',256)
   if(call.id)names.set(call.id,name)
   parts.push({functionCall:{name,args},...(call.thoughtSignature?{thoughtSignature:call.thoughtSignature}:{})})
  }
  if(parts.length)result.contents.push({role:message.role==='assistant'?'model':'user',parts})
 }
 if(system.length)result.systemInstruction={parts:system}
 if(body.tools!==undefined){
  if(!Array.isArray(body.tools))fail('INPUT_TOOLS')
  if(body.tools.length)result.tools=[{functionDeclarations:body.tools.map(tool=>{
   if(tool.type!=='function' || !record(tool.function))fail('INPUT_TOOL')
   const fn=tool.function
   return {name:text(fn.name,'INPUT_TOOL_NAME',256),...(fn.description!==undefined?{description:fn.description}:{}),...(fn.parameters!==undefined?{parameters:copy(fn.parameters)}:{})}
  })}]
 }
 if(body.tool_choice!==undefined){
  const choice=body.tool_choice,name=choice?.function?.name
  const mode=name || choice==='required'?'ANY':choice==='none'?'NONE':choice==='auto'?'AUTO':null
  if(!mode)fail('INPUT_TOOL_CHOICE')
  result.toolConfig={functionCallingConfig:{mode,...(name?{allowedFunctionNames:[text(name,'INPUT_TOOL_NAME',256)]}:{})}}
 }
 const generation={}
 for(const [source,target] of [['temperature','temperature'],['top_p','topP']])if(body[source]!==undefined)generation[target]=body[source]
 const maximum=body.max_completion_tokens ?? body.max_tokens
 if(maximum!==undefined)generation.maxOutputTokens=maximum
 if(body.stop!==undefined)generation.stopSequences=Array.isArray(body.stop)?body.stop:[body.stop]
 const thinking=chatThinking(body);if(thinking)generation.thinkingConfig=thinking
 if(Object.keys(generation).length)result.generationConfig=generation
 return result
}
export function prepareRequest(request,context={}){
 const base=baseRequest(request,context),{model,credentialRef}=base
 const body=base.body.messages===undefined?base.body:geminiChatBody(base.body)
 fields(body,['model','contents','systemInstruction','system_instruction','tools','toolConfig','generationConfig','safetySettings','cachedContent','stream','labels'])
 if(!isChatModel(model) || !/^[A-Za-z0-9._-]{1,200}$/.test(model))fail('MODEL_UNKNOWN')
 if(!Array.isArray(body.contents) || !body.contents.length)fail('INPUT_CONTENTS')
 const route=googleEndpoint(context.configuration),stream=body.stream!==false
 delete body.stream;delete body.model
 const routed=prepareThinking(hardenHistory(body),model)
 return prepared(request,route+'/models/'+model+(stream?':streamGenerateContent?alt=sse':':generateContent'),routed.body,credentialRef,'gemini')
}
const TRIAL_WITHOUT_GEMINI=Date.parse('2026-11-16')
const trialCannotPay=credit=>(/^FreeTrial/i.test(credit?.id ?? '')||/\bfree trial\b/i.test(credit?.scope ?? ''))&&Date.parse(credit?.start)>=TRIAL_WITHOUT_GEMINI
export function usageFromResponse(payload,ref,now){
 const result=unknownUsage(ref,now),listed=Array.isArray(payload?.credits)?payload.credits:null
 let remaining=numberOrNull(payload?.remaining),original=numberOrNull(payload?.original),trialUnusable=0
 if(listed){
  const usable=listed.filter(credit=>credit?.eligible!==false&&!trialCannotPay(credit)),sum=(rows,field)=>rows.reduce((total,credit)=>total+(numberOrNull(credit?.[field])??0),0)
  remaining=sum(usable,'remaining');original=sum(usable,'original')
  trialUnusable=sum(listed.filter(credit=>credit?.eligible!==false&&trialCannotPay(credit)),'remaining')
 }
 if(remaining===null)return result
 result.state='known';result.plan='Google Cloud promotional credits'
 const row=usageWindow('promotional-credits','currency',original===null?null:Math.max(0,original-remaining),original,remaining,null)
 row.currency=typeof payload.currency==='string'?payload.currency:null
 const expiry=instant(payload.expiresAt ?? payload.expiry);if(expiry)row.endsAt=expiry
 result.windows=[row]
 if(listed&&trialUnusable>0)result.extensions={trialUnusable}
 return result
}
export function decodePayload(frame,state,request){
 const parts=[];let terminal=false
 if(frame.promptFeedback?.blockReason)fail('CONTENT_BLOCKED')
 if(!Array.isArray(frame.candidates) && !frame.usageMetadata)fail('RESPONSE_CANDIDATES')
 for(const candidate of frame.candidates ?? []){
  if(candidate.index!==undefined && candidate.index!==0)fail('RESPONSE_MULTIPLE_CHOICES')
  for(const part of candidate.content?.parts ?? []){
   if(typeof part.text==='string' && part.text)parts.push({type:part.thought?'reasoning':'text',payload:{text:part.text,...(part.thoughtSignature?{thoughtSignature:part.thoughtSignature}:{})}})
   if(part.functionCall){
    const call=part.functionCall,index=state.toolUses.size
    state.toolUses.set(index,copy(call))
    parts.push({type:'tool-call',payload:{...copy(call),toolId:call.id ?? 'call-'+index,name:call.name ?? null,fragment:JSON.stringify(call.args ?? {}),index,...(part.thoughtSignature?{thoughtSignature:part.thoughtSignature}:{})}})
   }
  }
  if(candidate.finishReason){terminal=true;state.finishReason=state.toolUses.size && candidate.finishReason==='STOP'?'tool_calls':String(candidate.finishReason)}
 }
 if(frame.usageMetadata){
  const usage=unknownUsage(request.accountRef),raw=frame.usageMetadata
  usage.windows=[['input_tokens',raw.promptTokenCount],['output_tokens',raw.candidatesTokenCount],['cache_read_tokens',raw.cachedContentTokenCount],['reasoning_tokens',raw.thoughtsTokenCount]].map(([id,value])=>usageWindow(id,'tokens',numberOrNull(value),null,null))
  usage.state=usage.windows.some(row=>row.state==='known')?'known':'unknown'
  usage.extensions={tokenCounts:copy(raw)};parts.push({type:'usage',usage})
 }
 return {parts,terminal}
}
