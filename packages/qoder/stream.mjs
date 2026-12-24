import { fail } from './protocol.mjs'
const encode = value => new TextEncoder().encode(`data: ${typeof value === 'string' ? value : JSON.stringify(value)}\n\n`)
export function classifyFailure(status, input) {
  let value = input
  if (typeof value === 'string') { try { value = JSON.parse(value) } catch { value = { message: value } } }
  let code = String(value?.code ?? ''), queue = value?.queue
  if (['', '401', '403'].includes(code) && typeof value?.message === 'string') { try { const nested = JSON.parse(value.message); if (String(nested.code) === '10605') { value = nested; code = '10605' } } catch {} }
  if (!queue && typeof value?.message === 'string') { try { const nested = JSON.parse(value.message); if (nested.isQueued != null || nested.serviceAvailable != null) queue = nested } catch {} }
  const queued = code === '10605' || queue?.isQueued === true || queue?.serviceAvailable === false
  const message = typeof value?.message === 'string' ? value.message : typeof value?.msg === 'string' ? value.msg : ''
  // Qoder's HTTP 406 "Session blocked" (or code 406) is its content safety check refusing
  // the conversation (magpie qoder 0.2.82, QwenLM/qwen-code#16915): a content filter, not a
  // lapsed sign-in or a transient failure, so it is not retried.
  const sensitive = code === '406' || status === 406
  // A 401/403 whose words say a plan's allowance is used up is a quota, not a lapsed
  // sign-in (magpie qoder 0.2.95). Qoder's own code 105 still wins.
  const allowance = [401, 403].includes(status) && code !== '105' && /\b(?:daily allowance exhausted|billing daily count exceeded|user quota exhausted)\b/i.test(message)
  const quota = ['110', '112', '113', '114', '115', '116', '117', '118', '119', '122'].includes(code) || allowance
  const kind = queued ? 'QODER_QUEUED' : sensitive ? 'QODER_CONTENT_FILTER' : quota ? 'QODER_QUOTA' : code === '105' || [401, 403].includes(status) && !code ? 'QODER_AUTH_EXPIRED' : [416, 430, 80411, 80412, 100400, 100401, 100403].includes(Number(code)) ? 'QODER_REQUEST_REJECTED' : 'QODER_UPSTREAM'
  // queueCount counts the request itself (1 = nothing ahead), so the number ahead is one less (magpie qoder 0.2.109).
  const queuedCount = Number(queue?.queueCount), ahead = Number.isFinite(queuedCount) && queuedCount > 1 ? Math.floor(queuedCount) - 1 : 0
  const failureStatus = sensitive ? 406 : allowance ? 429 : status
  return { code: kind, message: queued ? 'Qoder queued this model request.' : sensitive ? 'Qoder blocked this conversation as sensitive content.' : quota ? 'Qoder credits or plan quota is exhausted.' : 'Qoder rejected the request.', stage: 'request', retryable: queued || (!sensitive && !quota && !allowance && status >= 500), details: { status: failureStatus, upstreamCode: code, ...(queued ? { retryAfterSeconds: Number(queue?.retryAfterSeconds) > 0 ? Math.ceil(Number(queue.retryAfterSeconds)) : 30, ahead } : {}) } }
}
async function* frames(bytes, signal) {
  let text = ''; const decoder = new TextDecoder()
  for await (const chunk of bytes) {
    if (signal?.aborted) fail('QODER_CANCELLED')
    text = (text + decoder.decode(chunk, { stream: true })).replace(/\r\n/g, '\n')
    if (text.length > 4 * 1024 * 1024) fail('QODER_FRAME_TOO_LARGE')
    let end
    while ((end = text.indexOf('\n\n')) >= 0) { const block = text.slice(0, end); text = text.slice(end + 2); const data = block.split('\n').filter(line => line.startsWith('data:')).map(line => line.slice(5).trimStart()).join('\n'); if (data) yield data }
  }
  text += decoder.decode(); if (text.trim()) fail('QODER_STREAM_TRUNCATED')
}
export async function* transformQoderStream(bytes, { signal, requestId = 'qoder' } = {}) {
  let ended = false, finishReason = null, buffer = '', toolIndex = 0
  const native = new Map(), slots = new Map(), packet = delta => ({ id: requestId, choices: [{ index: 0, delta, finish_reason: null }] })
  function* text(value, final = false) {
    buffer += value
    for (;;) {
      const starts = [buffer.indexOf('<tool_call>'), buffer.indexOf('<function=')].filter(n => n >= 0), start = starts.length ? Math.min(...starts) : -1
      if (start < 0) {
        let keep = 0
        if (!final) for (const opener of ['<tool_call>', '<function=']) for (let n = 1; n < opener.length; n++) if (buffer.endsWith(opener.slice(0, n))) keep = Math.max(keep, n)
        if (buffer.length > keep) yield packet({ content: buffer.slice(0, buffer.length - keep) })
        buffer = keep ? buffer.slice(-keep) : ''; return
      }
      if (start) yield packet({ content: buffer.slice(0, start) })
      buffer = buffer.slice(start)
      const jsonCall = buffer.startsWith('<tool_call>'), closer = jsonCall ? '</tool_call>' : '</function>', end = buffer.indexOf(closer)
      if (end < 0) { if (final) fail('QODER_TOOL_CALL_TRUNCATED'); return }
      let name, args
      if (jsonCall) { let parsed; try { parsed = JSON.parse(buffer.slice(11, end)) } catch { fail('QODER_INVALID_TOOL_CALL') }; name = parsed.name ?? parsed.function?.name; args = parsed.arguments ?? parsed.parameters ?? parsed.function?.arguments ?? {} }
      else {
        const header = /^<function=([^>]+)>/.exec(buffer); if (!header) fail('QODER_INVALID_TOOL_CALL'); name = header[1]; args = {}
        for (const parameter of buffer.slice(header[0].length, end).matchAll(/<parameter=([^>]+)>([\s\S]*?)<\/parameter>/g)) { let value = parameter[2]; try { value = JSON.parse(value) } catch {}; if (['__proto__', 'prototype', 'constructor'].includes(parameter[1])) fail('QODER_INVALID_TOOL_CALL'); args[parameter[1]] = value }
      }
      if (typeof name !== 'string' || !name.trim()) fail('QODER_INVALID_TOOL_CALL')
      yield packet({ tool_calls: [{ index: toolIndex, id: `call_${requestId}_${toolIndex++}`, type: 'function', function: { name, arguments: typeof args === 'string' ? args : JSON.stringify(args) } }] })
      buffer = buffer.slice(end + closer.length)
    }
  }
  for await (const data of frames(bytes, signal)) {
    if (data === '[DONE]') { ended = true; break }
    let outer; try { outer = JSON.parse(data) } catch { fail('QODER_INVALID_FRAME') }
    if (outer?.statusCodeValue != null && outer.statusCodeValue !== 200) { const info = classifyFailure(Number(outer.statusCodeValue), outer.body ?? outer); fail(info.code, info.details) }
    const inner = Object.hasOwn(outer, 'body') ? outer.body : outer
    if (inner == null || inner === '') continue
    if (inner === '[DONE]') { ended = true; break }
    let chunk
    try { chunk = typeof inner === 'string' ? JSON.parse(inner) : inner } catch { fail('QODER_INVALID_FRAME') }
    if (chunk == null || typeof chunk !== 'object') continue
    if (!Array.isArray(chunk.choices) && (chunk.error || chunk.code != null && chunk.message)) { const info = classifyFailure(502, chunk); fail(info.code, info.details) }
    if (chunk.usage) yield encode({ choices: [], usage: chunk.usage })
    for (const choice of chunk.choices ?? []) {
      const delta = choice.delta ?? choice.message ?? {}
      if (delta.reasoning_content) yield encode(packet({ reasoning_content: delta.reasoning_content }))
      if (typeof delta.content === 'string') for (const output of text(delta.content)) yield encode(output)
      for (const call of delta.tool_calls ?? []) {
        const slot = call.index ?? 0
        let record = slots.get(slot)
        if (!record || call.id && call.id !== record.id) { record = { index: toolIndex++, id: call.id ?? `call_${requestId}_${toolIndex}`, name: '', args: '' }; native.set(record.index, record); slots.set(slot, record) }
        if (call.function?.name) record.name += call.function.name === record.name ? '' : call.function.name
        if (call.function?.arguments) record.args += call.function.arguments
      }
      if (choice.finish_reason != null) { finishReason = choice.finish_reason; ended = true }
    }
  }
  if (!ended) fail('QODER_STREAM_TRUNCATED')
  for (const output of text('', true)) yield encode(output)
  for (const record of native.values()) { if (!record.name) fail('QODER_INVALID_TOOL_CALL'); yield encode(packet({ tool_calls: [{ index: record.index, id: record.id, type: 'function', function: { name: record.name, arguments: record.args || '{}' } }] })) }
  yield encode({ id: requestId, choices: [{ index: 0, delta: {}, finish_reason: toolIndex ? 'tool_calls' : finishReason ?? 'stop' }] }); yield encode('[DONE]')
}
