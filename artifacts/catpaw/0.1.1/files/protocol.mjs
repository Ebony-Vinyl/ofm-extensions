// Independently authored OFM protocol primitives; all I/O belongs to host ports.
export const PACKAGE_ID = 'catpaw'
export const PROVIDER_ID = 'catpaw'
export const VERSION = '0.1.1'
export const SOURCE_VERSION = '0.2.15'
export const FLAVOR = 'catpaw'
export const descriptor = {"id": "catpaw", "name": "妙手 CatPaw", "regions": ["global"], "plans": [], "operationKinds": ["chat"], "authMethods": [{"id": "token", "label": "token sign-in", "kind": "api-key", "inputSchema": {"type": "object", "properties": {"token": {"type": "string", "minLength": 1}}, "additionalProperties": false}, "resumable": false, "expiresInMs": 1800000}, {"id": "web", "label": "web sign-in", "kind": "browser", "inputSchema": {"type": "object", "properties": {}, "additionalProperties": false}, "resumable": true, "expiresInMs": 1800000}, {"id": "desktop", "label": "desktop sign-in", "kind": "manual", "inputSchema": {"type": "object", "properties": {"selection": {"type": "string"}}, "additionalProperties": false}, "resumable": false, "expiresInMs": 1800000}], "actions": [], "models": [], "requiredCapabilities": [], "optionalCapabilities": [], "evidence": {"version": "0.2.15", "source": "@magpie-community/opencode-catpaw-auth local source review at 545c080afdd20d38bc42181e1708f13b64064b82", "verifiedAt": null, "evidenceRef": "source.json"}, "extensions": {"hostContract": "ofm-catpaw-host/1", "realUpstream": "NOT_RUN"}}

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
    if (!done) fail('INCOMPLETE_RESPONSE')
    for (const part of finalizePayload(state, request)) { observed = true; yield event(part.type, part.payload) }
    if (!observed) fail('INCOMPLETE_RESPONSE')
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

