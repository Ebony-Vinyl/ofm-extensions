// Independent OFM protocol implementation; endpoint facts are attributed in source.json.
export const ID = "sap-aicore", PROVIDER_ID = "sap-aicore", VERSION = '0.1.1'
export const descriptor = {"id": "sap-aicore", "name": "SAP AI Core", "regions": ["global"], "plans": [], "operationKinds": ["responses", "messages"], "authMethods": [{"id": "service-key", "label": "Supply SAP client-secret credential JSON", "kind": "manual", "inputSchema": {"type": "object", "properties": {"authUrl": {"type": "string", "minLength": 1, "maxLength": 65536}, "baseUrl": {"type": "string", "minLength": 1, "maxLength": 65536}, "clientId": {"type": "string", "minLength": 1, "maxLength": 65536}, "clientSecret": {"type": "string", "minLength": 1, "maxLength": 65536}, "resourceGroup": {"type": "string", "minLength": 1, "maxLength": 65536}}, "required": ["authUrl", "baseUrl", "clientId", "clientSecret", "resourceGroup"], "additionalProperties": false}, "resumable": false, "expiresInMs": 600000}], "actions": [], "models": [], "requiredCapabilities": [], "optionalCapabilities": [], "evidence": {"version": "0.3.3", "source": "Independent review of @magpie-community/opencode-sap-aicore-auth at d065859462647722214164d5112279815d70d0c5", "verifiedAt": null, "evidenceRef": "source.json"}, "extensions": {"hostContract": "ofm-sap-aicore-host/1", "realUpstream": "NOT_RUN", "distribution": "market"}}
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

