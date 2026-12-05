export const ID = 'middleware-required-array'
export const VERSION = '0.1.0'
export const HOOKS = Object.freeze([Object.freeze({ id: 'fill-required', event: 'messages', priority: 0, errorPolicy: 'fail-closed', cancellable: false })])
export const descriptor = () => ({ id: ID, version: VERSION, kind: 'enhancement', enhancements: HOOKS.map(row => ({ ...row })), models: [] })
export const models = () => []
export const usage = () => ({ state: 'unknown', used: null, limit: null })
export const record = value => value !== null && typeof value === 'object' && !Array.isArray(value)
export const fail = code => { throw Object.assign(new Error(code), { code }) }
export const checkAbort = signal => { if (signal?.aborted) fail('CANCELLED') }

export function normalizeOptions(raw = {}) {
  if (!record(raw) || Object.keys(raw).some(key => key !== 'enabled') || (raw.enabled !== undefined && typeof raw.enabled !== 'boolean')) fail('REQUIRED_ARRAY_OPTIONS_INVALID')
  return Object.freeze({ enabled: raw.enabled ?? true })
}

// Validate before cloning so cycles, accessors and oversized trees fail atomically.
export function copyPayload(value) {
  const active = new Set()
  let nodes = 0, chars = 0
  function visit(item, depth) {
    if (++nodes > 40000 || depth > 64) fail('REQUIRED_ARRAY_PAYLOAD_LIMIT')
    if (typeof item === 'string') { chars += item.length; if (chars > 1048576) fail('REQUIRED_ARRAY_PAYLOAD_LIMIT'); return }
    if (item === null || typeof item === 'boolean' || (typeof item === 'number' && Number.isFinite(item))) return
    if (typeof item !== 'object' || active.has(item)) fail('REQUIRED_ARRAY_PAYLOAD_INVALID')
    const proto = Object.getPrototypeOf(item)
    if (!Array.isArray(item) && proto !== null && Object.getPrototypeOf(proto) !== null) fail('REQUIRED_ARRAY_PAYLOAD_INVALID')
    active.add(item)
    for (const key of Object.keys(item)) {
      if (['__proto__', 'constructor', 'prototype'].includes(key)) fail('REQUIRED_ARRAY_PAYLOAD_INVALID')
      const property = Object.getOwnPropertyDescriptor(item, key)
      if (!property || !Object.hasOwn(property, 'value')) fail('REQUIRED_ARRAY_PAYLOAD_INVALID')
      chars += key.length
      if (chars > 1048576) fail('REQUIRED_ARRAY_PAYLOAD_LIMIT')
      visit(property.value, depth + 1)
    }
    active.delete(item)
  }
  visit(value, 0)
  return structuredClone(value)
}

const scopeKey = value => JSON.stringify(Object.keys(value).sort().map(key => [key, value[key]]))
export function assertAccount(event, context) {
  for (const supplied of [event?.accountRef, event?.payload?.accountRef, event?.payload?.body?.accountRef, event?.payload?.request?.accountRef]) {
    if (supplied !== undefined && (!record(supplied) || !record(context.accountRef) || scopeKey(supplied) !== scopeKey(context.accountRef))) fail('ACCOUNT_SCOPE_MISMATCH')
  }
}

function addArrays(node, depth = 0) {
  if (!record(node) || depth > 12) return
  if (node.type === 'object' && record(node.properties) && !Object.hasOwn(node, 'required')) node.required = []
  for (const map of [node.properties, node.$defs]) if (record(map)) for (const child of Object.values(map)) addArrays(child, depth + 1)
  if (record(node.items)) addArrays(node.items, depth + 1)
  for (const branches of [node.oneOf, node.anyOf, node.allOf]) if (Array.isArray(branches)) for (const branch of branches) addArrays(branch, depth + 1)
}

export function transformRequest(input) {
  if (!record(input)) fail('REQUIRED_ARRAY_PAYLOAD_INVALID')
  const output = copyPayload(input)
  if (Object.hasOwn(output, 'body') && Object.hasOwn(output, 'request')) fail('REQUIRED_ARRAY_PAYLOAD_INVALID')
  const request = record(output.body) ? output.body : record(output.request) ? output.request : output
  if (['url', 'headers', 'apiKey', 'credentialRef'].some(key => Object.hasOwn(output, key) || Object.hasOwn(request, key))) fail('REQUIRED_ARRAY_PAYLOAD_INVALID')
  if (Array.isArray(request.tools)) for (const tool of request.tools) {
    if (!record(tool)) continue
    if (record(tool.function) && Object.hasOwn(tool.function, 'parameters')) addArrays(tool.function.parameters)
    else if (tool.type === 'function' && Object.hasOwn(tool, 'parameters')) addArrays(tool.parameters)
    else if (Object.hasOwn(tool, 'input_schema')) addArrays(tool.input_schema)
  }
  return output
}

export function createRequiredArrayHandlers(config = {}) {
  const options = normalizeOptions(config)
  return Object.freeze({ 'fill-required': Object.freeze({ async handle(event, context = {}) {
    checkAbort(context.signal)
    if (!record(event) || event.type !== 'messages') fail('REQUIRED_ARRAY_EVENT_INVALID')
    assertAccount(event, context)
    const payload = transformRequest(event.payload)
    checkAbort(context.signal)
    return { payload: options.enabled ? payload : copyPayload(event.payload) }
  } }) })
}
