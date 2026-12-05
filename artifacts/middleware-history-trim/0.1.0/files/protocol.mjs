export const PACKAGE_ID = 'middleware-history-trim'
export const VERSION = '0.1.0'
export const hookDescriptors = Object.freeze([
  Object.freeze({ id: 'trim', event: 'messages', priority: 0, errorPolicy: 'fail-closed', cancellable: false }),
])
export const fail = code => { throw Object.assign(new Error(code), { code }) }
export const record = value => value !== null && typeof value === 'object' && !Array.isArray(value)
const forbiddenKeys = new Set(['__proto__', 'constructor', 'prototype'])
const transportKeys = new Set(['url', 'baseURL', 'baseUrl', 'headers', 'apiKey', 'authorization', 'accessToken', 'secretKey'])

export function normalizeOptions(input = {}) {
  if (!record(input) || Object.keys(input).some(key => !['maxToolLength', 'compressToolResults', 'preserveSystemPrompt'].includes(key))) fail('HISTORY_TRIM_OPTIONS_INVALID')
  if (input.compressToolResults !== undefined && typeof input.compressToolResults !== 'boolean' || input.preserveSystemPrompt !== undefined && typeof input.preserveSystemPrompt !== 'boolean') fail('HISTORY_TRIM_OPTIONS_INVALID')
  const requested = input.maxToolLength
  const maximum = typeof requested === 'number' && Number.isFinite(requested) ? Math.floor(requested) : 2000
  return Object.freeze({
    maxToolLength: maximum >= 256 && maximum <= 1000000 ? maximum : 2000,
    compressToolResults: input.compressToolResults !== false,
    preserveSystemPrompt: input.preserveSystemPrompt === true,
  })
}

export function validatePayload(value) {
  let nodes = 0
  const walk = (item, depth) => {
    if (++nodes > 100000 || depth > 64) fail('HISTORY_TRIM_PAYLOAD_INVALID')
    if (item === null || typeof item === 'string' || typeof item === 'boolean' || typeof item === 'number' && Number.isFinite(item)) return
    if (typeof item !== 'object') fail('HISTORY_TRIM_PAYLOAD_INVALID')
    for (const key of Object.keys(item)) {
      if (forbiddenKeys.has(key)) fail('HISTORY_TRIM_PAYLOAD_INVALID')
      walk(item[key], depth + 1)
    }
  }
  if (!record(value) && !Array.isArray(value)) fail('HISTORY_TRIM_PAYLOAD_INVALID')
  if (record(value) && Object.keys(value).some(key => transportKeys.has(key))) fail('HISTORY_TRIM_PAYLOAD_INVALID')
  walk(value, 0)
  if (new TextEncoder().encode(JSON.stringify(value)).length > 4 * 1024 * 1024) fail('HISTORY_TRIM_PAYLOAD_TOO_LARGE')
}

function historyEnd(messages) {
  for (let i = messages.length - 1; i >= 0; i--) if (messages[i]?.role === 'assistant') return i + 1
  return 0
}

function normalizeHistoricalText(text) {
  // Keep the order: folding before trimming leaves whitespace-only lines as
  // separate blank lines for this pass, matching the reviewed lite behavior.
  return text.replace(/\n{3,}/g, '\n\n').split(/([\r\n\u2028\u2029])/u).map(line => {
    let end = line.length
    while (end > 0 && (line[end - 1] === ' ' || line[end - 1] === '\t')) end--
    return line.slice(0, end)
  }).join('')
}

function trimToolText(text, limit) {
  if (text.length <= limit) return text
  let end = limit
  const insideWord = index => index >= 0 && index < text.length && /\S/u.test(text[index])
  if (insideWord(end - 1) && insideWord(end)) {
    let found = false
    for (let i = end - 1; i >= Math.max(0, end - 80); i--) {
      if (!insideWord(i)) { end = i; found = true; break }
    }
    if (!found) {
      for (let i = end; i < Math.min(text.length, limit + 80); i++) {
        if (!insideWord(i)) { end = i; break }
      }
    }
  }
  const left = text.charCodeAt(end - 1), right = text.charCodeAt(end)
  if (left >= 0xd800 && left <= 0xdbff && right >= 0xdc00 && right <= 0xdfff) end--
  return text.slice(0, end) + '\n...[truncated]'
}

