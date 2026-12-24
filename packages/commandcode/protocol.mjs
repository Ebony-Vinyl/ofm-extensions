import { THINK_OFF, GO_MODELS, FREE, refuses, googleSchema, noSurrogatePatterns } from './compatibility.mjs'
export const ID = 'commandcode', PROVIDER = 'commandcode-plan', VERSION = '0.1.1', API = 'https://api.commandcode.ai', BASE = API + '/provider/v1', STUDIO = 'https://commandcode.ai', JEV = 'typesafe/jev'
export const clone = value => value === undefined ? undefined : structuredClone(value)
export const record = value => value !== null && typeof value === 'object' && !Array.isArray(value)
export function fail(code, status) { throw Object.assign(new Error(code), { code, ...(status ? { status } : {}) }) }
export function scope(ref) { if (ref?.packageId !== ID || ref.providerId !== PROVIDER || typeof ref.accountId !== 'string' || !ref.accountId) fail('COMMANDCODE_ACCOUNT_SCOPE'); return JSON.stringify([ref.packageId, ref.providerId, ref.accountId]) }
export const method = (id, label, kind, properties = {}, required = []) => ({ id, label, kind, resumable: false, expiresInMs: 600000, inputSchema: { type: 'object', properties, required, additionalProperties: false } })
export const descriptor = { id: PROVIDER, name: 'Command Code', regions: ['global'], plans: ['Go', 'GOAT', 'Pro', 'Provider', 'Max', 'Ultra', 'Teams Pro'], operationKinds: ['chat', 'messages', 'responses', 'decision'], authMethods: [method('browser', 'Approve a key in Command Code Studio', 'browser'), method('browser-json', 'Studio sign-in (legacy JSON callback)', 'browser'), method('api-key', 'Command Code API key', 'api-key', { apiKey: { type: 'string' } }, ['apiKey']), method('selected-import', 'Import an explicitly selected CLI sign-in', 'manual', { selection: { type: 'string' } }, ['selection'])], actions: [], evidence: { version: '0.1.36', source: 'npm:@magpie-community/opencode-commandcode-auth@0.1.36', verifiedAt: null }, extensions: { credentialImport: 'explicit-selection-only', zeroDataRetention: true, decisionModel: JEV } }
const PLANS = [['individual-provider', 'Provider', 0], ['individual-pro-v1', 'Pro', 80, 'credits'], ['individual-goat', 'GOAT', 70, 'credits'], ['individual-ultra', 'Ultra', 300, 'USD'], ['individual-max', 'Max', 150, 'USD'], ['individual-pro', 'Pro', 30, 'credits'], ['individual-go', 'Go', 10, 'credits'], ['teams-pro', 'Teams Pro', 40, 'USD']]
export const planOf = id => PLANS.find(([prefix]) => String(id ?? '').toLowerCase().replaceAll('_', '-').startsWith(prefix)) ?? ['', '', 0, null]
export function timestamp(value) { if (typeof value === 'string' && /^\d{4}-\d\d-\d\dT/.test(value)) { const n = Date.parse(value); return Number.isFinite(n) ? n : null }; const n = Number(value); return Number.isFinite(n) && n > 0 ? Math.trunc(n < 1e12 ? n * 1000 : n) : null }
const positive = value => Number.isSafeInteger(value) && value > 0 ? value : null
const amount = value => (typeof value === 'number' || typeof value === 'string' && value.trim()) && Number.isFinite(Number(value)) && Number(value) >= 0 ? Number(value) : null
export function subscriptionOf(answer) { if (answer?.success === false) return null; const row = answer?.data; return row?.planId && !['canceled', 'incomplete_expired'].includes(row.status) ? { id: String(row.planId), plan: planOf(row.planId)[1] || String(row.planId), since: timestamp(row.currentPeriodStart), until: timestamp(row.currentPeriodEnd), renew: typeof row.cancelAtPeriodEnd === 'boolean' ? !row.cancelAtPeriodEnd : null } : { id: '', plan: 'No plan', since: null, until: null, renew: null } }
export const hasExtra = answer => Number(answer?.credits?.purchasedCredits) > 0 || Number(answer?.credits?.freeCredits) > 0
const WIRE_ENDPOINTS = [['/chat/completions', 'openai-chat'], ['/responses', 'openai-responses'], ['/messages', 'anthropic-messages']]
// Every API a model is served on, in the provider's order (chat, Responses, Messages). A model
// whose list names none falls back to its family's API, as magpie commandcode 0.1.34 does.
function servedWiresOf(endpoints, claude) {
  const apis = WIRE_ENDPOINTS.filter(([endpoint]) => endpoints.includes(endpoint)).map(([, wire]) => wire)
  return apis.length ? apis : [endpoints.length || !claude ? 'openai-chat' : 'anthropic-messages']
}
export function modelsOf(answer, accountRef, plan, extra, at, fallback = false) {
  scope(accountRef); const go = plan === 'Go', rows = Array.isArray(answer?.data) ? answer.data : Array.isArray(answer?.models) ? answer.models : fallback && go ? GO_MODELS : [], known = new Map(GO_MODELS.map(row => [row.id, row])), out = [], seen = new Set()
  for (const row of rows) {
    const id = row?.id || row?.name
    if (typeof id !== 'string' || id.length > 220 || !/^[A-Za-z0-9][A-Za-z0-9._:/+-]*$/.test(id) || seen.has(id) || /(?:embedding|rerank|whisper|tts|dall-e|imagen|flux|veo|sora)(?:[\/_-]|$)/i.test(id) || !extra && refuses(plan, id)) continue
    const k = known.get(id) ?? {}, claude = /(?:^|\/)claude/.test(id), endpoints = (row.supported_endpoints ?? []).map(value => String(value).replace(/\/$/, '').replace(/^\/v1/, ''))
    const servedWires = go ? ['commandcode-go'] : servedWiresOf(endpoints, claude), wire = servedWires[0], also = servedWires.slice(1)
    const kinds = ['chat', ...(servedWires.includes('anthropic-messages') ? ['messages'] : []), ...(servedWires.includes('openai-responses') ? ['responses'] : [])]
    const images = Array.isArray(row.modalities?.input) ? row.modalities.input.includes('image') : row.images ?? k.images ?? claude, efforts = go ? k.efforts ?? [] : THINK_OFF.has(id) ? ['none', 'low', 'high', 'max'] : []
    seen.add(id); out.push({ id: `${PROVIDER}/${id}`, upstreamId: id, name: row.display_name || row.name || k.name || id, providerId: PROVIDER, accountRef: clone(accountRef), wire, operationKinds: kinds, contextWindow: positive(Number(row.context_length ?? row.context ?? k.context)), maxOutput: go ? 200000 : null, inputModalities: images ? ['text', 'image'] : ['text'], outputModalities: ['text'], tools: true, pricing: null, source: { version: '0.1.36', source: fallback ? 'reviewed CLI Go fallback table' : BASE + '/models', verifiedAt: fallback ? null : at }, extensions: { commandcodePlan: plan || null, reasoningLevels: efforts, freeSharedCapacity: FREE.has(id), fallback, servedWires, ...(also.length ? { also } : {}) } })
  }
  if (!out.length) fail('COMMANDCODE_EMPTY_MODEL_CATALOG')
  out.push({ id: `${PROVIDER}/${JEV}`, upstreamId: JEV, name: 'Jev (decision)', providerId: PROVIDER, accountRef: clone(accountRef), wire: 'commandcode-systemone', operationKinds: ['decision'], contextWindow: null, maxOutput: null, inputModalities: ['text'], outputModalities: ['json'], tools: false, pricing: null, source: descriptor.evidence, extensions: { decides: true, commandcodePlan: plan || null } }); return out
}
export function usageOf(answer, sub, accountRef, at) {
  scope(accountRef); const planId = answer?.credits?.planId || sub?.id, [, plan, allowance, unit] = planOf(planId), windows = []
  for (const [id, row] of [['five-hour', answer?.windowLimits?.fiveHour], ['weekly', answer?.windowLimits?.weekly]]) { const used = amount(row?.used), limit = amount(row?.cap); if (used !== null && limit > 0) windows.push({ id, state: 'known', unit: unit ?? 'credits', ...(unit === 'USD' ? { currency: 'USD' } : {}), used, limit, remaining: Math.max(0, limit - used), resetsAt: timestamp(row.resetAt) }) }
  const monthly = amount(answer?.credits?.monthlyCredits), purchased = amount(answer?.credits?.purchasedCredits), free = amount(answer?.credits?.freeCredits), known = [monthly, purchased, free].some(value => value !== null), extra = (purchased ?? 0) + (free ?? 0)
  if (known && allowance > 0) { const limit = Math.max(allowance, monthly ?? 0) + (unit === 'USD' ? extra : 0), remaining = (monthly ?? 0) + (unit === 'USD' ? extra : 0); windows.splice(Math.min(1, windows.length), 0, { id: 'monthly', state: 'known', unit, ...(unit === 'USD' ? { currency: 'USD' } : {}), used: Math.max(0, limit - remaining), limit, remaining, ...(sub?.since ? { startsAt: sub.since } : {}), resetsAt: sub?.until ?? null }) }
  return { accountRef: clone(accountRef), fetchedAt: at, state: known || windows.length ? 'known' : 'unknown', windows, plan: plan || sub?.plan || null, credits: unit === 'credits' ? monthly : known && !allowance ? (monthly ?? 0) + extra : null, calls: null, extensions: { extraBalance: known ? extra : null, extraBalanceUnit: 'USD', monthlyUnit: unit, renew: sub?.renew ?? null, billingPeriodEndsAt: sub?.until ?? null } }
}
export function normalizeChat(input, model, replay = false) {
  const out = clone(input); out.model = model; out.stream = true
  if (!Array.isArray(out.messages) || !out.messages.length) fail('COMMANDCODE_MESSAGES_REQUIRED')
  if (replay || /^reflection\/beam(?:[:-]|$)/i.test(model)) out.messages = out.messages.map(row => { if (row.role !== 'assistant' || typeof row.reasoning_content === 'string' && row.reasoning_content.trim()) return row; const { reasoning, ...rest } = row; return { ...rest, reasoning_content: typeof reasoning === 'string' && reasoning.trim() ? reasoning : '.' } })
  if (['none', 'off'].includes(out.reasoning_effort)) { if (THINK_OFF.has(model)) out.reasoning_effort = 'off'; else delete out.reasoning_effort }
  if (out.tools) out.tools = out.tools.map(tool => tool.type === 'function' ? { ...tool, function: { ...tool.function, parameters: noSurrogatePatterns(/^google\/|(?:^|\/)gemini/i.test(model) ? googleSchema(tool.function?.parameters ?? {}) : tool.function?.parameters ?? {}) } } : tool)
  return out
}
const textOf = value => typeof value === 'string' ? value : Array.isArray(value) ? value.filter(part => part?.type === 'text' || part?.type === 'input_text' || part?.type === 'output_text').map(part => part.text ?? '').join('') : ''
export function anthropicInput(chat) {
  const { messages, max_tokens, max_completion_tokens, reasoning_effort, stream_options, tools, tool_choice, ...base } = chat, system = [], output = []
  for (const row of messages) {
    if (['system', 'developer'].includes(row.role)) { system.push(textOf(row.content)); continue }
    if (row.role === 'tool') { output.push({ role: 'user', content: [{ type: 'tool_result', tool_use_id: row.tool_call_id, content: textOf(row.content) }] }); continue }
    const content = typeof row.content === 'string' ? [{ type: 'text', text: row.content }] : (row.content ?? []).map(part => { if (part.type !== 'image_url') return part; const url = typeof part.image_url === 'string' ? part.image_url : part.image_url?.url, match = /^data:([^;]+);base64,(.+)$/s.exec(url ?? ''); return { type: 'image', source: match ? { type: 'base64', media_type: match[1], data: match[2] } : { type: 'url', url } } })
    if (row.reasoning_content) content.unshift({ type: 'thinking', thinking: row.reasoning_content, signature: row.reasoning_signature ?? '' })
    for (const call of row.tool_calls ?? []) { let input; try { input = JSON.parse(call.function.arguments || '{}') } catch { fail('COMMANDCODE_TOOL_ARGUMENTS_INVALID') }; content.push({ type: 'tool_use', id: call.id, name: call.function.name, input }) }
    output.push({ role: row.role, content })
  }
  return { ...base, messages: output, system: system.join('\n\n'), max_tokens: max_completion_tokens ?? max_tokens ?? 64000, ...(tools ? { tools: tools.map(tool => ({ name: tool.function.name, description: tool.function.description ?? '', input_schema: tool.function.parameters ?? { type: 'object', properties: {} } })) } : {}), ...(tool_choice ? { tool_choice: typeof tool_choice === 'object' ? { type: 'tool', name: tool_choice.function?.name } : { type: tool_choice === 'required' ? 'any' : tool_choice } } : {}) }
}
export function responsesInput(chat) {
  const { messages, max_tokens, max_completion_tokens, stream_options, tools, reasoning_effort, tool_choice, ...base } = chat, input = []
  for (const row of messages) {
    if (row.role === 'tool') { input.push({ type: 'function_call_output', call_id: row.tool_call_id, output: textOf(row.content) }); continue }
    if (row.content) input.push({ role: row.role, content: typeof row.content === 'string' ? row.content : row.content.map(part => part.type === 'image_url' ? { type: 'input_image', image_url: typeof part.image_url === 'string' ? part.image_url : part.image_url?.url } : { type: row.role === 'assistant' ? 'output_text' : 'input_text', text: part.text ?? '' }) })
    for (const call of row.tool_calls ?? []) input.push({ type: 'function_call', call_id: call.id, name: call.function.name, arguments: call.function.arguments })
  }
  // MUSE Responses refuses non-empty tools with tool_choice "none" (magpie commandcode 0.1.32);
  // keep tool_choice and the history, drop only tools. An "off" effort reaches THINK_OFF models as
  // reasoning.effort "off" (0.1.34); normalizeChat has already removed it for every other model.
  const muse = /^meta\/muse-/.test(String(chat.model ?? '')), dropTools = muse && tool_choice === 'none' && Array.isArray(tools) && tools.length > 0
  return { ...base, input, ...(max_completion_tokens ?? max_tokens ? { max_output_tokens: max_completion_tokens ?? max_tokens } : {}), ...(tools && !dropTools ? { tools: tools.map(tool => ({ type: 'function', ...tool.function })) } : {}), ...(reasoning_effort && reasoning_effort !== 'none' ? { reasoning: { effort: reasoning_effort } } : {}), ...(tool_choice ? { tool_choice: record(tool_choice) ? { type: 'function', name: tool_choice.function?.name } : tool_choice } : {}) }
}
// responsesBody applies the Provider API's Responses rules to a final Responses body (magpie 0.1.34):
// reasoning.effort none/off is "off" for THINK_OFF models and left out for any other, function tools'
// parameters go through googleSchema (Google models) and noSurrogatePatterns, and MUSE tools are
// dropped when tool_choice is "none" (0.1.32). The same object comes back when nothing changes.
export function responsesBody(body) {
  if (!record(body)) return body
  let out = body; const model = String(body.model ?? '')
  const effort = body.reasoning?.effort
  if ((effort === 'none' || effort === 'off') && !(effort === 'off' && THINK_OFF.has(model))) {
    const reasoning = { ...body.reasoning }
    if (THINK_OFF.has(model)) reasoning.effort = 'off'
    else delete reasoning.effort
    out = { ...out, reasoning }
  }
  if (Array.isArray(body.tools)) {
    const google = /^google\/|(?:^|\/)gemini/i.test(model)
    let changed = false
    const tools = body.tools.map(tool => {
      if (tool?.type !== 'function') return tool
      const p = tool.parameters, g = noSurrogatePatterns(google ? googleSchema(p) : p)
      if (g === p) return tool
      changed = true
      return { ...tool, parameters: g }
    })
    if (changed) out = { ...out, tools }
  }
  if (out.tool_choice === 'none' && Array.isArray(out.tools) && out.tools.length && /^meta\/muse-/.test(model)) { out = { ...out }; delete out.tools }
  return out
}
export function goBody(chat, metadata = {}, now = Date.now()) {
  const names = new Map(), messages = [], system = [], tools = (chat.tools ?? []).filter(tool => tool.type === 'function').map(tool => ({ name: tool.function.name, description: tool.function.description ?? '', input_schema: tool.function.parameters ?? {} }))
  for (const row of chat.messages) {
    if (['system', 'developer'].includes(row.role)) { system.push(textOf(row.content)); continue }
    if (row.role === 'tool') { const result = { type: 'tool-result', toolCallId: row.tool_call_id, toolName: names.get(row.tool_call_id) || 'unknown', output: { type: 'text', value: textOf(row.content) } }; if (messages.at(-1)?.role === 'tool') messages.at(-1).content.push(result); else messages.push({ role: 'tool', content: [result] }); continue }
    const content = []; if (row.reasoning_content ?? row.reasoning) content.push({ type: 'reasoning', text: row.reasoning_content ?? row.reasoning }); const text = textOf(row.content); if (text) content.push({ type: 'text', text })
    for (const part of Array.isArray(row.content) ? row.content : []) if (part.type === 'image_url') { const image = typeof part.image_url === 'string' ? part.image_url : part.image_url?.url; content.push({ type: 'image', image, ...(/^data:([^;,]+)/.exec(image ?? '') ? { mimeType: /^data:([^;,]+)/.exec(image)[1] } : {}) }) }
    for (const call of row.tool_calls ?? []) { let input; try { input = JSON.parse(call.function.arguments || '{}') } catch { fail('COMMANDCODE_TOOL_ARGUMENTS_INVALID') }; names.set(call.id, call.function.name); content.push({ type: 'tool-call', toolCallId: call.id, toolName: call.function.name, input }) }
    if (content.length) messages.push({ role: row.role === 'assistant' ? 'assistant' : 'user', content })
  }
  const levels = GO_MODELS.find(model => model.id === chat.model)?.efforts ?? [], rank = ['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra']; let effort = chat.reasoning_effort
  if (effort === 'ultra' && !levels.includes(effort)) effort = 'max'
  if (effort && levels.length && !levels.includes(effort) && !['none', 'off'].includes(effort)) effort = [...levels].filter(value => value !== 'none').sort((a, b) => Math.abs(rank.indexOf(a) - rank.indexOf(effort)) - Math.abs(rank.indexOf(b) - rank.indexOf(effort)) || rank.indexOf(b) - rank.indexOf(a))[0]
  const max = chat.max_completion_tokens ?? chat.max_tokens ?? 64000; if (!Number.isSafeInteger(max) || max < 1) fail('COMMANDCODE_MAX_TOKENS_INVALID')
  return { config: { workingDir: typeof metadata.workingDir === 'string' ? metadata.workingDir.slice(0, 4096) : '.', date: new Date(now).toISOString().slice(0, 10), environment: metadata.environment ?? 'ofm', structure: [], isGitRepo: metadata.isGitRepo === true, currentBranch: '', mainBranch: '', gitStatus: '', recentCommits: [] }, memory: null, taste: null, skills: null, permissionMode: 'standard', params: { model: chat.model, messages, tools, system: system.join('\n\n'), max_tokens: Math.min(max, 200000), stream: true, ...(typeof chat.temperature === 'number' ? { temperature: chat.temperature } : {}), ...(effort && !['none', 'off'].includes(effort) ? { reasoning_effort: effort } : {}) } }
}
const NATIVE_WIRES = ['openai-chat', 'openai-responses', 'anthropic-messages']
// servedWires are the APIs a model is listed on (commandcode 0.1.34); a hand-built request without
// them keeps its single wire, or its family's default. A Go plan is always served by /v1/generate.
export function servedWiresOfMetadata(metadata, model) {
  if (metadata.commandcodePlan === 'Go') return ['commandcode-go']
  const listed = Array.isArray(metadata.servedWires) ? metadata.servedWires.filter(wire => NATIVE_WIRES.includes(wire)) : []
  if (listed.length) return listed
  return [typeof metadata.wire === 'string' && metadata.wire ? metadata.wire : /(?:^|\/)claude/.test(model) ? 'anthropic-messages' : 'openai-chat']
}
export function prepareRequest(request, context = {}) {
  if (scope(request?.accountRef) !== scope(context.accountRef)) fail('COMMANDCODE_ACCOUNT_SCOPE_MISMATCH')
  if (context.signal?.aborted) fail('CANCELLED'); if (!record(request.input)) fail('COMMANDCODE_INPUT_INVALID')
  for (const key of ['url', 'baseURL', 'baseUrl', 'headers', 'authorization', 'apiKey', '_ofm']) if (key in request.input) fail('COMMANDCODE_PARAMETER_DENIED')
  const model = String(request.modelId ?? '').replace(new RegExp('^' + PROVIDER + '/'), ''), metadata = request.extensions?.ofmModelMetadata ?? {}, served = servedWiresOfMetadata(metadata, model)
  if (!/^[A-Za-z0-9][A-Za-z0-9._:/+-]{0,220}$/.test(model)) fail('COMMANDCODE_MODEL_INVALID')
  if (model === JEV && request.kind !== 'decision' || model !== JEV && request.kind === 'decision') fail('COMMANDCODE_DECISION_ONLY')
  let wire = served[0]
  if (request.kind === 'chat') wire = served.includes('openai-chat') ? 'openai-chat' : served[0]
  else if (request.kind === 'messages') { if (!served.includes('anthropic-messages')) fail('COMMANDCODE_MODEL_PROTOCOL_UNSUPPORTED'); wire = 'anthropic-messages' }
  else if (request.kind === 'responses') { if (!served.includes('openai-responses')) fail('COMMANDCODE_MODEL_PROTOCOL_UNSUPPORTED'); wire = 'openai-responses' }
  else if (request.kind !== 'decision') fail('COMMANDCODE_MODEL_PROTOCOL_UNSUPPORTED')
  let body, route, responseProtocol
  if (request.kind === 'decision') { if (!Object.hasOwn(request.input, 'state') || !Array.isArray(request.input.questions)) fail('COMMANDCODE_DECISION_INPUT_INVALID'); body = { ...clone(request.input), model }; route = '/systemone'; responseProtocol = 'json' }
  else if (request.kind === 'chat') {
    const chat = normalizeChat(request.input, model, metadata.reasoningReplay === true)
    if (wire === 'commandcode-go') { body = goBody(chat, metadata); route = null }
    else if (wire === 'anthropic-messages') { body = anthropicInput(chat); route = '/messages' }
    else if (wire === 'openai-responses') { body = responsesBody(responsesInput(chat)); route = '/responses' }
    else { body = chat; route = '/chat/completions' }
    responseProtocol = wire
  } else {
    const native = { ...clone(request.input), model, stream: true }
    body = wire === 'openai-responses' ? responsesBody(native) : native
    route = wire === 'anthropic-messages' ? '/messages' : '/responses'; responseProtocol = wire
  }
  // The internal hint carries the conversation session to the host signer, which turns it into
  // the per-account CommandCode-Session-Id and strips the hint before anything is sent upstream.
  const session = typeof request.sessionId === 'string' ? request.sessionId.trim().slice(0, 256) : ''
  return { requestId: request.requestId, transport: request.kind === 'decision' ? 'http' : wire === 'commandcode-go' ? 'ndjson' : 'sse', url: route === null ? API + '/v1/generate' : BASE + route, method: 'POST', body, credentialRef: clone(request.extensions?.ofmCredentialRef), responseProtocol, ...(session ? { headers: { 'x-ofm-commandcode-session': session } } : {}) }
}
