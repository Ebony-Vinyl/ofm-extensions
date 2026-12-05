// Package-local validation and bounded owner RPC; no application authority lives here.
export function createGuard(prefix) {
  const fail = suffix => { throw new Error(prefix + '_' + suffix) }
  const bad = () => fail('INPUT_INVALID')
  function keys(value, allowed) {
    if (value === null || typeof value !== 'object' || Array.isArray(value)) bad()
    const proto = Object.getPrototypeOf(value)
    if (proto !== null && Object.getPrototypeOf(proto) !== null) bad()
    for (const key of Reflect.ownKeys(value)) {
      if (typeof key !== 'string' || ['__proto__', 'constructor', 'prototype'].includes(key) || !allowed.includes(key)) bad()
      const descriptor = Object.getOwnPropertyDescriptor(value, key)
      if (!descriptor || !Object.hasOwn(descriptor, 'value')) bad()
    }
    return value
  }
  function safe(value, depth = 0) {
    if (depth > 16) bad()
    if (value === null || typeof value === 'boolean' || typeof value === 'string') return
    if (typeof value === 'number' && Number.isFinite(value)) return
    if (Array.isArray(value)) {
      if (value.length > 20000) bad()
      for (let index = 0; index < value.length; index++) {
        const property = Object.getOwnPropertyDescriptor(value, String(index))
        if (!property || !Object.hasOwn(property, 'value')) bad()
        safe(property.value, depth + 1)
      }
      if (Reflect.ownKeys(value).length !== value.length + 1) bad()
      return
    }
    keys(value, Reflect.ownKeys(value ?? {}))
    for (const item of Object.values(value)) safe(item, depth + 1)
  }
  function text(value, max = 256, empty = false, multiline = false) {
    if (typeof value !== 'string' || value.length > max || (!empty && !value.trim()) || (multiline ? /[\u0000\u000b\u000c\u000e-\u001f\u007f]/ : /[\u0000-\u001f\u007f]/).test(value)) bad()
    return value
  }
  function id(value) {
    if (typeof value !== 'string' || !/^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,127}$/.test(value)) bad()
    return value
  }
  function number(value, nullable = true, max = Number.MAX_SAFE_INTEGER) {
    if (nullable && value === null) return null
    if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value > max) bad()
    return value
  }
  function count(value, nullable = true) { const next = number(value, nullable); if (next !== null && !Number.isSafeInteger(next)) bad(); return next }
  function time(value, nullable = false) { return number(value, nullable, 8640000000000000) === null ? null : count(value, false) }
  function bool(value, nullable = false) { if (nullable && value === null) return null; if (typeof value !== 'boolean') bad(); return value }
  function one(value, choices) { if (!choices.includes(value)) bad(); return value }
  function array(value, max = 1000) { if (!Array.isArray(value) || value.length > max) bad(); return value }
  function unique(rows, key = row => row.id) { if (new Set(rows.map(key)).size !== rows.length) bad(); return rows }
  function sum(values) { if (values.some(value => value === null)) return null; return number(values.reduce((total, value) => total + number(value, false), 0), false) }
  function range(value) {
    keys(value.range, ['from', 'to'])
    const asOf = time(value.asOf), from = time(value.range.from), to = time(value.range.to), timeZone = text(value.timeZone, 80)
    try { new Intl.DateTimeFormat('en', { timeZone }) } catch { bad() }
    if (from > to || to !== asOf) bad()
    return { asOf, range: { from, to }, timeZone }
  }
  function decode(value) {
    try {
      if (ArrayBuffer.isView(value)) { if (value.byteLength > 2097152) bad(); value = new TextDecoder('utf-8', { fatal: true }).decode(value) }
      if (typeof value === 'string') { if (new TextEncoder().encode(value).length > 2097152) bad(); value = JSON.parse(value) }
      safe(value)
      if (new TextEncoder().encode(JSON.stringify(value)).length > 2097152) bad()
      return value
    } catch { fail('RESULT_INVALID') }
  }
  return { prefix, fail, keys, safe, text, id, number, count, time, bool, one, array, unique, sum, range, decode }
}

export function createRpcHost(options, protocol) {
  const { G, PAGE, PORT, MUTATIONS, prepareRequest, project } = protocol
  try { G.keys(options, [PORT, 'timeoutMs']) } catch { G.fail('CONFIG_INVALID') }
  const port = options[PORT], timeoutMs = options.timeoutMs ?? 12000
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 60000) G.fail('CONFIG_INVALID')
  if (typeof port?.query !== 'function') G.fail('PORT_REQUIRED')
  let closed = false
  const pending = new Set()
  async function rpc(envelope, context = {}) {
    if (context?.owner !== true || envelope?.pageId !== PAGE.id) G.fail('SCOPE_DENIED')
    if (closed) G.fail('CLOSED')
    if (context.signal?.aborted) throw new Error('CANCELLED')
    G.keys(envelope, ['pageId', 'method', 'input'])
    if (!PAGE.rpcMethods.includes(envelope.method)) G.fail('METHOD_DENIED')
    // Only an omitted input defaults to {}; an explicit null is a caller error
    // and must be rejected by the method's validator rather than silently
    // widened into an empty query.
    const plan = prepareRequest(envelope.method, envelope.input === undefined ? {} : envelope.input, context)
    if (typeof port[plan.operation] !== 'function') G.fail('NOT_READY')
    if (pending.size >= 16) G.fail('BUSY')
    const controller = new AbortController()
    let stop, timer, dispatched = false
    const failure = new Promise((_, reject) => { stop = message => { reject(new Error(message)); controller.abort() } })
    const abort = () => stop('CANCELLED'), entry = { stop }
    pending.add(entry); context.signal?.addEventListener('abort', abort, { once: true })
    timer = setTimeout(() => stop(G.prefix + '_TIMEOUT'), timeoutMs)
    try {
      const raw = await Promise.race([Promise.resolve().then(() => {
        if (closed || controller.signal.aborted) throw new Error(closed ? G.prefix + '_CLOSED' : 'CANCELLED')
        dispatched = true
        return port[plan.operation](plan.input, { signal: controller.signal })
      }), failure])
      if (closed || controller.signal.aborted || context.signal?.aborted) throw new Error(closed ? G.prefix + '_CLOSED' : 'CANCELLED')
      try { return project(plan.method, G.decode(raw), plan.input) } catch { G.fail('RESULT_INVALID') }
    } catch (error) {
      const message = error?.message
      if (MUTATIONS.includes(plan.method) && dispatched && ![G.prefix + '_CONFLICT', G.prefix + '_NOT_FOUND', G.prefix + '_TARGET_DENIED'].includes(message)) G.fail('OUTCOME_UNKNOWN')
      const known = ['CANCELLED', ...['CLOSED', 'TIMEOUT', 'RESULT_INVALID', 'CONFLICT', 'NOT_FOUND', 'TARGET_DENIED'].map(suffix => G.prefix + '_' + suffix)]
      if (known.includes(message)) throw new Error(message)
      G.fail('READ_FAILED')
    } finally {
      clearTimeout(timer); pending.delete(entry); context.signal?.removeEventListener('abort', abort)
    }
  }
  return { services: { pages: { rpc } }, integrationStatus: { data: 'HOST_PORT', product: 'NOT_CONNECTED' }, async close() { if (closed) return; closed = true; for (const entry of pending) entry.stop(G.prefix + '_CLOSED') } }
}
