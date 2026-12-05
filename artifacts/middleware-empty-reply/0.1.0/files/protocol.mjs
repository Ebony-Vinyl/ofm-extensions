export const PACKAGE_ID = 'middleware-empty-reply'
export const VERSION = '0.1.0'
export const hookDescriptors = Object.freeze([
  Object.freeze({ id: 'empty-reply', event: 'response', priority: 0, errorPolicy: 'fail-closed', cancellable: false }),
])

export const fail = code => { throw Object.assign(new Error(code), { code }) }
export const record = value => value !== null && typeof value === 'object' && !Array.isArray(value)

export function normalizeOptions(input = {}) {
  if (!record(input) || Object.keys(input).length !== 0) fail('EMPTY_REPLY_OPTIONS_INVALID')
  return Object.freeze({})
}

function carriesAnswer(part) {
  if (!part || typeof part !== 'object') return false
  switch (part.type) {
    case 'text':
    case 'output_text': return Boolean(part.text)
    case 'refusal': return Boolean(part.refusal)
    case 'thinking':
    case 'redacted_thinking':
    case 'reasoning':
    case 'summary_text':
    case 'reasoning_text': return false
    case 'message': return (part.content || []).some(carriesAnswer)
    default: return true
  }
}

function listHasAnswer(items) {
  return (items || []).some(carriesAnswer)
}

function responseOutputHasAnswer(response) {
  return listHasAnswer(response?.output)
}

function normalizeProtocol(protocol) {
  if (protocol === 'messages') return 'anthropic'
  if (protocol === 'openai-responses') return 'responses'
  return protocol
}

const EMPTY_REPLY_MESSAGE = 'empty reply from the model (no text; try again)'

export function transformWholeResponse(body, protocol) {
  if (!record(body)) return undefined
  const flavor = normalizeProtocol(protocol)
  if (flavor === 'anthropic' && body.type === 'message' && body.stop_reason === 'end_turn' && !listHasAnswer(body.content)) {
    return { type: 'error', error: { type: 'api_error', message: EMPTY_REPLY_MESSAGE } }
  }
  if (flavor === 'responses' && body.status === 'completed' && !responseOutputHasAnswer(body)) {
    return { ...body, status: 'failed', error: { code: 'empty_reply', message: EMPTY_REPLY_MESSAGE } }
  }
  return undefined
}

function anthropicStreamEvent(event, state) {
  switch (event.type) {
    case 'content_block_start':
      if (carriesAnswer(event.content_block)) state.answered = true
      return false
    case 'content_block_delta': {
      const delta = event.delta || {}
      if (delta.type === 'text_delta') {
        if (delta.text) state.answered = true
      } else if (delta.type !== 'thinking_delta' && delta.type !== 'signature_delta') {
        state.answered = true
      }
      return false
    }
    case 'message_delta':
      if (!state.answered && (event.delta || {}).stop_reason === 'end_turn') {
        state.empty = true
        return true
      }
      return false
    case 'message_stop': return state.empty === true
    default: return false
  }
}

function responsesStreamEvent(event, state) {
  switch (event.type) {
    case 'response.output_item.added':
    case 'response.output_item.done':
      if (carriesAnswer(event.item)) state.answered = true
      return false
    case 'response.content_part.added':
    case 'response.content_part.done':
      if (carriesAnswer(event.part)) state.answered = true
      return false
    case 'response.output_text.delta':
      if (event.delta) state.answered = true
      return false
    case 'response.function_call_arguments.delta':
    case 'response.custom_tool_call_input.delta':
    case 'response.mcp_call_arguments.delta':
      state.answered = true
      return false
    case 'response.completed':
      if ((event.response || {}).status === 'incomplete') return false
      if (!state.answered && !responseOutputHasAnswer(event.response)) {
        state.empty = true
        return true
      }
      return false
    default: return false
  }
}

