export const ID = 'gemini-web'
export const VERSION = '1.1.1'
export const APP = 'https://gemini.google.com'
export const GENERATE_PATH = '/_/BardChatUi/data/assistant.lamda.BardFrontendService/StreamGenerate'
export const MODELS_PATH = '/_/BardChatUi/data/batchexecute'
export const MAX_PROMPT = 600000
export const fail = code => { throw Object.assign(new Error(code), { code }) }
export const scope = ref => { if (ref?.packageId !== ID || ref?.providerId !== ID || typeof ref.accountId !== 'string' || !ref.accountId) fail('GEMINI_WEB_SCOPE_INVALID') }
export function pageTokens(html) {
  if (typeof html !== 'string') fail('GEMINI_WEB_PAGE_INVALID')
  const read = key => html.match(new RegExp(`"${key}"\\s*:\\s*"([^"\\r\\n]*)"`))?.[1] ?? ''
  const result = { at: read('SNlM0e'), build: read('cfb2h'), session: read('FdrFJe') }
  if (!result.build) fail('GEMINI_WEB_PAGE_CHANGED')
  return result
}
export function pickerModels(raw) {
  const result = new Map()
  for (const line of String(raw).split('\n')) {
    if (!line.trimStart().startsWith('[')) continue
    let rows; try { rows = JSON.parse(line) } catch { continue }
    if (!Array.isArray(rows)) continue
    for (const item of rows) {
      if (item?.[0] !== 'wrb.fr' || item[1] !== 'otAQ7b' || typeof item[2] !== 'string') continue
      let payload; try { payload = JSON.parse(item[2]) } catch { continue }
      for (const entry of Array.isArray(payload?.[15]) ? payload[15] : []) {
        if (!Array.isArray(entry) || !/^[a-f0-9]{16}$/.test(entry[0]) || typeof entry[1] !== 'string' || !entry[1].trim()) continue
        const id = 'gemini-' + entry[1].toLowerCase().replace(/^gemini\s*/, '').replace(/[^a-z0-9.]+/g, '-').replace(/^-+|-+$/g, '')
        if (!result.has(id)) result.set(id, { id, name: entry[1], hex: entry[0], mode: Number.isInteger(entry[17]) ? entry[17] : 1 })
      }
    }
  }
  return [...result.values()]
}
export function describeModels(rows, accountRef) {
  scope(accountRef)
  return [{ id: 'gemini-auto', name: 'Auto', hex: '' }, ...rows.filter(row => row.id !== 'gemini-auto')].map(row => ({ id: `${ID}/${row.id}`, upstreamId: row.id, name: row.name, providerId: ID, accountRef: structuredClone(accountRef), wire: 'openai-chat', operationKinds: ['chat'], contextWindow: null, maxOutput: null, inputModalities: ['text'], outputModalities: ['text'], tools: true, pricing: null, source: { version: VERSION, source: row.hex ? 'Gemini account picker otAQ7b' : 'Gemini web automatic selection', verifiedAt: null }, extensions: { toolMode: 'prompt-emulated', quota: 'not-exposed', temporaryChat: true } }))
}
function content(value) {
  if (value === null || value === undefined) return ''
  if (typeof value === 'string') return value
  if (!Array.isArray(value)) fail('GEMINI_WEB_CONTENT_INVALID')
  return value.map(part => {
    if (typeof part === 'string') return part
    if (['text', 'input_text', 'output_text'].includes(part?.type) && typeof part.text === 'string') return part.text
    // Magpie 0.2.18 (plugins#2852): a part that cannot be uploaded is marked where
    // it stood instead of dropping the whole turn; the native HTTP path has no
    // upload port, so the marker is what the model is told about the attachment.
    if (['image_url', 'input_image', 'image'].includes(part?.type)) return '[image omitted: only text reaches this model]'
    if (['file', 'input_file'].includes(part?.type)) return '[file omitted: only text reaches this model]'
    fail('GEMINI_WEB_TEXT_ONLY')
  }).join('')
}
export function promptOf(body) {
  if (!Array.isArray(body?.messages) || !body.messages.length) fail('GEMINI_WEB_MESSAGES_REQUIRED')
  const tools = Array.isArray(body.tools) ? body.tools.map(row => row.function ?? row) : []
  if (tools.some(row => typeof row?.name !== 'string' || !/^[A-Za-z_][A-Za-z0-9_.:-]{0,127}$/.test(row.name))) fail('GEMINI_WEB_TOOL_INVALID')
  const enabled = body.tool_choice !== 'none' ? tools : []
  const out = ['You are answering for a client. Write only the next assistant turn. You cannot execute the client tools yourself.']
  if (enabled.length) {
    out.push('Client tools: ' + JSON.stringify(enabled.map(row => ({ name: row.name, description: row.description ?? '', parameters: row.parameters ?? {} }))))
    out.push('To call a client tool, output <tool_call>{"name":"tool_name","arguments":{}}</tool_call>. The client executes it and returns a tool result. Do not claim to have executed it. Use ordinary text when no tool is needed.')
    const forced = body.tool_choice?.function?.name ?? body.tool_choice?.name
    if (forced) { if (!enabled.some(row => row.name === forced)) fail('GEMINI_WEB_TOOL_CHOICE_INVALID'); out.push(`Call the client tool ${forced} now.`) }
    else if (body.tool_choice === 'required') out.push('Call at least one of the client tools now.')
  }
  if (['json_object', 'json_schema'].includes(body.response_format?.type)) out.push('Return one JSON value.' + (body.response_format.json_schema?.schema ? ' Schema: ' + JSON.stringify(body.response_format.json_schema.schema) : ''))
  for (const message of body.messages) {
    if (!['system', 'developer', 'user', 'assistant', 'tool'].includes(message?.role)) fail('GEMINI_WEB_ROLE_INVALID')
    const calls = (message.tool_calls ?? []).map(row => `<tool_call>${JSON.stringify({ name: row.function?.name, arguments: row.function?.arguments ?? {} })}</tool_call>`).join('\n')
    out.push(`[${message.role}${message.tool_call_id ? ':' + message.tool_call_id : ''}]\n${content(message.content)}${calls ? '\n' + calls : ''}`)
  }
  const prompt = out.join('\n\n')
  if (prompt.length > MAX_PROMPT) fail('GEMINI_WEB_CONTEXT_TOO_LARGE')
  return { prompt, tools: enabled.map(row => row.name) }
}
export function prepareRequest(request, context) {
  scope(context?.accountRef); scope(request?.accountRef)
  if (request.accountRef.accountId !== context.accountRef.accountId) fail('GEMINI_WEB_SCOPE_MISMATCH')
  if (context.signal?.aborted) fail('CANCELLED')
  if (request.kind !== 'chat') fail('GEMINI_WEB_OPERATION_UNSUPPORTED')
  if (!request.input || typeof request.input !== 'object' || Array.isArray(request.input)) fail('GEMINI_WEB_INPUT_INVALID')
  for (const key of ['headers', 'cookie', 'url', 'baseURL', 'session', 'at', 'bl', 'sid', 'profile']) if (key in request.input) fail('GEMINI_WEB_PARAMETER_DENIED')
  const model = request.modelId?.replace(/^gemini-web\//, '')
  if (typeof model !== 'string' || !/^gemini-[a-z0-9.-]{1,120}$/.test(model)) fail('GEMINI_WEB_MODEL_INVALID')
  if (!request.extensions?.ofmCredentialRef) fail('GEMINI_WEB_CREDENTIAL_REFERENCE_REQUIRED')
  return { requestId: request.requestId, transport: 'sse', url: APP + GENERATE_PATH, method: 'POST', body: { ...promptOf(request.input), model, ofmRequestId: request.requestId }, credentialRef: request.extensions.ofmCredentialRef, responseProtocol: 'openai-chat' }
}
export function innerRequest(prompt, model, uuid) {
  const slots = Array(99).fill(null)
  for (const [key, value] of Object.entries({ 0: [prompt, 0, null, null, null, null, 0], 1: ['en'], 2: ['', '', '', null, null, null, null, null, null, ''], 6: [0], 7: 1, 10: 1, 11: 0, 17: [[0]], 18: 0, 27: 1, 30: [4], 41: [1], 45: 1, 53: 0, 59: uuid, 61: [], 68: 1 })) slots[key] = value
  if (model?.hex === '95a4c0abcba24364') for (const [key, value] of Object.entries({ 6: [1], 30: [], 49: 40, 68: 2, 83: 1, 91: 1, 96: 1, 98: 1 })) slots[key] = value
  return slots
}
export function modelHeader(model, uuid) { return model?.hex ? JSON.stringify([1, null, null, null, model.hex, null, null, 0, [4, 5, 6, 8], null, null, 1, null, null, model.mode ?? 1, 1, uuid]) : null }
const OPEN = '<tool_call>'
function heldAt(text) {
  const at = text.indexOf(OPEN)
  if (at >= 0) return at
  for (let n = Math.min(OPEN.length - 1, text.length); n > 0; n--) if (OPEN.startsWith(text.slice(-n))) return text.length - n
  return text.length
}
const MAX_BRACKET_FIXES = 6
const TAIL_JUNK = /^(?:\s|<[^<>\s]{0,48}>|<[^<>\s]{0,48}$|[^<>\s\]}\x60]{1,48}>|[\]}]|\x60\x60\x60)*$/
// repairJson mends bounded slips in a text-form tool call (Magpie 0.2.14,
// plugins#2789): at most MAX_BRACKET_FIXES bracket fixes, invalid JSON
// backslash escapes kept as literal backslashes, raw control chars inside
// strings escaped, and trailing closing-tag fragments / stray brackets dropped.
// Never closes a reply cut inside a string, a key, a comma or arguments.
function repairJson(text) {
  const s = String(text ?? '').trim().replace(/^\x60\x60\x60(?:json)?\s*/i, '').replace(/\s*\x60\x60\x60$/, '')
  if (s[0] !== '{' && s[0] !== '[') return null
  let out = '', stack = [], inString = false, fixes = 0, i = 0, closed = false
  for (; i < s.length; i++) {
    const ch = s[i]
    if (inString) {
      if (ch === '\\') {
        const n = s[i + 1]
        if (n === undefined) return { cut: true }
        if ('"\\/bfnrt'.includes(n)) { out += ch + n; i++ }
        else if (n === 'u' && /^[0-9a-fA-F]{4}$/.test(s.slice(i + 2, i + 6))) { out += s.slice(i, i + 6); i += 5 }
        else out += '\\\\'
        continue
      }
      if (ch === '"') inString = false
      else if (ch < ' ') { out += ch === '\n' ? '\\n' : ch === '\r' ? '\\r' : ch === '\t' ? '\\t' : '\\u' + ch.charCodeAt(0).toString(16).padStart(4, '0'); continue }
      out += ch
      continue
    }
    if (ch === '"') { inString = true; out += ch; continue }
    if (ch === '{' || ch === '[') { stack.push(ch === '{' ? '}' : ']'); out += ch; continue }
    if (ch === '}' || ch === ']') {
      if (stack.at(-1) !== ch) {
        if (++fixes > MAX_BRACKET_FIXES) return null
        const under = stack.lastIndexOf(ch)
        if (under === -1) continue
        while (stack.length > under + 1) out += stack.pop()
      }
      stack.pop(); out += ch
      if (!stack.length) { closed = true; break }
      continue
    }
    if (ch === '<' || ch === '\x60') { if (TAIL_JUNK.test(s.slice(i))) break }
    out += ch
  }
  if (inString) return { cut: true }
  if (closed) {
    if (!TAIL_JUNK.test(s.slice(i + 1))) return null
    let value; try { value = JSON.parse(out) } catch { return null }
    return value == null ? null : { value, closed: false }
  }
  const callDepth = s[0] === '[' ? 2 : 1
  if (!/(?:["}\]\d]|true|false|null)\s*$/.test(out) || stack.length > callDepth || fixes + stack.length > MAX_BRACKET_FIXES) return { cut: true }
  let value; try { value = JSON.parse(out + stack.reverse().join('')) } catch { return { cut: true } }
  return value == null ? { cut: true } : { value, closed: true }
}
function readToolCall(raw, allowed) {
  let item
  try { item = JSON.parse(raw) } catch { const mended = repairJson(raw); if (!mended || !mended.value) return null; item = mended.value }
  const fn = item?.function ?? item, name = fn?.name
  if (typeof name !== 'string' || !allowed.includes(name)) return null
  let args = fn.arguments ?? {}
  if (typeof args === 'string') { try { args = JSON.parse(args) } catch { return null } }
  if (!args || typeof args !== 'object' || Array.isArray(args)) return null
  return { name, args }
}
function splitTools(text, allowed, requestId) {
  let index = 0
  const calls = [], output = text.replace(/<tool_call>([\s\S]*?)(?:<\/tool_call>|$)/g, (whole, raw) => {
    const call = readToolCall(raw, allowed)
    if (!call) return whole
    const name = call.name, args = call.args
    calls.push({ index, id: `call_${requestId}_${index++}`, type: 'function', function: { name, arguments: JSON.stringify(args) } }); return ''
  })
  return { text: output, calls }
}
/** Decode only Google's proprietary cumulative frames, emitting standard SSE. */
export async function* transformFrames(source, { signal, requestId = 'gemini', tools = [] } = {}) {
  const decoder = new TextDecoder(), encoder = new TextEncoder(); let buffer = '', answer = '', thinking = '', sentText = '', sentThinking = '', done = false, hadContent = false
  const event = (delta, finish = null) => encoder.encode(`data: ${JSON.stringify({ id: requestId, object: 'chat.completion.chunk', choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`)
  const lineEvents = line => {
    const result = []
    if (!line.trimStart().startsWith('[')) return result
    let rows; try { rows = JSON.parse(line) } catch { fail('GEMINI_WEB_FRAME_INVALID') }
    for (const row of rows) {
      if (row?.[0] !== 'wrb.fr') continue
      if (typeof row[2] !== 'string') { if (Array.isArray(row[5])) fail('GEMINI_WEB_UPSTREAM_REFUSED'); continue }
      let payload; try { payload = JSON.parse(row[2]) } catch { fail('GEMINI_WEB_FRAME_INVALID') }
      if (payload?.[2]?.['46']) done = true
      const candidate = payload?.[4]?.[0], current = candidate?.[1]?.[0], reason = candidate?.[37]?.[0]?.[0]
      if (typeof current === 'string') { answer = current.replace(/```(?:python|javascript|text)\?code_(?:reference|stdout)&code_event_index=\d+\n[\s\S]*?```\n?/g, ''); hadContent = true }
      if (typeof reason === 'string') thinking = reason
      const safe = answer.slice(0, heldAt(answer))
      if (!safe.startsWith(sentText) || !thinking.startsWith(sentThinking)) fail('GEMINI_WEB_STREAM_REWRITE')
      if (safe.length > sentText.length) { result.push(event({ content: safe.slice(sentText.length) })); sentText = safe }
      if (thinking.length > sentThinking.length) { result.push(event({ reasoning_content: thinking.slice(sentThinking.length) })); sentThinking = thinking }
    }
    return result
  }
  for await (const chunk of source) {
    if (signal?.aborted) fail('CANCELLED')
    buffer += decoder.decode(chunk, { stream: true })
    let end; while ((end = buffer.indexOf('\n')) >= 0) { const line = buffer.slice(0, end); buffer = buffer.slice(end + 1); if (line.length > 4 * 1024 * 1024) fail('GEMINI_WEB_FRAME_TOO_LARGE'); for (const value of lineEvents(line)) yield value }
    if (buffer.length > 4 * 1024 * 1024) fail('GEMINI_WEB_FRAME_TOO_LARGE')
  }
  buffer += decoder.decode(); if (buffer.trim()) for (const value of lineEvents(buffer)) yield value
  if (!hadContent) fail('GEMINI_WEB_EMPTY_RESPONSE')
  if (!done) fail('GEMINI_WEB_INCOMPLETE_RESPONSE')
  const parsed = splitTools(answer.slice(sentText.length), tools, requestId)
  if (parsed.text) yield event({ content: parsed.text })
  if (parsed.calls.length) yield event({ tool_calls: parsed.calls })
  yield event({}, parsed.calls.length ? 'tool_calls' : 'stop')
  yield encoder.encode('data: [DONE]\n\n')
}
