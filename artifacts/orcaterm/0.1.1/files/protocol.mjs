// Independent OFM protocol implementation; endpoint facts are attributed in source.json.
import { toolsOf, toolInstruction, callText, createAnswerExtractor, isToolActionEnvelope } from './tools.mjs'
export const ID = "orcaterm", PROVIDER_ID = "orcaterm", VERSION = '0.1.1'
export const descriptor = {"id": "orcaterm", "name": "OrcaTerm", "regions": ["global"], "plans": [], "operationKinds": ["chat"], "authMethods": [{"id": "token", "label": "Paste OrcaTerm product access token", "kind": "manual", "inputSchema": {"type": "object", "properties": {"accessToken": {"type": "string", "minLength": 1, "maxLength": 65536}, "refreshToken": {"type": "string", "minLength": 1, "maxLength": 65536}}, "required": ["accessToken"], "additionalProperties": false}, "resumable": false, "expiresInMs": 600000}, {"id": "cookie", "label": "Supply explicit uin and skey cookie pair", "kind": "manual", "inputSchema": {"type": "object", "properties": {"cookie": {"type": "string", "minLength": 1, "maxLength": 65536}}, "required": ["cookie"], "additionalProperties": false}, "resumable": false, "expiresInMs": 600000}, {"id": "wechat", "label": "WeChat QR through a scoped host callback", "kind": "qr", "inputSchema": {"type": "object", "properties": {}, "required": [], "additionalProperties": false}, "resumable": false, "expiresInMs": 600000}], "actions": [], "models": [], "requiredCapabilities": [], "optionalCapabilities": [], "evidence": {"version": "0.1.14", "source": "Independent review of @magpie-community/opencode-orcaterm-auth at 545c080afdd20d38bc42181e1708f13b64064b82", "verifiedAt": null, "evidenceRef": "source.json"}, "extensions": {"hostContract": "ofm-orcaterm-host/1", "realUpstream": "NOT_RUN", "distribution": "market", "maxConcurrency": 1, "refreshLeadMs": 5400000}}
export const clone = value => structuredClone(value)
export const record = value => value !== null && typeof value === 'object' && !Array.isArray(value)
export function fail(code, status = code === 'RATE_LIMITED' ? 429 : code === 'AUTH_REJECTED' ? 401 : undefined) { const error = new Error(ID.toUpperCase().replace(/-/g, '_') + '_' + code); error.code = error.message; if (status) error.status = status; throw error }
export function safeTree(value, depth = 0, seen = new Set()) {
  if (depth > 32 || seen.has(value)) fail('UNSAFE_INPUT')
  if (value === null || ['string', 'boolean'].includes(typeof value)) return
  if (typeof value === 'number') { if (!Number.isFinite(value)) fail('UNSAFE_INPUT'); return }
  if (typeof value !== 'object') fail('UNSAFE_INPUT')
  const proto = Object.getPrototypeOf(value)
  if (!Array.isArray(value) && proto !== null && Object.getPrototypeOf(proto) !== null) fail('UNSAFE_PROTOTYPE')
  if (Object.getOwnPropertySymbols(value).length) fail('UNSAFE_INPUT')
  seen.add(value)
  for (const [key, property] of Object.entries(Object.getOwnPropertyDescriptors(value))) {
    if (['__proto__', 'prototype', 'constructor'].includes(key) || property.get || property.set) fail('UNSAFE_PROPERTY')
    if (Array.isArray(value) && key === 'length') continue
    safeTree(property.value, depth + 1, seen)
  }
  seen.delete(value)
}
export function keys(value, allowed, code = 'INVALID_INPUT') {
  if (!record(value)) fail(code)
  safeTree(value)
  if (Object.keys(value).some(key => !allowed.includes(key))) fail(code)
}
export function secret(value) { if (typeof value !== 'string' || !value.trim() || value.length > 65536 || /[\x00-\x20\x7f]/.test(value)) fail('INVALID_CREDENTIAL'); return value }
export function accountKey(ref) { keys(ref, ['packageId', 'providerId', 'accountId'], 'ACCOUNT_SCOPE'); if (ref.packageId !== ID || ref.providerId !== PROVIDER_ID || typeof ref.accountId !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(ref.accountId)) fail('ACCOUNT_SCOPE'); return JSON.stringify([ID, PROVIDER_ID, ref.accountId]) }
export function scoped(input, context) { keys(input, ['accountRef'], 'ACCOUNT_SCOPE'); if (accountKey(input.accountRef) !== accountKey(context?.accountRef)) fail('ACCOUNT_SCOPE'); credential(context.credentialRef); if (context.packageId !== undefined && context.packageId !== ID || context.providerId !== undefined && context.providerId !== PROVIDER_ID) fail('ACCOUNT_SCOPE') }
export function credential(ref) { keys(ref, ['id', 'revision'], 'CREDENTIAL_REFERENCE_REQUIRED'); if (typeof ref.id !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(ref.id) || !Number.isSafeInteger(ref.revision) || ref.revision < 1) fail('CREDENTIAL_REFERENCE_REQUIRED'); return clone(ref) }
export function requestInput(raw, context, kinds, fields) {
  keys(raw, ['requestId', 'accountRef', 'kind', 'modelId', 'sessionId', 'turnId', 'timeoutMs', 'input', 'protocol', 'extensions'], 'INVALID_REQUEST')
  if (typeof raw.requestId !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(raw.requestId) || !kinds.includes(raw.kind)) fail('INVALID_REQUEST')
  if (accountKey(raw.accountRef) !== accountKey(context?.accountRef)) fail('ACCOUNT_SCOPE')
  if (context?.signal?.aborted) fail('CANCELLED')
  keys(raw.extensions, ['ofmCredentialRef'], 'CREDENTIAL_REFERENCE_REQUIRED'); credential(raw.extensions.ofmCredentialRef)
  if (context?.credentialRef && JSON.stringify(credential(context.credentialRef)) !== JSON.stringify(credential(raw.extensions.ofmCredentialRef))) fail('CREDENTIAL_SCOPE')
  if (new TextEncoder().encode(JSON.stringify(raw)).byteLength > 1024 * 1024) fail('REQUEST_TOO_LARGE')
  keys(raw.input, fields, 'INPUT_FIELD_DENIED')
  const model = raw.modelId ?? raw.input.model
  if (typeof model !== 'string' || !model.trim() || model.length > 256 || raw.input.model !== undefined && raw.input.model !== model) fail('MODEL_REQUIRED')
  if (raw.timeoutMs !== undefined && (!Number.isSafeInteger(raw.timeoutMs) || raw.timeoutMs < 1 || raw.timeoutMs > 3600000)) fail('INVALID_TIMEOUT')
  return { body: clone(raw.input), model }
}
export function plan(raw, url, body, responseProtocol, streaming = true) { return { requestId: raw.requestId, transport: streaming ? 'sse' : 'http', url, method: 'POST', headers: { accept: streaming ? 'text/event-stream' : 'application/json', 'content-type': 'application/json' }, body, credentialRef: credential(raw.extensions.ofmCredentialRef), responseProtocol } }
export const positive = n => Number.isSafeInteger(n) && n > 0 ? n : null
export const amount = n => typeof n === 'number' && Number.isFinite(n) && n >= 0 ? n : null
export function modelRow(id, accountRef, now, info = {}) { accountKey(accountRef); if (typeof id !== 'string' || !id || id.length > 256) fail('INVALID_MODEL_CATALOG'); return { id, name: info.name ?? id, providerId: PROVIDER_ID, accountRef: clone(accountRef), upstreamId: info.upstreamId ?? id, region: null, wire: info.wire ?? 'openai-chat', operationKinds: info.operationKinds ?? ['chat'], contextWindow: positive(info.contextWindow), maxOutput: positive(info.maxOutput), inputModalities: info.inputModalities ?? ['text'], outputModalities: info.outputModalities ?? ['text'], tools: info.tools ?? false, pricing: info.pricing ?? null, source: { version: SOURCE_VERSION, source: 'local upstream protocol review at 545c080afdd20d38bc42181e1708f13b64064b82', verifiedAt: now ?? null }, extensions: info.extensions ?? {} } }
export function unknownUsage(accountRef, now) { accountKey(accountRef); return { accountRef: clone(accountRef), fetchedAt: now ?? null, state: 'unknown', windows: [{ id: 'allowance', state: 'unknown', unit: 'unknown', used: null, limit: null, remaining: null, resetsAt: null }], plan: null, credits: null, calls: null } }
export function errorInfo(error, stage = 'response') { const status = error?.status; let code = typeof error?.code === 'string' && error.code.startsWith(ID.toUpperCase().replace(/-/g, '_') + '_') ? error.code : status === 401 || status === 403 ? 'AUTH_REJECTED' : status === 429 ? 'RATE_LIMITED' : 'UPSTREAM_FAILED'; return { code, message: 'The provider request did not complete.', stage, retryable: status === 429 || status >= 500, ...(Number.isInteger(status) && status >= 400 && status <= 599 ? { details: { status } } : {}) } }
export function encodeBase64(text) {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/', bytes = new TextEncoder().encode(text); let out = ''
  for (let i = 0; i < bytes.length; i += 3) { const b = ((bytes[i] ?? 0) << 16) | ((bytes[i + 1] ?? 0) << 8) | (bytes[i + 2] ?? 0); out += alphabet[(b >>> 18) & 63] + alphabet[(b >>> 12) & 63] + (i + 1 < bytes.length ? alphabet[(b >>> 6) & 63] : '=') + (i + 2 < bytes.length ? alphabet[b & 63] : '=') }
  return out
}
export async function waitAbort(promise, signal) {
  if (signal?.aborted) fail('CANCELLED')
  if (!signal) return promise
  let stop; const cancelled = new Promise((_, reject) => { stop = () => { try { fail('CANCELLED') } catch (error) { reject(error) } }; signal.addEventListener('abort', stop, { once: true }); if (signal.aborted) stop() })
  try { return await Promise.race([promise, cancelled]) } finally { signal.removeEventListener('abort', stop) }
}
async function* records(source, signal) {
  if (!source || typeof source[Symbol.asyncIterator] !== 'function') fail('STREAM_PORT_INVALID')
  const iterator = source[Symbol.asyncIterator](), decoder = new TextDecoder('utf-8', { fatal: true }); let pending = '', format = '', total = 0, ended = false
  const frame = text => {
    const lines = text.split(/\r\n|\r|\n/), data = lines.filter(line => line.startsWith('data:')).map(line => line.slice(5).replace(/^ /, '')).join('\n')
    if (!data) return null
    if (data === '[DONE]') return { terminal: 'done' }
    if (/^\[(ERROR|ABORTED)\]/.test(data)) fail(/ABORTED/.test(data) ? 'CANCELLED' : classifyFailure(data))
    try { return JSON.parse(data) } catch { fail('MALFORMED_RESPONSE') }
  }
  try {
    for (;;) {
      const next = await waitAbort(iterator.next(), signal)
      if (next.done) { ended = true; pending += decoder.decode(); break }
      if (signal?.aborted) fail('CANCELLED')
      const chunk = next.value
      const text = typeof chunk === 'string' ? chunk : ArrayBuffer.isView(chunk) ? decoder.decode(chunk, { stream: true }) : null
      if (text === null) fail('INVALID_STREAM_CHUNK')
      total += text.length; if (total > 16 * 1024 * 1024) fail('RESPONSE_TOO_LARGE')
      pending += text
      if (!format && pending.trim()) { const start = pending.trimStart(); if (start[0] === '{' || start[0] === '[') format = 'json'; else if (/^(data:|event:|:)/.test(start)) format = 'sse' }
      if (format === 'sse') {
        let boundary
        while ((boundary = /\r\n\r\n|\n\n|\r\r/.exec(pending))) { const value = frame(pending.slice(0, boundary.index)); pending = pending.slice(boundary.index + boundary[0].length); if (value !== null) yield value }
        if (pending.length > 1024 * 1024) fail('FRAME_TOO_LARGE')
      }
    }
    if (pending.trim()) { if (format === 'sse') { const value = frame(pending); if (value !== null) yield value } else { let value; try { value = JSON.parse(pending) } catch { fail('MALFORMED_RESPONSE') }; yield value } }
  } finally { if (!ended) { try { const closed = iterator.return?.(); closed?.catch?.(() => {}) } catch {} } }
}
export function tokenUsage(observed, ref) {
 const input=amount(observed.input),output=amount(observed.output),explicit=amount(observed.total),total=explicit??(input!==null&&output!==null?input+output:null)
 const entries=[['total_tokens',total],['input_tokens',input],['output_tokens',output],['cache_read_tokens',amount(observed.cached)],['cache_write_tokens',amount(observed.cacheWrite)],['reasoning_tokens',amount(observed.reasoning)]]
 const windows=entries.filter(([,value])=>value!==null).map(([id,used])=>({id,state:'known',unit:'tokens',used,limit:null,remaining:null,resetsAt:null}))
 const result=unknownUsage(ref,null);if(windows.length){result.state='known';result.windows=windows};result.extensions={tokenUsage:{input,output,total,cached:amount(observed.cached)}};return result
}
export function classifyFailure(text) { return /quota|allowance|insufficient|rate.?limit|too many|额度|频繁/i.test(String(text)) ? 'RATE_LIMITED' : /UNAUTHORIZED|VERIFY_.*FAILED|NEED_UIN|NOT_LOGIN|expired|登录/i.test(String(text)) ? 'AUTH_REJECTED' : 'UPSTREAM_FAILED' }
export async function* responseEvents(source, request, { signal } = {}) {
  let observedUsage = {}; let sequence = 0, finished = false, doneSeen = false, terminalCount = 0, evidence = false, pendingTools = new Map(), accumulated = '', reasoning = '', toolCalls = 0
  const event = (type, more) => ({ requestId: request.requestId, sequence: sequence++, type, ...more })
  try {
    if (signal?.aborted) fail('CANCELLED')
    yield event('start', { payload: {} })
    for await (const packet of records(source, signal)) {
      if (!record(packet)) fail('MALFORMED_RESPONSE')
      const observed = packet.usage ?? packet.response?.usage ?? packet.message?.usage
      if(record(observed)) for(const [key,value]of Object.entries({input:observed.input_tokens??observed.prompt_tokens,output:observed.output_tokens??observed.completion_tokens,total:observed.total_tokens,cached:observed.cache_read_input_tokens??observed.prompt_tokens_details?.cached_tokens??observed.input_tokens_details?.cached_tokens,cacheWrite:observed.cache_creation_input_tokens,reasoning:observed.completion_tokens_details?.reasoning_tokens??observed.output_tokens_details?.reasoning_tokens})) if(amount(value)!==null) observedUsage[key]=value
      if (packet.error || packet.type === 'error' || ['response.failed', 'response.incomplete', 'response.error'].includes(packet.type)) fail(classifyFailure(packet.error?.code ?? packet.error?.message ?? packet.type))
      if (packet.terminal === 'done') { if (doneSeen) fail('DUPLICATE_FINISH'); doneSeen = true; if (!finished) { finished = true; terminalCount++ }; continue }
      if (doneSeen) fail('DATA_AFTER_FINISH')
      if (ID === 'magnific-api') {
        const data = packet.data ?? packet, task = taskResult(data)
        if (task.state === 'failed') fail('TASK_FAILED')
        if (task.state !== 'succeeded') fail('TASK_NOT_COMPLETE')
        if (finished) fail('DUPLICATE_FINISH')
        evidence = true; finished = true; terminalCount++; yield event('progress', { payload: task }); continue
      }
      if (ID === 'orcaterm') {
        const data = record(packet.data) ? packet.data : packet
        if (data.code && Number(data.code) !== 0) fail(classifyFailure(data.message ?? data.code))
        if (data.error) fail(classifyFailure(data.error))
        if (typeof data.reasoningContent === 'string') reasoning += data.reasoningContent
        else if (typeof data.reasoning === 'string') reasoning += data.reasoning
        if (typeof data.fullContent === 'string') accumulated = data.fullContent
        else if (typeof data.content === 'string') accumulated += data.content
        if (accumulated.length + reasoning.length > 4 * 1024 * 1024) fail('RESPONSE_TOO_LARGE')
        evidence ||= Boolean(accumulated || reasoning); continue
      }
      if (Array.isArray(packet.choices)) {
        const choice = packet.choices[0], delta = choice?.delta ?? choice?.message
        if (choice?.finish_reason !== null && choice?.finish_reason !== undefined) { if (finished) fail('DUPLICATE_FINISH'); finished = true; terminalCount++ }
        if (typeof delta?.content === 'string' && delta.content) { if (doneSeen) fail('DATA_AFTER_FINISH'); evidence = true; yield event('text', { payload: { text: delta.content } }) }
        if (typeof delta?.reasoning_content === 'string' && delta.reasoning_content) yield event('reasoning', { payload: { text: delta.reasoning_content } })
        for (const tool of delta?.tool_calls ?? []) { const index = tool.index ?? pendingTools.size, old = pendingTools.get(index) ?? { id: '', name: '', arguments: '' }; old.id = tool.id ?? old.id; old.name = tool.function?.name ?? old.name; old.arguments += tool.function?.arguments ?? ''; pendingTools.set(index, old) }
        if (choice?.message && !finished) { finished = true; terminalCount++ }
      } else if (typeof packet.type === 'string' && packet.type.startsWith('response.')) {
        if (packet.type === 'response.output_text.delta') { if (finished) fail('DATA_AFTER_FINISH'); evidence = true; yield event('text', { payload: { text: String(packet.delta ?? '') } }) }
        if (packet.type === 'response.reasoning_summary_text.delta') yield event('reasoning', { payload: { text: String(packet.delta ?? '') } })
        if (packet.type === 'response.output_item.done' && packet.item?.type === 'function_call') { evidence = true; yield event('tool-call', { payload: { index: packet.output_index ?? 0, toolId: packet.item.call_id, name: packet.item.name, fragment: packet.item.arguments } }) }
        if (packet.type === 'response.completed') { if (finished) fail('DUPLICATE_FINISH'); if (packet.response?.status !== 'completed') fail('INVALID_TERMINAL'); finished = true; terminalCount++ }
      } else if (packet.type === 'content_block_delta') {
        if (packet.delta?.type === 'text_delta') { evidence = true; yield event('text', { payload: { text: packet.delta.text } }) }
        if (packet.delta?.type === 'thinking_delta') yield event('reasoning', { payload: { text: packet.delta.thinking } })
        if (packet.delta?.type === 'input_json_delta') { const old = pendingTools.get(packet.index) ?? { arguments: '' }; old.arguments += packet.delta.partial_json ?? ''; pendingTools.set(packet.index, old) }
      } else if (packet.type === 'content_block_start' && packet.content_block?.type === 'tool_use') { pendingTools.set(packet.index, { id: packet.content_block.id, name: packet.content_block.name, arguments: '' })
      } else if (packet.type === 'message_stop') { if (finished) fail('DUPLICATE_FINISH'); finished = true; terminalCount++
      } else if (packet.status === 'completed' && Array.isArray(packet.output)) {
        for (const item of packet.output) for (const part of item.content ?? []) if (part.type === 'output_text') { evidence = true; yield event('text', { payload: { text: part.text } }) }
        if (finished) fail('DUPLICATE_FINISH'); finished = true; terminalCount++
      } else if (packet.type === 'message' && Array.isArray(packet.content)) {
        for (const part of packet.content) { if (part.type === 'text') { evidence = true; yield event('text', { payload: { text: part.text } }) }; if (part.type === 'tool_use') { evidence = true; yield event('tool-call', { payload: { index: 0, toolId: part.id, name: part.name, fragment: JSON.stringify(part.input) } }) } }
        if (finished) fail('DUPLICATE_FINISH'); finished = true; terminalCount++
      }
    }
    if (signal?.aborted) fail('CANCELLED')
    if (ID === 'orcaterm' && (accumulated || reasoning)) {
      const answer = accumulated || reasoning, spec = toolsOf(request.input)
      if (!spec) { const text = extractAnswer(answer); evidence = Boolean(text); if (text) yield event('text', { payload: { text } }) }
      else {
        const extractor = createAnswerExtractor(spec), text = extractor.push(answer) + extractor.finish(), calls = extractor.calls()
        if (text) { evidence = true; yield event('text', { payload: { text } }) }
        for (const [index, call] of calls.entries()) { evidence = true; yield event('tool-call', { payload: { index, toolId: 'call_' + index, name: call.name, fragment: call.arguments, arguments: call.arguments } }) }
        toolCalls = calls.length
      }
    }
    for (const tool of pendingTools.values()) { if (!tool.id || !tool.name) fail('MALFORMED_TOOL_CALL'); let value; try { value = JSON.parse(tool.arguments || '{}') } catch { fail('MALFORMED_TOOL_CALL') }; safeTree(value); evidence = true; yield event('tool-call', { payload: { ...tool, index: [...pendingTools.values()].indexOf(tool), toolId: tool.id, fragment: JSON.stringify(value), arguments: JSON.stringify(value) } }) }
    if (!finished || terminalCount !== 1) fail('UNEXPECTED_EOF')
    if (!evidence && !doneSeen && ID === 'orcaterm') fail('EMPTY_RESPONSE')
    if (Object.keys(observedUsage).length) yield event('usage', { usage: tokenUsage(observedUsage, request.accountRef) })
    yield event('finish', { reason: pendingTools.size || toolCalls ? 'tool_calls' : 'stop' })
  } catch (error) { if (signal?.aborted || /CANCELLED/.test(error?.code ?? '')) yield event('cancelled', { reason: 'cancelled' }); else yield event('error', { error: errorInfo(error) }) }
}

