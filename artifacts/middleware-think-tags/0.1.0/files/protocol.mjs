export const PACKAGE_ID = 'middleware-think-tags'
export const VERSION = '0.1.0'
export const hookDescriptors = Object.freeze([
  Object.freeze({ id: 'think-tags', event: 'response', priority: 0, errorPolicy: 'fail-closed', cancellable: false }),
])
export const fail = code => { throw Object.assign(new Error(code), { code }) }
export const record = value => value !== null && typeof value === 'object' && !Array.isArray(value)
const rejectedKeys = new Set(['__proto__', 'constructor', 'prototype', 'url', 'baseURL', 'baseUrl', 'headers', 'apiKey', 'authorization', 'accessToken', 'secretKey'])
const byteLimit = 4 * 1024 * 1024
const opening = '<think>'
const closing = '</think>'

function plain(value) {
  if (!record(value)) return false
  const prototype = Object.getPrototypeOf(value)
  // Accept plain JSON objects from another VM realm as well as this one.
  return prototype === null || Object.getPrototypeOf(prototype) === null && Object.hasOwn(prototype, 'constructor') && prototype.constructor?.name === 'Object'
}

export function normalizeOptions(input = {}) {
  if (!plain(input) || Reflect.ownKeys(input).some(key => key !== 'mode')) fail('THINK_TAGS_OPTIONS_INVALID')
  const descriptor = Object.getOwnPropertyDescriptor(input, 'mode')
  if (descriptor && !Object.hasOwn(descriptor, 'value')) fail('THINK_TAGS_OPTIONS_INVALID')
  const mode = descriptor ? descriptor.value : 'strip'
  if (mode !== 'strip' && mode !== 'to_content') fail('THINK_TAGS_OPTIONS_INVALID')
  return Object.freeze({ mode })
}

export function validatePayload(value) {
  let nodes = 0
  const seen = new Set()
  const visit = (item, depth) => {
    if (++nodes > 100000 || depth > 64) fail('THINK_TAGS_PAYLOAD_INVALID')
    if (item === null || typeof item === 'string' || typeof item === 'boolean' || typeof item === 'number' && Number.isFinite(item)) return
    if (!Array.isArray(item) && !plain(item) || seen.has(item)) fail('THINK_TAGS_PAYLOAD_INVALID')
    seen.add(item)
    for (const key of Reflect.ownKeys(item)) {
      if (Array.isArray(item) && key === 'length') continue
      if (typeof key !== 'string' || rejectedKeys.has(key)) fail('THINK_TAGS_PAYLOAD_INVALID')
      const descriptor = Object.getOwnPropertyDescriptor(item, key)
      if (!descriptor.enumerable || !Object.hasOwn(descriptor, 'value')) fail('THINK_TAGS_PAYLOAD_INVALID')
      visit(descriptor.value, depth + 1)
    }
    seen.delete(item)
  }
  if (!record(value) && !Array.isArray(value)) fail('THINK_TAGS_PAYLOAD_INVALID')
  visit(value, 0)
  if (new TextEncoder().encode(JSON.stringify(value)).length > byteLimit) fail('THINK_TAGS_PAYLOAD_TOO_LARGE')
}

function replaceField(object, field, edit) {
  if (!record(object) || typeof object[field] !== 'string') return object
  const text = edit(object[field])
  return text === object[field] ? object : { ...object, [field]: text }
}

function mapFirst(parts, type, edit) {
  const index = parts.findIndex(part => part?.type === type)
  if (index < 0) return parts
  const next = edit(parts[index])
  return next === parts[index] ? parts : parts.map((part, at) => at === index ? next : part)
}

function stripText(text) {
  return text.replace(/^\s*<think>[\s\S]*?<\/think>\s*/, '')
}

function stripMessageItem(item) {
  if (item?.type !== 'message' || !Array.isArray(item.content)) return item
  const content = mapFirst(item.content, 'output_text', part => replaceField(part, 'text', stripText))
  return content === item.content ? item : { ...item, content }
}

function reasoningOf(message) {
  return typeof message.reasoning_content === 'string' ? message.reasoning_content : typeof message.reasoning === 'string' ? message.reasoning : null
}

function convertMessage(message) {
  if (!record(message)) return message
  const reasoning = reasoningOf(message)
  // Empty reasoning_content intentionally takes precedence over reasoning.
  if (!reasoning) return message
  const next = { ...message, content: opening + '\n' + reasoning + '\n' + closing + '\n\n' + (message.content || '') }
  delete next.reasoning_content
  delete next.reasoning
  return next
}

