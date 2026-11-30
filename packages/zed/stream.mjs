import { fail } from './protocol.mjs'
const statusOf = value => { const code = String(value ?? ''), match = /^(?:upstream_)?http_(\d{3})$/.exec(code); return match && +match[1] >= 400 && +match[1] <= 599 ? +match[1] : /rate_limit/.test(code) ? 429 : /overload/.test(code) ? 529 : /billing|payment/.test(code) ? 402 : 502 }
const mapError = (adapters, error, context) => {
  const mapper = adapters?.errors?.map ?? adapters?.errors?.mapAdapterError
  if (typeof mapper !== 'function') fail('ZED_ERROR_ADAPTER_REQUIRED', 502)
  return mapper(error, context)
}
const packageFailure = mapped => mapped.code === 'RATE_LIMITED' ? 'ZED_RATE_LIMIT' : mapped.code === 'BILLING_REQUIRED' ? 'ZED_QUOTA' : 'ZED_UPSTREAM_STREAM_FAILED'
export async function* transformZedStream(source, { signal, responseProtocol, adapters } = {}) {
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
        const mapped = mapError(adapters, new Error('Zed stream status failed'), { status, code: value.status.failed.code })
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
    for await (const value of decode(source, { signal, maxBufferBytes: 4 * 1024 * 1024 })) {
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
