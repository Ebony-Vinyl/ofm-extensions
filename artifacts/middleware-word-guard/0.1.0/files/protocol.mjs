export const PACKAGE_ID = 'middleware-word-guard'
export const VERSION = '0.1.0'
export const hookDescriptors = Object.freeze([
  Object.freeze({ id: 'guard', event: 'messages', priority: 0, errorPolicy: 'fail-closed', cancellable: false }),
  Object.freeze({ id: 'mask-replies', event: 'response', priority: 0, errorPolicy: 'fail-closed', cancellable: false }),
])
export const record = value => value !== null && typeof value === 'object' && !Array.isArray(value)
export function fail(code) { throw Object.assign(new Error(code), { code }) }

const pollutionKeys = new Set(['__proto__', 'constructor', 'prototype'])
const transportKeys = new Set(['url', 'baseurl', 'headers', 'apikey', 'authorization', 'accesstoken', 'secretkey'])
const optionKeys = new Set(['words', 'patterns', 'action', 'check', 'mask', 'replies', 'message'])
const MAX_BYTES = 4 * 1024 * 1024

export function validatePayload(value) {
  if (!record(value) && !Array.isArray(value)) fail('WORD_GUARD_PAYLOAD_INVALID')
  let nodes = 0
  const ancestors = new WeakSet()
  const visit = (item, depth) => {
    if (++nodes > 100000 || depth > 64) fail('WORD_GUARD_PAYLOAD_INVALID')
    if (typeof item === 'string') {
      if (item.length > MAX_BYTES) fail('WORD_GUARD_PAYLOAD_TOO_LARGE')
      return
    }
    if (item === null || typeof item === 'boolean' || typeof item === 'number' && Number.isFinite(item)) return
    if (typeof item !== 'object' || ancestors.has(item)) fail('WORD_GUARD_PAYLOAD_INVALID')
    const proto = Object.getPrototypeOf(item)
    if (!Array.isArray(item) && proto !== null && Object.getPrototypeOf(proto) !== null) fail('WORD_GUARD_PAYLOAD_INVALID')
    ancestors.add(item)
    for (const key of Reflect.ownKeys(item)) {
      if (Array.isArray(item) && key === 'length') continue
      if (typeof key !== 'string' || pollutionKeys.has(key) || depth === 0 && transportKeys.has(key.toLowerCase())) fail('WORD_GUARD_PAYLOAD_INVALID')
      const property = Object.getOwnPropertyDescriptor(item, key)
      if (!property || !Object.hasOwn(property, 'value') || !property.enumerable) fail('WORD_GUARD_PAYLOAD_INVALID')
      visit(property.value, depth + 1)
    }
    ancestors.delete(item)
  }
  visit(value, 0)
  if (new TextEncoder().encode(JSON.stringify(value)).length > MAX_BYTES) fail('WORD_GUARD_PAYLOAD_TOO_LARGE')
}

function stringList(value, trim) {
  let list = value ?? []
  if (typeof list === 'string') {
    try { list = JSON.parse(list) } catch { fail('WORD_GUARD_OPTIONS_INVALID') }
  }
  if (!Array.isArray(list) || list.some(item => typeof item !== 'string')) fail('WORD_GUARD_OPTIONS_INVALID')
  return Object.freeze(list.map(item => trim ? item.trim() : item).filter(Boolean))
}

const regexSyntax = new Set('^$\\.*+?()[]{}|')
function compileMatcher(options) {
  const alternatives = options.words.map(word => Array.from(word, character => regexSyntax.has(character) ? String.fromCharCode(92) + character : character).join(''))
  alternatives.push(...options.patterns.map(pattern => `(?:${pattern})`))
  if (!alternatives.length) return null
  try { return new RegExp(alternatives.join('|'), 'gi') } catch { fail('WORD_GUARD_PATTERN_INVALID') }
}