const catModels = [
 ['longcat-2.0','LongCat-2.0',77], ['glm-5.3-flashx','GLM-5.3-FlashX',98], ['glm-5.3-flash','GLM-5.3-Flash',91], ['glm-5.3','GLM-5.3',89],
 ['deepseek-v4-flash','DeepSeek-V4-Flash',63], ['deepseek-v4-pro','DeepSeek-V4-Pro',64], ['minimax-m3','MiniMax-M3',70], ['kimi-k3','Kimi-K3',83], ['auto','Auto',0],
]
export function seedModels(ref) { return catModels.map(([id,name,modelType]) => modelRow(id, ref, {name,tools:true,extensions:{modelType,textOnly:true}})) }
export function modelsFromResponse(payload, ref) {
 safe(payload); const rows = Array.isArray(payload) ? payload : payload.data
 if (!Array.isArray(rows)) fail('MODEL_CATALOG')
 const result = new Map(seedModels(ref).map(row => [row.id,row]))
 for (const row of rows) {
  if (!Number.isInteger(row?.modelTypeId) || row.modelTypeId < 0 || row.provider === 'USER_CUSTOM') continue
  const known = catModels.find(item => item[2] === row.modelTypeId)
  const id = known?.[0] ?? String(row.modelTypeName ?? '').trim().toLowerCase().replace(/\s+/g,'-')
  if (!id) continue
  let extra = row.extendedInfo; if (typeof extra === 'string') { try { extra = JSON.parse(extra); safe(extra) } catch { extra = {} } }
  const rate = numberOrNull(typeof extra?.rateMultiplier === 'string' ? extra.rateMultiplier.replace(/[x×]/gi,'').trim() : extra?.rateMultiplier)
  result.set(id,modelRow(id,ref,{name:known?.[1] ?? row.description ?? row.modelTypeName,tools:true,extensions:{modelType:row.modelTypeId,textOnly:true,rate,free:rate === 0 || /免费/.test(extra?.marketingCopy ?? '')}}))
 }
 return [...result.values()]
}
export function usageFromResponse(payload, ref, now) {
 const result = unknownUsage(ref,now), data = payload?.data ?? payload
 const credit = numberOrNull(data?.availableCredits ?? data?.credit ?? data?.balance ?? data?.available)
 if (credit === null) return result
 result.state='known'; result.credits=credit; result.plan=data.userPlan?.planName ?? 'CatPaw'
 const reset = /^\d{13,}$/.test(String(data.userPlan?.nextRefreshTime ?? '')) ? instant(data.userPlan.nextRefreshTime) : null
 result.windows=[usageWindow('available-credit','credits',null,null,credit,reset)]
 return result
}
export function newId(port) {
 if (port) { const value = port(); if (typeof value !== 'string' || !/^[A-Za-z0-9-]{8,64}$/.test(value)) fail('ID_PORT_INVALID'); return value }
 return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g,c => {const n=Math.floor(Math.random()*16);return (c==='x'?n:(n&3)|8).toString(16)})
}
function contentText(content) {
 if (typeof content==='string') return content
 return (content ?? []).map(part => typeof part === 'string' ? part : part?.type === 'text' ? part.text ?? '' : '').join('')
}
export function toolMode(choice) {
 if (choice === 'none' || choice?.type === 'none') return {mode:'none'}
 if (choice === 'required' || choice === 'any' || ['required','any'].includes(choice?.type)) return {mode:'required'}
 const name=typeof choice==='string' && choice!=='auto' ? choice : choice?.function?.name ?? choice?.name
 return name ? {mode:'named',name} : {mode:'auto'}
}
export function promptFor(body) {
 const sections=[]
 const active=Array.isArray(body.tools) && body.tools.length && toolMode(body.tool_choice).mode!=='none'
 if (active) sections.push('Tools are available. To invoke one, return only JSON: {"tool_calls":[{"name":"name","arguments":{}}]}. Use declared names and all required arguments. Do not claim execution without a call.\n'+JSON.stringify(body.tools)+'\nTool selection: '+JSON.stringify(body.tool_choice ?? 'auto'))
 for (const msg of body.messages) {
  if (Array.isArray(msg.content) && msg.content.some(part => ['image','image_url','input_image'].includes(part?.type) || typeof part?.text === 'string' && part.text.startsWith('data:image/'))) fail('INPUT_IMAGES_NOT_SUPPORTED')
  let content=contentText(msg.content)
  if (msg.tool_calls?.length) content+='\n'+JSON.stringify({tool_calls:msg.tool_calls})
  const role=msg.role==='tool'?'User':msg.role==='assistant'?'Assistant':['system','developer'].includes(msg.role)?'System Instructions':'User'
  if (msg.role==='tool') content='Tool result'+(msg.tool_call_id?' for '+msg.tool_call_id:'')+':\n'+content
  sections.push(`[${role}]\n${content}`)
 }
 if (!active && body.messages.length===1 && body.messages[0].role==='user') return contentText(body.messages[0].content)
 return sections.join('\n\n')
}
export function conversationPlans(request, context = {}) {
 const {model,body,credentialRef}=baseRequest(request,context); chatInput(body)
 const type = context.models?.find(row => row.id===model)?.extensions?.modelType ?? catModels.find(row => row[0]===model)?.[2]
 if (!Number.isInteger(type) || type<0) fail('MODEL_UNKNOWN')
 const conversationId=newId(context.randomId),messageId=newId(context.randomId),turnRequestId=newId(context.randomId)
 const message={type:'user',messageId,content:[{type:'text',text:promptFor(body)}],finished:true}
 const common={conversationId,message,modelType:type,source:'CatX',mode:'CATX_APP',permissionMode:'unsafeBypassPermissions',toolVersion:'2.0.2'}
 const plan=(route,payload)=>prepared(request,'https://ai.catpaw.meituan.com/api/agent/conversation/'+route,payload,credentialRef,'catpaw')
 return {round:plan('round',{...common,repositories:[]}),event:plan('event',{conversationId,eventType:'conversation',data:{status:'running'}}),turn:plan('turn',{...common,turnRequestId,toolConfigs:[]})}
}
export function prepareRequest(request,context={}) { return conversationPlans(request,context).round }
export function decodePayload(frame,state,request) {
 const parts=[],message=frame.message
 const usage=usageFromFrame(frame,request.accountRef)
 if (!message || !Array.isArray(message.content)) { if(usage)parts.push({type:'usage',usage}); return {parts} }
 for (const part of message.content) {
  if (part.type==='tool_use') { state.toolUses.set(String(part.toolCallId ?? part.toolName),{id:String(part.toolCallId ?? 'call-'+state.toolUses.size),name:part.toolName,arguments:part.toolParams}); continue }
  if (part.type!=='text') continue
  const current=String(part.text ?? ''),reasoning=String(part.reasoningContent ?? '')
  if (!message.model && !message.modelDisplayName && !state.emittedText) {
   const head=current.trimStart(),gate='当前余额不足以完成本次操作'
   if(head.startsWith(gate))fail('QUOTA')
   if(head && gate.startsWith(head)){state.text=current;state.heldCredit=true;continue}
  }
  if (current && !current.startsWith(state.text)) fail('RESPONSE_REWRITE')
  if (reasoning && !reasoning.startsWith(state.reasoning)) fail('RESPONSE_REWRITE')
  const tools=request.input.tools?.length && toolMode(request.input.tool_choice).mode!=='none'
  const emitted=state.emittedText ?? ''
  if (current.length>emitted.length && !tools) { parts.push({type:'text',payload:{text:current.slice(emitted.length)}});state.emittedText=current;state.heldCredit=false }
  if (reasoning.length>state.reasoning.length) parts.push({type:'reasoning',payload:{text:reasoning.slice(state.reasoning.length)}})
  state.text=current;state.reasoning=reasoning
 }
 if (usage) parts.push({type:'usage',usage})
 return {parts}
}

