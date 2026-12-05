import { fail } from './protocol.mjs'
const statusOf = value => { const code = String(value ?? ''), match = /^(?:upstream_)?http_(\d{3})$/.exec(code); return match && +match[1] >= 400 && +match[1] <= 599 ? +match[1] : /rate_limit/.test(code) ? 429 : /overload/.test(code) ? 529 : /billing|payment/.test(code) ? 402 : 502 }
export async function* transformZedStream(source, { signal, responseProtocol } = {}) {
  let buffer = '', wrapped = false, ended = false, count = 0, meta; const wrote = new Set(), open = new Set(), tools = new Set(), done = new Set(), decoder = new TextDecoder('utf-8', { fatal: true }), encode = text => new TextEncoder().encode(text)
  const process = line => {
    if (!line.trim()) return null
    let value; try { value = JSON.parse(line) } catch { fail('ZED_INVALID_STREAM_FRAME', 502) }
    if (value.status !== undefined) {
      wrapped = true
      if (value.status === 'stream_ended') ended = true
      else if (value.status?.failed) { const status = statusOf(value.status.failed.code); fail(status === 429 ? 'ZED_RATE_LIMIT' : status === 402 ? 'ZED_QUOTA' : 'ZED_UPSTREAM_STREAM_FAILED', status) }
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
  for await (const chunk of source) {
    if (signal?.aborted) fail('CANCELLED')
    buffer += decoder.decode(chunk, { stream: true }); if (buffer.length > 4 * 1024 * 1024) fail('ZED_FRAME_TOO_LARGE')
    let end; while ((end = buffer.indexOf('\n')) >= 0) { const frame = process(buffer.slice(0, end)); buffer = buffer.slice(end + 1); if (frame) yield encode(frame) }
  }
  buffer += decoder.decode(); if (buffer.trim()) { const frame = process(buffer); if (frame) yield encode(frame) }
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
