export const PACKAGE = 'joycode'
export const VERSION = '0.2.15'
export const ORIGIN = 'https://api-ai.jd.com'
export const FUNCTION_IDS = Object.freeze({ chat: 'chat_completions', responses: 'responses_completions', messages: 'anthropic_completions' })
const wires = { chat: 'openai-chat', responses: 'openai-responses', messages: 'anthropic-messages' }
const fail = code => { throw Object.assign(new Error(code), { code }) }
const record = value => value !== null && typeof value === 'object' && !Array.isArray(value)
const positive = value => Number.isFinite(value) && value > 0 ? value : null
const amount = value => Number.isFinite(value) && value >= 0 ? value : null
const extOf = row => { try { return typeof row.extJson === 'string' ? JSON.parse(row.extJson) : row.extJson ?? {} } catch { return {} } }
// Context windows verified against the live gateway. A catalogue value below the verified one
// is raised to it, and the -1017/-agent id ships 1,048,576 while 500,000 is the input that
// actually completed on it; declaring a million there grows a session into a TPM rejection.
const VERIFIED_CONTEXT_LIMITS = new Map([
  ['GPT-6 Astra', 900000],
  ['GPT-6.1 Sol', 900000],
  ['GLM-5.3', 900000],
  ['DeepSeek-V4.1-Flash', 1000000],
  ['DeepSeek-V4.1-Flash-1017-agent', 500000],
])
export function scope(ref) { if (ref?.packageId !== PACKAGE || ref?.providerId !== PACKAGE || typeof ref.accountId !== 'string' || !ref.accountId) fail('JOYCODE_SCOPE_INVALID') }
export const contextLimitOf = upstreamId => VERIFIED_CONTEXT_LIMITS.get(upstreamId) ?? null
export function endpoint(functionId) { return `${ORIGIN}/api?functionId=${encodeURIComponent(functionId)}` }
function multiplier(value) {
  if (typeof value === 'number') return amount(value)
  return typeof value === 'string' && /^\d+(?:\.\d+)?\s*[x×]?$/i.test(value.trim()) ? amount(Number(value.replace(/[x×]/i, '').trim())) : null
}
function pricingScene(value, depth = 0) {
  if (!record(value) || depth > 5) return null
  if (Array.isArray(value.billingRates)) return value
  for (const key of ['billingRate', 'data', 'result', 'config', 'content', 'value']) { const found = pricingScene(value[key], depth + 1); if (found) return found }
  return null
}
export function parseModels(catalog, accountRef, { tenant = '', pricing = null } = {}) {
  scope(accountRef)
  if (!Array.isArray(catalog)) fail('JOYCODE_CATALOG_INVALID')
  const scene = pricingScene(pricing), rates = new Map()
  if (tenant && !(scene?.excludeTenants ?? []).some(item => typeof item === 'string' && item.trim() === tenant.trim())) {
    for (const row of scene?.billingRates ?? []) if (typeof row?.chatApiModel === 'string') rates.set(row.chatApiModel, multiplier(row.billingRate))
  }
  const seen = new Set(), result = []
  for (const row of catalog) {
    if (!record(row) || typeof row.chatApiModel !== 'string' || !row.chatApiModel || row.hidden || row.isHidden || row.modelFunctionType && !['ALL', 'chat', 'agent'].includes(row.modelFunctionType) || seen.has(row.chatApiModel)) continue
    seen.add(row.chatApiModel)
    const ext = extOf(row), adapter = ext.adapterType ?? row.adapterType
    const kind = adapter === 'anthropic' ? 'messages' : ['openai-response', 'openai-responses', 'responses'].includes(adapter) ? 'responses' : 'chat'
    const features = Array.isArray(row.features) ? row.features : [], rate = multiplier(row.billingRate) ?? rates.get(row.chatApiModel) ?? null
    const verifiedWindow = contextLimitOf(row.chatApiModel), catalogueWindow = positive(row.maxTotalTokens)
    result.push({ id: `${PACKAGE}/${row.chatApiModel}`, name: row.label || row.chatApiModel, providerId: PACKAGE, accountRef: structuredClone(accountRef), upstreamId: row.chatApiModel, wire: wires[kind], operationKinds: [kind], contextWindow: verifiedWindow ?? catalogueWindow, maxOutput: positive(row.respMaxTokens), inputModalities: features.includes('vision') ? ['text', 'image'] : ['text'], outputModalities: ['text'], tools: features.includes('function_call'), pricing: rate === null ? null : { multiplier: rate, unit: 'credits', free: rate === 0 }, source: { version: VERSION, source: 'joycode_modelList', verifiedAt: null }, extensions: { reasoning: record(ext.reasoning) ? ext.reasoning : {}, imageRequests: 'not-verified' } })
  }
  return result
}
export function prepareRequest(request, context = {}) {
  scope(context.accountRef); scope(request?.accountRef)
  if (JSON.stringify(request.accountRef) !== JSON.stringify(context.accountRef)) fail('JOYCODE_SCOPE_MISMATCH')
  if (context.signal?.aborted) fail('CANCELLED')
  const selected = { 'openai-responses': 'responses', 'anthropic-messages': 'messages' }[request.extensions?.ofmModelWire]
  const kind = request.kind === 'chat' && selected ? selected : request.kind
  if (!FUNCTION_IDS[kind] || request.protocol === 'count_tokens') fail('JOYCODE_UNSUPPORTED_OPERATION')
  if (typeof request.modelId !== 'string' || !request.modelId.trim() || request.modelId.length > 256) fail('JOYCODE_MODEL_REQUIRED')
  if (!record(request.input)) fail('JOYCODE_PARAMETER_INVALID')
  for (const key of ['userId', 'tenant', 'orgFullName', 'language', 'headers', 'url', 'baseURL', 'baseUrl', 'credential', 'ptKey', 'loginType']) if (key in request.input) fail('JOYCODE_PARAMETER_DENIED')
  let body = structuredClone(request.input); body.model = request.modelId.startsWith('joycode/') ? request.modelId.slice(8) : request.modelId
  if (!body.model) fail('JOYCODE_MODEL_REQUIRED')
  if (kind === 'responses' && Array.isArray(body.messages)) body = responsesBody(body)
  if (kind === 'messages') body = anthropicBody(body)
  if (kind === 'responses' && body.store !== true && Array.isArray(body.input)) body.input = body.input.map(item => {
    if (item?.type !== 'reasoning' || typeof item.id !== 'string' || !item.id.startsWith('rs_')) return item
    const { id, ...inline } = item; return inline
  })
  const reasoning = request.extensions?.joycodeModel?.extensions?.reasoning
  if (kind === 'chat' && record(reasoning) && reasoning.sendThinking === true && body.thinking === undefined) {
    if (body.reasoning_effort === 'none' && reasoning.toggle === true) { body.thinking = { type: 'disabled' }; delete body.reasoning_effort }
    else if (Array.isArray(reasoning.efforts) && reasoning.efforts.some(row => row?.value === body.reasoning_effort)) body.thinking = { type: 'enabled' }
  }
  if (!record(request.extensions?.ofmCredentialRef)) fail('JOYCODE_CREDENTIAL_REFERENCE_REQUIRED')
  return { requestId: request.requestId, transport: body.stream === true ? 'sse' : 'http', url: endpoint(FUNCTION_IDS[kind]), method: 'POST', headers: { 'content-type': 'application/json' }, body, credentialRef: structuredClone(request.extensions.ofmCredentialRef), responseProtocol: wires[kind] }
}
function responsesBody(body) {
  const { messages, max_tokens, max_completion_tokens, reasoning_effort, stream_options, ...result } = body
  result.input = messages.flatMap(message => {
    if (message.role === 'tool') return [{ type: 'function_call_output', call_id: message.tool_call_id, output: typeof message.content === 'string' ? message.content : JSON.stringify(message.content) }]
    const items = []
    if (message.content !== null && message.content !== undefined) items.push({ role: message.role, content: typeof message.content === 'string' ? message.content : message.content.map(part => part.type === 'text' ? { type: message.role === 'assistant' ? 'output_text' : 'input_text', text: part.text } : part.type === 'image_url' ? { type: 'input_image', image_url: part.image_url?.url, ...(part.image_url?.detail ? { detail: part.image_url.detail } : {}) } : part) })
    for (const call of message.tool_calls ?? []) items.push({ type: 'function_call', call_id: call.id, name: call.function?.name, arguments: typeof call.function?.arguments === 'string' ? call.function.arguments : JSON.stringify(call.function?.arguments ?? {}) })
    return items
  })
  if (max_tokens !== undefined || max_completion_tokens !== undefined) result.max_output_tokens = max_completion_tokens ?? max_tokens
  if (reasoning_effort !== undefined) result.reasoning = { ...(result.reasoning ?? {}), effort: reasoning_effort }
  if (Array.isArray(result.tools)) result.tools = result.tools.map(tool => tool.type === 'function' && tool.function ? { type: 'function', ...tool.function } : tool)
  if (result.tool_choice?.function?.name) result.tool_choice = { type: 'function', name: result.tool_choice.function.name }
  return result
}
function anthropicBody(body) {
  const { max_completion_tokens, max_output_tokens, reasoning_effort, stream_options, ...result } = body
  if (Array.isArray(body.messages)) {
    const system = [], messages = []
    for (const message of body.messages) {
      if (['system', 'developer'].includes(message.role)) { system.push(...(typeof message.content === 'string' ? [{ type: 'text', text: message.content }] : message.content ?? [])); continue }
      if (message.role === 'tool') { messages.push({ role: 'user', content: [{ type: 'tool_result', tool_use_id: message.tool_call_id, content: typeof message.content === 'string' ? message.content : JSON.stringify(message.content) }] }); continue }
      const content = typeof message.content === 'string' ? [{ type: 'text', text: message.content }] : (message.content ?? []).map(part => {
        if (part.type !== 'image_url') return part
        const url = part.image_url?.url
        if (typeof url !== 'string') fail('JOYCODE_PARAMETER_INVALID')
        const data = /^data:([^;]+);base64,(.+)$/s.exec(url)
        return { type: 'image', source: data ? { type: 'base64', media_type: data[1], data: data[2] } : { type: 'url', url } }
      })
      for (const call of message.tool_calls ?? []) { let input; try { input = typeof call.function?.arguments === 'string' ? JSON.parse(call.function.arguments) : call.function?.arguments ?? {} } catch { fail('JOYCODE_PARAMETER_TOOL_ARGUMENTS') }; content.push({ type: 'tool_use', id: call.id, name: call.function?.name, input }) }
      messages.push({ role: message.role, content })
    }
    result.messages = messages
    if (system.length) result.system = [...(Array.isArray(result.system) ? result.system : typeof result.system === 'string' ? [{ type: 'text', text: result.system }] : []), ...system]
  }
  if (result.max_tokens === undefined) result.max_tokens = max_completion_tokens ?? max_output_tokens ?? 4096
  if (Array.isArray(result.tools)) result.tools = result.tools.map(tool => tool.type === 'function' && tool.function ? { name: tool.function.name, ...(tool.function.description ? { description: tool.function.description } : {}), input_schema: tool.function.parameters ?? {} } : tool)
  if (result.tool_choice === 'required') result.tool_choice = { type: 'any' }
  else if (result.tool_choice === 'auto') result.tool_choice = { type: 'auto' }
  else if (result.tool_choice === 'none') result.tool_choice = { type: 'none' }
  else if (result.tool_choice?.function?.name) result.tool_choice = { type: 'tool', name: result.tool_choice.function.name }
  if (reasoning_effort !== undefined && result.output_config === undefined) result.output_config = { effort: reasoning_effort }
  return result
}
export function expiryUntil(text) {
  const match = typeof text === 'string' && (text.match(/(\d{4})\s*年\s*(\d{1,2})\s*月\s*(\d{1,2})\s*日/) ?? text.match(/(\d{4})[-/](\d{1,2})[-/](\d{1,2})/))
  if (!match) return null
  const [, y, m, d] = match.map(Number)
  return y >= 2000 && m >= 1 && m <= 12 && d >= 1 && d <= new Date(Date.UTC(y, m, 0)).getUTCDate() ? Date.UTC(y, m - 1, d, 15, 59, 59) : null
}
export function parseUsage(payload, accountRef, now = Date.now()) {
  scope(accountRef)
  const items = Array.isArray(payload?.usageItems) ? payload.usageItems : []
  const windows = items.filter(row => record(row) && typeof row.title === 'string').map((row, index) => ({ id: `bucket-${index}`, state: ['used', 'total', 'remain'].every(key => amount(row[key]) !== null) ? 'known' : 'unknown', unit: row.unit || 'credits', used: amount(row.used), limit: amount(row.total), remaining: amount(row.remain), resetsAt: null, endsAt: expiryUntil(row.expireText) }))
  const plans = [...new Set(items.map(row => row?.badge).filter(value => typeof value === 'string' && value))]
  return { accountRef: structuredClone(accountRef), fetchedAt: now, state: windows.length && windows.every(row => row.state === 'known') ? 'known' : 'unknown', windows, plan: plans.join(' / ') || null, credits: windows.length === 1 ? windows[0].remaining : null, calls: null, extensions: { bucketApplicability: 'unspecified; do not block all models' } }
}
const TERMINAL_EVENTS = new Set(['response.completed', 'response.incomplete', 'response.failed', 'error'])
function nextLineEnd(text, final) {
  for (let i = 0; i < text.length; i++) {
    if (text[i] === '\n') return i + 1
    if (text[i] === '\r') { if (i + 1 < text.length) return i + (text[i + 1] === '\n' ? 2 : 1); return final ? i + 1 : -1 }
  }
  return -1
}
/** Only remove JoyCode's extra framing layer; the shared host parses SSE/JSON. */
export async function* normalizeFraming(source, { signal, maximumLineBytes = 1024 * 1024 } = {}) {
  const decoder = new TextDecoder(), encoder = new TextEncoder()
  let pending = '', mode, frame = [], awaitingData = false, terminalSeen = false, responsesStream = false
  const tooLarge = text => encoder.encode(text).length > maximumLineBytes
  const dataOf = body => body.startsWith('data: ') ? body.slice(6) : body.slice(5)
  function* closeFrame(delimited) {
    if (!frame.length) return
    const lines = frame
    frame = []; awaitingData = false
    const data = [], names = []
    for (const entry of lines) {
      if (entry.body.startsWith('data:')) data.push(dataOf(entry.body))
      else if (entry.body.startsWith('event:')) names.push(entry.body.slice(6).trim())
    }
    const joined = data.join('\n'), eventName = names.at(-1) ?? ''
    let payload
    if (joined) { try { payload = JSON.parse(joined) } catch {} }
    const payloadType = typeof payload?.type === 'string' ? payload.type : ''
    const declared = payloadType || eventName
    if (declared.startsWith('response.')) responsesStream = true
    // A frame the stream cut before its blank line never reaches a client: SSE only delivers a frame at its separator.
    if (!delimited) return
    if (payload && payload.status === 'FAILED_RESPONSE' && payload.code !== undefined && Number(payload.code) !== 0) fail('JOYCODE_UPSTREAM_REJECTED')
    // A wrapped [DONE] never replaces a missing terminal event, but survives after one.
    if (names.length && joined === '[DONE]' && !terminalSeen && eventName !== 'done') return
    // Only a payload that parsed and carries its own type can end the response. A wrapped
    // terminal name whose data never parsed names nothing, so the frame is left out.
    if (!payloadType && TERMINAL_EVENTS.has(eventName)) {
      responsesStream = true
      if (lines.some(entry => entry.wrapped)) return
    }
    if (TERMINAL_EVENTS.has(payloadType)) terminalSeen = true
    yield encoder.encode(lines.map(entry => entry.text).join(''))
  }
  function* processLine(rawLine) {
    if (tooLarge(rawLine)) fail('JOYCODE_FRAME_TOO_LARGE')
    const ending = rawLine.endsWith('\r\n') ? '\r\n' : rawLine.endsWith('\n') ? '\n' : rawLine.endsWith('\r') ? '\r' : ''
    const body = ending ? rawLine.slice(0, -ending.length) : rawLine
    // Heartbeats stand alone and must not wait for data.
    if (body.startsWith(':') && ending && (awaitingData || !frame.length)) { yield encoder.encode(rawLine); return }
    if (body.startsWith('data: event: ')) {
      const name = 'event: ' + body.slice(13)
      awaitingData = true
      frame.push({ text: name + ending, body: name, ending, wrapped: true })
      return
    }
    // The unwrapped event name is followed by a blank line of its own; hold that separator so name and data leave as one event.
    if (!body && awaitingData && !frame.some(entry => entry.body.startsWith('data:'))) return
    const normalized = body.startsWith('data: data: ') ? 'data: ' + body.slice(12) : body
    frame.push({ text: normalized + ending, body: normalized, ending })
    if (body) return
    yield* closeFrame(true)
  }
  for await (const chunk of source) {
    if (signal?.aborted) fail('CANCELLED')
    pending += typeof chunk === 'string' ? chunk : decoder.decode(chunk, { stream: true })
    if (!mode && pending.trim()) mode = pending.trimStart().startsWith('{') ? 'json' : 'sse'
    if (mode === 'json') { if (tooLarge(pending)) fail('JOYCODE_FRAME_TOO_LARGE'); continue }
    let end
    while ((end = nextLineEnd(pending, false)) !== -1) {
      if (signal?.aborted) fail('CANCELLED')
      const raw = pending.slice(0, end); pending = pending.slice(end)
      yield* processLine(raw)
    }
    if (tooLarge(pending)) fail('JOYCODE_FRAME_TOO_LARGE')
  }
  if (signal?.aborted) fail('CANCELLED')
  pending += decoder.decode()
  if (mode === 'json') {
    let value
    try { value = JSON.parse(pending) } catch { fail('JOYCODE_RESPONSE_INVALID') }
    if (value?.error || value?.code !== undefined && Number(value.code) !== 0) fail('JOYCODE_UPSTREAM_REJECTED')
    if (pending) yield encoder.encode(pending)
    return
  }
  let end
  while ((end = nextLineEnd(pending, true)) !== -1) { const raw = pending.slice(0, end); pending = pending.slice(end); yield* processLine(raw) }
  if (pending) yield* processLine(pending)
  if (frame.length) yield* closeFrame(false)
  if (responsesStream && !terminalSeen) fail('JOYCODE_INCOMPLETE_RESPONSE')
}
