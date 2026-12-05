import {
  PACKAGE_ID, VERSION, fail, record, normalizeOptions, validatePayload,
  transformWholeResponse, createStreamState, reduceStreamEvent,
} from './protocol.mjs'

function accountKey(value) {
  if (value === undefined) return null
  validatePayload(value)
  return JSON.stringify(Object.keys(value).sort().map(key => [key, value[key]]))
}

function streamKey(event, context, required = false) {
  const session = event.sessionId ?? context.sessionId
  const request = event.turnId ?? context.requestId
  if (required && (typeof session !== 'string' || !session || typeof request !== 'string' || !request)) fail('THINK_TAGS_STREAM_IDENTITY_REQUIRED')
  if (event.sessionId !== undefined && context.sessionId !== undefined && event.sessionId !== context.sessionId || event.turnId !== undefined && context.requestId !== undefined && event.turnId !== context.requestId) fail('THINK_TAGS_STREAM_IDENTITY_MISMATCH')
  return JSON.stringify([session, request, accountKey(event.accountRef ?? context.accountRef)])
}

function nativeEvent(event, state, options, context) {
  if (!record(event) || typeof event.type !== 'string') fail('THINK_TAGS_EVENT_INVALID')
  if (state.terminal) fail('THINK_TAGS_STREAM_TERMINATED')
  if (event.requestId !== undefined && context.requestId !== undefined && event.requestId !== context.requestId) fail('THINK_TAGS_STREAM_IDENTITY_MISMATCH')
  const chat = ['chat', 'openai-chat', undefined].includes(context.protocol)
  if (options.mode === 'to_content') {
    // Native event.type is host-bound: reasoning cannot become text here.
    if (chat && event.type === 'reasoning') fail('THINK_TAGS_NATIVE_CONVERSION_UNAVAILABLE')
  } else if (event.type === 'text') {
    if (!record(event.payload) || typeof event.payload.text !== 'string') fail('THINK_TAGS_EVENT_INVALID')
    const wire = { type: 'content_block_delta', index: event.payload.index ?? 0, delta: { type: 'text_delta', text: event.payload.text } }
    const result = reduceStreamEvent(wire, state, options)
    return { event: { ...event, payload: { ...event.payload, text: result.events[0].delta.text } }, state: result.state }
  }
  if (['finish', 'error', 'cancelled'].includes(event.type)) {
    // A native finish cannot carry text or expand into a second ExecuteEvent.
    if (event.type === 'finish' && state.slots.some(slot => slot.pending)) fail('THINK_TAGS_NATIVE_FLUSH_REQUIRED')
    return { event, state: { ...state, terminal: true } }
  }
  return { event, state }
}

export function createThinkTagsController(configuration = {}) {
  const options = normalizeOptions(configuration)
  const streams = new Map()
  let closed = false
  const hook = Object.freeze({ event: 'response', async handle(event, context = {}) {
    if (closed) fail('THINK_TAGS_HOST_CLOSED')
    if (!record(event) || event.type !== 'response') fail('THINK_TAGS_EVENT_INVALID')
    if (event.accountRef !== undefined && context.accountRef !== undefined && accountKey(event.accountRef) !== accountKey(context.accountRef)) fail('THINK_TAGS_ACCOUNT_SCOPE_MISMATCH')
    if (context.hostDerived !== true) return { payload: event.payload }
    if (context.phase === 'cleanup') {
      streams.delete(streamKey(event, context))
      return { payload: event.payload }
    }
    if (context.signal?.aborted) fail('CANCELLED')
    if (!['stream', 'response'].includes(context.phase)) return { payload: event.payload }
    const payload = event.payload
    validatePayload(payload)
    if (context.phase === 'response') {
      const wrapped = record(payload.response)
      const response = transformWholeResponse(wrapped ? payload.response : payload, options, context.status ?? 200)
      return { payload: wrapped && response !== payload.response ? { ...payload, response } : wrapped ? payload : response }
    }
    const key = streamKey(event, context, true)
    if (!streams.has(key) && streams.size >= 256) fail('THINK_TAGS_STREAM_LIMIT')
    let state = streams.get(key) ?? createStreamState()
    let result
    if (record(payload.executeEvent)) {
      const native = nativeEvent(payload.executeEvent, state, options, context)
      state = native.state
      result = { ...payload, executeEvent: native.event }
    } else if (Array.isArray(payload.events)) {
      const events = []
      for (const wire of payload.events) {
        const next = reduceStreamEvent(wire, state, options)
        events.push(...next.events)
        state = next.state
      }
      result = { ...payload, events }
    } else fail('THINK_TAGS_STREAM_PAYLOAD_INVALID')
    if (context.signal?.aborted) fail('CANCELLED')
    streams.set(key, state)
    return { payload: result }
  } })
  return Object.freeze({
    enhancements: Object.freeze({ 'think-tags': hook }),
    close() { streams.clear(); closed = true },
  })
}

export function createMiddlewareThinkTagsHostServices(ports = {}) {
  if (!record(ports.configuration)) fail('THINK_TAGS_CONFIGURATION_REQUIRED')
  const controller = createThinkTagsController(ports.configuration)
  return Object.freeze({
    adapter: null,
    requestProfiles: Object.freeze({}),
    credentialBindings: Object.freeze([]),
    providerDescriptor: null,
    services: Object.freeze({ hooks: controller.enhancements['think-tags'] }),
    integrationStatus: Object.freeze({ packageId: PACKAGE_ID, version: VERSION, kind: 'enhancement', realUpstream: 'NOT_RUN', productionRegistration: 'NOT_CONNECTED', network: 'not-required' }),
    async close() { controller.close() },
  })
}