export function normalizeOptions(input = {}) {
  if (!record(input)) fail('WORD_GUARD_OPTIONS_INVALID')
  validatePayload(input)
  if (Object.keys(input).some(key => !optionKeys.has(key))) fail('WORD_GUARD_OPTIONS_INVALID')
  for (const key of ['mask', 'message']) if (input[key] !== undefined && typeof input[key] !== 'string') fail('WORD_GUARD_OPTIONS_INVALID')
  if (input.replies !== undefined && typeof input.replies !== 'boolean') fail('WORD_GUARD_OPTIONS_INVALID')
  if (input.action !== undefined && !['reject', 'mask'].includes(input.action) || input.check !== undefined && !['last', 'all'].includes(input.check)) fail('WORD_GUARD_OPTIONS_INVALID')
  const words = stringList(input.words, true), patterns = stringList(input.patterns, false)
  if (words.length + patterns.length > 512 || [...words, ...patterns].reduce((total, text) => total + text.length, 0) > 65536) fail('WORD_GUARD_OPTIONS_LIMIT')
  const options = Object.freeze({ words, patterns, action: input.action ?? 'reject', check: input.check ?? 'last', mask: input.mask ?? '***', replies: input.replies ?? false, message: input.message ?? '' })
  compileMatcher(options)
  return options
}

const requestShapes = Object.freeze({
  chat: { rows: 'messages', parts: 'content', types: ['text'] },
  anthropic: { rows: 'messages', parts: 'content', types: ['text'] },
  responses: { rows: 'input', parts: 'content', types: ['input_text', 'text'] },
  gemini: { rows: 'contents', parts: 'parts', types: null },
})

function userTextSlots(body, protocol, check) {
  if (protocol === 'responses' && typeof body.input === 'string') return [['input']]
  const shape = Object.hasOwn(requestShapes, protocol) ? requestShapes[protocol] : requestShapes.chat
  const rows = body[shape.rows]
  if (!Array.isArray(rows)) return []
  const groups = []
  rows.forEach((row, index) => {
    if (!record(row) || !(row.role === 'user' || protocol === 'gemini' && !row.role)) return
    const prefix = [shape.rows, index, shape.parts], content = row[shape.parts]
    const slots = []
    if (typeof content === 'string' && shape.parts === 'content') slots.push(prefix)
    else if (Array.isArray(content)) content.forEach((part, partIndex) => {
      if (record(part) && typeof part.text === 'string' && (!shape.types || shape.types.includes(part.type))) slots.push([...prefix, partIndex, 'text'])
    })
    if (slots.length) groups.push(slots)
  })
  return (check === 'all' ? groups : groups.slice(-1)).flat()
}

// A plan names only answer-text locations. '*' expands actual array elements;
// select, when present, checks the text block rather than traversing tool data.
const responsePlans = [
  { path: ['content', '*', 'text'], select: block => block.type === 'text' },
  { path: ['choices', '*', 'message', 'content'] },
  { path: ['output', '*', 'content', '*', 'text'] },
  { path: ['candidates', '*', 'content', 'parts', '*', 'text'] },
]
const eventPlans = {
  content_block_delta: [{ path: ['delta', 'text'] }],
  'response.output_text.delta': [{ path: ['delta'] }],
  'response.output_text.done': [{ path: ['text'] }],
}

function plannedSlots(body, plans) {
  const slots = []
  for (const plan of plans) {
    const walk = (node, offset, route, parent) => {
      if (offset === plan.path.length) {
        if (typeof node === 'string' && (!plan.select || plan.select(parent))) slots.push(route)
        return
      }
      if (node === null || typeof node !== 'object') return
      const key = plan.path[offset]
      if (key === '*') {
        if (Array.isArray(node)) node.forEach((item, index) => walk(item, offset + 1, [...route, index], node))
      } else if (Object.hasOwn(node, key)) walk(node[key], offset + 1, [...route, key], node)
    }
    walk(body, 0, [], null)
  }
  return slots
}

function valueAt(root, route) { return route.reduce((node, key) => node[key], root) }

function replaceSlots(body, slots, matcher, mask) {
  if (!matcher) return body
  const edits = new Map()
  for (const route of slots) {
    const text = valueAt(body, route)
    matcher.lastIndex = 0
    const replacement = text.replace(matcher, mask)
    if (replacement === text) continue
    let branch = edits
    for (const key of route.slice(0, -1)) {
      if (!branch.has(key)) branch.set(key, new Map())
      branch = branch.get(key)
    }
    branch.set(route[route.length - 1], replacement)
  }
  matcher.lastIndex = 0
  const rebuild = (node, branches) => {
    const copy = Array.isArray(node) ? node.slice() : { ...node }
    for (const [key, change] of branches) copy[key] = change instanceof Map ? rebuild(node[key], change) : change
    return copy
  }
  return edits.size ? rebuild(body, edits) : body
}

