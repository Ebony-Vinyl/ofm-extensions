export const VERSION = '0.1.1'
export const CLIENT_VERSION = '1.0.41'
export const BASE = 'https://cli-chat-proxy.grok.com'
export const CPA_CLIENT = 'b1a00492-073a-47ea-816f-4c329264a828'
export const CPA_SCOPE = `https://auth.x.ai::${CPA_CLIENT}`
export const HOSTED_TOOLS = new Set(['function', 'web_search', 'x_search', 'image_generation', 'collections_search', 'file_search', 'code_execution', 'code_interpreter', 'mcp', 'shell', 'tool_search'])
export function fail(code) { throw Object.assign(new Error(code), { code }) }
const object = value => value && typeof value === 'object' && !Array.isArray(value)
const method = (id, label, kind, properties = {}, required = []) => ({ id, label, kind, resumable: false, expiresInMs: 600000, inputSchema: { type: 'object', properties, required, additionalProperties: false } })
export const descriptor = { id: 'grok', name: 'Grok', plans: ['SuperGrok', 'SuperGrok Heavy', 'X Premium+'], operationKinds: ['chat', 'responses'], authMethods: [method('cli-device', 'Grok Build device sign-in', 'device-code'), method('selected-import', 'Import an explicitly selected Grok sign-in', 'manual', { selection: { type: 'string' } }, ['selection']), method('session-json', 'Import supplied Grok Build or CPA xAI OAuth JSON', 'manual', { session: { type: 'string' } }, ['session'])], actions: [{ id: 'transcribe', label: 'Transcribe an audio file with Grok', kind: 'custom', inputSchema: { type: 'object', properties: { audio: { type: 'string' }, mimeType: { type: 'string' }, filename: { type: 'string' }, language: { type: 'string' }, format: { type: 'string', enum: ['json', 'text', 'verbose_json'] } }, required: ['audio', 'mimeType'], additionalProperties: false }, outputSchema: { type: 'object' }, idempotent: true, reentrant: true, sideEffects: ['upstream-audio-transcription'] }], evidence: { version: '0.2.18', source: 'npm:@magpie-community/opencode-grok-auth@0.2.18', verifiedAt: null }, extensions: { nativeResponses: true, xSearchOptIn: true, credentialImport: 'explicit-selection-only' } }
export function objectRoot(schema, root = schema, depth = 0) {
  if (!object(schema)) return schema ?? { type: 'object', properties: {} }
  if (depth > 8) fail('GROK_TOOL_SCHEMA_DEPTH')
  if (schema.type === 'object' && !schema.anyOf && !schema.oneOf && !schema.allOf) return structuredClone(schema)
  const out = structuredClone(schema), properties = { ...(out.properties ?? {}) }, required = new Set(out.required ?? []), alternatives = new Map()
  const resolve = branch => { if (!object(branch)) return null; if (!branch.$ref) return branch; const match = /^#\/(\$defs|definitions)\/([^/]+)$/.exec(branch.$ref); return match ? root?.[match[1]]?.[match[2]] ?? null : null }
  for (const raw of out.allOf ?? []) { const branch = resolve(raw); if (!branch) continue; const merged = objectRoot(branch, root, depth + 1); for (const [key, value] of Object.entries(merged.properties ?? {})) properties[key] ??= value; for (const key of merged.required ?? []) required.add(key) }
  let common
  for (const raw of [...(out.oneOf ?? []), ...(out.anyOf ?? [])]) {
    const branch = resolve(raw); if (!branch || branch.type && branch.type !== 'object' && !branch.properties && !branch.oneOf && !branch.anyOf) continue
    const merged = objectRoot(branch, root, depth + 1)
    for (const [key, value] of Object.entries(merged.properties ?? {})) { if (Object.hasOwn(properties, key)) continue; const list = alternatives.get(key) ?? []; if (!list.some(item => JSON.stringify(item) === JSON.stringify(value))) list.push(value); alternatives.set(key, list) }
    common = common === undefined ? new Set(merged.required ?? []) : new Set([...common].filter(key => merged.required?.includes(key)))
  }
  for (const [key, list] of alternatives) properties[key] = list.length === 1 ? list[0] : { anyOf: list }
  for (const key of common ?? []) required.add(key)
  delete out.oneOf; delete out.anyOf; delete out.allOf
  out.type = 'object'; out.properties = properties
  if (required.size) out.required = [...required]; else delete out.required
  return out
}
// ITEM_ID is the prefix of the id an input item Grok can't take without
// one is given, by its type (plugins#2150). xAI's Responses schema requires
// "id" on custom_tool_call, tool_search_call and tool_search_output alone.
const ITEM_ID = new Map([['custom_tool_call', 'ctc_'], ['tool_search_call', 'tsc_'], ['tool_search_output', 'tso_']])
function fallbackDigest(value) {
  let a = 0x811c9dc5, b = 0x01000193
  for (const c of String(value)) { a = Math.imul(a ^ c.charCodeAt(0), 0x01000193) >>> 0; b = Math.imul(b ^ c.charCodeAt(0), 0x85ebca6b) >>> 0 }
  return a.toString(16).padStart(8, '0') + b.toString(16).padStart(8, '0')
}
// itemIDs gives each custom_tool_call, tool_search_call and tool_search_output
// without an id one made from its call_id: call_X goes as ctc_X, so a replay
// of the same history sends the same ids. A call_id with characters an id
// doesn't take, or none at all, gives a digest of the item instead; an id
// another item already has gets the digest too. Ids an item has are kept.
export function itemIDs(items, hash) {
  const digest = typeof hash === 'function' ? hash : fallbackDigest
  const used = new Set(items.filter(item => object(item) && typeof item.id === 'string').map(item => item.id))
  let gave = false
  for (const item of items) {
    if (!object(item) || !ITEM_ID.has(item.type) || (typeof item.id === 'string' && item.id)) continue
    const prefix = ITEM_ID.get(item.type)
    const callId = typeof item.call_id === 'string' ? item.call_id : ''
    const rest = callId.includes('_') ? callId.slice(callId.indexOf('_') + 1) : callId
    let id = /^[A-Za-z0-9_-]+$/.test(rest) ? prefix + rest : ''
    if (!id || used.has(id)) {
      const h = String(digest(item.type + '\0' + (callId || JSON.stringify(item)))).slice(0, 24)
      id = prefix + h
      for (let n = 2; used.has(id); n++) id = `${prefix}${h}_${n}`
    }
    used.add(id); item.id = id; gave = true
  }
  return gave
}
export function rewriteResponses(value, { xSearch = false, hash } = {}) {
  if (!object(value)) fail('GROK_RESPONSES_OBJECT_REQUIRED')
  const out = structuredClone(value), automatic = out.tool_choice === undefined || out.tool_choice === 'auto'
  if (Array.isArray(out.tools)) out.tools = out.tools.filter(tool => object(tool) && HOSTED_TOOLS.has(tool.type)).map(tool => { delete tool.external_web_access; if (tool.type === 'function') { const fn = object(tool.function) ? tool.function : tool; fn.parameters = objectRoot(fn.parameters) }; return tool })
  if (out.tool_choice && object(out.tool_choice) && !HOSTED_TOOLS.has(out.tool_choice.type)) delete out.tool_choice
  if (xSearch && automatic && (out.tool_choice === 'auto' || out.tools?.length) && !out.tools?.some(tool => tool.type === 'x_search')) (out.tools ??= []).push({ type: 'x_search' })
  if (!out.tools?.length) delete out.tool_choice
  if (Array.isArray(out.include)) { out.include = out.include.filter(item => item !== 'output.encrypted_content'); if (!out.include.length) delete out.include }
  if (Array.isArray(out.input)) out.input = out.input.map(item => {
    if (item?.type === 'reasoning' && item.content === null) delete item.content
    if (item?.type === 'agent_message' && !item.encrypted_content && Array.isArray(item.content) && item.content.every(part => part && !part.encrypted_content && ['input_text', 'input_image'].includes(part.type))) { const heading = [item.author ? `From ${item.author}` : '', item.recipient ? `To ${item.recipient}` : ''].filter(Boolean).join(' '); return { type: 'message', role: 'user', content: [...(heading ? [{ type: 'input_text', text: `${heading}\n\n` }] : []), ...item.content] } }
    return item
  })
  if (Array.isArray(out.input)) itemIDs(out.input, hash)
  return out
}
const textOf = value => typeof value === 'string' ? value : Array.isArray(value) ? value.filter(part => part.type === 'text').map(part => part.text ?? '').join('\n') : ''
export function responsesFromChat(input) {
  if (!Array.isArray(input?.messages)) fail('GROK_MESSAGES_REQUIRED')
  const messages = []
  for (const message of input.messages) {
    if (message.role === 'tool') { messages.push({ type: 'function_call_output', call_id: message.tool_call_id, output: textOf(message.content) }); continue }
    if (!['system', 'developer', 'user', 'assistant'].includes(message.role)) fail('GROK_ROLE_UNSUPPORTED')
    const content = (typeof message.content === 'string' ? [{ type: 'text', text: message.content }] : message.content ?? []).map(part => {
      if (part.type === 'text') return { type: message.role === 'assistant' ? 'output_text' : 'input_text', text: part.text ?? '' }
      if (part.type === 'image_url') return { type: 'input_image', image_url: typeof part.image_url === 'string' ? part.image_url : part.image_url?.url, ...(part.image_url?.detail ? { detail: part.image_url.detail } : {}) }
      fail('GROK_CONTENT_UNSUPPORTED')
    })
    if (content.length) messages.push({ role: message.role, content })
    for (const call of message.tool_calls ?? []) { if (call.type && call.type !== 'function') fail('GROK_TOOL_TYPE_UNSUPPORTED'); messages.push({ type: 'function_call', call_id: call.id, name: call.function?.name, arguments: call.function?.arguments ?? '{}' }) }
  }
  const out = { input: messages }
  for (const key of ['temperature', 'top_p', 'tool_choice', 'parallel_tool_calls', 'store', 'metadata', 'prompt_cache_key']) if (input[key] !== undefined) out[key] = structuredClone(input[key])
  if (input.tools) out.tools = input.tools.map(tool => tool.type === 'function' ? { type: 'function', ...structuredClone(tool.function) } : structuredClone(tool))
  const max = input.max_completion_tokens ?? input.max_tokens
  if (max !== undefined) out.max_output_tokens = max
  if (input.reasoning_effort) out.reasoning = { effort: input.reasoning_effort }
  if (input.response_format) out.text = { format: input.response_format.type === 'json_schema' ? { type: 'json_schema', ...input.response_format.json_schema } : structuredClone(input.response_format) }
  return out
}
export function modelOf(id) { const match = /^(.+)@(\d+)(k?)$/.exec(id ?? ''); return match ? { model: match[1], window: Number(match[2]) * (match[3] ? 1000 : 1) } : { model: id, window: 0 } }
export function prepare(request, context = {}) {
  if (request?.accountRef?.packageId !== 'grok' || request.accountRef.providerId !== 'grok' || context.accountRef && JSON.stringify(context.accountRef) !== JSON.stringify(request.accountRef)) fail('GROK_ACCOUNT_SCOPE')
  if (!['chat', 'responses'].includes(request.kind) || !request.extensions?.ofmCredentialRef || typeof request.modelId !== 'string') fail('GROK_REQUEST_UNSUPPORTED')
  const body = rewriteResponses(request.kind === 'chat' ? responsesFromChat(request.input) : request.input), model = modelOf(request.modelId)
  body.model = model.model; body.stream = true
  // These public selectors are revalidated and removed by the account-private signer.
  body._ofm = { sessionId: request.sessionId ?? request.requestId, modelId: request.modelId }
  return { requestId: request.requestId, transport: 'sse', url: `${BASE}/v1/responses`, method: 'POST', headers: { 'content-type': 'application/json' }, body, credentialRef: structuredClone(request.extensions.ofmCredentialRef), responseProtocol: 'openai-responses' }
}
export function parseModels(answer, accountRef, at) {
  const result = [], seen = new Set(), positive = value => Number.isSafeInteger(value) && value > 0 ? value : null
  for (const row of answer?.data ?? []) {
    if (typeof row?.id !== 'string' || !row.id || row.api_backend && row.api_backend !== 'responses') continue
    const windows = [...new Set((Array.isArray(row.context_windows) ? row.context_windows : [row.context_window]).map(Number).filter(value => Number.isSafeInteger(value) && value > 0))]
    const base = windows.includes(Number(row.context_window)) ? Number(row.context_window) : windows[0] ?? positive(row.context_window)
    const variants = [base, ...windows.filter(value => value !== base)], efforts = (row.reasoning_efforts ?? []).map(value => value?.value).filter(value => typeof value === 'string').reverse()
    for (const size of variants) {
      const label = size % 1000 === 0 ? `${size / 1000}k` : String(size), id = size === base ? row.id : `${row.id}@${label}`
      if (seen.has(id) || id.length > 256) continue; seen.add(id)
      result.push({ id, name: `${row.name || row.id}${size !== base ? ` @ ${label}` : ''}`, providerId: 'grok', accountRef: structuredClone(accountRef), upstreamId: row.id, wire: 'openai-responses', operationKinds: ['chat', 'responses'], contextWindow: positive(size), maxOutput: positive(row.max_output_tokens), inputModalities: ['text', 'image'], outputModalities: ['text'], tools: true, pricing: null, source: { version: VERSION, source: `${BASE}/v1/models`, verifiedAt: at }, extensions: { efforts, window: size ?? 0, apiId: row.id } })
    }
  }
  if (!result.length) fail('GROK_EMPTY_MODEL_CATALOG')
  return result
}
const finite = value => Number.isFinite(value) && value >= 0 ? value : null
const time = value => { const at = Date.parse(value ?? ''); return Number.isFinite(at) && at > 0 ? at : null }
export function usageSnapshot(accountRef, answer, at) {
  const config = answer?.config ?? {}, percent = finite(config.creditUsagePercent), windows = [{ id: 'allowance', state: percent === null ? 'unknown' : 'known', unit: 'percent', used: percent, limit: percent === null ? null : 100, remaining: percent === null ? null : Math.max(0, 100 - percent), resetsAt: time(config.currentPeriod?.end ?? config.billingPeriodEnd) }]
  const used = finite(config.onDemandUsed?.val), limit = finite(config.onDemandCap?.val)
  if (limit !== null && limit > 0) windows.push({ id: 'on-demand', state: used === null ? 'unknown' : 'known', unit: 'credits', used: used === null ? null : used, limit: used === null ? null : limit, remaining: used === null ? null : Math.max(0, limit - used), resetsAt: windows[0].resetsAt })
  return { accountRef: structuredClone(accountRef), fetchedAt: at, state: windows.every(window => window.state === 'known') ? 'known' : 'unknown', windows, plan: null, credits: null, calls: null, extensions: { period: config.currentPeriod?.type ?? null } }
}
