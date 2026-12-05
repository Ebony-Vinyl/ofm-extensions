// Independent OFM protocol implementation; endpoint facts are attributed in source.json.
export const ID = "river", PROVIDER_ID = "river", VERSION = '0.1.0'
export const descriptor = {"id": "river", "name": "River", "regions": ["global"], "plans": [], "operationKinds": ["chat", "responses"], "authMethods": [{"id": "api-key", "label": "River API key", "kind": "api-key", "inputSchema": {"type": "object", "properties": {"apiKey": {"type": "string", "minLength": 1, "maxLength": 65536}}, "required": ["apiKey"], "additionalProperties": false}, "resumable": false, "expiresInMs": 600000}], "actions": [], "models": [], "requiredCapabilities": [], "optionalCapabilities": [], "evidence": {"version": "0.1.2", "source": "Independent review of @magpie-community/opencode-river-auth at d065859462647722214164d5112279815d70d0c5", "verifiedAt": null, "evidenceRef": "source.json"}, "extensions": {"hostContract": "ofm-river-host/1", "realUpstream": "NOT_RUN", "distribution": "market"}}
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
export function modelRow(id, accountRef, now, info = {}) { accountKey(accountRef); if (typeof id !== 'string' || !id || id.length > 256) fail('INVALID_MODEL_CATALOG'); return { id, name: info.name ?? id, providerId: PROVIDER_ID, accountRef: clone(accountRef), upstreamId: info.upstreamId ?? id, region: null, wire: info.wire ?? 'openai-chat', operationKinds: info.operationKinds ?? ['chat'], contextWindow: positive(info.contextWindow), maxOutput: positive(info.maxOutput), inputModalities: info.inputModalities ?? ['text'], outputModalities: info.outputModalities ?? ['text'], tools: info.tools ?? false, pricing: info.pricing ?? null, source: { version: SOURCE_VERSION, source: 'local upstream protocol review at d065859462647722214164d5112279815d70d0c5', verifiedAt: now ?? null }, extensions: info.extensions ?? {} } }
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
  let observedUsage = {}; let sequence = 0, finished = false, doneSeen = false, terminalCount = 0, evidence = false, pendingTools = new Map(), accumulated = '', reasoning = ''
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
    if (ID === 'orcaterm' && (accumulated || reasoning)) { const answer = extractAnswer(accumulated || reasoning); evidence = Boolean(answer); if (answer) yield event('text', { payload: { text: answer } }) }
    for (const tool of pendingTools.values()) { if (!tool.id || !tool.name) fail('MALFORMED_TOOL_CALL'); let value; try { value = JSON.parse(tool.arguments || '{}') } catch { fail('MALFORMED_TOOL_CALL') }; safeTree(value); evidence = true; yield event('tool-call', { payload: { ...tool, index: [...pendingTools.values()].indexOf(tool), toolId: tool.id, fragment: JSON.stringify(value), arguments: JSON.stringify(value) } }) }
    if (!finished || terminalCount !== 1) fail('UNEXPECTED_EOF')
    if (!evidence && !doneSeen && ID === 'orcaterm') fail('EMPTY_RESPONSE')
    if (Object.keys(observedUsage).length) yield event('usage', { usage: tokenUsage(observedUsage, request.accountRef) })
    yield event('finish', { reason: pendingTools.size ? 'tool_calls' : 'stop' })
  } catch (error) { if (signal?.aborted || /CANCELLED/.test(error?.code ?? '')) yield event('cancelled', { reason: 'cancelled' }); else yield event('error', { error: errorInfo(error) }) }
}

const SOURCE_VERSION = "0.1.2"
const documented = [
  ['moonshotai/Kimi-K3',1048576,32768,['none','max'],3,0.3,15],
  ['deepseek-ai/DeepSeek-V4.1-Flash',1048576,384000,['none','low','high','max'],0.12,0.0024,0.48],
  ['deepseek-ai/DeepSeek-V4.1-Flash-1017',1048576,384000,['none','low','high','max'],0.12,0.0024,0.48],
  ['nvidia/NVIDIA-Nemotron-3.5-Super-VL-120B-A12B-NVFP4',1048576,131072,['none','high'],0.07,0.024,0.37],
  ['zai-org/GLM-5.3-Flash',1048576,131072,['low','high','max'],0.12,0.024,0.4],
  ['Qwen/Qwen3.8-27B-FP8',262144,262143,['none','low','medium','xhigh'],0.1,0.02,2],
]
export function listModels(payload, accountRef, now, prices) {
  const entries = payload === undefined ? documented.map(row => ({ id: row[0] })) : payload?.data
  if (!Array.isArray(entries) || entries.some(row => !record(row) || typeof row.id !== 'string' || !row.id.trim())) fail('INVALID_MODEL_CATALOG')
  const seen = new Set()
  return entries.filter(row => { if (seen.has(row.id)) return false; seen.add(row.id); return true }).map(row => {
    const facts = documented.find(item => item[0] === row.id), price = prices?.inference?.find(item => item.model === row.id)
    const pricing = facts || price ? { currency: 'USD', unit: 'million-tokens', input: amount(price?.input) ?? facts?.[4] ?? null, cachedInput: amount(price?.cached_input) ?? facts?.[5] ?? null, output: amount(price?.output) ?? facts?.[6] ?? null, provenance: price ? 'public-pricing' : 'reviewed-snapshot' } : null
    return modelRow(row.id, accountRef, now, { contextWindow: facts?.[1], maxOutput: facts?.[2], inputModalities: facts ? ['text','image'] : ['text'], tools: true, pricing, operationKinds: ['chat','responses'], extensions: { reasoningEfforts: facts?.[3] ?? [], behavior: 'NOT_RUN' } })
  })
}
export function prepareRequest(raw, context) {
  const response = raw?.kind === 'responses', allowed = response ? ['model','input','instructions','max_output_tokens','temperature','top_p','tools','tool_choice','parallel_tool_calls','reasoning','text','stream','store','previous_response_id','include'] : ['model','messages','stream','stream_options','temperature','top_p','max_tokens','max_completion_tokens','tools','tool_choice','parallel_tool_calls','reasoning_effort','chat_template_kwargs','stop','seed','response_format','presence_penalty','frequency_penalty']
  const { body, model } = requestInput(raw, context, ['chat','responses'], allowed)
  if (raw.protocol !== undefined && ![response ? 'openai-responses' : 'openai-chat', raw.kind].includes(raw.protocol)) fail('PROTOCOL_DENIED')
  if (response ? !(typeof body.input === 'string' || Array.isArray(body.input)) : !Array.isArray(body.messages) || !body.messages.length) fail('MESSAGES_REQUIRED')
  if (body.stream !== undefined && typeof body.stream !== 'boolean') fail('INVALID_STREAM')
  const levels = documented.find(row => row[0] === model)?.[3]
  const effort = body.reasoning_effort ?? body.reasoning?.effort
  if (effort !== undefined && levels && !levels.includes(effort)) fail('REASONING_EFFORT_DENIED')
  body.model = model; body.stream ??= true
  if (!response && body.stream !== false) body.stream_options = { ...(body.stream_options ?? {}), include_usage: true }
  return plan(raw, 'https://api.river.ai/v1/' + (response ? 'responses' : 'chat/completions'), body, response ? 'openai-responses' : 'openai-chat', body.stream !== false)
}
export function usageFromPayload(_payload, ref, now) { const usage = unknownUsage(ref, now); usage.plan = 'Pay as you go'; return usage }
