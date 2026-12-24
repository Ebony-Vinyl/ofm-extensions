// Package-local SSE decoder. Network I/O and credential application belong to the host.
const LIMIT = 1048576
const raise = code => { throw Object.assign(new Error(code), { code }) }

export function abortable(promise, signal, cancelledCode) {
  if (signal?.aborted) return Promise.reject(Object.assign(new Error(cancelledCode), { code: cancelledCode }))
  if (!signal) return Promise.resolve(promise)
  return new Promise((resolve, reject) => {
    const abort = () => { cleanup(); reject(Object.assign(new Error(cancelledCode), { code: cancelledCode })) }
    const cleanup = () => signal.removeEventListener('abort', abort)
    signal.addEventListener('abort', abort, { once: true })
    Promise.resolve(promise).then(value => { cleanup(); resolve(value) }, error => { cleanup(); reject(error) })
    if (signal.aborted) abort()
  })
}

async function* sseFrames(source, signal, prefix) {
  const iterator = source?.[Symbol.asyncIterator]?.() ?? source?.[Symbol.iterator]?.()
  if (!iterator) raise(prefix + '_STREAM_INVALID')
  const decoder = new TextDecoder('utf-8', { fatal: true })
  let line = '', fields = [], size = 0, swallowLf = false
  function consume(text) {
    const frames = []
    for (const ch of text) {
      if (swallowLf) { swallowLf = false; if (ch === '\n') continue }
      if (ch !== '\r' && ch !== '\n') {
        line += ch; if (++size > LIMIT) raise(prefix + '_STREAM_TOO_LARGE')
        continue
      }
      if (ch === '\r') swallowLf = true
      if (line === '') { if (fields.length) frames.push(fields.join('\n')); fields = []; size = 0 }
      else if (line.startsWith('data:')) fields.push(line.slice(5).replace(/^ /, ''))
      line = ''
    }
    return frames
  }
  try {
    for (;;) {
      const item = await abortable(iterator.next(), signal, prefix + '_CANCELLED')
      if (item.done) break
      const value = item.value
      if (typeof value !== 'string' && !ArrayBuffer.isView(value)) raise(prefix + '_STREAM_INVALID')
      const text = typeof value === 'string' ? value : decoder.decode(value, { stream: true })
      for (const frame of consume(text)) yield frame
    }
    for (const frame of consume(decoder.decode())) yield frame
    if (line.trim() || fields.length) raise(prefix + '_UNEXPECTED_EOF')
  } finally {
    // A pending upstream iterator must not block cancellation while it closes.
    try { Promise.resolve(iterator.return?.()).catch(() => {}) } catch {}
  }
}

