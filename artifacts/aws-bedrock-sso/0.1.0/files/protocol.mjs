export * from './common.mjs'
import { descriptors, validatedChat, record, fail, checkAbort, tokenUsage, errorOf, RESPONSE_PROTOCOL } from './common.mjs'
import { eventFrames } from './eventstream.mjs'

export const REGION = 'us-west-2'
export const ORIGIN = `https://bedrock-runtime.${REGION}.amazonaws.com`
export function prepareRequest(request, context) {
  const { body, model, credentialRef } = validatedChat(request, context)
  if (body.thinking !== undefined || body.enable_thinking !== undefined) fail('PARAMETER_DENIED')
  const messages = [], system = []
  for (const message of body.messages) {
    if (['system', 'developer'].includes(message.role)) {
      if (messages.length) fail('SYSTEM_ORDER')
      system.push({ text: message.content }); continue
    }
    const previous = messages.at(-1), content = { text: message.content }
    if (previous?.role === message.role) previous.content.push(content)
    else messages.push({ role: message.role, content: [content] })
  }
  if (messages[0]?.role !== 'user') fail('MESSAGES_INVALID')
  const converse = { messages }
  if (system.length) converse.system = system
  const inference = {}
  if (body.max_completion_tokens !== undefined || body.max_tokens !== undefined) inference.maxTokens = body.max_completion_tokens ?? body.max_tokens
  if (body.temperature !== undefined) inference.temperature = body.temperature
  if (body.top_p !== undefined) inference.topP = body.top_p
  if (body.stop !== undefined) inference.stopSequences = Array.isArray(body.stop) ? body.stop : [body.stop]
  if (Object.keys(inference).length) converse.inferenceConfig = inference
  if (body.reasoning_effort !== undefined) {
    if (!model.upstreamId.includes('.openai.') || !['low', 'medium', 'high', 'xhigh', 'max'].includes(body.reasoning_effort)) fail('PARAMETER_DENIED')
    converse.additionalModelRequestFields = { reasoning: { effort: body.reasoning_effort } }
  }
  return { requestId: request.requestId, transport: 'http', method: 'POST', url: `${ORIGIN}/model/${encodeURIComponent(model.upstreamId)}/converse-stream`,
    headers: { accept: 'application/vnd.amazon.eventstream', 'content-type': 'application/json' }, body: converse, credentialRef, responseProtocol: RESPONSE_PROTOCOL }
}
const reasons = { end_turn: 'stop', stop_sequence: 'stop', max_tokens: 'length', model_context_window_exceeded: 'length', content_filtered: 'content_filter', guardrail_intervened: 'content_filter' }
export async function* responseEvents(source, { signal, accountRef } = {}) {
  let started = false, reason, sawMetadata = false
  const blocks = new Set()
  for await (const { headers, payload } of eventFrames(source, { signal })) {
    checkAbort(signal)
    if (!record(payload)) fail('RESPONSE_INVALID')
    const messageType = headers[':message-type'], type = headers[':event-type']
    if (messageType === 'exception' || messageType === 'error') { yield { type: 'error', error: errorOf({ code: headers[':exception-type'] ?? headers[':error-code'] ?? type }) }; return }
    if (messageType !== 'event') fail('EVENTSTREAM_INVALID')
    if (type === 'messageStart') {
      if (started || reason || payload.role !== 'assistant') fail('EVENT_ORDER')
      started = true; continue
    }
    if (!started) fail('EVENT_ORDER')
    if (type === 'messageStop') {
      if (reason) fail('DUPLICATE_FINISH')
      if (blocks.size || !Object.hasOwn(reasons, payload.stopReason)) fail('EVENT_ORDER')
      reason = reasons[payload.stopReason]; continue
    }
    if (type === 'metadata') {
      if (!reason || sawMetadata) fail('EVENT_ORDER')
      sawMetadata = true
      if (payload.usage) yield { type: 'usage', usage: tokenUsage(payload.usage, accountRef) }
      continue
    }
    if (reason) fail('EVENT_ORDER')
    const index = payload.contentBlockIndex
    if (!Number.isSafeInteger(index) || index < 0 || index > 1024) fail('EVENT_ORDER')
    if (type === 'contentBlockStart') {
      if (blocks.has(index) || payload.start?.toolUse) fail('EVENT_ORDER')
      blocks.add(index)
    } else if (type === 'contentBlockDelta') {
      blocks.add(index)
      const delta = payload.delta
      if (!record(delta) || delta.toolUse || Object.keys(delta).some(key => !['text', 'reasoningContent'].includes(key))) fail('RESPONSE_UNSUPPORTED')
      if (delta.text !== undefined) { if (typeof delta.text !== 'string') fail('RESPONSE_INVALID'); if (delta.text) yield { type: 'text', payload: { text: delta.text, index } } }
      if (delta.reasoningContent?.text !== undefined) { if (typeof delta.reasoningContent.text !== 'string') fail('RESPONSE_INVALID'); yield { type: 'reasoning', payload: { text: delta.reasoningContent.text, index } } }
    } else if (type === 'contentBlockStop') {
      if (!blocks.delete(index)) fail('EVENT_ORDER')
    } else fail('EVENT_UNSUPPORTED')
  }
  checkAbort(signal)
  if (!reason || blocks.size) fail('STREAM_TRUNCATED')
  yield { type: 'finish', reason }
}
