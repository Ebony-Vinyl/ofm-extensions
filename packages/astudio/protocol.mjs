// Independent OFM protocol implementation; endpoint facts are attributed in source.json.
export const ID = "astudio", PROVIDER_ID = "astudio", VERSION = '0.1.1'
export const descriptor = {"id": "astudio", "name": "AStudio", "regions": ["global"], "plans": [], "operationKinds": ["responses"], "authMethods": [{"id": "token", "label": "Supply modelBearerToken and optional account session", "kind": "manual", "inputSchema": {"type": "object", "properties": {"modelBearerToken": {"type": "string", "minLength": 1, "maxLength": 65536}, "uid": {"type": "string", "minLength": 1, "maxLength": 65536}, "sessionToken": {"type": "string", "minLength": 1, "maxLength": 65536}, "accountId": {"type": "string", "minLength": 1, "maxLength": 65536}, "ssoSessionId": {"type": "string", "minLength": 1, "maxLength": 65536}}, "required": ["modelBearerToken"], "additionalProperties": false}, "resumable": false, "expiresInMs": 600000}, {"id": "desktop-import", "label": "Import a host-selected desktop credential", "kind": "manual", "inputSchema": {"type": "object", "properties": {"selection": {"type": "string", "minLength": 1, "maxLength": 65536}}, "required": ["selection"], "additionalProperties": false}, "resumable": false, "expiresInMs": 600000}, {"id": "browser", "label": "Use an isolated host Cookie-capture session", "kind": "browser", "inputSchema": {"type": "object", "properties": {}, "required": [], "additionalProperties": false}, "resumable": false, "expiresInMs": 600000}], "actions": [{"id": "checkin", "label": "Claim a ledger-confirmed daily login reward", "kind": "checkin", "inputSchema": {"type": "object", "properties": {}, "required": [], "additionalProperties": false}, "outputSchema": {"type": "object", "properties": {"outcome": {"type": "string"}, "credit": {"type": ["number", "null"]}}, "required": ["outcome", "credit"], "additionalProperties": false}, "idempotent": true, "reentrant": false, "sideEffects": ["May complete one DAILY_REWARD_DIALOG; only a CREDIT GRANT ledger entry proves receipt."], "requiredCapabilities": []}], "models": [], "requiredCapabilities": [], "optionalCapabilities": [], "evidence": {"version": "0.2.20", "source": "Independent review of @magpie-community/opencode-astudio-auth at d065859462647722214164d5112279815d70d0c5", "verifiedAt": null, "evidenceRef": "source.json"}, "extensions": {"hostContract": "ofm-astudio-host/1", "realUpstream": "NOT_RUN", "distribution": "market"}}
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