function guardedRequest(body, options, matcher, protocol) {
  validatePayload(body)
  const slots = userTextSlots(body, protocol, options.check)
  if (!matcher) return body
  if (options.action === 'mask') return replaceSlots(body, slots, matcher, options.mask)
  for (const route of slots) {
    matcher.lastIndex = 0
    const match = matcher.exec(valueAt(body, route))
    matcher.lastIndex = 0
    if (match) {
      const message = options.message || `this request has "${match[0]}", which this gateway doesn't send`
      throw Object.assign(new Error(message), { code: 'WORD_GUARD_REJECTED', statusCode: 400 })
    }
  }
  return body
}

function maskedReply(body, options, matcher, status, stream) {
  validatePayload(body)
  if (!options.replies || options.action !== 'mask' || status >= 400 || !matcher) return body
  let plans = responsePlans
  if (stream) {
    if (body.type === 'text' && record(body.payload)) plans = [{ path: ['payload', 'text'] }]
    else plans = Object.hasOwn(eventPlans, body.type) ? eventPlans[body.type] : (Array.isArray(body.choices) ? [{ path: ['choices', '*', 'delta', 'content'] }] : [{ path: ['candidates', '*', 'content', 'parts', '*', 'text'] }])
  }
  return replaceSlots(body, plannedSlots(body, plans), matcher, options.mask)
}

export function transformRequest(body, configuration = {}, protocol = 'chat') {
  const options = normalizeOptions(configuration)
  return guardedRequest(body, options, compileMatcher(options), protocol)
}
export function transformResponse(body, configuration = {}, status = 200) {
  const options = normalizeOptions(configuration)
  return maskedReply(body, options, compileMatcher(options), status, false)
}
export function transformEvent(body, configuration = {}, status = 200) {
  const options = normalizeOptions(configuration)
  return maskedReply(body, options, compileMatcher(options), status, true)
}

function sameAccount(left, right) {
  return record(left) && record(right) && ['packageId', 'providerId', 'accountId'].every(key => left[key] === right[key])
}
function transformEnvelope(payload, wrappers, apply) {
  validatePayload(payload)
  const wrapper = wrappers.find(key => record(payload[key]))
  const original = wrapper ? payload[wrapper] : payload, output = apply(original)
  return output === original ? payload : wrapper ? { ...payload, [wrapper]: output } : output
}

export function createWordGuardRuntime(configuration = {}) {
  const options = normalizeOptions(configuration)
  let cachedMatcher, closed = false
  const matcher = () => {
    if (cachedMatcher === undefined) cachedMatcher = compileMatcher(options)
    return cachedMatcher
  }
  const clear = () => {
    if (cachedMatcher) cachedMatcher.lastIndex = 0
    cachedMatcher = undefined
  }
  const handler = descriptor => Object.freeze({ event: descriptor.event, async handle(event, context = {}) {
    if (closed) fail('WORD_GUARD_HOST_CLOSED')
    if (!record(event) || event.type !== descriptor.event) fail('WORD_GUARD_EVENT_INVALID')
    if (event.accountRef !== undefined && context.accountRef !== undefined && !sameAccount(event.accountRef, context.accountRef)) fail('WORD_GUARD_ACCOUNT_SCOPE_MISMATCH')
    if (context.hostDerived !== true) return { payload: event.payload }
    if (context.phase === 'cleanup') { clear(); return { payload: event.payload } }
    if (context.signal?.aborted) fail('CANCELLED')
    let payload = event.payload
    if (descriptor.event === 'messages' && context.phase === 'request') {
      try {
        payload = transformEnvelope(payload, ['request', 'body'], body => guardedRequest(body, options, matcher(), context.protocol ?? 'chat'))
      } catch (error) {
        if (error.code === 'WORD_GUARD_REJECTED' && typeof context.reject === 'function') context.reject({ status: 400, message: error.message })
        throw error
      }
    } else if (descriptor.event === 'response' && ['response', 'stream'].includes(context.phase)) {
      const stream = context.phase === 'stream'
      payload = transformEnvelope(payload, stream ? ['executeEvent', 'event', 'body'] : ['response', 'body'], body => maskedReply(body, options, matcher(), context.status ?? 200, stream))
    }
    if (context.signal?.aborted) fail('CANCELLED')
    return { payload }
  } })
  return Object.freeze({
    enhancements: Object.freeze(Object.fromEntries(hookDescriptors.map(descriptor => [descriptor.id, handler(descriptor)]))),
    close() { clear(); closed = true },
  })
}
