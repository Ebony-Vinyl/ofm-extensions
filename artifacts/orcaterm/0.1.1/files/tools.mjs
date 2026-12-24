// Tool calls written as text, adapted for this OFM package from magpie-community/plugins@545c080a
// packages/orcaterm (MIT). OrcaTerm's chat takes no tool definitions, so the tools a request declares
// travel as instructions in the prompt, and a call the model writes back in that shape is lifted out
// of the reply as a real tool call (upstream plugins#2065, #2788). A tool action envelope from the
// client's own protocol is refused instead of being relayed as the answer (upstream #1368).

const record = value => value !== null && typeof value === 'object' && !Array.isArray(value)
const fail = code => { throw Object.assign(new Error('ORCATERM_' + code), { code: 'ORCATERM_' + code }) }
const HOLD = 48
const FENCE = String.fromCharCode(96, 96, 96)

export function normalizeToolChoice(toolChoice) {
  if (toolChoice === undefined || toolChoice === null) return { mode: 'auto' }
  if (typeof toolChoice === 'string') {
    if (toolChoice === 'none') return { mode: 'none' }
    if (toolChoice === 'required' || toolChoice === 'any') return { mode: 'required' }
    return { mode: 'auto' }
  }
  if (typeof toolChoice === 'object') {
    const type = toolChoice.type || 'auto'
    if (type === 'none') return { mode: 'none' }
    if (type === 'required' || type === 'any') return { mode: 'required' }
    if (type === 'tool' || type === 'function') {
      const name = toolChoice.name || toolChoice.function?.name || ''
      return name ? { mode: 'named', name } : { mode: 'required' }
    }
  }
  return { mode: 'auto' }
}
export function toolNameOf(tool) { return tool?.function?.name || tool?.name || '' }
export function toolParamsOf(tool) { return tool?.function?.parameters || tool?.input_schema || tool?.parameters || {} }
export function toolsOf(body) {
  const tools = Array.isArray(body?.tools) ? body.tools.filter(tool => toolNameOf(tool)) : []
  if (!tools.length) return null
  if (normalizeToolChoice(body?.tool_choice).mode === 'none') return null
  return { tools, toolChoice: body?.tool_choice }
}
function summarizeTool(tool) {
  const schema = toolParamsOf(tool)
  const props = record(schema?.properties) ? schema.properties : {}
  const required = new Set(Array.isArray(schema?.required) ? schema.required : [])
  const names = Object.keys(props).slice(0, 16)
  const params = names.length ? 'args: ' + names.map(name => name + ': ' + (props[name]?.type ?? '?') + (required.has(name) ? '*' : '')).join(', ') : 'args: object'
  const desc = String(tool?.function?.description || tool?.description || '').replace(/\s+/g, ' ').trim()
  return '- ' + toolNameOf(tool) + ': ' + (desc ? desc.slice(0, 160) : 'No description') + ' (' + params + ')'
}
export const CALL_SHAPE = '{"tool_calls":[{"name":"ToolName","arguments":{"arg":"value"}}]}'
export function toolInstruction({ tools, toolChoice }) {
  const choice = normalizeToolChoice(toolChoice)
  const lines = [
    'You can call the tools listed below. They are not yours to run: the caller runs a call and sends back its result.',
    'To call tools, write exactly one JSON object on a line of its own, in this shape, and nothing after it:',
    CALL_SHAPE,
    'Several calls go in the one tool_calls array. Required arguments are marked with *.',
    'Never say that you ran, read, searched or changed anything unless you called a tool for it and saw its result.',
  ]
  if (choice.mode === 'required') lines.push('This turn must call a tool.')
  else if (choice.mode === 'named') lines.push('This turn must call the tool "' + choice.name + '", and only that tool.')
  else lines.push('When no tool is needed, answer normally.')
  lines.push('Available tools:', ...tools.map(summarizeTool))
  return lines.join('\n')
}
export function callText(calls) {
  return JSON.stringify({ tool_calls: calls.map(call => {
    const name = call?.function?.name || call?.name || 'tool'
    const args = call?.function?.arguments ?? call?.arguments ?? '{}'
    const parsed = typeof args === 'string' ? (parseLoose(args) ?? args) : args
    return { name, arguments: parsed }
  }) })
}
export function isToolActionEnvelope(obj) {
  if (!record(obj)) return false
  if (obj.action !== 'review') return false
  if (typeof (obj.taskCompletion ?? obj.TaskCompletion) === 'string') return false
  if (!Object.keys(obj).some(key => key.startsWith('ph_'))) return false
  const tool = obj.tool
  return Boolean(record(tool) && tool.type === 'mcp' && typeof tool.name === 'string')
}
function parseLoose(text) {
  const clean = value => value.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, ch => '\\u' + ch.charCodeAt(0).toString(16).padStart(4, '0'))
  const attempts = [text, text.replace(/,\s*([}\]])/g, '$1'), clean(text), clean(text).replace(/,\s*([}\]])/g, '$1')]
  for (const attempt of attempts) { try { return JSON.parse(attempt) } catch {} }
  return undefined
}
function objectEnd(text, from) {
  let depth = 0, inString = false, escaped = false
  for (let i = from; i < text.length; i++) {
    const ch = text[i]
    if (inString) { if (escaped) escaped = false; else if (ch === '\\') escaped = true; else if (ch === '"') inString = false; continue }
    if (ch === '"') { inString = true; continue }
    if (ch === '{') depth++
    else if (ch === '}') { depth--; if (depth === 0) return i }
  }
  return -1
}
function closeParen(text, from) {
  let depth = 0, inString = false, escaped = false
  for (let i = from; i < text.length; i++) {
    const ch = text[i]
    if (inString) { if (escaped) escaped = false; else if (ch === '\\') escaped = true; else if (ch === '"') inString = false; continue }
    if (ch === '"') { inString = true; continue }
    if (ch === '(') depth++
    else if (ch === ')') { depth--; if (depth === 0) return i }
  }
  return -1
}
function fenceStartBefore(text, idx) {
  const head = text.slice(0, idx).replace(/\s+$/, '')
  for (const open of [FENCE + 'json', FENCE]) {
    if (head.endsWith(open) && (head.length === open.length || head[head.length - open.length - 1] === '\n')) return head.length - open.length
  }
  return idx
}
function resolveToolName(rawName, tools) {
  const wanted = String(rawName ?? '').trim().replace(/^functions\./i, '')
  if (!wanted) return ''
  const lower = wanted.toLowerCase()
  const hit = tools.find(tool => toolNameOf(tool) === wanted) || tools.find(tool => toolNameOf(tool).toLowerCase() === lower)
  return hit ? toolNameOf(hit) : ''
}
function missesRequired(name, args, tools) {
  const tool = tools.find(row => toolNameOf(row) === name)
  const schema = toolParamsOf(tool)
  const required = Array.isArray(schema?.required) ? schema.required : []
  return required.some(key => typeof key === 'string' && !Object.hasOwn(args, key))
}
function callsOfPayload(parsed, spec) {
  let rows
  if (Array.isArray(parsed)) rows = parsed
  else if (record(parsed) && Array.isArray(parsed.tool_calls)) rows = parsed.tool_calls
  else if (record(parsed) && Array.isArray(parsed.tool_uses)) rows = parsed.tool_uses
  else if (record(parsed) && typeof parsed.name === 'string') rows = [parsed]
  else return null
  if (!rows.length) return null
  const calls = []
  for (const row of rows) {
    if (!record(row)) return { broken: true }
    const rawName = row.name ?? row.tool_name ?? row.function?.name ?? ''
    const name = resolveToolName(rawName, spec.tools)
    if (!name) return { unknown: String(rawName) }
    let args = row.arguments ?? row.input ?? row.function?.arguments ?? row.args
    if (typeof args === 'string') { args = parseLoose(args); if (args === undefined) return { broken: true } }
    if (args === undefined || args === null) args = {}
    if (!record(args)) return { broken: true }
    if (missesRequired(name, args, spec.tools)) return { broken: true }
    calls.push({ name, arguments: JSON.stringify(args) })
  }
  return { calls }
}
function toolEnvelopeAt(raw) {
  const unfenced = String(raw).trimEnd().replace(new RegExp('\\s*' + FENCE + '$'), '').trimEnd()
  if (!unfenced.endsWith('}')) return -1
  const starts = [...unfenced.matchAll(/\{\s*"action"\s*:/gi)].map(match => match.index)
  for (let k = starts.length - 1; k >= 0; k--) {
    const idx = starts[k]
    if (objectEnd(unfenced, idx) !== unfenced.length - 1) continue
    let obj
    try { obj = JSON.parse(unfenced.slice(idx)) } catch { continue }
    if (!isToolActionEnvelope(obj)) continue
    const start = fenceStartBefore(unfenced, idx)
    const head = unfenced.slice(0, start)
    if (!head.trim()) return 0
    const earlier = toolEnvelopeAt(head)
    return earlier >= 0 ? earlier : start
  }
  return -1
}
function decodeEnvelope(raw) {
  const text = String(raw).trim()
  if (!text) return null
  const body = text.replace(new RegExp('^' + FENCE + '(?:json)?\\s*', 'i'), '').replace(new RegExp('\\s*' + FENCE + '$'), '').trim()
  if (!body.startsWith('{')) return null
  if (objectEnd(body, 0) !== body.length - 1) return null
  const data = parseLoose(body)
  if (!record(data)) return null
  const action = String(data.action ?? data.Action ?? '').toLowerCase()
  const answer = data.taskCompletion ?? data.TaskCompletion
  if (typeof answer === 'string') return answer
  if (action === 'ask') {
    const question = data.question ?? data.Question
    if (typeof question !== 'string') return null
    return [question, ...(data.options ?? data.Options ?? []).map(item => '- ' + (typeof item === 'string' ? item : item.label ?? item.text ?? item.title ?? item.value ?? ''))].join('\n')
  }
  return null
}
function nameCallText(inner, spec) {
  const match = /^\s*(?:functions\.)?([A-Za-z_][\w.-]*)\s*\(([\s\S]*)\)\s*;?\s*$/.exec(inner)
  if (!match) return null
  const name = resolveToolName(match[1], spec.tools)
  if (!name) return null
  const args = parseLoose(match[2].trim())
  if (!record(args) || missesRequired(name, args, spec.tools)) return null
  return { name, arguments: JSON.stringify(args) }
}
function scanCalls(text, spec, final) {
  const blocks = []
  const add = (start, end, calls) => { blocks.push({ start, end, calls }) }
  const payloadRe = /\{\s*"tool_(?:calls|uses)"\s*:/g
  let match
  while ((match = payloadRe.exec(text))) {
    const start = match.index, end = objectEnd(text, start)
    if (end < 0) { if (final) fail('TEXT_TOOL_CALL'); return { blocks, hold: true } }
    const parsed = parseLoose(text.slice(start, end + 1))
    if (parsed === undefined) { if (final) fail('TEXT_TOOL_CALL'); return { blocks, hold: true } }
    const result = callsOfPayload(parsed, spec)
    payloadRe.lastIndex = end + 1
    if (result === null) continue
    const fence = fenceStartBefore(text, start)
    const lineStart = text.lastIndexOf('\n', start - 1) + 1
    const prefixOk = fence !== start ? true : /^[ \t]*$/.test(text.slice(lineStart, start))
    const after = text.slice(end + 1)
    const closeFence = new RegExp('^[ \\t]*(?:\\r?\\n)?[ \\t]*' + FENCE).exec(after)
    const afterEnd = end + 1 + (closeFence ? closeFence[0].length : 0)
    const lineEnd = text.indexOf('\n', afterEnd)
    const restOk = /^[ \t]*$/.test(text.slice(afterEnd, lineEnd < 0 ? text.length : lineEnd))
    if (!prefixOk || !restOk) continue
    if (result.broken || result.unknown !== undefined) fail('TEXT_TOOL_CALL')
    add(fence, afterEnd, result.calls)
  }
  const tagRe = /<(tool_call|toolcall)>([\s\S]*?)<\/\1>/gi
  while ((match = tagRe.exec(text))) {
    if (blocks.some(block => match.index >= block.start && match.index < block.end)) continue
    const inner = match[2].trim()
    let calls = null
    const parsed = parseLoose(inner)
    if (parsed !== undefined) { const result = callsOfPayload(parsed, spec); if (result?.calls) calls = result.calls }
    if (!calls) { const one = nameCallText(inner, spec); if (one) calls = [one] }
    if (!calls) fail('TEXT_TOOL_CALL')
    add(match.index, match.index + match[0].length, calls)
  }
  const openTag = /<(?:tool_call|toolcall)>/i.exec(text)
  if (openTag && !blocks.some(block => block.start <= openTag.index && openTag.index < block.end)) { if (final) fail('TEXT_TOOL_CALL'); return { blocks, hold: true } }
  for (const tool of spec.tools) {
    const name = toolNameOf(tool).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    const lineRe = new RegExp('(?:^|\\n)[ \\t]*(?:\\[called tool\\][ \\t]*\\r?\\n[ \\t]*)?(?:functions\\.)?' + name + '[ \\t]*\\(', 'gi')
    let lm
    while ((lm = lineRe.exec(text))) {
      const open = lm.index + lm[0].length - 1
      const start = text[lm.index] === '\n' ? lm.index + 1 : lm.index
      if (blocks.some(block => start >= block.start && start < block.end)) continue
      const close = closeParen(text, open)
      if (close < 0) { if (final) fail('TEXT_TOOL_CALL'); return { blocks, hold: true } }
      let tail = close + 1
      while (tail < text.length && (text[tail] === ' ' || text[tail] === '\t')) tail++
      if (tail < text.length && text[tail] === ';') tail++
      const lineEnd = text.indexOf('\n', tail)
      if (text.slice(tail, lineEnd < 0 ? text.length : lineEnd).trim()) continue
      const args = parseLoose(text.slice(open + 1, close).trim())
      if (args === undefined) { if (final) fail('TEXT_TOOL_CALL'); return { blocks, hold: true } }
      if (!record(args) || missesRequired(toolNameOf(tool), args, spec.tools)) continue
      add(start, tail, [{ name: toolNameOf(tool), arguments: JSON.stringify(args) }])
      lineRe.lastIndex = tail
    }
  }
  blocks.sort((a, b) => a.start - b.start)
  const merged = []
  for (const block of blocks) { if (merged.length && block.start < merged.at(-1).end) continue; merged.push(block) }
  return { blocks: merged, hold: false }
}
export function extractAnswerParts(text, spec) {
  let raw = String(text ?? '')
  if (toolEnvelopeAt(raw) >= 0) fail('TEXT_TOOL_CALL')
  const decoded = decodeEnvelope(raw)
  if (decoded !== null) raw = decoded
  if (!spec) {
    if (/<(?:tool_call|toolcall)|"tool_calls"\s*:|<\|tool_call|<\|DSML\|/i.test(raw)) fail('TEXT_TOOL_CALL')
    return { text: raw, calls: [] }
  }
  const { blocks } = scanCalls(raw, spec, true)
  if (!blocks.length) return { text: raw, calls: [] }
  let prose = '', cursor = 0
  const calls = []
  for (const block of blocks) { prose += raw.slice(cursor, block.start); calls.push(...block.calls); cursor = block.end }
  prose += raw.slice(cursor)
  return { text: prose, calls }
}
export function createAnswerExtractor(spec = null) {
  let buf = '', sent = 0, closed = false, found = null
  const candidateAt = () => {
    let at = Infinity
    const consider = index => { if (index >= 0 && index < at) at = index }
    for (const pattern of [/\{\s*"tool_(?:calls|uses)"\s*:/g, /\{\s*"action"\s*:/gi, /<tool_call|<toolcall|<\|tool_call|<\uFF5C/gi]) {
      const hit = pattern.exec(buf)
      if (hit) consider(hit.index)
    }
    if (spec) for (const tool of spec.tools) {
      const name = toolNameOf(tool).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
      const pattern = new RegExp('(?:^|\\n)[ \\t]*(?:\\[called tool\\][ \\t]*\\r?\\n[ \\t]*)?(?:functions\\.)?' + name + '[ \\t]*\\(', 'i')
      const hit = pattern.exec(buf)
      if (hit) consider(hit.index + (hit[0][0] === '\n' ? 1 : 0))
    }
    return at === Infinity ? -1 : at
  }
  const trimFence = at => {
    const head = buf.slice(0, at).replace(/\s+$/, '')
    for (const open of [FENCE + 'json', FENCE]) {
      if (head.endsWith(open)) {
        const lineStart = head.lastIndexOf('\n', head.length - open.length - 1) + 1
        return Math.max(sent, lineStart)
      }
    }
    return at
  }
  const push = delta => {
    if (closed) return ''
    buf += String(delta ?? '')
    const at = candidateAt()
    const safe = at >= 0 ? trimFence(at) : Math.max(sent, buf.length - HOLD)
    if (safe <= sent) return ''
    const out = buf.slice(sent, safe)
    sent = safe
    return out
  }
  const finish = () => {
    if (closed) return ''
    closed = true
    found = extractAnswerParts(buf, spec)
    const rest = found.text.slice(Math.min(sent, found.text.length))
    sent = found.text.length
    return rest
  }
  return { push, finish, textCall: () => found?.calls?.[0] ?? null, calls: () => found?.calls ?? [], broken: () => null, rawAnswer: () => buf }
}
