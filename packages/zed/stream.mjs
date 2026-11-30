import { fail } from './protocol.mjs'
const statusOf = value => { const code = String(value ?? ''), match = /^(?:upstream_)?http_(\d{3})$/.exec(code); return match && +match[1] >= 400 && +match[1] <= 599 ? +match[1] : /rate_limit/.test(code) ? 429 : /overload/.test(code) ? 529 : /billing|payment/.test(code) ? 402 : 502 }
const mapError = (adapters, error, context) => {
  const mapper = adapters?.errors?.map ?? adapters?.errors?.mapAdapterError
  if (typeof mapper !== 'function') fail('ZED_ERROR_ADAPTER_REQUIRED', 502)
  return mapper(error, context)
}
const packageFailure = mapped => mapped.code === 'RATE_LIMITED' ? 'ZED_RATE_LIMIT' : mapped.code === 'BILLING_REQUIRED' ? 'ZED_QUOTA' : 'ZED_UPSTREAM_STREAM_FAILED'
async function nextWithSignal(next, signal, cancel) {
  if (!signal) return next()
  if (signal.aborted) { try { Promise.resolve(cancel?.()).catch(() => {}) } catch {}; fail('CANCELLED') }
  let onAbort
  const aborted = new Promise((_, reject) => { onAbort = () => { try { Promise.resolve(cancel?.()).catch(() => {}) } catch {}; reject(Object.assign(new Error('CANCELLED'), { code: 'CANCELLED' })) }; signal.addEventListener('abort', onAbort, { once: true }) })
  try { return await Promise.race([next(), aborted]) }
  finally { signal.removeEventListener('abort', onAbort) }
}
async function* sourceChunks(source, signal) {
  if (typeof source?.getReader === 'function') {
    const reader = source.getReader(); let ended = false
    try {
      while (true) {
        const part = await nextWithSignal(() => reader.read(), signal, () => reader.cancel())
        if (part.done) { ended = true; return }
        yield part.value
      }
    } finally {
      if (!ended) { try { Promise.resolve(reader.cancel()).catch(() => {}) } catch {} }
      try { reader.releaseLock() } catch {}
    }
    return
  }
  const iterator = source?.[Symbol.asyncIterator]?.()
  if (!iterator || typeof iterator.next !== 'function') fail('ZED_INVALID_STREAM_FRAME', 502)
  let ended = false
  try {
    while (true) {
      const part = await nextWithSignal(() => iterator.next(), signal, () => iterator.return?.())
      if (part.done) { ended = true; return }
      yield part.value
    }
  } finally {
    if (!ended) { try { Promise.resolve(iterator.return?.()).catch(() => {}) } catch {} }
  }
}
async function* strictJsonlSource(source, signal) {
  const maxLineBytes = 4 * 1024 * 1024
  let lineParts = [], lineLength = 0, firstLine = true
  const joinLine = (parts, length) => {
    if (!parts.length) return new Uint8Array(0)
    if (parts.length === 1) return parts[0]
    const joined = new Uint8Array(length); let offset = 0
    for (const part of parts) { joined.set(part, offset); offset += part.byteLength }
    return joined
  }
  const leadingBomBytes = parts => {
    if (!firstLine) return 0
    const signature = [0xef, 0xbb, 0xbf]
    let matched = 0
    for (const part of parts) {
      for (const byte of part) {
        if (byte !== signature[matched]) return 0
        if (++matched === signature.length) return signature.length
      }
    }
    return 0
  }
  const assertLineLimit = (parts, length) => {
    if (length > maxLineBytes + leadingBomBytes(parts)) fail('ZED_FRAME_TOO_LARGE', 502)
  }
  const appendLinePart = part => {
    if (!part.byteLength) return
    lineLength += part.byteLength
    lineParts.push(new Uint8Array(part))
    if (lineParts.length > 64) lineParts = [joinLine(lineParts, lineLength)]
    assertLineLimit(lineParts, lineLength)
  }
  const inspectLine = (bytes, isFirstLine) => {
    let text
    try { text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes) } catch { fail('ZED_INVALID_STREAM_FRAME', 502) }
    if (isFirstLine && text.startsWith('\uFEFF')) text = text.slice(1)
    const jsonTrimmed = text.replace(/^[\t ]+|[\t ]+$/g, '')
    const trimmed = text.trim()
    if (trimmed !== jsonTrimmed) fail('ZED_INVALID_STREAM_FRAME', 502)
    if (trimmed.startsWith(':') || trimmed.startsWith('#') || trimmed.startsWith('//')) fail('ZED_INVALID_STREAM_FRAME', 502)
  }
  for await (const chunk of sourceChunks(source, signal)) {
    if (signal?.aborted) fail('CANCELLED')
    const bytes = chunk instanceof Uint8Array ? chunk : chunk instanceof ArrayBuffer ? new Uint8Array(chunk) : null
    if (!bytes) { yield chunk; continue }
    let start = 0
    for (let index = 0; index < bytes.length; index++) {
      if (bytes[index] !== 10 && bytes[index] !== 13) continue
      const current = bytes.subarray(start, index), lineLengthNow = lineLength + current.byteLength
      const parts = current.byteLength ? [...lineParts, current] : lineParts
      assertLineLimit(parts, lineLengthNow)
      inspectLine(joinLine(parts, lineLengthNow), firstLine)
      firstLine = false
      for (const part of lineParts) yield part
      lineParts = []; lineLength = 0
      if (current.byteLength) yield current
      yield bytes.subarray(index, index + 1)
      start = index + 1
    }
    const tail = bytes.subarray(start)
    appendLinePart(tail)
  }
  if (lineLength) {
    inspectLine(joinLine(lineParts, lineLength))
    for (const part of lineParts) yield part
  }
}
export async function* transformZedStream(source, { signal, responseProtocol, adapters, strictJsonl = true } = {}) {
  const decode = adapters?.sse?.decodeJsonl
  if (typeof decode !== 'function') fail('ZED_JSONL_ADAPTER_REQUIRED', 502)
  let wrapped = false, ended = false, count = 0, meta; const wrote = new Set(), open = new Set(), tools = new Set(), done = new Set(), encode = text => new TextEncoder().encode(text)
  const process = value => {
    if (value === '[DONE]') fail('ZED_INVALID_STREAM_FRAME', 502)
    if (!value || typeof value !== 'object') fail('ZED_INVALID_STREAM_ORDER', 502)
    if (value.status !== undefined) {
      wrapped = true
      if (value.status === 'stream_ended') ended = true
      else if (value.status?.failed) {
        const status = statusOf(value.status.failed.code)
        const mapped = mapError(adapters, new Error('Zed stream status failed'), { status })
        fail(packageFailure(mapped), status)
      }
      return null
    }
    const event = Object.hasOwn(value, 'event') ? (wrapped = true, value.event) : value
    if (ended || !event || typeof event !== 'object') fail('ZED_INVALID_STREAM_ORDER', 502)
    if (event.error || event.type === 'response.failed' || event.type === 'error') fail('ZED_UPSTREAM_STREAM_FAILED', 502)
    if (responseProtocol === 'openai-chat' && Array.isArray(event.choices)) {
      meta ??= { id: event.id, created: event.created, model: event.model }
      for (const choice of event.choices) { const index = choice.index ?? 0, delta = choice.delta ?? {}; if (delta.content) wrote.add(index); if (delta.content || delta.reasoning_content || delta.reasoning) open.add(index); if (delta.tool_calls?.length) tools.add(index); if (choice.finish_reason) done.add(index) }
    }
    count++
    return (['anthropic-messages', 'openai-responses'].includes(responseProtocol) && typeof event.type === 'string' ? `event: ${event.type}\n` : '') + 'data: ' + JSON.stringify(event) + '\n\n'
  }
  try {
    const input = strictJsonl ? strictJsonlSource(source, signal) : source
    for await (const value of decode(input, { signal, maxBufferBytes: 4 * 1024 * 1024 })) {
      if (signal?.aborted) fail('CANCELLED')
      const frame = process(value)
      if (frame) yield encode(frame)
    }
  } catch (error) {
    if (signal?.aborted || error?.code === 'CANCELLED') fail('CANCELLED')
    if (error?.code === 'SSE_BUFFER_LIMIT') fail('ZED_FRAME_TOO_LARGE', 502)
    if (error?.code === 'SSE_INVALID_UTF8' || error?.code === 'SSE_JSONL_INVALID') fail('ZED_INVALID_STREAM_FRAME', 502)
    throw error
  }
  if (signal?.aborted) fail('CANCELLED')
  if (!count) fail('ZED_STREAM_TRUNCATED', 502)
  if (wrapped && !ended) {
    if (responseProtocol !== 'openai-chat' || !open.size && !tools.size && !done.size || [...tools].some(index => !done.has(index))) fail('ZED_STREAM_TRUNCATED', 502)
    const left = [...open].filter(index => !done.has(index))
    if (left.length) {
      yield encode('data: ' + JSON.stringify({ ...meta, object: 'chat.completion.chunk', choices: left.map(index => ({ index, delta: { content: (wrote.has(index) ? '\n\n' : '') + '(The reply was cut short: Zed closed the stream before it finished. Ask again to go on.)' }, finish_reason: null })) }) + '\n\n')
      yield encode('data: ' + JSON.stringify({ ...meta, object: 'chat.completion.chunk', choices: left.map(index => ({ index, delta: {}, finish_reason: 'stop' })) }) + '\n\n')
    }
  }
  if (responseProtocol === 'openai-chat') yield encode('data: [DONE]\n\n')
}
