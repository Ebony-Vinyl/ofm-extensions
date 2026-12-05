import { fail } from './protocol.mjs'
const encode = value => new TextEncoder().encode(`data: ${typeof value === 'string' ? value : JSON.stringify(value)}\n\n`)
const normalized = value => String(value).replace(/([a-z0-9])([A-Z])/g, '$1_$2').replace(/[^A-Za-z0-9]+/g, '_').toLowerCase().replace(/^_|_$/g, '')
async function* frames(bytes, signal) {
  const decoder = new TextDecoder(); let buffer = ''
  for await (const bytesPart of bytes) {
    if (signal?.aborted) fail('TRAE_CANCELLED')
    buffer = (buffer + decoder.decode(bytesPart, { stream: true })).replace(/\r\n/g, '\n')
    if (buffer.length > 4 * 1024 * 1024) fail('TRAE_FRAME_TOO_LARGE')
    let end
    while ((end = buffer.indexOf('\n\n')) >= 0) {
      const block = buffer.slice(0, end); buffer = buffer.slice(end + 2)
      const lines = block.split('\n'), data = lines.filter(l => l.startsWith('data:')).map(l => l.slice(5).trimStart()).join('\n'), event = lines.find(l => l.startsWith('event:'))?.slice(6).trim() ?? ''
      if (data) yield { event, data }
    }
  }
  buffer += decoder.decode()
  if (buffer.trim()) fail('TRAE_STREAM_TRUNCATED')
}

/** The trusted host converts SOLO bytes before OFM's standard OpenAI decoder. */
export async function* transformSoloStream(bytes, { signal, requestId = 'trae' } = {}) {
  let ended = false, reason = 'stop', textBuffer = '', callCount = 0
  const chunk = (delta, finish_reason = null) => ({ id: requestId, choices: [{ index: 0, delta, finish_reason }] })
  const calls = new Map()
  function* text(value, final = false) {
    textBuffer += value
    for (;;) {
      const start = textBuffer.indexOf('<tool_call>')
      if (start >= 0) {
        if (start) yield chunk({ content: textBuffer.slice(0, start) })
        textBuffer = textBuffer.slice(start)
        const end = textBuffer.indexOf('</tool_call>')
        if (end < 0) { if (final) fail('TRAE_TOOL_CALL_TRUNCATED'); return }
        let call; try { call = JSON.parse(textBuffer.slice(11, end)) } catch { fail('TRAE_INVALID_TOOL_CALL') }
        if (typeof call.name !== 'string' || !call.name) fail('TRAE_INVALID_TOOL_CALL')
        yield chunk({ tool_calls: [{ index: callCount, id: `call_${requestId}_${callCount++}`, type: 'function', function: { name: call.name, arguments: typeof call.arguments === 'string' ? call.arguments : JSON.stringify(call.arguments ?? {}) } }] })
        textBuffer = textBuffer.slice(end + 12); continue
      }
      let retained = 0
      if (!final) for (let size = 1; size < 11; size++) if (textBuffer.endsWith('<tool_call>'.slice(0, size))) retained = size
      if (textBuffer.length > retained) yield chunk({ content: textBuffer.slice(0, textBuffer.length - retained) })
      textBuffer = retained ? textBuffer.slice(-retained) : ''; return
    }
  }
  for await (const frame of frames(bytes, signal)) {
    if (frame.data === '[DONE]') { ended = true; break }
    let data; try { data = JSON.parse(frame.data) } catch { fail('TRAE_INVALID_FRAME') }
    const event = normalized(frame.event || data.event || data.type || 'output')
    if (event === 'error' || data.error || data.code && data.message && !data.response && !data.content) fail([1005, 4008, 4011].includes(Number(data.code)) ? 'TRAE_QUOTA' : 'TRAE_UPSTREAM_STREAM_ERROR')
    const usage = data.usage ?? (event === 'token_usage' ? data : null)
    if (usage) {
      const first = (...v) => v.find(n => Number.isSafeInteger(n) && n >= 0)
      const input = first(usage.prompt_tokens, usage.input_tokens), output = first(usage.completion_tokens, usage.output_tokens)
      const cached = first(usage.cache_read_input_tokens, usage.prompt_tokens_details?.cached_tokens, usage.prompt_cache_hit_tokens)
      yield encode({ choices: [], usage: { ...(input === undefined ? {} : { prompt_tokens: input }), ...(output === undefined ? {} : { completion_tokens: output }), ...(input === undefined || output === undefined ? {} : { total_tokens: input + output }), ...(cached > 0 ? { prompt_tokens_details: { cached_tokens: cached } } : {}) } })
    }
    if (['done', 'response_done', 'stream_done'].includes(event)) { reason = data.finish_reason ?? data.stop_reason ?? reason; ended = true; break }
    if (event === 'token_usage') continue
    const delta = data.delta ?? {}, thought = [data.reasoning_content, data.reasoning, delta.reasoning_content, delta.reasoning].find(v => typeof v === 'string' && v)
    if (thought) yield encode(chunk({ reasoning_content: thought }))
    const piece = typeof data.response === 'string' ? data.response : typeof data.content === 'string' ? data.content : typeof delta.content === 'string' ? delta.content : typeof data.delta === 'string' ? data.delta : ''
    if (piece && !/^(Building prompt:|Completed building prompt)/.test(piece)) for (const output of text(piece)) yield encode(output)
    for (const [position, call] of (data.tool_calls ?? delta.tool_calls ?? []).entries()) {
      const index = call.index ?? position, f = call.function_call ?? call.function ?? call
      const old = calls.get(index) ?? { index: callCount++, id: call.id ?? `call_${requestId}_${index}`, name: '', arguments: '' }
      if (typeof f.name === 'string') old.name += f.name === old.name ? '' : f.name
      if (typeof f.arguments === 'string') old.arguments += f.arguments
      else if (f.arguments && typeof f.arguments === 'object') old.arguments = JSON.stringify(f.arguments)
      calls.set(index, old)
    }
    reason = data.finish_reason ?? delta.finish_reason ?? reason
  }
  if (!ended) fail('TRAE_STREAM_TRUNCATED')
  for (const output of text('', true)) yield encode(output)
  for (const call of calls.values()) { if (!call.name) fail('TRAE_INVALID_TOOL_CALL'); yield encode(chunk({ tool_calls: [{ index: call.index, id: call.id, type: 'function', function: { name: call.name, arguments: call.arguments || '{}' } }] })) }
  yield encode(chunk({}, callCount ? 'tool_calls' : reason)); yield encode('[DONE]')
}