const SOURCE_VERSION = "0.2.20"
const initialCatalog = [
 ['astronclaw-auto','Auto',262144,32768], ['spark-x2.6','Spark-X2.6',262144,32768], ['spark-x2.6-4b','Spark-X2.6-Lite',1048576,110000], ['spark-x2.5','Spark-X2.5',262144,32768], ['xopglm52','GLM-5.2',1048576,32768], ['xopdeepseekv4pro0813','DeepSeek-V4-Pro',1048576,32768], ['xopdsv4flash0731in','DeepSeek-V4-Flash',1048576,32768], ['xdeepseek-flash-in','DeepSeek-V4.1-Flash',1048576,100000],
]
export function listModels(payload, ref, now) {
  const rows = payload === undefined ? initialCatalog.map(([slug,display_name,context_window,max_output_tokens]) => ({ slug,display_name,context_window,max_output_tokens })) : payload?.data?.models
  if (!Array.isArray(rows) || rows.some(row => !record(row) || typeof row.slug !== 'string' || !row.slug.trim())) fail('INVALID_MODEL_CATALOG')
  const visible = rows.filter(row => row.visibility !== 'hidden' && row.supported_in_api !== false)
  if (!visible.length) fail('EMPTY_MODEL_CATALOG')
  if (!rows.some(row => row.slug === 'xdeepseek-flash-in')) visible.push({ slug: 'xdeepseek-flash-in', display_name: 'DeepSeek-V4.1-Flash', context_window: 1048576, max_output_tokens: 100000 })
  const seen = new Set()
  return visible.map(row => {
    if (seen.has(row.slug)) fail('CONFLICTING_MODEL_ROW'); seen.add(row.slug)
    return modelRow(row.slug, ref, now, { name: row.display_name ?? row.slug, wire: 'openai-responses', operationKinds: ['responses'], contextWindow: row.context_window, maxOutput: row.max_output_tokens, tools: true, inputModalities: row.input_modalities?.includes('image') ? ['text','image'] : ['text'], extensions: { reasoningEfforts: (row.supported_reasoning_levels ?? []).map(v => v.effort).filter(v => typeof v === 'string'), free: row.badge?.text?.en === 'Free' || payload === undefined && row.slug === 'spark-x2.6-4b', pool: /^spark-/i.test(row.slug) ? 'spark' : 'general', behavior: 'NOT_RUN' } })
  })
}
export function prepareRequest(raw, context) {
  const { body, model } = requestInput(raw, context, ['responses'], ['model','input','instructions','max_output_tokens','temperature','top_p','tools','tool_choice','parallel_tool_calls','reasoning','text','stream','store','previous_response_id','include','truncation'])
  if (raw.protocol !== undefined && !['responses','openai-responses'].includes(raw.protocol)) fail('PROTOCOL_DENIED')
  if (!(typeof body.input === 'string' || Array.isArray(body.input))) fail('INPUT_REQUIRED')
  if (body.stream !== undefined && typeof body.stream !== 'boolean') fail('INVALID_STREAM')
  body.model = model; body.stream ??= true
  return plan(raw, 'https://astronstudio-api-volces-prod.xf-yun.com/model-gateway/v1/responses', body, 'openai-responses', body.stream !== false)
}
export function cstTime(ms) { return new Date(ms + 8 * 3600000).toISOString().slice(0,19).replace('T',' ') }
export function dailyQuery(now) { const day = Math.floor((now + 8 * 3600000) / 86400000) * 86400000 - 8 * 3600000; return { pageNum: '1', pageSize: '50', direction: 'CREDIT', startTime: cstTime(day), endTime: cstTime(now) } }
export function grantFromLedger(data) { return Array.isArray(data?.items) ? data.items.find(row => row.direction === 'CREDIT' && row.operation === 'GRANT' && row.reason === '每日登录赠送') ?? null : null }
export function studioData(payload) { if (!record(payload) || payload.flag === false || payload.code !== undefined && payload.code !== 0) fail(payload?.code === 80000 ? 'AUTH_REJECTED' : 'STUDIO_RESPONSE_FAILED'); return payload.data }
export function usageFromPayload(payload, ref, now) {
  const usage = unknownUsage(ref, now), balance = payload?.balance ?? payload
  const rows = [['general','totalBalance'],['spark','sparkTotalBalance']].filter(([,key]) => amount(balance?.[key]) !== null).map(([id,key]) => ({ id, state: 'known', unit: 'points', used: null, limit: null, remaining: balance[key], resetsAt: null }))
  if (!rows.length) return usage
  usage.state = 'known'; usage.windows = rows; usage.plan = typeof payload?.membership?.planName === 'string' ? payload.membership.planName : 'AStudio'
  usage.extensions = { pools: { general: { excludes: ['spark-*'] }, spark: { models: (payload.models ?? []).filter(row => /^spark-/i.test(row.id) && row.extensions?.free !== true).map(row => row.id) } }, expiry: payload.expiry ?? null, modelScopedBalances: true }
  return usage
}
export function sparkExpiry(items, cap, now) {
  const rows = new Map(); for (const row of items) { if (row?.assetCode !== 'SPARK_POINTS' || amount(row.amount) === null || row.amount <= 0 || typeof row.expireTime !== 'string') continue; const at = Date.parse(/(?:Z|[+-]\d{2}:?\d{2})$/i.test(row.expireTime) ? row.expireTime : row.expireTime.replace(' ','T') + '+08:00'); if (at > now) rows.set(JSON.stringify(row), { at, amount: row.amount }) }
  const grants = [...rows.values()].map(row => ({ at: row.at, pts: row.amount })); if (!grants.length) return null
  // 余额才是还没花掉的量：余额读不到就不知道还剩多少，不说到期（plugins#2894）。
  let left = amount(cap); if (left === null || left <= 0) return null
  // 服务端按先到期先扣，余额就留在后到期的批次里：从后到期的那批起摊，每批最多摊到面值。
  const held = [...grants].sort((a, b) => b.at - a.at).map(g => { const h = Math.min(g.pts, left); left -= h; return { at: g.at, held: h } })
  // 最早到期、还留着积分的那批：花光的那批跳过，到期提示不能指着空批次。
  const soonest = Math.min(...held.filter(g => g.held > 0).map(g => g.at)); if (!Number.isFinite(soonest)) return null
  const total = held.filter(g => g.at === soonest && g.held > 0).reduce((sum, g) => sum + g.held, 0)
  return { expiresAt: soonest, amount: total }
}
