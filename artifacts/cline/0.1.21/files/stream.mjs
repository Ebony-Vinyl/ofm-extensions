import { fail, clone } from './protocol.mjs'
export function errorOf(status, diagnostic) {
  let value = diagnostic; if (typeof value === 'string') { try { value = JSON.parse(value) } catch {} }
  const msg = typeof value === 'string' ? value : value?.error?.message ?? value?.message ?? '', code = value?.error?.code ?? value?.code
  const reason = status === 403 && /client-supplied\s+["“]providerOptions["”]\s+model routing is not supported/i.test(msg) ? 'CLINE_ROUTING_UNSUPPORTED' : code === 'ENTITLEMENT_ERROR' || /the user is not subscribed to required model plan|no access to clinepass subscription models yet/i.test(msg) ? 'CLINE_PLAN_REQUIRED' : status === 402 || code === 'insufficient_credits' || /insufficient_credits|insufficient balance.*cline credits balance/i.test(msg) ? 'CLINE_CREDITS_EXHAUSTED' : status === 401 || status === 403 && /^(?:unauthorized|invalid[ _]token|sign[ -]?in|not signed in|token (?:expired|invalid|revoked)|(?:access |refresh )?token expired)$/i.test(msg.trim()) ? 'CLINE_AUTH_REJECTED' : status === 429 || code === 'SPEND_LIMIT_EXCEEDED' || /\b(?:rate limit|too many requests|quota exceeded|spend limit)\b/i.test(msg) ? 'CLINE_USAGE_LIMIT' : 'CLINE_UPSTREAM'
  return { code: reason, message: reason === 'CLINE_ROUTING_UNSUPPORTED' ? 'Cline refused upstream pinning; disable pinUpstream to use its routing.' : reason, stage: 'request', retryable: reason === 'CLINE_USAGE_LIMIT' || status >= 500, details: { status, ...(status === 401 ? { signIn: 'expired' } : {}) } }
}
export async function* pieces(source, signal) {
  const decoder = new TextDecoder('utf-8', { fatal: true }); let buffer = '', data = [], terminal, done = false, sawSSE = false, raw = '', count = 0
  function* frame(text) {
    if (text === '[DONE]') { done = true; return }; let value; try { value = JSON.parse(text) } catch { fail('CLINE_STREAM_JSON_INVALID', 502) }
    value = value?.data?.choices ? value.data : value
    if (value?.error) throw Object.assign(new Error('CLINE_STREAM_REJECTED'), { code: 'CLINE_STREAM_REJECTED', failure: errorOf(value.error.status ?? value.error.code ?? 502, value) })
    if (value?.usage) yield { type: 'tokens', tokens: value.usage }
    for (const choice of value?.choices ?? []) {
      const delta = choice.delta ?? choice.message ?? {}
      if (typeof delta.content === 'string' && delta.content) yield { type: 'text', payload: { text: delta.content } }
      if (typeof (delta.reasoning_content ?? delta.reasoning) === 'string' && (delta.reasoning_content ?? delta.reasoning)) yield { type: 'reasoning', payload: { text: delta.reasoning_content ?? delta.reasoning } }
      for (const call of delta.tool_calls ?? []) yield { type: 'tool-call', payload: { index: call.index ?? 0, ...(call.id ? { toolId: call.id } : {}), ...(call.function?.name ? { name: call.function.name } : {}), fragment: call.function?.arguments ?? '' } }
      if (choice.finish_reason) terminal = { type: 'finish', reason: choice.finish_reason }
    }
  }
  for await (const bytes of source) {
    if (signal?.aborted) fail('CANCELLED'); buffer += decoder.decode(bytes, { stream: true }); if (buffer.length > 4 * 1024 * 1024) fail('CLINE_FRAME_TOO_LARGE', 502)
    let end; while ((end = buffer.indexOf('\n')) >= 0) { const line = buffer.slice(0, end).replace(/\r$/, ''); buffer = buffer.slice(end + 1); if (++count > 1000000) fail('CLINE_TOO_MANY_FRAMES', 502); if (line.startsWith('data:')) { sawSSE = true; data.push(line.slice(5).trimStart()) } else if (!line && data.length) { yield* frame(data.join('\n')); data = [] } else if (!sawSSE && line.trim() && !line.startsWith(':') && !/^(?:event|id|retry):/.test(line)) { raw += line + '\n'; if (raw.length > 4 * 1024 * 1024) fail('CLINE_FRAME_TOO_LARGE', 502) } }
  }
  buffer += decoder.decode(); if (signal?.aborted) fail('CANCELLED')
  if (buffer.startsWith('data:')) { sawSSE = true; data.push(buffer.slice(5).trimStart()) } else if (!sawSSE) raw += buffer
  if (data.length) yield* frame(data.join('\n')); if (!sawSSE && raw.trim()) yield* frame(raw.trim())
  if (!terminal) { if (!done) fail('CLINE_STREAM_TRUNCATED', 502); terminal = { type: 'finish', reason: 'stop' } }
  yield terminal
}
export function tokenUsage(accountRef, tokens, at) {
  const metrics = { input_tokens: tokens.prompt_tokens ?? tokens.input_tokens, output_tokens: tokens.completion_tokens ?? tokens.output_tokens, cache_read_tokens: tokens.prompt_tokens_details?.cached_tokens ?? tokens.input_tokens_details?.cached_tokens, cache_write_tokens: tokens.prompt_tokens_details?.cache_write_tokens, reasoning_tokens: tokens.completion_tokens_details?.reasoning_tokens ?? tokens.output_tokens_details?.reasoning_tokens }
  const windows = Object.entries(metrics).map(([id, value]) => { const used = Number.isSafeInteger(value) && value >= 0 ? value : null; return { id, state: used === null ? 'unknown' : 'known', unit: 'tokens', used, limit: null, remaining: null, resetsAt: null } }), known = windows.some(row => row.state === 'known')
  return { accountRef: clone(accountRef), fetchedAt: at, state: known ? 'known' : 'unknown', windows, plan: null, credits: null, calls: known ? 1 : null }
}
