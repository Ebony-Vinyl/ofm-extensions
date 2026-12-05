import { fail, clone } from './protocol.mjs'
const FINISH = { 'tool-calls': 'tool_calls', 'tool-use': 'tool_calls', tool_use: 'tool_calls', length: 'length', 'max-tokens': 'length', max_tokens: 'length', 'content-filter': 'content_filter' }
export function errorOf(status, diagnostic) {
  const text = typeof diagnostic === 'string' ? diagnostic : JSON.stringify(diagnostic ?? {}), code = /cmd_zdr_no_providers/i.test(text) ? 'COMMANDCODE_ZDR_UNAVAILABLE' : /model_not_in_plan/i.test(text) ? 'COMMANDCODE_MODEL_NOT_IN_PLAN' : /premium_credits_exhausted|insufficient credits|out of credits/i.test(text) || status === 402 ? 'COMMANDCODE_QUOTA' : /rate.limit|usage.window/i.test(text) || status === 429 ? 'COMMANDCODE_RATE_LIMIT' : status === 401 ? 'COMMANDCODE_AUTH_REJECTED' : status === 403 ? 'COMMANDCODE_ACCESS_DENIED' : 'COMMANDCODE_UPSTREAM'
  return { code, message: code, stage: 'request', retryable: code === 'COMMANDCODE_RATE_LIMIT' || status >= 500, details: { status } }
}
export async function* lines(source, signal) {
  const decoder = new TextDecoder('utf-8', { fatal: true }); let buffer = '', count = 0
  for await (const chunk of source) { if (signal?.aborted) fail('CANCELLED'); buffer += decoder.decode(chunk, { stream: true }); if (buffer.length > 4 * 1024 * 1024) fail('COMMANDCODE_FRAME_TOO_LARGE'); let end; while ((end = buffer.indexOf('\n')) >= 0) { if (++count > 1000000) fail('COMMANDCODE_TOO_MANY_FRAMES'); yield buffer.slice(0, end).replace(/\r$/, ''); buffer = buffer.slice(end + 1) } }
  buffer += decoder.decode(); if (signal?.aborted) fail('CANCELLED'); if (buffer.trim()) yield buffer
}
const json = line => { try { return JSON.parse(line) } catch { fail('COMMANDCODE_STREAM_JSON_INVALID', 502) } }
export async function* pieces(source, wire, signal) {
  let finished = false, said = false, tools = 0, cacheWrite = 0, data = []; const toolIndices = new Map(), toolNames = new Map()
  const process = value => {
    const out = [], text = (type, value) => { if (typeof value === 'string' && value) { said = true; out.push({ type, payload: { text: value } }) } }, tool = (index, id, name, fragment) => { said = true; tools++; out.push({ type: 'tool-call', payload: { index, ...(id ? { toolId: id } : {}), ...(name ? { name } : {}), fragment: fragment ?? '' } }) }, end = reason => { finished = true; out.push({ type: 'finish', reason: FINISH[reason] ?? reason ?? (tools ? 'tool_calls' : 'stop') }) }
    if (value.error || value.type === 'error' || value.type === 'response.failed') throw Object.assign(new Error('COMMANDCODE_STREAM_REJECTED'), { code: 'COMMANDCODE_STREAM_REJECTED', failure: errorOf(value.error?.statusCode ?? value.error?.status ?? 502, value.error ?? value.response?.error) })
    if (wire === 'commandcode-go') {
      if (value.type === 'text-delta') text('text', value.text)
      else if (value.type === 'reasoning-delta') text('reasoning', value.text)
      else if (value.type === 'tool-call' && !value.providerExecuted) { let args = value.input ?? value.args ?? {}; if (typeof args !== 'string') args = JSON.stringify(args); else { try { args = JSON.stringify(JSON.parse(args)) } catch { fail('COMMANDCODE_TOOL_ARGUMENTS_INVALID', 502) } }; tool(tools, value.toolCallId ?? `commandcode-call-${tools}`, value.toolName, args) }
      else if (value.type === 'cache-write-tokens') cacheWrite = Math.max(cacheWrite, value.cacheWriteTokens ?? 0)
      else if (value.type === 'finish') { const u = value.totalUsage ?? {}; out.push({ type: 'tokens', tokens: { input: u.inputTokens ?? 0, output: u.outputTokens ?? 0, cached: u.inputTokenDetails?.cacheReadTokens ?? 0, cacheWrite: Math.max(cacheWrite, u.inputTokenDetails?.cacheWriteTokens ?? 0), reasoning: u.outputTokenDetails?.reasoningTokens ?? 0 } }); end(value.finishReason === 'stop' && tools ? 'tool_calls' : FINISH[value.finishReason] ?? 'stop') }
      else if (value.type === 'abort') end('stop')
    } else if (wire === 'openai-chat') {
      for (const choice of value.choices ?? []) { const delta = choice.delta ?? {}; text('text', delta.content); text('reasoning', delta.reasoning_content ?? delta.reasoning); for (const call of delta.tool_calls ?? []) tool(call.index ?? 0, call.id, call.function?.name, call.function?.arguments); if (choice.finish_reason) end(choice.finish_reason) }
      if (value.usage) out.unshift({ type: 'tokens', tokens: { input: value.usage.prompt_tokens ?? 0, output: value.usage.completion_tokens ?? 0, cached: value.usage.prompt_tokens_details?.cached_tokens ?? 0, reasoning: value.usage.completion_tokens_details?.reasoning_tokens ?? 0 } })
    } else if (wire === 'anthropic-messages') {
      if (value.type === 'message_start' && value.message?.usage) out.push({ type: 'tokens', tokens: { input: value.message.usage.input_tokens ?? 0, cached: value.message.usage.cache_read_input_tokens ?? 0, cacheWrite: value.message.usage.cache_creation_input_tokens ?? 0 } })
      else if (value.type === 'content_block_start') { const block = value.content_block; if (block?.type === 'tool_use') { toolNames.set(value.index, block); tool(value.index, block.id, block.name, block.input && Object.keys(block.input).length ? JSON.stringify(block.input) : '') }; if (block?.type === 'text') text('text', block.text); if (block?.type === 'thinking') text('reasoning', block.thinking) }
      else if (value.type === 'content_block_delta') { text('text', value.delta?.text); text('reasoning', value.delta?.thinking); if (value.delta?.type === 'input_json_delta') tool(value.index, undefined, undefined, value.delta.partial_json) }
      else if (value.type === 'message_delta') { if (value.usage) out.push({ type: 'tokens', tokens: { output: value.usage.output_tokens ?? 0 } }); if (value.delta?.stop_reason) end(value.delta.stop_reason) }
      else if (value.type === 'message_stop' && !finished) end('stop')
    } else if (wire === 'openai-responses') {
      if (value.type === 'response.output_text.delta') text('text', value.delta)
      else if (['response.reasoning_text.delta', 'response.reasoning_summary_text.delta'].includes(value.type)) text('reasoning', value.delta)
      else if (value.type === 'response.output_item.added' && value.item?.type === 'function_call') { const index = toolIndices.size; toolIndices.set(value.output_index, index); tool(index, value.item.call_id ?? value.item.id, value.item.name, value.item.arguments ?? '') }
      else if (value.type === 'response.function_call_arguments.delta') tool(toolIndices.get(value.output_index) ?? value.output_index ?? 0, undefined, undefined, value.delta)
      else if (['response.completed', 'response.incomplete'].includes(value.type)) { const u = value.response?.usage ?? {}; out.push({ type: 'tokens', tokens: { input: u.input_tokens ?? 0, output: u.output_tokens ?? 0, cached: u.input_tokens_details?.cached_tokens ?? 0, reasoning: u.output_tokens_details?.reasoning_tokens ?? 0 } }); end(value.type === 'response.incomplete' ? 'length' : tools ? 'tool_calls' : 'stop') }
    }
    return out
  }
  let terminal
  const emit = function* (value) { for (const event of process(value)) { if (event.type === 'finish') terminal = event; else yield event } }
  for await (const line of lines(source, signal)) {
    if (wire === 'commandcode-go') { if (line.trim()) yield* emit(json(line)); continue }
    if (line.startsWith('data:')) { data.push(line.slice(5).trimStart()); continue }
    if (!line.trim() && data.length) { const raw = data.join('\n'); data = []; if (raw !== '[DONE]') yield* emit(json(raw)) }
  }
  if (data.length && data.join('\n') !== '[DONE]') yield* emit(json(data.join('\n')))
  if (!finished) { if (wire !== 'commandcode-go' || !said) fail('COMMANDCODE_STREAM_TRUNCATED', 502); yield { type: 'text', payload: { text: '\n\n(The reply was cut short: Command Code closed the stream before it finished. Ask again to go on.)' } }; terminal = { type: 'finish', reason: tools ? 'tool_calls' : 'stop' } }
  yield terminal
}
export function tokenUsage(accountRef, tokens, at) { return { accountRef: clone(accountRef), fetchedAt: at, state: 'known', windows: [], plan: null, credits: null, calls: 1, extensions: { inputTokens: tokens.input ?? 0, outputTokens: tokens.output ?? 0, cachedInputTokens: tokens.cached ?? 0, cacheWriteInputTokens: tokens.cacheWrite ?? 0, reasoningTokens: tokens.reasoning ?? 0 } } }