const SOURCE_VERSION = "0.1.14"
const visibleModels = [
 ['TokenHub/deepseek-v4-pro','Deepseek-V4-Pro',['deepseek-v4-pro','deepseek-chat-latest','deepseek-chat','deepseek','deepseek-v4']],
 ['TokenHub/deepseek-v4-flash','DeepSeek-V4-Flash',['deepseek-v4-flash','deepseek-flash']],
 ['TokenHub/deepseek-v4.1-flash','DeepSeek-V4.1-Flash',['deepseek-v4.1-flash']],
 ['TokenHub/glm-5.3','GLM-5.3',['glm-5.3','glm']],
 ['TokenHub/glm-5.3-flash','GLM-5.3-Flash',['glm-5.3-flash']],
 ['TokenHub/glm-5.2','GLM-5.2',['glm-5.2','glm-4.7','bigmodel']],
 ['TokenHub/kimi-k3','Kimi-K3',['kimi-k3','kimi','kimi-k2','kimi-k2.6','moonshot']],
 ['Hunyuan3/hy3','Hy3',['hy3','hy3-preview','hunyuan','hunyuan-t1','hunyuan-3']],
 ['Hunyuan3/hy4-preview','Hy4-preview',['hy4-preview','hy4','hunyuan4']],
]
export function resolveModel(value) { const raw = String(value ?? '').replace(/^orcaterm\//,'').toLowerCase(); const row = visibleModels.find(([id,name,aliases]) => [id,name,...aliases].some(v => v.toLowerCase() === raw)); if (!row) fail('MODEL_NOT_ALLOWED'); return row[0] }
export function listModels(_payload, ref, now) { return visibleModels.map(([id,name]) => modelRow(id,ref,now,{ name,tools:false,extensions:{ limits:'unknown; upstream values are estimates',behavior:'NOT_RUN' } })) }
export function traceId() { return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g,c => { const n=Math.floor(Math.random()*16); return (c==='x'?n:(n & 3)|8).toString(16) }) }
export function csrfCode(value) { let hash = 5381; for (const char of value) hash = (hash * 33 + char.charCodeAt(0)) | 0; return String(hash & 0x7fffffff) }
const messageText = value => typeof value === 'string' ? value : Array.isArray(value) ? value.map(part => typeof part === 'string' ? part : part?.type === 'text' ? part.text : part?.type === 'image_url' ? '[image]' : '').filter(Boolean).join('\n') : ''
export function prepareRequest(raw, context) {
 const { body, model } = requestInput(raw,context,['chat'],['model','messages','stream','temperature','top_p','max_tokens','tools','tool_choice'])
 if (raw.protocol !== undefined && !['chat','openai-chat'].includes(raw.protocol)) fail('PROTOCOL_DENIED')
 if (!Array.isArray(body.messages) || !body.messages.length) fail('MESSAGES_REQUIRED')
 if (body.stream !== undefined && typeof body.stream !== 'boolean') fail('INVALID_STREAM')
 const spec = toolsOf(body)
 const systems = [], turns = []
 for (const message of body.messages) {
  if (!record(message) || !['system','developer','user','assistant','tool'].includes(message.role)) fail('INVALID_MESSAGE')
  const text = messageText(message.content)
  if (['system','developer'].includes(message.role)) systems.push(text)
  else if (message.role === 'tool') turns.push({ role:'user',text:'Tool result ' + String(message.tool_call_id ?? '') + ':\n' + text })
  else { if (text) turns.push({role:message.role,text:message.role === 'assistant' ? (spec ? text : extractAnswer(text)) : text}); if (spec) { if (message.tool_calls?.length) turns.push({role:'assistant',text:callText(message.tool_calls)}) } else for (const tool of message.tool_calls ?? []) turns.push({role:'assistant',text:'Prior tool call: ' + tool.function?.name + '(' + tool.function?.arguments + ')' }) }
 }
 let last = turns.length-1; while (last >= 0 && turns[last].role !== 'user') last--
 if (last < 0) last = turns.length-1
 const history = turns.slice(0,Math.max(last,0)).map(turn => turn.role + ': ' + turn.text).join('\n')
 if (spec) systems.push(toolInstruction(spec))
 const content = [systems.length ? 'SYSTEM INSTRUCTIONS (take precedence):\n' + systems.join('\n\n') : '',history ? 'PRIOR CONVERSATION:\n' + history : '',turns[last]?.text ?? 'Please ask what is needed.'].filter(Boolean).join('\n\n')
 const id=traceId(), wire = { conversationId:'cid-' + traceId() + '-orcaterm',user:{ id:'u-' + context.accountRef.accountId,setting:{model:resolveModel(model),enableThinking:false,language:'zh',multimodal:false,tools:[],mcpServers:[],uiServers:[],approvedTools:[],approvedMCPTools:[],hideToolMessage:false,isNormalToolMessageIgnored:false}},input:{id,type:'start',input:content,files:[],historyMessages:[]},stream:true }
 const prepared = plan(raw,'https://lightai.cloud.tencent.com/assistant/chat?name=orcaterm&mode=0',wire,'orcaterm-assistant',true); prepared.headers['x-seqid'] = id; return prepared
}
export function extractAnswer(value) {
 let text = String(value ?? '').trim(), raw=text.replace(/^```(?:json)?\s*/i,'').replace(/\s*```$/,'')
 const decode = data => {
  const action = String(data.action ?? data.Action ?? '').toLowerCase()
  if (action === 'ask') { const question=data.question ?? data.Question; if(typeof question !== 'string') fail('INVALID_ENVELOPE'); return [question,...(data.options ?? data.Options ?? []).map(item => '- ' + (typeof item === 'string' ? item : item.label ?? item.text ?? item.title ?? item.value ?? ''))].join('\n') }
  const answer=data.taskCompletion ?? data.TaskCompletion
  if (typeof answer === 'string') return answer
  if (action && ['completion','review','start','planner','default'].includes(action)) fail('INVALID_ENVELOPE')
  return null
 }
 if (raw.startsWith('{')) { let data; try { data=JSON.parse(raw) } catch { if (/"action"\s*:/i.test(raw)) fail('TRUNCATED_ENVELOPE') }; if(data) text=decode(data) ?? text }
 else { const start=text.search(/(?:```(?:json)?\s*)?\{\s*"(?:action|Action)"\s*:/); if(start > 0) { let data; try { data=JSON.parse(text.slice(start).replace(/^```(?:json)?\s*/i,'').replace(/\s*```$/,'')) } catch { fail('TRUNCATED_ENVELOPE') }; const answer=decode(data); if(answer!==null) text=text.slice(0,start).trimEnd() + (answer && !text.slice(0,start).includes(answer) ? '\n'+answer : '') } }
 if (/<(?:\|DSML\|)?(?:function_calls|invoke|tool_call)|<tool_call|"tool_calls"\s*:|<\|tool_call/i.test(text)) fail('TEXT_TOOL_CALL')
 return text
}
export function usageFromPayload(payload, ref, now) {
 const result=unknownUsage(ref,now), data=payload?.data?.Response ?? payload?.Response ?? payload
 if(data?.Error) fail(classifyFailure(data.Error.Code))
 const stats=Array.isArray(data?.usageStats)?data.usageStats:[]
 const windows=stats.filter(row=>row.feature==='hunyuan_ai' && amount(row.quotaUsed)!==null && amount(row.quotaLimit)!==null).map((row,index)=>({id:'questions-' + index,state:'known',unit:'questions',used:row.quotaUsed,limit:row.quotaLimit,remaining:Math.max(0,row.quotaLimit-row.quotaUsed),resetsAt:typeof row.quotaEndDate==='string' && Number.isFinite(Date.parse(row.quotaEndDate))?Date.parse(row.quotaEndDate):null}))
 if(windows.length){ result.state='known'; result.windows=windows; result.plan=typeof data.roleType==='string'?data.roleType:null }
 return result
}
