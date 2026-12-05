export const PACKAGE_ID = 'middleware-notify'
export const VERSION = '0.1.0'
const ERROR_PREFIX = 'NOTIFY'
export const hookDescriptors = Object.freeze([{"id": "start", "event": "turn-start", "priority": 0, "errorPolicy": "fail-open", "cancellable": false}, {"id": "end", "event": "turn-end", "priority": 0, "errorPolicy": "fail-open", "cancellable": false}, {"id": "observe", "event": "response", "priority": 0, "errorPolicy": "fail-open", "cancellable": false}, {"id": "release", "event": "session-end", "priority": 0, "errorPolicy": "fail-open", "cancellable": false}].map(Object.freeze))
const hookPhases = {"start": ["event"], "end": ["event"], "observe": ["response", "stream", "cleanup"], "release": ["event", "cleanup"]}
export function fail(code) { throw Object.assign(new Error(code === 'CANCELLED' ? code : ERROR_PREFIX + '_' + code), { code: code === 'CANCELLED' ? code : ERROR_PREFIX + '_' + code }) }
export const record = value => value !== null && typeof value === 'object' && !Array.isArray(value)
const unsafe = new Set(['__proto__','constructor','prototype'])
const transport = new Set(['url','baseurl','headers','apikey','authorization','accesstoken','secretkey'])
// RPC inputs and VM-created values have distinct intrinsic array prototypes.
const arrayPrototypes = new Set([Array.prototype, Object.getPrototypeOf(structuredClone([]))])
export function validatePayload(value) {
 if (!record(value) && !Array.isArray(value)) fail('PAYLOAD_INVALID')
 const visiting = new WeakSet(); let nodes = 0
 const visit = (item, depth) => {
  if (++nodes > 100000 || depth > 64) fail('PAYLOAD_INVALID')
  if (typeof item === 'string') { if (item.length > 4194304) fail('PAYLOAD_TOO_LARGE'); return }
  if (item === null || typeof item === 'boolean' || typeof item === 'number' && Number.isFinite(item)) return
  if (typeof item !== 'object' || visiting.has(item)) fail('PAYLOAD_INVALID')
  const proto = Object.getPrototypeOf(item)
  if (Array.isArray(item) ? !arrayPrototypes.has(proto) : proto !== null && (Object.getPrototypeOf(proto) !== null || Object.getOwnPropertyDescriptor(proto, 'constructor')?.value?.name !== 'Object')) fail('PAYLOAD_INVALID')
  visiting.add(item)
  for (const key of Reflect.ownKeys(item)) {
   if (Array.isArray(item) && key === 'length') continue
   if (typeof key !== 'string' || unsafe.has(key) || depth === 0 && transport.has(key.toLowerCase())) fail('PAYLOAD_INVALID')
   const descriptor = Object.getOwnPropertyDescriptor(item, key)
   if (!descriptor?.enumerable || !Object.hasOwn(descriptor, 'value')) fail('PAYLOAD_INVALID')
   visit(descriptor.value, depth + 1)
  }
  visiting.delete(item)
 }
 visit(value, 0)
 if (new TextEncoder().encode(JSON.stringify(value)).length > 4194304) fail('PAYLOAD_TOO_LARGE')
}
function checkOptions(input, keys) {
 if (!record(input)) fail('OPTIONS_INVALID')
 validatePayload(input)
 if (Object.keys(input).some(key => !keys.includes(key))) fail('OPTIONS_INVALID')
}
function jsonValue(value, fallback) {
 if (value === undefined) return fallback
 if (typeof value === 'string') { try { return JSON.parse(value) } catch { fail('OPTIONS_INVALID') } }
 return value
}
function immutable(value) { if (value && typeof value === 'object') { Object.values(value).forEach(immutable); Object.freeze(value) }; return value }
function bool(value, fallback) { if (value === undefined) return fallback; if (typeof value !== 'boolean') fail('OPTIONS_INVALID'); return value }
function boundedNumber(value, fallback, min = 0, max = 1000000, integer = true) {
 if (value === undefined) return fallback
 if (typeof value !== 'number' || !Number.isFinite(value) || value < min || value > max || integer && !Number.isInteger(value)) fail('OPTIONS_INVALID')
 return value
}
function textOption(value, fallback = '', maximum = 65536) { if (value === undefined) return fallback; if (typeof value !== 'string' || value.length > maximum) fail('OPTIONS_INVALID'); return value }
function stringList(value) { const list = jsonValue(value, []); if (!Array.isArray(list) || list.length > 512 || list.some(s => typeof s !== 'string' || s.length > 4096)) fail('OPTIONS_INVALID'); return [...list] }
function accountKey(ref) { return ref === undefined ? null : ['packageId','providerId','accountId'].map(key => ref?.[key] ?? null) }
function scopeKey(event, context, turn = false) {
 if (event.sessionId !== undefined && context.sessionId !== undefined && event.sessionId !== context.sessionId || event.turnId !== undefined && context.requestId !== undefined && event.turnId !== context.requestId) fail('IDENTITY_MISMATCH')
 const session = event.sessionId ?? context.sessionId, request = event.turnId ?? context.requestId
 if (typeof session !== 'string' || !session || turn && (typeof request !== 'string' || !request)) fail('IDENTITY_REQUIRED')
 return JSON.stringify([session, accountKey(event.accountRef ?? context.accountRef), ...(turn ? [request] : [])])
}
function envelope(payload, names, transform) {
 validatePayload(payload)
 const name = names.find(key => record(payload[key]))
 const original = name ? payload[name] : payload
 validatePayload(original)
 const result = transform(original)
 return result === original ? payload : name ? { ...payload, [name]: result } : result
}
function controller(work, cleanup = () => {}, dispose = () => {}) {
 let closed = false
 const enhancements = Object.fromEntries(hookDescriptors.map(d => [d.id, Object.freeze({ event: d.event, async handle(event, context = {}) {
  if (closed) fail('HOST_CLOSED')
  if (!record(event) || event.type !== d.event) fail('EVENT_INVALID')
  if (event.accountRef !== undefined && context.accountRef !== undefined && JSON.stringify(accountKey(event.accountRef)) !== JSON.stringify(accountKey(context.accountRef))) fail('ACCOUNT_SCOPE_MISMATCH')
  if (context.hostDerived !== true) return { payload: event.payload }
  if (context.phase === 'cleanup') { cleanup(event, context); return { payload: event.payload } }
  if (context.signal?.aborted) fail('CANCELLED')
  if (!hookPhases[d.id].includes(context.phase)) return { payload: event.payload }
  validatePayload(event.payload)
  const payload = await work(d.id, event, context)
  if (context.signal?.aborted) fail('CANCELLED')
  return { payload }
 } })]))
 return Object.freeze({ enhancements: Object.freeze(enhancements), close() { if (!closed) dispose(); closed = true } })
}