// Return undefined to keep a provider stream event and null to suppress the
// empty completion marker. State is owned by the caller for one stream only.
export function filterStreamEvent(event, context, state) {
  if (!state || !record(event)) return undefined
  const protocol = normalizeProtocol(context?.protocol)
  const drop = protocol === 'responses'
    ? responsesStreamEvent(event, state)
    : protocol === 'anthropic'
      ? anthropicStreamEvent(event, state)
      : false
  return drop ? null : undefined
}

function stableValue(value) {
  if (Array.isArray(value)) return '[' + value.map(stableValue).join(',') + ']'
  if (record(value)) return '{' + Object.keys(value).sort().map(key => JSON.stringify(key) + ':' + stableValue(value[key])).join(',') + '}'
  return JSON.stringify(value) ?? 'null'
}

function verifyAccountScope(event, context) {
  if (event?.accountRef !== undefined && context?.accountRef !== undefined && stableValue(event.accountRef) !== stableValue(context.accountRef)) {
    fail('EMPTY_REPLY_ACCOUNT_SCOPE_MISMATCH')
  }
}

function observeNativeStreamEvent(executeEvent, state, context) {
  if (!record(executeEvent) || typeof executeEvent.type !== 'string') fail('EMPTY_REPLY_EVENT_INVALID')
  if (state.terminal) fail('EMPTY_REPLY_STREAM_TERMINATED')
  if (executeEvent.type === 'text' && executeEvent.payload?.text) state.answered = true
  else if (executeEvent.type === 'tool-call') state.answered = true
  if (['error', 'cancelled', 'finish'].includes(executeEvent.type)) state.terminal = true
  if (executeEvent.type === 'finish' && !state.answered && !['length', 'max_tokens', 'max_output_tokens', 'refusal', 'tool_calls', 'tool_use'].includes(executeEvent.reason)) {
    // ExecuteEvent identity cannot be changed or dropped by a native hook.
    // Reject instead of inventing a successful finish or a token-limit reason.
    if (typeof context.reject === 'function') context.reject({ status: 502, message: EMPTY_REPLY_MESSAGE })
    fail('EMPTY_REPLY')
  }
  return executeEvent
}

export function createEmptyReplyHandlers(configuration = {}) {
  normalizeOptions(configuration)
  const streamStates = new Map()
  const handler = Object.freeze({ event: 'response', async handle(event, context = {}) {
    if (context.signal?.aborted) fail('CANCELLED')
    if (!record(event) || event.type !== 'response') fail('EMPTY_REPLY_EVENT_INVALID')
    verifyAccountScope(event, context)
    if (context.hostDerived !== true) return { payload: event.payload }

    const payload = event.payload
    const key = JSON.stringify([event.sessionId, event.turnId ?? context.requestId, stableValue(event.accountRef ?? context.accountRef ?? null)])
    if (context.phase === 'cleanup') {
      streamStates.delete(key)
      return { payload }
    }
    if (context.phase === 'stream' && record(payload?.executeEvent)) {
      if (typeof event.sessionId !== 'string' || typeof (event.turnId ?? context.requestId) !== 'string') fail('EMPTY_REPLY_STREAM_IDENTITY_REQUIRED')
      if (!streamStates.has(key) && streamStates.size >= 256) fail('EMPTY_REPLY_STREAM_LIMIT')
      const state = streamStates.get(key) ?? { answered: false, terminal: false }
      streamStates.set(key, state)
      observeNativeStreamEvent(payload.executeEvent, state, context)
      if (context.signal?.aborted) fail('CANCELLED')
      return { payload }
    }

    if (context.phase === 'response') {
      const wrapped = record(payload?.response)
      const body = wrapped ? payload.response : payload
      const transformed = transformWholeResponse(body, context.protocol)
      if (transformed !== undefined) {
        if (context.signal?.aborted) fail('CANCELLED')
        return { payload: wrapped ? { ...payload, response: transformed } : transformed }
      }
    }
    if (context.signal?.aborted) fail('CANCELLED')
    return { payload }
  } })
  return Object.freeze({ 'empty-reply': handler })
}
