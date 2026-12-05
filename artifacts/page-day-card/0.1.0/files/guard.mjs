// Package-local JSON boundary. No application state or ambient authority.
class PageFault extends Error {}
export const fail = code => { throw new PageFault(code) }
export const safeError = error => error instanceof PageFault ? error : new PageFault('PAGE_READ_FAILED')
export function checkTree(value, code = 'PAGE_INPUT_INVALID') {
  let nodes = 0
  const seen = new Set()
  function visit(item, depth) {
    if (++nodes > 100000 || depth > 24) fail(code)
    if (item === null || typeof item === 'boolean' || typeof item === 'string') return
    if (typeof item === 'number') { if (!Number.isFinite(item)) fail(code); return }
    if (typeof item !== 'object' || seen.has(item)) fail(code)
    const proto = Object.getPrototypeOf(item)
    if (!Array.isArray(item) && proto !== null && Object.getPrototypeOf(proto) !== null) fail(code)
    if (Array.isArray(item) && item.length > 10000) fail(code)
    seen.add(item)
    for (const key of Reflect.ownKeys(item)) {
      if (typeof key !== 'string' || ['__proto__', 'constructor', 'prototype'].includes(key)) fail(code)
      const descriptor = Object.getOwnPropertyDescriptor(item, key)
      if (!descriptor || !Object.hasOwn(descriptor, 'value')) fail(code)
      visit(descriptor.value, depth + 1)
    }
    seen.delete(item)
  }
  visit(value, 0)
  if (new TextEncoder().encode(JSON.stringify(value)).length > 2097152) fail(code)
  return value
}
export function object(value, allowed, required = allowed, code = 'PAGE_INPUT_INVALID') {
  checkTree(value, code)
  if (value === null || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).some(key => !allowed.includes(key)) || required.some(key => !Object.hasOwn(value, key))) fail(code)
  return value
}
export function text(value, max = 256, empty = false, code = 'PAGE_INPUT_INVALID') {
  if (typeof value !== 'string' || value.length > max || (!empty && !value.trim()) || /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(value)) fail(code)
  return value
}
export function count(value, nullable = false, code = 'PAGE_INPUT_INVALID') {
  if (nullable && value == null) return null
  if (!Number.isSafeInteger(value) || value < 0) fail(code)
  return value
}
export function list(value, max = 1000, code = 'PAGE_RESULT_INVALID') {
  if (!Array.isArray(value) || value.length > max) fail(code)
  return value
}
export function flag(value, code = 'PAGE_INPUT_INVALID') { if (typeof value !== 'boolean') fail(code); return value }
export function identifier(value, code = 'PAGE_INPUT_INVALID') { text(value, 128, false, code); if (!/^[A-Za-z0-9][A-Za-z0-9._:-]*$/.test(value)) fail(code); return value }
export function result(value) {
  checkTree(value, 'PAGE_RESULT_INVALID')
  if (value === null || typeof value !== 'object' || Array.isArray(value)) fail('PAGE_RESULT_INVALID')
  return value
}
export function modelList(value) {
  checkTree(value, 'PAGE_RESULT_INVALID')
  const seen = new Set()
  return list(value, 2000).map(row => {
    result(row)
    const id = text(row.id, 256, false, 'PAGE_RESULT_INVALID')
    if (seen.has(id)) fail('PAGE_RESULT_INVALID')
    seen.add(id)
    return { id, name: text(row.name ?? id, 256, false, 'PAGE_RESULT_INVALID'), images: row.images === true, contextWindow: count(row.contextWindow, true, 'PAGE_RESULT_INVALID') }
  })
}
export function metrics(value) {
  result(value); result(value.tokens)
  const tokens = Object.fromEntries(['input', 'output', 'cacheRead', 'cacheWrite', 'cacheUnknown'].map(key => [key, count(value.tokens[key], true, 'PAGE_RESULT_INVALID')]))
  const currencies = new Set()
  const costs = list(value.costs, 50).map(row => {
    result(row)
    if (!/^[A-Z]{3}$/.test(row.currency) || currencies.has(row.currency) || typeof row.amount !== 'number' || !Number.isFinite(row.amount) || row.amount < 0) fail('PAGE_RESULT_INVALID')
    currencies.add(row.currency); return { currency: row.currency, amount: row.amount }
  })
  return { calls: count(value.calls, true, 'PAGE_RESULT_INVALID'), errors: count(value.errors, true, 'PAGE_RESULT_INVALID'), tokens, costs, unknownCostCalls: count(value.unknownCostCalls, true, 'PAGE_RESULT_INVALID') }
}
export const sumKnown = values => { if (values.some(value => value == null)) return null; const sum = values.reduce((a, b) => a + b, 0); return Number.isSafeInteger(sum) ? sum : null }
export function dayCardHitRate(tokens) {
  const fields = [tokens.input, tokens.cacheRead, tokens.cacheWrite, tokens.cacheUnknown]
  if (fields.some(value => value == null)) return null
  const prompt = fields[0] + fields[1] + fields[2] - fields[3]
  return prompt > 0 ? Math.min(1, fields[1] / prompt) : null
}
export async function readFinite(source, { signal } = {}) {
  let value, seen = false, terminal = false, error = false
  for await (let event of source) {
    if (signal?.aborted) fail('CANCELLED')
    if (terminal) fail('PAGE_RESULT_INVALID')
    if (ArrayBuffer.isView(event) || typeof event === 'string') {
      try { event = JSON.parse(typeof event === 'string' ? event : new TextDecoder('utf-8', { fatal: true }).decode(event)) } catch { fail('PAGE_RESULT_INVALID') }
    }
    result(event)
    if (event.type === 'result' && !seen) { value = result(event.value); seen = true }
    else if (event.type === 'finish' && seen) terminal = true
    else if (event.type === 'error') { terminal = true; error = true }
    else fail('PAGE_RESULT_INVALID')
  }
  if (signal?.aborted) fail('CANCELLED')
  if (!terminal) fail('PAGE_RESULT_INVALID')
  if (error) fail('PAGE_READ_FAILED')
  return value
}
export function portMethod(port, name) { if (typeof port?.[name] !== 'function') fail('PAGE_PORT_UNAVAILABLE'); return port[name].bind(port) }
export async function savedLibrary(settings, key, normalize, signal) {
  const raw = result(await portMethod(settings, 'read')({ signal }))
  const revision = count(raw.revision, false, 'PAGE_RESULT_INVALID')
  const rows = raw.value === null ? [] : list(result(raw.value)[key], 100)
  return { revision, rows: rows.map(normalize) }
}
export async function commitLibrary(settings, revision, value, ctx) {
  ctx.alive()
  let saved
  try { saved = await portMethod(settings, 'compareAndSwap')(revision, value, { signal: ctx.signal }) } catch { ctx.alive(); fail('PAGE_CONFLICT') }
  ctx.alive()
  if (result(saved).revision !== revision + 1) fail('PAGE_RESULT_INVALID')
  return revision + 1
}
// A named job can be cancelled from a second RPC. The race also handles ports
// that do not honor their AbortSignal; late work cannot pass alive() to persist.
export function createJobs() {
  const jobs = new Map()
  return {
    cancel(id) { const controller = jobs.get(id); controller?.abort(); return { cancelled: !!controller } },
    async run(id, context, operation) {
      if (jobs.has(id)) fail('PAGE_BUSY')
      const controller = new AbortController(); jobs.set(id, controller)
      const abort = () => controller.abort()
      context.signal.addEventListener('abort', abort, { once: true })
      let stop
      const cancelled = new Promise((_, reject) => { stop = () => reject(new PageFault('CANCELLED')); controller.signal.addEventListener('abort', stop, { once: true }) })
      const ctx = { signal: controller.signal, alive() { context.alive(); if (controller.signal.aborted) fail('CANCELLED') } }
      if (context.signal.aborted) abort()
      try { return await Promise.race([Promise.resolve().then(() => { ctx.alive(); return operation(ctx) }), cancelled]) }
      finally { jobs.delete(id); context.signal.removeEventListener('abort', abort); controller.signal.removeEventListener('abort', stop) }
    }
  }
}
