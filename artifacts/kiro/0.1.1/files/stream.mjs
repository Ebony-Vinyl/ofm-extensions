import { fail } from './protocol.mjs'

const decoder = new TextDecoder('utf-8', { fatal: true }), encoder = new TextEncoder()
const encode = data => encoder.encode(`data: ${typeof data === 'string' ? data : JSON.stringify(data)}\n\n`)
export function crc32(bytes) { let crc = 0xffffffff; for (const byte of bytes) { crc ^= byte; for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ (0xedb88320 & -(crc & 1)) } return (crc ^ 0xffffffff) >>> 0 }
export async function* frames(bytes, signal) {
  let buffer = new Uint8Array(0)
  for await (const piece of bytes) {
    if (signal?.aborted) fail('KIRO_CANCELLED')
    const next = new Uint8Array(buffer.length + piece.byteLength); next.set(buffer); next.set(piece, buffer.length); buffer = next
    while (buffer.length >= 12) {
      const view = new DataView(buffer.buffer, buffer.byteOffset, buffer.byteLength), total = view.getUint32(0), headerSize = view.getUint32(4)
      if (total < 16 || total > 16 * 1024 * 1024 || headerSize > total - 16 || crc32(buffer.subarray(0, 8)) !== view.getUint32(8)) fail('KIRO_INVALID_EVENT_FRAME')
      if (buffer.length < total) break
      const frame = buffer.subarray(0, total)
      if (crc32(frame.subarray(0, -4)) !== view.getUint32(total - 4)) fail('KIRO_EVENT_CHECKSUM')
      const headers = {}, headerEnd = 12 + headerSize
      let offset = 12
      while (offset < headerEnd) {
        const size = frame[offset++]; if (offset + size + 1 > headerEnd) fail('KIRO_INVALID_EVENT_HEADERS')
        const name = decoder.decode(frame.subarray(offset, offset + size)); offset += size
        const type = frame[offset++], fixed = { 0: 0, 1: 0, 2: 1, 3: 2, 4: 4, 5: 8, 8: 8, 9: 16 }[type]
        if (type === 6 || type === 7) { if (offset + 2 > headerEnd) fail('KIRO_INVALID_EVENT_HEADERS'); const length = view.getUint16(offset); offset += 2; if (offset + length > headerEnd) fail('KIRO_INVALID_EVENT_HEADERS'); if (type === 7) headers[name] = decoder.decode(frame.subarray(offset, offset + length)); offset += length }
        else if (fixed !== undefined && offset + fixed <= headerEnd) offset += fixed
        else fail('KIRO_INVALID_EVENT_HEADERS')
      }
      let data; try { data = JSON.parse(decoder.decode(frame.subarray(headerEnd, total - 4))) } catch { fail('KIRO_INVALID_EVENT_JSON') }
      yield { headers, data }; buffer = buffer.slice(total)
    }
    if (buffer.length > 16 * 1024 * 1024) fail('KIRO_EVENT_TOO_LARGE')
  }
  if (signal?.aborted) fail('KIRO_CANCELLED')
  if (buffer.length) fail('KIRO_STREAM_TRUNCATED')
}
// Kiro answers a model it has taken from the account with a 200 whose whole text is
// "Your access to this model is restricted. ..." ended CONTENT_FILTERED (magpie kiro 0.1.60).
// Held as the model's own refusal the account kept being asked, so the reply's start waits
// until it can't be that line or the reply ends, and then it is an error naming the model.
const RESTRICTED = 'Your access to this model is restricted', NOTICE_MAX = 400
const maybeRestricted = text => { const t = text.trimStart(); return t.length <= NOTICE_MAX && RESTRICTED.startsWith(t.slice(0, RESTRICTED.length)) }
const restrictedFail = () => { throw Object.assign(new Error('KIRO_MODEL_RESTRICTED'), { code: 'KIRO_MODEL_RESTRICTED', retryable: false, details: { status: 404 } }) }
export async function* transformKiroStream(bytes, { signal, requestId = 'kiro' } = {}) {
  let count = 0, stop = '', hadMetadata = false, textBuffer = '', thinking = 'undecided', credit = null, contextPercent = null
  let held = '', holding = true
  const calls = new Map(), chunk = delta => ({ id: requestId, choices: [{ index: 0, delta, finish_reason: null }] })
  function* text(value, final = false) {
    if (holding) {
      held += value
      if (!final && maybeRestricted(held)) return
      const trimmed = held.trimStart()
      if (final && trimmed.length <= NOTICE_MAX && trimmed.startsWith(RESTRICTED) && /content_filtered|refusal/i.test(stop)) restrictedFail()
      holding = false
      const released = held; held = ''
      if (released) yield* emit(released, final)
      return
    }
    yield* emit(value, final)
  }
  function* emit(value, final = false) {
    textBuffer += value
    if (thinking === 'undecided') { const leading = textBuffer.trimStart(); if (!final && '<thinking>'.startsWith(leading)) return; if (leading.startsWith('<thinking>')) { thinking = 'yes'; textBuffer = leading.slice(10) } else thinking = 'no' }
    if (thinking === 'yes') { const close = textBuffer.indexOf('</thinking>'); if (close >= 0) { if (close) yield encode(chunk({ reasoning_content: textBuffer.slice(0, close) })); textBuffer = textBuffer.slice(close + 11); thinking = 'no' } else { let keep = 0; if (!final) for (let n = 1; n < 11; n++) if (textBuffer.endsWith('</thinking>'.slice(0, n))) keep = n; const said = textBuffer.slice(0, textBuffer.length - keep); if (said) yield encode(chunk({ reasoning_content: said })); textBuffer = keep ? textBuffer.slice(-keep) : ''; return } }
    if (textBuffer) yield encode(chunk({ content: textBuffer })); textBuffer = ''
  }
  for await (const { headers, data } of frames(bytes, signal)) {
    const kind = headers[':event-type'] ?? headers[':exception-type'] ?? ''
    if (['error', 'exception'].includes(headers[':message-type']) || /(?:Error|Exception)$/.test(kind)) fail(/quota|limit|MONTHLY_REQUEST|USAGE_LIMIT/i.test(`${kind} ${data.reason ?? ''}`) ? 'KIRO_QUOTA' : /throttl/i.test(kind) ? 'KIRO_THROTTLED' : 'KIRO_UPSTREAM_STREAM_ERROR')
    count++
    if (kind === 'assistantResponseEvent' && typeof data.content === 'string') yield* text(data.content)
    else if (kind === 'reasoningContentEvent' && typeof data.text === 'string') yield encode(chunk({ reasoning_content: data.text }))
    else if (kind === 'toolUseEvent') {
      const id = data.toolUseId
      if (typeof id !== 'string' || !id) fail('KIRO_INVALID_TOOL_EVENT')
      let call = calls.get(id)
      if (!call) { if (!data.name) fail('KIRO_INVALID_TOOL_EVENT'); call = { index: calls.size, done: false }; calls.set(id, call); yield encode(chunk({ tool_calls: [{ index: call.index, id, type: 'function', function: { name: data.name, arguments: '' } }] })) }
      if (call.done) fail('KIRO_TOOL_EVENT_AFTER_STOP')
      if (data.input !== undefined && data.input !== null) yield encode(chunk({ tool_calls: [{ index: call.index, function: { arguments: typeof data.input === 'string' ? data.input : JSON.stringify(data.input) } }] }))
      if (data.stop === true) call.done = true
    } else if (['metadataEvent', 'messageMetadataEvent'].includes(kind)) {
      hadMetadata = true; stop = data.stopReason ?? stop
      const usage = data.tokenUsage
      if (usage && Number.isFinite(usage.inputTokens ?? usage.uncachedInputTokens) && Number.isFinite(usage.outputTokens)) {
        const input = usage.inputTokens ?? usage.uncachedInputTokens, output = usage.outputTokens
        yield encode({ choices: [], usage: { prompt_tokens: input, completion_tokens: output, total_tokens: input + output, ...(usage.cacheReadInputTokens !== undefined ? { prompt_tokens_details: { cached_tokens: usage.cacheReadInputTokens } } : {}) } })
      }
    } else if (kind === 'contextUsageEvent') { hadMetadata = true; contextPercent = data.contextUsagePercentage ?? null }
    else if (kind === 'meteringEvent') { hadMetadata = true; if (Number.isFinite(data.usage) && data.usage >= 0) credit = (credit ?? 0) + data.usage }
  }
  if (!count || !hadMetadata) fail('KIRO_STREAM_TRUNCATED')
  yield* text('', true)
  // Credits/context are upstream facts, never fabricated token counters.
  yield encode({ choices: [], ofm: { credits: credit, contextUsagePercentage: contextPercent } })
  const reason = calls.size ? 'tool_calls' : /max_tokens|context_window_exceeded/i.test(stop) ? 'length' : /content_filtered|refusal/i.test(stop) ? 'content_filter' : 'stop'
  yield encode({ id: requestId, choices: [{ index: 0, delta: {}, finish_reason: reason }] }); yield encode('[DONE]')
}