const SOURCE_VERSION = "0.3.3"
export function sapOrigin(value, authentication = false) {
 if (typeof value !== 'string' || /[\s\\?#%]/.test(value)) fail('DESTINATION_DENIED')
 let url; try { url=new URL(value) } catch { fail('DESTINATION_DENIED') }
 const pattern=authentication?/^[a-z0-9][a-z0-9-]*\.authentication\.[a-z0-9][a-z0-9-]*\.hana\.ondemand\.com$/:/^api\.ai\.[a-z0-9][a-z0-9.-]*\.hana\.ondemand\.com$/
 if(url.protocol!=='https:' || !pattern.test(url.hostname) || url.username || url['pass'+'word'] || url.port || !['/',authentication?'/oauth/token':'/v2'].includes(url.pathname)) fail('DESTINATION_DENIED')
 if(![url.origin,url.origin+'/',url.origin+(authentication?'/oauth/token':'/v2')].includes(value)) fail('DESTINATION_DENIED')
 return url.origin
}
export function serviceKey(input) {
 keys(input,['authUrl','baseUrl','clientId','clientSecret','resourceGroup'],'INVALID_SERVICE_KEY')
 for(const name of ['clientId','clientSecret']) if(typeof input[name]!=='string' || !input[name] || input[name].length>4096 || /[:\x00-\x1f\x7f-\x9f]/.test(input[name])) fail('INVALID_SERVICE_KEY')
 if(typeof input.resourceGroup!=='string' || !/^[\x21-\x7e]{1,128}$/.test(input.resourceGroup)) fail('INVALID_SERVICE_KEY')
 return { authOrigin:sapOrigin(input.authUrl,true),aiOrigin:sapOrigin(input.baseUrl),clientId:input.clientId,clientSecret:input.clientSecret,resourceGroup:input.resourceGroup }
}
export function claudeIdentity(raw, label) {
 const normalize=value=>{
  if(typeof value!=='string') return null
  const stripped=value.trim().replace(/^[a-z0-9]+(?:--|__|::|\/)/i,'').toLowerCase().replace(/[ _]+/g,'-')
  const parts=stripped.split('-'); if(parts[0]!=='claude') return null
  let variant=parts[1], rest=parts.slice(2)
  if(!['opus','sonnet','haiku'].includes(variant)){ const index=parts.findIndex(v=>['opus','sonnet','haiku'].includes(v)); if(index<2) return null; variant=parts[index]; rest=[...parts.slice(1,index),...parts.slice(index+1)] }
  if(!/^\d+(?:\.\d+)*$/.test(rest[0]??'')) return null
  return ['claude',variant,...rest].join('-').replace(/\./g,'-')
 }
 const fromRaw=normalize(raw), fromLabel=label?.trim()?normalize(label):null
 if(label!==undefined && typeof label!=='string' || label?.trim() && !fromLabel || fromRaw && fromLabel && fromRaw!==fromLabel) fail('MODEL_IDENTITY_CONFLICT')
 const id=fromLabel??fromRaw; if(!id) fail('MODEL_IDENTITY_UNKNOWN'); return id
}
export function listModels(payload, ref, now, scope = {}) {
 accountKey(ref); if(!payload?.deployments) return []
 if(!Array.isArray(payload.deployments) || !Array.isArray(payload.configurations) || !Array.isArray(payload.catalog?.resources) || payload.deployments.length>4096 || payload.configurations.length>4096) fail('INVALID_DISCOVERY')
 const origin=sapOrigin(scope.aiOrigin), group=scope.resourceGroup, chosen=new Map()
 for(const deploy of payload.deployments){
  if(deploy?.status!=='RUNNING' || typeof deploy.id!=='string' || !/^[A-Za-z0-9_-]{1,128}$/.test(deploy.id)) continue
  if(deploy.deploymentUrl!==origin+'/v2/inference/deployments/'+deploy.id) continue
  const configs=payload.configurations.filter(row=>row.id===deploy.configurationId)
  if(configs.length!==1) continue
  const config=configs[0], executable=config.executableId
  if(config.scenarioId!=='foundation-models' || !['azure-openai','aws-bedrock'].includes(executable) || deploy.scenarioId!==undefined && deploy.scenarioId!==config.scenarioId || deploy.executableId!==undefined && deploy.executableId!==executable) continue
  if(!Array.isArray(config.parameterBindings)) continue
  const names=config.parameterBindings.filter(row=>row.key==='modelName'), versions=config.parameterBindings.filter(row=>row.key==='modelVersion')
  if(names.length!==1 || typeof names[0].value!=='string' || versions.length>1) continue
  const name=names[0].value, backend=deploy.details?.resources?.backendDetails?.model
  if(backend?.name!==name || typeof backend.version!=='string' || !backend.version || backend.version==='latest' || versions.length && versions[0].value!=='latest' && versions[0].value!==backend.version) continue
  const matches=payload.catalog.resources.filter(row=>row.model===name)
  if(matches.length!==1) continue
  const catalog=matches[0]
  if(catalog.executableId!==undefined && catalog.executableId!==executable || !catalog.allowedScenarios?.some(row=>row.scenarioId==='foundation-models' && row.executableId===executable)) continue
  const candidates=(catalog.versions??[]).filter(row=>row.name===backend.version)
  if(candidates.length!==1) continue
  const version=candidates[0]
  if(version.deprecated===true || version.retirementDate && (!/^\d{4}-\d{2}-\d{2}$/.test(version.retirementDate) || Date.parse(version.retirementDate+'T00:00:00Z')<=Math.floor(now/86400000)*86400000) || version.inputTypes!==undefined && (!Array.isArray(version.inputTypes) || !version.inputTypes.includes('text')) || version.contextLength!==undefined && positive(version.contextLength)===null) continue
  if(version.allowedScenarios!==undefined && !version.allowedScenarios?.some(row=>row.scenarioId==='foundation-models' && row.executableId===executable)) continue
  let id,wire
  if(executable==='azure-openai'){ if(!/^gpt-(?:[6-9]|[1-9]\d+)(?:\.\d+)*(?:-[a-z0-9]+)*$/.test(name) || version.streamingSupported===false) continue; id=name; wire='openai-responses' }
  else { if(catalog.provider!==undefined && String(catalog.provider).toLowerCase()!=='anthropic') continue; if(!/claude/i.test(name+' '+(catalog.displayName??'')) && String(catalog.provider).toLowerCase()!=='anthropic') continue; id=claudeIdentity(name,catalog.displayName); wire='anthropic-messages' }
  const baseline=backend.version==='1' && ['claude-opus-4-8','claude-sonnet-4-6'].includes(id)
  const row=modelRow(id,ref,now,{name:catalog.displayName??id,upstreamId:name,wire,operationKinds:[wire==='openai-responses'?'responses':'messages'],contextWindow:version.contextLength,maxOutput:baseline?128000:null,inputModalities:version.inputTypes?.includes('image')?['text','image']:['text'],tools:true,extensions:{deploymentId:deploy.id,aiOrigin:origin,resourceGroup:group,activeVersion:backend.version,streaming:wire==='openai-responses'||version.streamingSupported===true,baselinePolicy:baseline,behavior:'NOT_RUN'}})
  const old=chosen.get(id)
  if(old && (old.upstreamId!==row.upstreamId || wire!==old.wire || wire==='anthropic-messages' && old.extensions.activeVersion!==row.extensions.activeVersion)) fail('MODEL_IDENTITY_CONFLICT')
  if(!old || deploy.id<old.extensions.deploymentId) chosen.set(id,row)
 }
 return [...chosen.values()].sort((a,b)=>a.id.localeCompare(b.id))
}
const CACHE_CONTROL = value => { if(value===undefined) return; keys(value,['type','ttl'],'INVALID_CACHE_CONTROL'); if(value.type!=='ephemeral' || value.ttl!==undefined && typeof value.ttl!=='string') fail('INVALID_CACHE_CONTROL') }
const textBlock = block => { keys(block,['type','text','cache_control'],'INVALID_CONTENT'); if(block.type!=='text'||typeof block.text!=='string') fail('INVALID_CONTENT'); CACHE_CONTROL(block.cache_control) }
const imageBlock = (block,allowImage) => {
 if(!allowImage) fail('IMAGE_UNSUPPORTED'); keys(block,['type','source','cache_control'],'INVALID_CONTENT')
 const source=block.source; if(!record(source)||source.type!=='base64') fail('IMAGE_UNSUPPORTED'); keys(source,['type','media_type','data'],'INVALID_CONTENT')
 if(typeof source.media_type!=='string'||!source.media_type||typeof source.data!=='string'||!source.data) fail('INVALID_CONTENT'); CACHE_CONTROL(block.cache_control)
}
const toolResult = (block,allowImage) => { if(typeof block.content!=='string'){ if(!Array.isArray(block.content)) fail('INVALID_CONTENT'); for(const part of block.content) part?.type==='image'?imageBlock(part,allowImage):textBlock(part) } CACHE_CONTROL(block.cache_control) }
const contentBlock = (block,allowImage) => {
 if(!record(block)||typeof block.type!=='string') fail('INVALID_CONTENT')
 if(block.type==='text') return textBlock(block)
 if(block.type==='image') return imageBlock(block,allowImage)
 if(block.type==='tool_use'){ keys(block,['type','id','name','input','cache_control'],'INVALID_CONTENT'); if(typeof block.id!=='string'||!block.id||typeof block.name!=='string'||!block.name||!record(block.input)) fail('INVALID_CONTENT'); return CACHE_CONTROL(block.cache_control) }
 if(block.type==='tool_result'){ keys(block,['type','tool_use_id','content','is_error','cache_control'],'INVALID_CONTENT'); if(typeof block.tool_use_id!=='string'||!block.tool_use_id||block.is_error!==undefined&&typeof block.is_error!=='boolean') fail('INVALID_CONTENT'); return toolResult(block,allowImage) }
 if(block.type==='thinking'){ keys(block,['type','thinking','signature'],'INVALID_CONTENT'); if(typeof block.thinking!=='string'||typeof block.signature!=='string'||!block.signature) fail('INVALID_CONTENT'); return }
 if(block.type==='redacted_thinking'){ keys(block,['type','data'],'INVALID_CONTENT'); if(typeof block.data!=='string'||!block.data) fail('INVALID_CONTENT'); return }
 fail('UNSUPPORTED_CONTENT')
}
function messagesOf(value,allowImage){
 if(!Array.isArray(value)||!value.length||value.length>1000) fail('INVALID_CONVERSATION')
 for(const message of value){ keys(message,['role','content'],'INVALID_CONVERSATION'); if(!['user','assistant'].includes(message.role)) fail('INVALID_CONVERSATION'); if(typeof message.content==='string') continue; if(!Array.isArray(message.content)||!message.content.length) fail('INVALID_CONVERSATION'); for(const block of message.content) contentBlock(block,allowImage) }
}
function systemOf(value){ if(value===undefined||typeof value==='string') return; if(!Array.isArray(value)) fail('INVALID_SYSTEM'); for(const block of value) textBlock(block) }
function toolsOf(value,wire){
 if(value===undefined) return
 if(!Array.isArray(value)) fail('INVALID_TOOLS')
 for(const tool of value){
  if(wire==='messages'){ keys(tool,['type','name','description','input_schema','strict','cache_control','eager_input_streaming','defer_loading'],'INVALID_TOOLS'); if(tool.type!==undefined&&tool.type!=='custom'||typeof tool.name!=='string'||!tool.name||!record(tool.input_schema)||tool.description!==undefined&&typeof tool.description!=='string'||tool.strict!==undefined&&typeof tool.strict!=='boolean'||tool.eager_input_streaming!==undefined&&typeof tool.eager_input_streaming!=='boolean'||tool.defer_loading!==undefined&&typeof tool.defer_loading!=='boolean') fail('INVALID_TOOLS'); CACHE_CONTROL(tool.cache_control) }
  else { keys(tool,['type','name','description','parameters','strict'],'INVALID_TOOLS'); if(tool.type!=='function'||typeof tool.name!=='string'||!tool.name||tool.parameters!==undefined&&!record(tool.parameters)||tool.description!==undefined&&typeof tool.description!=='string'||tool.strict!==undefined&&typeof tool.strict!=='boolean') fail('INVALID_TOOLS') }
 }
}
function toolChoiceOf(value,wire,tools){
 if(value===undefined) return
 if(wire==='messages'){ if(!record(value)||!['auto','any','tool','none'].includes(value.type)) fail('INVALID_TOOL_CHOICE'); keys(value,['type','name','disable_parallel_tool_use'],'INVALID_TOOL_CHOICE'); if(value.disable_parallel_tool_use!==undefined&&typeof value.disable_parallel_tool_use!=='boolean') fail('INVALID_TOOL_CHOICE'); if(value.type==='tool'&&(typeof value.name!=='string'||!value.name)||value.type!=='tool'&&value.name!==undefined) fail('INVALID_TOOL_CHOICE'); if((value.type==='any'||value.type==='tool')&&(!Array.isArray(tools)||!tools.length)) fail('INVALID_TOOL_CHOICE'); if(value.type==='tool'&&!tools?.some(tool=>tool.name===value.name)) fail('INVALID_TOOL_CHOICE') }
 else { if(value==='auto'||value==='none') return; if(value==='required'){ if(!Array.isArray(tools)||!tools.length) fail('INVALID_TOOL_CHOICE'); return } if(!record(value)||value.type!=='function'||typeof value.name!=='string'||!value.name||Object.keys(value).some(key=>!['type','name'].includes(key))) fail('INVALID_TOOL_CHOICE'); if(!Array.isArray(tools)||!tools.some(tool=>tool.name===value.name)) fail('INVALID_TOOL_CHOICE') }
}
function thinkingOf(value){
 if(value===undefined) return; if(!record(value)||!['enabled','disabled','adaptive'].includes(value.type)) fail('INVALID_THINKING'); keys(value,['type','budget_tokens','display','block_binding'],'INVALID_THINKING')
 if(value.type==='enabled'?positive(value.budget_tokens)===null:value.budget_tokens!==undefined) fail('INVALID_THINKING')
 if(value.display!==undefined&&typeof value.display!=='string'||value.block_binding!==undefined&&(!record(value.block_binding)||Object.keys(value.block_binding).some(key=>key!=='prefix_mismatch_behavior'))) fail('INVALID_THINKING')
}
function outputConfigOf(value){ if(value===undefined) return; keys(value,['effort'],'INVALID_OUTPUT_CONFIG'); if(value.effort!==undefined&&!['low','medium','high','max'].includes(value.effort)) fail('INVALID_OUTPUT_CONFIG') }
function responsePart(part,allowImage,role='input'){
 if(!record(part)) fail('INVALID_CONTENT')
 if(role==='assistant'){
  if(part.type==='output_text'||part.type==='text'){ if(typeof part.text!=='string') fail('INVALID_CONTENT'); return }
  if(part.type==='refusal'){ if(typeof part.refusal!=='string') fail('INVALID_CONTENT'); return }
  fail('UNSUPPORTED_CONTENT')
 }
 if(part.type==='input_text'||part.type==='text'){ if(typeof part.text!=='string') fail('INVALID_CONTENT'); return }
 if(part.type==='input_image'){ if(!allowImage) fail('IMAGE_UNSUPPORTED'); const url=part.image_url; if(typeof url!=='string'||!/^(?:data:image\/|https:\/\/)/i.test(url)||part.detail!==undefined&&!['auto','low','high'].includes(part.detail)) fail('IMAGE_UNSUPPORTED'); return }
 fail('UNSUPPORTED_CONTENT')
}
function responseInputOf(value,allowImage){
 if(typeof value==='string'){ if(!value.trim()) fail('INVALID_CONVERSATION'); return }
 if(!Array.isArray(value)||!value.length) fail('INVALID_CONVERSATION')
 for(const item of value){
  if(!record(item)) fail('INVALID_CONVERSATION')
  const type=item.type
  if(type===undefined||type==='message'){ keys(item,['type','role','content'],'INVALID_CONVERSATION'); if(!['user','assistant','system','developer'].includes(item.role)) fail('INVALID_CONVERSATION'); if(typeof item.content==='string'){ if(!item.content.trim()) fail('INVALID_CONVERSATION'); continue } if(!Array.isArray(item.content)) fail('INVALID_CONVERSATION'); const role=item.role==='assistant'?'assistant':'input'; for(const part of item.content) responsePart(part,allowImage,role) }
  else if(type==='function_call'){ keys(item,['type','call_id','name','arguments'],'INVALID_CONVERSATION'); if(typeof item.call_id!=='string'||!item.call_id||typeof item.name!=='string'||!item.name||typeof item.arguments!=='string') fail('INVALID_CONVERSATION') }
  else if(type==='function_call_output'){ keys(item,['type','call_id','output'],'INVALID_CONVERSATION'); if(typeof item.call_id!=='string'||!item.call_id) fail('INVALID_CONVERSATION'); if(typeof item.output==='string') continue; if(!Array.isArray(item.output)) fail('INVALID_CONVERSATION'); for(const part of item.output) responsePart(part,allowImage) }
  else if(type==='reasoning'){ keys(item,['type','summary','encrypted_content'],'INVALID_CONVERSATION'); if(!Array.isArray(item.summary)||!item.summary.every(part=>record(part)&&part.type==='summary_text'&&typeof part.text==='string')||item.encrypted_content!==undefined&&typeof item.encrypted_content!=='string') fail('INVALID_CONVERSATION') }
  else fail('UNSUPPORTED_CONTENT')
 }
}
export function prepareRequest(raw,context){
 const messages=raw?.kind==='messages', fields=messages?['model','messages','system','max_tokens','temperature','top_p','top_k','stop_sequences','tools','tool_choice','thinking','output_config','stream','metadata','anthropic_version','context_management','anthropic_beta']:['model','input','instructions','max_output_tokens','temperature','top_p','tools','tool_choice','parallel_tool_calls','reasoning','text','stream','store','include','background','prompt_cache_key']
 const {body,model}=requestInput(raw,context,['responses','messages'],fields)
 const row=context.catalogModels?.find(item=>item.id===model)
 if(!row) fail('DISCOVERY_REQUIRED')
 if(row.accountRef && accountKey(row.accountRef)!==accountKey(context.accountRef)) fail('ACCOUNT_SCOPE')
 const route=row.extensions??row, origin=sapOrigin(route.aiOrigin), id=route.deploymentId, allowImage=row.inputModalities?.includes('image')
 if(!/^[A-Za-z0-9_-]{1,128}$/.test(id??'')) fail('DEPLOYMENT_DENIED')
 if(messages!==(row.wire==='anthropic-messages')) fail('PROTOCOL_MISMATCH')
 if(body.stream!==undefined && typeof body.stream!=='boolean') fail('INVALID_STREAM')
 const stream=body.stream===true
 if(messages){
  if(positive(body.max_tokens)===null) fail('INVALID_CONVERSATION'); messagesOf(body.messages,allowImage); systemOf(body.system); toolsOf(body.tools,'messages'); toolChoiceOf(body.tool_choice,'messages',body.tools); thinkingOf(body.thinking); outputConfigOf(body.output_config)
  if(body.temperature!==undefined&&(typeof body.temperature!=='number'||!Number.isFinite(body.temperature))) fail('INVALID_SAMPLING'); if(body.top_p!==undefined&&(typeof body.top_p!=='number'||!Number.isFinite(body.top_p))) fail('INVALID_SAMPLING'); if(body.top_k!==undefined&&(!Number.isSafeInteger(body.top_k)||body.top_k<1)) fail('INVALID_SAMPLING')
  if(body.stop_sequences!==undefined&&(!Array.isArray(body.stop_sequences)||body.stop_sequences.some(v=>typeof v!=='string'))) fail('INVALID_STOP_SEQUENCES')
  if(route.streaming===false && stream) fail('STREAMING_NOT_SUPPORTED')
  if(body.anthropic_version!==undefined && body.anthropic_version!=='bedrock-2023-05-31') fail('ANTHROPIC_VERSION_DENIED')
  if(route.baselinePolicy && model==='claude-opus-4-8' && (body.temperature!==undefined||body.top_p!==undefined||body.thinking?.type==='enabled')) fail('MODEL_POLICY_DENIED')
  if(route.baselinePolicy && model==='claude-sonnet-4-6' && (body.temperature!==undefined && body.top_p!==undefined || body.thinking?.type && body.thinking.type!=='disabled' && ['any','tool'].includes(body.tool_choice?.type))) fail('MODEL_POLICY_DENIED')
  if(row.maxOutput && body.max_tokens>row.maxOutput) fail('OUTPUT_LIMIT')
  delete body.model; delete body.stream; delete body.metadata
  if(body.tools) body.tools=body.tools.map(tool=>{const copy=clone(tool); delete copy.eager_input_streaming; delete copy.defer_loading; return copy})
  if(body.context_management && !body.anthropic_beta) body.anthropic_beta=['context-management-2025-06-27']
  body.anthropic_version='bedrock-2023-05-31'
 } else {
  responseInputOf(body.input,allowImage); if(body.instructions!==undefined&&typeof body.instructions!=='string') fail('INVALID_INSTRUCTIONS')
  if(body.prompt_cache_key!==undefined&&typeof body.prompt_cache_key!=='string') fail('INVALID_PROMPT_CACHE_KEY')
  if(body.reasoning!==undefined){ if(!record(body.reasoning)||Object.keys(body.reasoning).some(key=>!['effort','summary'].includes(key))||!['low','medium','high'].includes(body.reasoning.effort)||body.reasoning.summary!==undefined&&body.reasoning.summary!=='auto') fail('INVALID_REASONING') }
  if(body.include!==undefined&&(!Array.isArray(body.include)||body.include.some(value=>value!=='reasoning.encrypted_content'))) fail('INVALID_INCLUDE')
  if(body.background!==undefined&&body.background!==false) fail('INVALID_BACKGROUND'); if(body.store!==undefined&&body.store!==false) fail('INVALID_STORE')
  toolsOf(body.tools,'responses'); toolChoiceOf(body.tool_choice,'responses',body.tools)
  const reasoningHistory=Array.isArray(body.input)&&body.input.some(item=>item?.type==='reasoning'); body.store=false; if(body.background===false) body.background=false
  if(!('include' in body)&&(reasoningHistory||body.reasoning!==undefined||Array.isArray(body.tools)&&body.tools.length)) body.include=['reasoning.encrypted_content']
  body.model=model
 }
 return plan(raw,origin+'/v2/inference/deployments/'+id+(messages?(stream?'/invoke-with-response-stream':'/invoke'):'/responses'),body,messages?'anthropic-messages':'openai-responses',stream)
}
export function usageFromPayload(_payload,ref,now){return unknownUsage(ref,now)}