// A turn's last frame (message.finished) carries contextInfo.usage: prompt,
// completion, cache reads and writes (snake_case or camelCase). Upstream's
// prompt_tokens excludes the cache counts while OpenAI's includes them, so
// both are folded back into input. No usage upstream means no usage block.
function usageFromFrame(frame,accountRef){
 const u=frame?.contextInfo?.usage ?? frame?.contextInfo
 if(!record(u))return null
 const pick=(...keys)=>{const values=keys.map(k=>u[k]).filter(v=>typeof v==='number'&&Number.isFinite(v)&&v>=0).map(v=>Math.floor(v));return values.find(v=>v>0)??0}
 const prompt=pick('prompt_tokens','promptTokens'),completion=pick('completion_tokens','completionTokens'),cached=pick('cache_read_tokens','cacheReadTokens'),wrote=pick('cache_write_tokens','cacheWriteTokens'),total=pick('total_tokens','totalTokens')
 if(!prompt&&!completion&&!cached&&!wrote&&!total)return null
 const input=prompt+cached+wrote
 const usage=unknownUsage(accountRef)
 usage.state='known'
 usage.extensions={tokenCounts:{input,output:completion,total:total||input+completion,cached,cacheWrite:wrote}}
 return usage
}

function looseJson(value){
 try{return JSON.parse(value)}catch{}
 let quoted=false,escaped=false,out=''
 for(const char of value){
  if(escaped){out+=char;escaped=false;continue}
  if(char.charCodeAt(0)===92 && quoted){out+=char;escaped=true;continue}
  if(char.charCodeAt(0)===34)quoted=!quoted
  out+=quoted && char.charCodeAt(0)<32 ? String.fromCharCode(92)+'u'+char.charCodeAt(0).toString(16).padStart(4,'0') : char
 }
 try{return JSON.parse(out)}catch{return null}
}
// A call's arguments as an object. A plain string goes into the tool's one
// property when it has just one (Codex's apply_patch takes {input: string}),
// else {value}. A call naming its tool exactly goes to the agent even
// missing a required argument; a name that only drifted by prefix must carry
// them, and a call found among prose must too.
function buildCall(item,declarations,choice,strict){
 const raw=String(item.name ?? item.tool ?? item.function?.name ?? '').toLowerCase()
 let candidates=declarations.filter(tool=>tool.name.toLowerCase()===raw)
 const exact=candidates.length>0
 if(!candidates.length)candidates=declarations.filter(tool=>raw && (tool.name.toLowerCase().startsWith(raw)||raw.startsWith(tool.name.toLowerCase()))).sort((a,b)=>b.name.length-a.name.length)
 if(!candidates.length || candidates.length>1 && candidates[0].name.length===candidates[1].name.length)return null
 const declared=candidates[0]
 if(choice.mode==='named' && declared.name!==choice.name)return null
 let args=item.arguments ?? item.input ?? item.parameters ?? item.function?.arguments ?? {}
 if(typeof args==='string'){
  const parsedArgs=looseJson(args)
  if(record(parsedArgs))args=parsedArgs
  else{const schema=declared.schema??{},props=record(schema.properties)?Object.keys(schema.properties):[],required=Array.isArray(schema.required)?schema.required:[];const only=required.length===1?required[0]:props.length===1?props[0]:null;args=only?{[only]:args}:{value:args}}
 }
 if(!record(args))return null
 safe(args)
 if((strict||!exact)&&(declared.schema.required ?? []).some(key=>args[key]===undefined))return null
 return {type:'tool-call',payload:{id:typeof item.id==='string'&&item.id?item.id:'call-'+Math.random().toString(36).slice(2,10),type:'function',function:{name:declared.name,arguments:JSON.stringify(args)}}}
}
function callsOfPayload(parsed,declarations,choice,strict){
 if(!parsed||typeof parsed!=='object')return []
 let items=Array.isArray(parsed)?parsed:parsed.tool_calls ?? parsed.tool_uses ?? []
 if(!items.length && !Array.isArray(parsed)){
  const bare=parsed.function?.name?{name:parsed.function.name,arguments:parsed.function.arguments}:parsed
  if((bare.name||bare.tool) && (bare.arguments!==undefined || bare.function?.arguments!==undefined))items=[bare]
 }
 const out=[]
 for(const item of items){if(!record(item))continue;const call=buildCall(item,declarations,choice,strict);if(call)out.push(call)}
 return out
}
function objectEnd(text,from){
 let depth=0,inString=false
 for(let i=from;i<text.length;i++){const ch=text[i]
  if(inString){if(ch==='\\')i++;else if(ch==='"')inString=false;continue}
  if(ch==='"')inString=true
  else if(ch==='{'||ch==='[')depth++
  else if(ch==='}'||ch===']'){depth--;if(depth===0)return i}
 }
 return -1
}
function payloadAt(text,ls){
 let j=ls;while(text[j]===' '||text[j]==='\t')j++
 const nl=text.indexOf('\n',j),lineEnd=nl===-1?text.length:nl,line=text.slice(j,lineEnd)
 if(line.startsWith('```')){
  if(nl===-1)return {start:ls,open:true}
  if(!/^(json)?\s*$/i.test(line.slice(3)))return null
  const close=text.indexOf('```',lineEnd+1);if(close===-1)return {start:ls,open:true}
  const after=text.indexOf('\n',close+3),end=after===-1?text.length:after
  if(text.slice(close+3,end).trim()!=='')return null
  return {start:ls,end,body:text.slice(lineEnd+1,close)}
 }
 if(line.startsWith('{')){
  const close=objectEnd(text,j);if(close===-1)return {start:ls,open:true}
  const after=text.indexOf('\n',close+1),end=after===-1?text.length:after
  if(text.slice(close+1,end).trim()!=='')return null
  return {start:ls,end,body:text.slice(j,close+1)}
 }
 return null
}
// A call that stands on lines of its own after or among prose is a call:
// models asked for JSON alone still say what they are about to do first.
function callsAmongProse(raw,declarations,choice){
 const src=raw+'\n',found=[],kept=[];let at=0,ls=0
 while(ls<=src.length){const nl=src.indexOf('\n',ls),next=nl===-1?-1:nl+1
  if(ls>=at && ls<raw.length){const seg=payloadAt(src,ls)
   if(seg&&!seg.open){const got=callsOfPayload(looseJson(seg.body.trim()),declarations,choice,true)
    if(got.length){found.push(...got);kept.push(raw.slice(at,seg.start));at=seg.end}}}
  if(next===-1)break;ls=next}
 if(!found.length)return {calls:[],prose:raw}
 kept.push(raw.slice(at))
 return {calls:found,prose:kept.join('').replace(/\n{3,}/g,'\n\n').trim()}
}
export function finalizePayload(state,request){
 const tools=request.input.tools ?? [],choice=toolMode(request.input.tool_choice)
 if(!tools.length || choice.mode==='none')return state.heldCredit && state.text?[{type:'text',payload:{text:state.text}}]:[]
 const declarations=tools.map(tool=>({name:tool.function?.name ?? tool.name,schema:tool.function?.parameters ?? tool.input_schema ?? tool.parameters ?? {}})).filter(tool=>typeof tool.name==='string')
 const native=[...state.toolUses.values()]
 let out=[]
 for(const item of native){const call=buildCall(item,declarations,choice,false);if(call)out.push(call)}
 let prose=''
 if(!out.length){
  const raw=state.text,whole=raw.trim(),fenced=whole.match(/^```(?:json)?\s*([\s\S]*?)\s*```$/i)
  out=callsOfPayload(looseJson(fenced?fenced[1].trim():whole),declarations,choice,false)
  if(!out.length){const found=callsAmongProse(raw,declarations,choice);out=found.calls;prose=found.prose}
 }
 if(out.length){state.finishReason='tool_calls';return [...(prose?[{type:'text',payload:{text:prose}}]:[]),...out]}
 if(['required','named'].includes(choice.mode))fail('TOOL_CHOICE_REQUIRED')
 return state.text?[{type:'text',payload:{text:state.text}}]:[]
}
