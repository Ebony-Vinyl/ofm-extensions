// Independently authored OFM protocol primitives; all I/O belongs to host ports.
export const PACKAGE_ID = 'inkstone'
export const PROVIDER_ID = 'intern-inkstone'
export const VERSION = '0.1.1'
export const SOURCE_VERSION = '0.1.27'
export const FLAVOR = 'inkstone'
export const descriptor = {"id": "intern-inkstone", "name": "书生·端砚", "regions": ["global"], "plans": [], "operationKinds": ["chat"], "authMethods": [{"id": "api-key", "label": "api-key sign-in", "kind": "api-key", "inputSchema": {"type": "object", "properties": {"apiKey": {"type": "string", "minLength": 1}}, "additionalProperties": false}, "resumable": false, "expiresInMs": 1800000}, {"id": "console-token", "label": "console-token sign-in", "kind": "api-key", "inputSchema": {"type": "object", "properties": {"apiKey": {"type": "string", "minLength": 1}, "consoleToken": {"type": "string", "minLength": 1}}, "additionalProperties": false}, "resumable": false, "expiresInMs": 1800000}, {"id": "browser", "label": "browser sign-in", "kind": "browser", "inputSchema": {"type": "object", "properties": {}, "additionalProperties": false}, "resumable": true, "expiresInMs": 1800000}], "actions": [{"id": "checkin", "label": "Claim monthly free ink credits", "kind": "checkin", "inputSchema": {"type": "object", "properties": {}, "additionalProperties": false}, "outputSchema": {"type": "object", "properties": {"outcome": {"type": "string", "enum": ["done", "ineligible", "failed"]}}, "required": ["outcome"], "additionalProperties": false}, "idempotent": true, "reentrant": false, "sideEffects": ["Claims the upstream monthly free credit grant."], "requiredCapabilities": []}], "models": [], "requiredCapabilities": [], "optionalCapabilities": [], "evidence": {"version": "0.1.27", "source": "@magpie-community/opencode-inkstone-auth local source review at d065859462647722214164d5112279815d70d0c5", "verifiedAt": null, "evidenceRef": "source.json"}, "extensions": {"hostContract": "ofm-inkstone-host/1", "realUpstream": "NOT_RUN"}}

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
const HTML_NAMES={amp:'&',lt:'<',gt:'>',quot:'"',apos:"'",nbsp:' ',plus:'+',sol:'/',equals:'=',bsol:'\\\\',percnt:'%',colon:':',semi:';',comma:',',period:'.',lowbar:'_',hyphen:'-',dash:'-',tilde:'~',quest:'?',num:'#'}
const SECRETISH=/(eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9._-]{10,}[A-Za-z0-9._-]*|Bearer\s+[A-Za-z0-9._~+/-]{12,}|(?:uaa[-_]?token|refresh[-_]?token|access[-_]?token|id[-_]?token)\s*[=:]\s*[A-Za-z0-9._~+/-]{12,}|sk-[A-Za-z0-9-]{8,})/gi
function decodeHtmlOnce(value){return value.replace(/&(?:#(\d{1,7})|#x([0-9a-f]{1,6})|([a-z]{2,8}));/gi,(full,dec,hex,named)=>{if(dec!==undefined){const cp=Number(dec);return cp>=32&&cp<=1114111?String.fromCodePoint(cp):full}if(hex!==undefined){const cp=Number.parseInt(hex,16);return cp>=32&&cp<=1114111?String.fromCodePoint(cp):full}return HTML_NAMES[named.toLowerCase()]??full})}
export function decodeHtmlEntities(value){const s=String(value??'');if(!s.includes('&'))return s;const once=decodeHtmlOnce(s);return once.includes('&')?decodeHtmlOnce(once):once}
// Vendor text reaches logs and the account card, so token-shaped runs are masked before it is cut.
export function cleanDetail(value,...secrets){
 let out=decodeHtmlEntities(value)
 for(const raw of secrets){const s=String(raw??'').trim();if(s.length>=8)out=out.split(s).join('***')}
 return out.replace(SECRETISH,'***')
}
export function replyDetail(value,max=200,...secrets){
 const raw=String(value??'').trim()
 if(!raw)return ''
 const head=raw.slice(0,16384)
 const stripped=/^\s*</.test(head)?head.replace(/<(script|style)[^>]*>[\s\S]*?<\/\1>/gi,' ').replace(/<[^>]*>/g,' '):head
 const masked=cleanDetail(stripped,...secrets).replace(/\s+/g,' ').trim()
 return masked.length>max?masked.slice(0,max).trimEnd()+'\u2026':masked
}
// The console answers has_received false when it grants the account nothing; grant_check.reason says why.
export function checkinOutcome(reply){
 const data=record(reply)&&record(reply.data)?reply.data:record(reply)?reply:{}
 if(data.has_received===true)return {outcome:'done',reason:null}
 if(data.has_received===false){const reason=data.grant_check?.reason,why=typeof reason==='string'?replyDetail(reason,200):'';return {outcome:'ineligible',reason:why||null}}
 return {outcome:'pending',reason:null}
}
export function classifyFailure(status, payload = {}, now = Date.now()) {
  const body = record(payload) ? payload : {}, raw = body.error?.code ?? body.code
  let code = status === 401 || status === 403 ? 'AUTH_REJECTED' : status === 402 ? 'QUOTA' : status === 429 ? 'RATE_LIMIT' : 'UPSTREAM'
  const details = Number.isInteger(status) && status >= 400 && status <= 599 ? { status } : {}
  if (FLAVOR === 'cloudflare-workers-ai' && status === 429 && body.errors?.some(row => row?.code === 3036)) {
    code = 'DAILY_ALLOCATION'; details.retryAfterSeconds = Math.max(1, Math.ceil(((Math.floor(now / 86400000) + 1) * 86400000 - now) / 1000))
  }
  if (FLAVOR === 'inkstone' && ['invalid_media','media_fetch_failed','unsupported_media_type'].includes(raw)) { code = 'REQUEST_SHAPE'; details.status = 400 }
  // OFM never quotes an upstream body in a thrown error; the only vendor text a caller sees is the check-in reason.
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

const boots=[['Agents-A1',262144,true,true],['Atria-Dawn',524288,false,false],['Sage-A1.5',524288,true,true],['intern-s2',262144,true,true],['deepseek-v4.1-flash-1017',1048576,true,true],['glm-5.3',1048576,true,false],['minimax-m3',1048576,true,false],['qwen3.8-27b',262144,true,true]]
export function seedModels(ref){return boots.map(([id,contextWindow,tools,image])=>modelRow(id,ref,{contextWindow,tools,inputModalities:image?['text','image']:['text']}))}
export function modelsFromResponse(payload,ref,publicPayload={}) {
 safe(payload);safe(publicPayload);if(!Array.isArray(payload?.data))fail('MODEL_CATALOG')
 const meta=publicPayload?.data?.models ?? publicPayload?.data ?? publicPayload?.models ?? []
 const byId=new Map((Array.isArray(meta)?meta:[]).map(row=>[row.id,row]))
 return payload.data.flatMap(row=>{
  const id=text(row.id ?? row.model_id,'MODEL_CATALOG',256),m=byId.get(id)
  if(m?.model_type==='decision' || m?.supported_protocols?.length && !m.supported_protocols.includes('openai_chat'))return []
  const caps=[...(m?.capabilities ?? []),...(m?.capabilities_en ?? [])]
  const tools=m?caps.some(v=>['工具调用','Tool calling'].includes(v)):(row.supported_features ?? row.supportedFeatures ?? []).includes('tools')
  return [modelRow(id,ref,{name:m?.display_name ?? m?.display_name_en,contextWindow:m?.context_length ?? row.context_length ?? row.contextLength,maxOutput:row.max_output_length ?? row.maxOutputLength ?? row.max_output_tokens,tools,inputModalities:m?.input_types ?? row.input_modalities ?? row.inputModalities ?? ['text'],extensions:{reasoning:caps.some(v=>['深度思考','Reasoning'].includes(v)),inputCreditsPerMillion:numberOrNull(m?.input_uncached_price),outputCreditsPerMillion:numberOrNull(m?.output_price)}})]
 })
}
export function usageFromResponse(payload,ref,now) {
 const result=unknownUsage(ref,now),data=payload?.data ?? payload
 const available=numberOrNull(data?.available_credits),windows=[]
 for(const key of ['5h','7d']){
  const raw=data?.usage_windows?.[key];if(!raw || raw.enabled===false)continue
  const limit=numberOrNull(raw.limit_credits),remaining=numberOrNull(raw.remaining_credits)
  const used=numberOrNull(raw.used_credits) ?? (limit!==null && remaining!==null?Math.max(0,limit-remaining):null)
  windows.push(usageWindow('window-'+key,'ink-credits',used,limit,remaining,instant(raw.next_recover_at)))
 }
 const packs=payload?.packages?.data ?? payload?.packages
 for(const [i,raw] of (packs?.packages ?? packs?.items ?? (Array.isArray(packs)?packs:[])).entries()){
  const remaining=numberOrNull(raw.remaining_credits),total=numberOrNull(raw.total_credits)
  if(remaining===null || remaining<=0 || raw.status && !['available','unused'].includes(raw.status.toLowerCase()))continue
  const row=usageWindow('pack-'+i,'ink-credits',total===null?null:Math.max(0,total-remaining),total,remaining)
  const expiry=instant(raw.current_cycle?.end_at);if(expiry)row.endsAt=expiry
  windows.push(row)
 }
 if(available!==null || windows.some(row=>row.state==='known')){result.state='known';result.credits=available;result.plan='Token Plan';result.windows=windows}
 return result
}
export function normalizeKey(value){return text(String(value ?? '').trim().replace(/^bearer\s+/i,'').replace(/^["'`]|["'`]$/g,''),'AUTH_KEY')}
export function prepareRequest(request,context={}) {
 const {model,body,credentialRef}=baseRequest(request,context);chatInput(body)
 delete body.reasoning;delete body.reasoning_effort;delete body.thinking
 if(record(body.output_config))delete body.output_config.effort
 let total=0,count=0
 for(const message of body.messages)for(const part of Array.isArray(message.content)?message.content:[]){
  if(part?.type!=='image_url')continue
  if(++count>100)fail('INPUT_IMAGE_COUNT',{count,limit:100})
  const image=part.image_url;if(!record(image))fail('INPUT_IMAGE')
  const url=String(image.url ?? ''),inline=/^data:([^;,]+)(;base64)?,/i.exec(url)
  if(inline){
   const type=inline[1].toLowerCase().replace('image/jpg','image/jpeg')
   if(!['image/png','image/jpeg','image/webp','image/gif','image/bmp'].includes(type))fail('INPUT_IMAGE_TYPE')
   const data=url.slice(inline[0].length),size=inline[2]?Math.max(0,Math.floor(data.length*3/4)-(data.endsWith('==')?2:data.endsWith('=')?1:0)):0
   if(size>10*1024*1024)fail('INPUT_IMAGE_SIZE');total+=size
  }else if(/\.(svgz?|tiff?|heic|heif|avif|ico)(?:[?#]|$)/i.test(url))fail('INPUT_IMAGE_TYPE')
  if(image.detail===undefined)image.detail='auto'
 }
 if(total>40*1024*1024)fail('INPUT_IMAGE_TOTAL')
 return prepared(request,'https://discovery-api.intern-ai.org.cn/v1/chat/completions',{...body,model},credentialRef)
}
export const decodePayload=openaiPayload