export function transformWholeResponse(body, configuration = {}, status = 200) {
  validatePayload(body)
  const options = normalizeOptions(configuration)
  if (status >= 400) return body
  let result = body
  if (Array.isArray(body.choices)) {
    const choices = body.choices.map(choice => {
      if (!record(choice) || !record(choice.message)) return choice
      const message = options.mode === 'strip' ? replaceField(choice.message, 'content', stripText) : convertMessage(choice.message)
      return message === choice.message ? choice : { ...choice, message }
    })
    if (choices.some((choice, index) => choice !== body.choices[index])) result = { ...result, choices }
  }
  if (options.mode === 'to_content') return result
  if (Array.isArray(body.content)) {
    const content = mapFirst(body.content, 'text', part => replaceField(part, 'text', stripText))
    if (content !== body.content) result = { ...result, content }
  }
  if (Array.isArray(body.output)) {
    const output = body.output.map(stripMessageItem)
    if (output.some((item, index) => item !== body.output[index])) result = { ...result, output }
  }
  return result
}

export function createStreamState() {
  return { slots: [], terminal: false }
}

function slotKey(protocol, ...indices) {
  return JSON.stringify([protocol, ...indices])
}

function getSlot(state, key, address) {
  let slot = state.slots.find(row => row.key === key)
  if (!slot) {
    if (state.slots.length >= 256) fail('THINK_TAGS_SLOT_LIMIT')
    slot = { key, address, phase: 'probe', pending: '', reasoningPhase: 'fresh', ended: false }
    state.slots.push(slot)
  }
  return slot
}

function closingPrefix(text) {
  for (let length = Math.min(text.length, closing.length - 1); length > 0; length--) {
    const suffix = text.slice(-length)
    if (closing.startsWith(suffix)) return suffix
  }
  return ''
}

function filterPiece(slot, piece) {
  if (slot.ended) fail('THINK_TAGS_STREAM_TERMINATED')
  if (slot.phase === 'body') return piece
  let text = slot.pending + piece
  slot.pending = ''
  if (slot.phase === 'probe') {
    const candidate = text.replace(/^\s*/, '')
    if (candidate.startsWith(opening)) {
      text = candidate.slice(opening.length)
      slot.phase = 'discard'
    } else if (opening.startsWith(candidate)) {
      slot.pending = text
      if (new TextEncoder().encode(text).length > byteLimit) fail('THINK_TAGS_PAYLOAD_TOO_LARGE')
      return ''
    } else {
      slot.phase = 'body'
      return text
    }
  }
  if (slot.phase === 'discard') {
    const boundary = text.indexOf(closing)
    if (boundary < 0) {
      // Discard confirmed thinking; retain only a possible closing delimiter.
      slot.pending = closingPrefix(text)
      return ''
    }
    text = text.slice(boundary + closing.length)
    slot.phase = 'trim'
  }
  text = text.replace(/^\s+/, '')
  if (text) slot.phase = 'body'
  return text
}

function endSlot(slot) {
  const held = slot.pending
  slot.pending = ''
  slot.ended = true
  return held
}

function convertDelta(choice, slot) {
  if (slot.ended) fail('THINK_TAGS_STREAM_TERMINATED')
  const original = record(choice.delta) ? choice.delta : {}
  const delta = { ...original }
  const reasoning = reasoningOf(delta)
  let prefix = ''
  if (reasoning !== null) {
    delete delta.reasoning_content
    delete delta.reasoning
    if (reasoning) {
      if (slot.reasoningPhase === 'fresh') {
        prefix = opening + '\n'
        slot.reasoningPhase = 'open'
      }
      prefix += reasoning
    }
  }
  const content = typeof delta.content === 'string' ? delta.content : ''
  if (slot.reasoningPhase === 'open' && (content || choice.finish_reason)) {
    prefix += '\n' + closing + '\n\n'
    slot.reasoningPhase = 'closed'
  }
  if (prefix) delta.content = prefix + content
  if (choice.finish_reason) slot.ended = true
  return { ...choice, ...(record(choice.delta) || prefix || reasoning !== null ? { delta } : {}) }
}