function shortenHistoricalTool(message, limit) {
  if (message.role === 'tool' && typeof message.content === 'string') {
    const content = trimToolText(message.content, limit)
    return content === message.content ? message : { ...message, content }
  }
  if (message.role !== 'user' || !Array.isArray(message.content)) return message
  let changed = false
  const content = message.content.map(block => {
    if (!record(block) || block.type !== 'tool_result') return block
    let next = block.content
    if (typeof next === 'string') next = trimToolText(next, limit)
    else if (Array.isArray(next)) {
      let innerChanged = false
      const parts = next.map(part => {
        if (!record(part) || part.type !== 'text' || typeof part.text !== 'string') return part
        const text = trimToolText(part.text, limit)
        if (text === part.text) return part
        innerChanged = true
        return { ...part, text }
      })
      if (innerChanged) next = parts
    }
    if (next === block.content) return block
    changed = true
    return { ...block, content: next }
  })
  return changed ? { ...message, content } : message
}

function equalJson(left, right) {
  if (left === right) return true
  if (left === null || right === null || typeof left !== 'object' || typeof right !== 'object' || Array.isArray(left) !== Array.isArray(right)) return false
  const a = Object.keys(left), b = Object.keys(right)
  return a.length === b.length && a.every(key => Object.hasOwn(right, key) && equalJson(left[key], right[key]))
}

function trimMessages(messages, options) {
  let changed = false
  let cutoff = historyEnd(messages)
  let rows = messages.map((message, index) => {
    if (index >= cutoff || !record(message) || options.preserveSystemPrompt && message.role === 'system' || typeof message.content !== 'string') return message
    const content = normalizeHistoricalText(message.content)
    if (content === message.content) return message
    changed = true
    return { ...message, content }
  })

  if (!options.preserveSystemPrompt) {
    const prompts = new Set()
    rows = rows.filter((message, index) => {
      if (index >= cutoff || message?.role !== 'system' || typeof message.content !== 'string') return true
      const text = message.content.trim()
      if (prompts.has(text)) { changed = true; return false }
      prompts.add(text)
      return true
    })
  }

  cutoff = historyEnd(rows)
  if (options.compressToolResults) rows = rows.map((message, index) => {
    if (index >= cutoff || !record(message)) return message
    const shortened = shortenHistoricalTool(message, options.maxToolLength)
    if (shortened !== message) changed = true
    return shortened
  })

  const all = rows
  rows = all.filter((message, index) => {
    if (index >= cutoff || index === 0 || !record(message) || message.role === 'tool' || options.preserveSystemPrompt && message.role === 'system') return true
    const previous = all[index - 1]
    if (record(previous) && previous.role === message.role && equalJson(previous, message)) { changed = true; return false }
    return true
  })
  return changed ? rows : messages
}

export function transformRequest(body, configuration = {}) {
  validatePayload(body)
  const options = normalizeOptions(configuration)
  if (Array.isArray(body)) return trimMessages(body, options)
  if (!Object.hasOwn(body, 'messages')) return body
  if (!Array.isArray(body.messages)) fail('HISTORY_TRIM_PAYLOAD_INVALID')
  const messages = trimMessages(body.messages, options)
  return messages === body.messages ? body : { ...body, messages }
}

function scopeKey(value) {
  if (!record(value)) return JSON.stringify(value)
  return JSON.stringify(Object.keys(value).sort().map(key => [key, value[key]]))
}

export function createHistoryTrimHandlers(configuration = {}) {
  const options = normalizeOptions(configuration)
  return Object.freeze({ trim: Object.freeze({ event: 'messages', async handle(event, context = {}) {
    if (context.signal?.aborted) fail('CANCELLED')
    if (!record(event) || event.type !== 'messages') fail('HISTORY_TRIM_EVENT_INVALID')
    if (event.accountRef !== undefined && context.accountRef !== undefined && scopeKey(event.accountRef) !== scopeKey(context.accountRef)) fail('HISTORY_TRIM_ACCOUNT_SCOPE_MISMATCH')
    if (context.hostDerived !== true || context.phase !== 'request') return { payload: event.payload }
    const payload = event.payload
    validatePayload(payload)
    const wrapper = record(payload?.request) ? 'request' : record(payload?.body) ? 'body' : null
    const output = transformRequest(wrapper ? payload[wrapper] : payload, options)
    if (context.signal?.aborted) fail('CANCELLED')
    return { payload: wrapper ? { ...payload, [wrapper]: output } : output }
  } }) })
}
