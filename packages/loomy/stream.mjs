import { fail, clone } from './protocol.mjs'
export function errorOf(status, diagnostic) {
  let value = diagnostic; if (typeof value === 'string') { try { value = JSON.parse(value) } catch {} }
  const vendorCode = String(value?.code ?? '').trim(), message = typeof value === 'string' ? value : value?.desc ?? value?.message ?? value?.error?.message ?? ''
  const told = typeof message === 'string' ? message : '', tooLarge = [400, 413, 422].includes(status) && /请求有误，请重试|若多次出现请更新应用版本/.test(told)
  const code = ['020002', '100002'].includes(vendorCode) ? 'LOOMY_SESSION_EXPIRED' : [401, 403].includes(status) ? 'LOOMY_GATEWAY_BLOCKED' : tooLarge ? 'LOOMY_BODY_TOO_LARGE' : [400, 413, 422].includes(status) && /内容太长(?:了)?|内容过长|上下文超出长度限制/.test(message) ? 'LOOMY_CONTEXT_TOO_LONG' : status === 429 ? 'LOOMY_RATE_LIMIT' : status === 402 ? 'LOOMY_POINTS_EXHAUSTED' : vendorCode && vendorCode !== '000000' ? 'LOOMY_BUSINESS_REJECTED' : 'LOOMY_UPSTREAM'
  return { code, message: code, stage: 'request', retryable: code === 'LOOMY_GATEWAY_BLOCKED' || code === 'LOOMY_RATE_LIMIT' || status >= 500, details: { status: code === 'LOOMY_SESSION_EXPIRED' ? 401 : code === 'LOOMY_GATEWAY_BLOCKED' || status === 200 ? 502 : tooLarge ? 413 : status, ...(tooLarge ? { cap: 3 * 1024 * 1024, ...(told.slice(0, 200) ? { said: told.slice(0, 200) } : {}) } : {}), ...(vendorCode && /^[A-Za-z0-9_-]{1,64}$/.test(vendorCode) ? { vendorCode } : {}) } }
}
export async function* pieces(source, signal) {
  const decoder = new TextDecoder('utf-8', { fatal: true }); let buffer = '', data = [], raw = '', sse = false, terminal, done = false, count = 0
  function* frame(text) {
    if (text === '[DONE]') { done = true; return }; let value; try { value = JSON.parse(text) } catch { fail('LOOMY_STREAM_JSON_INVALID', 502) }
    if (value?.code && String(value.code) !== '000000' || value?.error) throw Object.assign(new Error('LOOMY_STREAM_REJECTED'), { code: 'LOOMY_STREAM_REJECTED', failure: errorOf(200, value) })
    if (value?.data?.choices) value = value.data
    if (value?.usage) yield { type: 'tokens', tokens: value.usage }
    for (const choice of value?.choices ?? []) {
      const delta = choice.delta ?? choice.message ?? {}
      if (typeof delta.content === 'string' && delta.content) yield { type: 'text', payload: { text: delta.content } }
      const thinking = delta.reasoning_content ?? delta.reasoning; if (typeof thinking === 'string' && thinking) yield { type: 'reasoning', payload: { text: thinking } }
      for (const call of delta.tool_calls ?? []) yield { type: 'tool-call', payload: { index: call.index ?? 0, ...(call.id ? { toolId: call.id } : {}), ...(call.function?.name ? { name: call.function.name } : {}), fragment: call.function?.arguments ?? '' } }
      if (choice.finish_reason) terminal = { type: 'finish', reason: choice.finish_reason }
    }
  }
  for await (const chunk of source) {
    if (signal?.aborted) fail('CANCELLED'); buffer += decoder.decode(chunk, { stream: true }); if (buffer.length > 4 * 1024 * 1024) fail('LOOMY_FRAME_TOO_LARGE', 502)
    let at; while ((at = buffer.indexOf('\n')) >= 0) {
      const line = buffer.slice(0, at).replace(/\r$/, ''); buffer = buffer.slice(at + 1); if (++count > 1000000) fail('LOOMY_TOO_MANY_FRAMES', 502)
      if (line.startsWith('data:')) { sse = true; data.push(line.slice(5).trimStart()) } else if (!line && data.length) { yield* frame(data.join('\n')); data = [] } else if (!sse && line.trim() && !line.startsWith(':') && !/^(?:event|id|retry):/.test(line)) { raw += line + '\n'; if (raw.length > 4 * 1024 * 1024) fail('LOOMY_FRAME_TOO_LARGE', 502) }
    }
  }
  buffer += decoder.decode(); if (signal?.aborted) fail('CANCELLED')
  if (buffer.startsWith('data:')) { sse = true; data.push(buffer.slice(5).trimStart()) } else if (!sse) raw += buffer
  if (data.length) yield* frame(data.join('\n')); if (!sse && raw.trim()) yield* frame(raw.trim())
  if (!terminal) { if (!done) fail('LOOMY_STREAM_TRUNCATED', 502); terminal = { type: 'finish', reason: 'stop' } }; yield terminal
}
export function tokenUsage(accountRef, tokens, at) {
  const metrics = { input_tokens: tokens.prompt_tokens ?? tokens.input_tokens, output_tokens: tokens.completion_tokens ?? tokens.output_tokens, cache_read_tokens: tokens.prompt_tokens_details?.cached_tokens ?? tokens.input_tokens_details?.cached_tokens, cache_write_tokens: tokens.prompt_tokens_details?.cache_write_tokens, reasoning_tokens: tokens.completion_tokens_details?.reasoning_tokens ?? tokens.output_tokens_details?.reasoning_tokens }
  const windows = Object.entries(metrics).map(([id, value]) => { const used = Number.isSafeInteger(value) && value >= 0 ? value : null; return { id, state: used === null ? 'unknown' : 'known', unit: 'tokens', used, limit: null, remaining: null, resetsAt: null } }), known = windows.some(row => row.state === 'known')
  return { accountRef: clone(accountRef), fetchedAt: at, state: known ? 'known' : 'unknown', windows, plan: null, credits: null, calls: known ? 1 : null }
}