function transformChoices(event, state, options) {
  const choices = event.choices.map(choice => {
    if (!record(choice)) return choice
    const index = choice.index ?? 0
    const slot = getSlot(state, slotKey('chat', index), { protocol: 'chat', index })
    if (options.mode === 'to_content') return convertDelta(choice, slot)
    let delta = record(choice.delta) ? choice.delta : null
    if (typeof delta?.content === 'string') delta = { ...delta, content: filterPiece(slot, delta.content) }
    if (choice.finish_reason) {
      const held = endSlot(slot)
      if (held) delta = { ...(delta ?? {}), content: (delta?.content || '') + held }
    }
    return delta === choice.delta || !delta ? choice : { ...choice, delta }
  })
  if (state.slots.length && state.slots.every(slot => slot.ended)) state.terminal = true
  return { ...event, choices }
}

function wireDelta(slot, text) {
  const address = slot.address
  if (address.protocol === 'anthropic') return { type: 'content_block_delta', index: address.index, delta: { type: 'text_delta', text } }
  return { type: 'response.output_text.delta', item_id: address.item_id, content_index: address.content_index, ...(address.output_index === undefined ? {} : { output_index: address.output_index }), delta: text }
}

function flushSlots(state, predicate) {
  const events = []
  for (const slot of state.slots) {
    if (slot.ended || !predicate(slot.address)) continue
    const held = endSlot(slot)
    if (held) events.push(wireDelta(slot, held))
  }
  return events
}

function editSnapshot(event) {
  if (event.type === 'response.output_text.done') return replaceField(event, 'text', stripText)
  if (event.type === 'response.content_part.done') {
    const part = replaceField(event.part, 'text', stripText)
    return part === event.part ? event : { ...event, part }
  }
  if (event.type === 'response.output_item.done') {
    const item = stripMessageItem(event.item)
    return item === event.item ? event : { ...event, item }
  }
  if (event.type === 'response.completed' && record(event.response)) return { ...event, response: transformWholeResponse(event.response) }
  return event
}

// A value-in/value-out reducer: neither the wire event nor prior state is mutated.
// A list permits valid final text deltas to precede an Anthropic/Responses stop.
export function reduceStreamEvent(event, previous = createStreamState(), configuration = {}) {
  validatePayload(event)
  const options = normalizeOptions(configuration)
  if (!record(event)) fail('THINK_TAGS_EVENT_INVALID')
  if (previous.terminal) fail('THINK_TAGS_STREAM_TERMINATED')
  const state = { terminal: false, slots: previous.slots.map(slot => ({ ...slot, address: { ...slot.address } })) }
  if (Array.isArray(event.choices)) return { events: [transformChoices(event, state, options)], state }
  if (['error', 'response.failed', 'response.incomplete'].includes(event.type)) {
    state.terminal = true
    return { events: [event], state }
  }
  if (options.mode === 'to_content') return { events: [event], state }
  if (event.type === 'content_block_delta' && event.delta?.type === 'text_delta' && typeof event.delta.text === 'string') {
    const index = event.index ?? 0
    const slot = getSlot(state, slotKey('anthropic', index), { protocol: 'anthropic', index })
    return { events: [{ ...event, delta: { ...event.delta, text: filterPiece(slot, event.delta.text) } }], state }
  }
  if (event.type === 'response.output_text.delta' && typeof event.delta === 'string') {
    const { item_id = '', content_index = 0, output_index } = event
    const slot = getSlot(state, slotKey('responses', item_id, content_index), { protocol: 'responses', item_id, content_index, ...(output_index === undefined ? {} : { output_index }) })
    return { events: [{ ...event, delta: filterPiece(slot, event.delta) }], state }
  }
  let select
  if (event.type === 'content_block_stop') select = address => address.protocol === 'anthropic' && address.index === (event.index ?? 0)
  if (event.type === 'message_stop') {
    select = address => address.protocol === 'anthropic'
    state.terminal = true
  }
  if (['response.output_text.done', 'response.content_part.done'].includes(event.type)) {
    select = address => address.protocol === 'responses' && address.item_id === (event.item_id ?? '') && address.content_index === (event.content_index ?? 0)
  }
  if (event.type === 'response.output_item.done') select = address => address.protocol === 'responses' && address.item_id === (event.item_id ?? event.item?.id ?? '')
  if (event.type === 'response.completed') {
    select = address => address.protocol === 'responses'
    state.terminal = true
  }
  return { events: [...(select ? flushSlots(state, select) : []), editSnapshot(event)], state }
}
