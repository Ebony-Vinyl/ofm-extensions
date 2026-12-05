export const PACKAGE_ID = 'middleware-reserve'
export const VERSION = '0.1.0'
export const MAX_SEATS = 10000
export const fail = code => { throw Object.assign(new Error(code), { code }) }
export const record = value => value !== null && typeof value === 'object' && !Array.isArray(value)

const unsafeKeys = new Set(['__proto__', 'constructor', 'prototype'])

export function validatePayload(value) {
  let nodes = 0
  let characters = 0
  const visit = (item, depth) => {
    if (++nodes > 100000 || depth > 32) fail('RESERVE_PAYLOAD_INVALID')
    if (typeof item === 'string') {
      characters += item.length
      if (characters > 1024 * 1024) fail('RESERVE_PAYLOAD_INVALID')
      return
    }
    if (item === null || item === undefined || typeof item === 'boolean' || typeof item === 'number') return
    if (typeof item !== 'object') fail('RESERVE_PAYLOAD_INVALID')
    const parent = Object.getPrototypeOf(item)
    if (!Array.isArray(item) && parent !== null && Object.getPrototypeOf(parent) !== null) fail('RESERVE_PAYLOAD_INVALID')
    const properties = Object.getOwnPropertyDescriptors(item)
    for (const key of Reflect.ownKeys(properties)) {
      if (typeof key !== 'string' || unsafeKeys.has(key)) fail('RESERVE_PAYLOAD_INVALID')
      const property = properties[key]
      if (!Object.hasOwn(property, 'value')) fail('RESERVE_PAYLOAD_INVALID')
      visit(property.value, depth + 1)
    }
  }
  visit(value, 0)
}

export function normalizeOptions(input = {}) {
  if (!record(input)) fail('RESERVE_OPTIONS_INVALID')
  validatePayload(input)
  if (Object.keys(input).some(key => key !== 'ceiling')) fail('RESERVE_OPTIONS_INVALID')
  const requested = Object.hasOwn(input, 'ceiling') ? input.ceiling : undefined
  return Object.freeze({ ceiling: typeof requested === 'number' && Number.isFinite(requested) && requested >= 1 && requested <= 100 ? requested : 80 })
}

function seatViews(seats) {
  if (!Array.isArray(seats) || seats.length > MAX_SEATS) fail('RESERVE_SEATS_INVALID')
  validatePayload(seats)
  const own = (seat, key) => Object.hasOwn(seat, key) ? seat[key] : undefined
  const numeric = (seat, key, fallback) => {
    const value = own(seat, key)
    return typeof value === 'number' && Number.isFinite(value) ? value : fallback
  }
  return Array.from({ length: seats.length }, (_, index) => {
    if (!Object.hasOwn(seats, index) || !record(seats[index])) fail('RESERVE_SEATS_INVALID')
    const seat = seats[index]
    return {
      index,
      subscription: Boolean(own(seat, 'account')),
      measured: Boolean(own(seat, 'known')),
      consumed: numeric(seat, 'used', 0),
      sleeping: Boolean(own(seat, 'resting')),
      share: numeric(seat, 'weight', 1) || 1,
      traffic: numeric(seat, 'tokens', 0),
    }
  })
}

function orderedIndexes(seats, classify, comparePeers) {
  const rows = seatViews(seats).map(seat => ({ ...seat, tier: classify(seat) }))
  rows.sort((left, right) => left.tier - right.tier || comparePeers(left, right) || left.index - right.index)
  return rows.map(row => row.index)
}

export const strategies = Object.freeze({
  ceiling(_pool, seats, options) {
    const threshold = normalizeOptions(options).ceiling
    const deferred = seat => seat.measured && seat.consumed >= threshold
    return orderedIndexes(seats, seat => seat.sleeping ? 2 : Number(deferred(seat)),
      (left, right) => deferred(left) && deferred(right) ? left.consumed - right.consumed : 0)
  },
  'accounts-first'(_pool, seats) {
    return orderedIndexes(seats, seat => seat.sleeping ? 2 : seat.subscription ? 0 : 1, (left, right) => {
      if (left.subscription !== right.subscription) return 0
      if (left.subscription) return (left.measured ? left.consumed : 0) - (right.measured ? right.consumed : 0)
      return right.share - left.share || left.traffic - right.traffic
    })
  },
})

export const toolDescriptors = Object.freeze([Object.freeze({
  id: 'order',
  name: 'reserve-order',
  description: 'Compute a seat-index attempt order using ceiling or accounts-first. This read-only calculation does not install or change an automatic routing policy.',
  inputSchema: {
    type: 'object', additionalProperties: false, required: ['strategy', 'seats'],
    properties: {
      strategy: { type: 'string', enum: ['ceiling', 'accounts-first'] },
      pool: { type: 'string' },
      seats: { type: 'array', maxItems: MAX_SEATS, items: { type: 'object' } },
      options: { type: 'object', additionalProperties: false, properties: { ceiling: {} } },
    },
  },
  outputSchema: { type: 'array', maxItems: MAX_SEATS, uniqueItems: true, items: { type: 'integer', minimum: 0 } },
  permissions: [], accountRequired: false, idempotent: true,
  source: { version: VERSION, source: 'npm:@magpie-community/middleware-reserve@0.1.0' },
})])

export function calculateOrder(input, defaults = {}) {
  if (!record(input)) fail('RESERVE_TOOL_INPUT_INVALID')
  validatePayload(input)
  if (Object.keys(input).some(key => !['strategy', 'pool', 'seats', 'options'].includes(key)) ||
      !Object.hasOwn(strategies, input.strategy) || input.pool !== undefined && typeof input.pool !== 'string') fail('RESERVE_TOOL_INPUT_INVALID')
  const options = normalizeOptions(input.options === undefined ? defaults : input.options)
  return strategies[input.strategy](input.pool, input.seats, options)
}

export function createReserveTools(configuration = {}) {
  let options = normalizeOptions(configuration)
  const tools = Object.freeze({ order: Object.freeze({ async call(envelope, context = {}) {
    if (options === null) fail('RESERVE_CLOSED')
    if (context.signal?.aborted) fail('CANCELLED')
    if (!record(envelope)) fail('RESERVE_TOOL_INPUT_INVALID')
    const result = calculateOrder(envelope.input, options)
    if (context.signal?.aborted) fail('CANCELLED')
    return result
  } }) })
  return Object.freeze({ tools, cleanup() { options = null } })
}