export function normalizeOptions(input = {}) {
 checkOptions(input, ['enabled','minMinutes','cooldownSeconds','errors','agents','includeText','maxTextLength','allOrigins'])
 return immutable({ enabled: bool(input.enabled, true), minMinutes: boundedNumber(input.minMinutes, 3, 0, 10080, false), cooldownSeconds: boundedNumber(input.cooldownSeconds, 30, 0, 86400, false), errors: bool(input.errors, true), agents: stringList(input.agents), includeText: bool(input.includeText, false), maxTextLength: boundedNumber(input.maxTextLength, 200, 0, 2000), allOrigins: bool(input.allOrigins, false) })
}
export function notificationMessage(turn, now, success, text, configuration = {}) {
 const options = normalizeOptions(configuration), seconds = Math.max(0, Math.round((now-turn.startedAt)/1000))
 const lines = ['Duration: ' + seconds + ' s', ...(turn.model ? ['Model: ' + turn.model] : [])]
 if (options.includeText && typeof text === 'string' && options.maxTextLength) { const flat = text.split(String.fromCharCode(10)).join(' ').split(String.fromCharCode(13)).join(' ').split(String.fromCharCode(9)).join(' ').replace(/[ ]+/g, ' ').trim(); if (flat) lines.push(flat.slice(0, options.maxTextLength)) }
 return { title: (turn.agent || 'Agent') + (success ? ' done' : ' failed') + (turn.project ? ' - ' + turn.project : ''), body: lines.join(String.fromCharCode(10)), event: { kind: success ? 'done' : 'failed', agent: turn.agent || '', model: turn.model || '', project: turn.project || '', seconds } }
}
export function createRuntime(configuration = {}, ports = {}) {
 const options = normalizeOptions(configuration), turns = new Map(), sent = new Map(), clock = typeof ports.clock === 'function' ? ports.clock : () => Date.now()
 const dropTurn = key => { turns.get(key)?.delivery?.abort(); turns.delete(key) }
 const removeSession = (event, context) => { const session = scopeKey(event, context); for (const [key, row] of turns) if (row.session === session) dropTurn(key); sent.delete(session) }
 const cleanup = (event, context) => {
  if (event.turnId === undefined && context.requestId === undefined) removeSession(event, context)
  else dropTurn(scopeKey(event, context, true))
 }
 return controller(async (id, event, context) => {
  const session = scopeKey(event, context), now = clock()
  if (!Number.isFinite(now)) fail('CLOCK_INVALID')
  for (const [k,row] of turns) if (now-row.startedAt > 86400000) dropTurn(k)
  for (const [k,time] of sent) if (now-time > 86400000) sent.delete(k)
  if (id === 'release') { removeSession(event, context); return event.payload }
  const key = scopeKey(event, context, true)
  if (id === 'start') {
   if (!options.enabled || !options.allOrigins && context.origin !== undefined && context.origin !== 'local' || context.nested === true || options.agents.length && !options.agents.includes(context.agent ?? '')) return event.payload
   if (!turns.has(key) && turns.size >= 256) fail('TURN_LIMIT')
   const project = typeof context.cwd === 'string' ? context.cwd.split(String.fromCharCode(92)).join('/').split('/').filter(Boolean).at(-1) ?? '' : ''
   dropTurn(key)
   turns.set(key, { session, startedAt: now, agent: context.agent ?? '', model: context.model ?? '', project, text: '', delivery: null }); return event.payload
  }
  const turn = turns.get(key)
  if (!turn || turn.delivery || !options.enabled) return event.payload
  let done = id === 'end', success = event.payload.success !== false && context.success !== false && !(context.status >= 400), text = typeof event.payload.text === 'string' ? event.payload.text : ''
  if (id === 'observe') {
   const native = event.payload.executeEvent, response = event.payload.response ?? event.payload
   if (native) {
    if (options.includeText && native.type === 'text' && typeof native.payload?.text === 'string') turn.text = (turn.text + native.payload.text).slice(0, options.maxTextLength)
    if (native.type === 'finish') { done = !['tool_calls','tool_use','function_call'].includes(native.reason); text = turn.text }
    if (['error','cancelled'].includes(native.type)) { done = true; success = false }
   } else if (!success || response.error) { done = true; success = false }
   else if (Array.isArray(response.choices) && response.choices.length) {
    done = response.choices.every(c => c.finish_reason === 'stop' && !(c.message?.tool_calls?.length)); text = response.choices.map(c => typeof c.message?.content === 'string' ? c.message.content : '').join(' ')
   } else if (response.stop_reason === 'end_turn') { done = true; text = (response.content ?? []).filter(p => p.type === 'text').map(p => p.text).join(' ') }
  }
  if (!done) return event.payload
  if (!success && !options.errors || now-turn.startedAt < options.minMinutes*60000 || now-(sent.get(session) ?? -Infinity) < options.cooldownSeconds*1000) { turns.delete(key); return event.payload }
  if (typeof ports.notificationPort?.send !== 'function') fail('NOTIFICATION_PORT_REQUIRED')
  if (!sent.has(session) && sent.size >= 512) fail('STATE_LIMIT')
  const delivery = new AbortController(), abort = () => delivery.abort()
  turn.delivery = delivery
  context.signal?.addEventListener('abort', abort, { once: true })
  try {
   const result = await ports.notificationPort.send(notificationMessage(turn, now, success, text, options), { signal: delivery.signal })
   if (delivery.signal.aborted) fail('CANCELLED')
   if (result?.ok === false) fail('DELIVERY_FAILED')
   if (turns.get(key) === turn) { turns.delete(key); sent.set(session, now) }
   return event.payload
  } finally { context.signal?.removeEventListener('abort', abort); turn.delivery = null }
 }, cleanup, () => { for (const key of turns.keys()) dropTurn(key); sent.clear() })
}