export async function* decodeEvents(source, { request, signal, prefix, providerId, usage, classify }) {
  let sequence = 0, reason = null, ended = false, counters = {}, receivedUsage = false
  const event = row => ({ requestId: request.requestId, sequence: sequence++, ...row })
  const markReason = value => {
    if (reason !== null || ended) raise(prefix + '_DUPLICATE_FINISH')
    if (typeof value !== 'string' || !value || value.length > 64) raise(prefix + '_STREAM_INVALID')
    reason = value
  }
  yield event({ type: 'start', payload: { providerId } })
  try {
    if (signal?.aborted) raise(prefix + '_CANCELLED')
    for await (const text of sseFrames(source, signal, prefix)) {
      if (signal?.aborted) raise(prefix + '_CANCELLED')
      if (text === '[DONE]') {
        if (ended) raise(prefix + '_DUPLICATE_FINISH')
        if (request.kind !== 'chat') raise(prefix + '_STREAM_INVALID')
        ended = true; reason ??= 'stop'; continue
      }
      let row
      try { row = JSON.parse(text) } catch { raise(prefix + '_STREAM_INVALID') }
      if (!row || typeof row !== 'object' || Array.isArray(row)) raise(prefix + '_STREAM_INVALID')
      if (row.error || row.response?.error || row.type === 'error' || row.type === 'response.failed') {
        const error = row.error ?? row.response?.error ?? row
        yield event({ type: 'error', error: classify(error) }); return
      }
      if (ended) raise(prefix + '_POST_FINISH_DATA')
      if (request.kind === 'chat') {
        if (Array.isArray(row.choices)) {
          if (row.choices.length > 1) raise(prefix + '_STREAM_INVALID')
          for (const choice of row.choices) {
            if (choice.index !== undefined && choice.index !== 0) raise(prefix + '_STREAM_INVALID')
            const delta = choice.delta ?? {}
            if (delta.tool_calls || delta.function_call) raise(prefix + '_TOOLS_UNSUPPORTED')
            if (reason !== null && (delta.content || delta.reasoning_content || delta.reasoning)) raise(prefix + '_POST_FINISH_DATA')
            const thought = delta.reasoning_content ?? delta.reasoning
            if (typeof thought === 'string' && thought) yield event({ type: 'reasoning', payload: { text: thought, index: 0 } })
            if (typeof delta.content === 'string' && delta.content) yield event({ type: 'text', payload: { text: delta.content, index: 0 } })
            if (choice.finish_reason != null) markReason(choice.finish_reason)
          }
        }
        if (row.usage && typeof row.usage === 'object') { counters = row.usage; receivedUsage = true }
      } else if (request.kind === 'messages') {
        if (row.type === 'message_start' && row.message?.usage) { counters = { ...counters, ...row.message.usage }; receivedUsage = true }
        if (row.type === 'content_block_start' && row.content_block?.type === 'tool_use') raise(prefix + '_TOOLS_UNSUPPORTED')
        if (row.type === 'content_block_delta') {
          if (reason !== null) raise(prefix + '_POST_FINISH_DATA')
          const delta = row.delta ?? {}
          if (delta.type === 'input_json_delta') raise(prefix + '_TOOLS_UNSUPPORTED')
          if (delta.type === 'text_delta' && typeof delta.text === 'string') yield event({ type: 'text', payload: { text: delta.text, index: row.index ?? 0 } })
          if (delta.type === 'thinking_delta' && typeof delta.thinking === 'string') yield event({ type: 'reasoning', payload: { text: delta.thinking, index: row.index ?? 0 } })
        }
        if (row.type === 'message_delta') {
          if (row.delta?.stop_reason != null) markReason(row.delta.stop_reason)
          if (row.usage) { counters = { ...counters, ...row.usage }; receivedUsage = true }
        }
        if (row.type === 'message_stop') { if (reason === null) raise(prefix + '_UNEXPECTED_EOF'); ended = true }
      } else if (request.kind === 'responses') {
        if (row.type === 'response.output_text.delta' || row.type === 'response.reasoning_summary_text.delta') {
          if (reason !== null) raise(prefix + '_POST_FINISH_DATA')
          if (typeof row.delta !== 'string') raise(prefix + '_STREAM_INVALID')
          yield event({ type: row.type === 'response.output_text.delta' ? 'text' : 'reasoning', payload: { text: row.delta, index: row.output_index ?? 0 } })
        }
        if (row.type === 'response.completed' || row.type === 'response.incomplete') {
          const response = row.response ?? {}
          if (row.type === 'response.completed' && response.status !== 'completed' || row.type === 'response.incomplete' && ['failed', 'cancelled'].includes(response.status)) raise(prefix + '_STREAM_INVALID')
          markReason(row.type === 'response.incomplete' ? (response.incomplete_details?.reason === 'content_filter' ? 'content_filter' : 'length') : 'stop'); ended = true
          if (row.response.usage) { counters = row.response.usage; receivedUsage = true }
        }
      } else raise(prefix + '_OPERATION_UNSUPPORTED')
    }
    if (signal?.aborted) raise(prefix + '_CANCELLED')
    if (reason === null || request.kind !== 'chat' && !ended) raise(prefix + '_UNEXPECTED_EOF')
    if (receivedUsage) yield event({ type: 'usage', usage: usage(counters) })
    yield event({ type: 'finish', reason })
  } catch (error) {
    if (signal?.aborted || error.code === prefix + '_CANCELLED') yield event({ type: 'cancelled', reason: prefix + '_CANCELLED' })
    else yield event({ type: 'error', error: classify(error) })
  }
}
