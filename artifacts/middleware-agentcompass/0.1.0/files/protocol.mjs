export const PACKAGE_ID = 'middleware-agentcompass'
export const VERSION = '0.1.0'
const ERROR_PREFIX = 'AGENTCOMPASS'
export const hookDescriptors = Object.freeze([{"id": "route", "event": "parameters", "priority": 0, "errorPolicy": "fail-closed", "cancellable": false}, {"id": "outcome", "event": "response", "priority": 0, "errorPolicy": "fail-closed", "cancellable": false}, {"id": "release", "event": "session-end", "priority": 0, "errorPolicy": "fail-closed", "cancellable": false}].map(Object.freeze))
const hookPhases = {"route": ["request"], "outcome": ["response", "stream", "cleanup"], "release": ["event", "cleanup"]}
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

const axes = ['divergence','coding','aesthetics','tool_operation']
const efforts = ['none','minimal','low','medium','high','xhigh','max']
function axisValues(value, code) {
 if (!record(value) || Object.keys(value).length !== axes.length || axes.some(k => !Number.isInteger(value[k]) || value[k] < 0 || value[k] > 3)) fail(code)
 return Object.fromEntries(axes.map(k => [k, value[k]]))
}
function candidateList(raw) {
 const rows = jsonValue(raw, [])
 if (!Array.isArray(rows) || rows.length > 256) fail('OPTIONS_INVALID')
 const seen = new Set()
 return rows.map(row => {
  if (!record(row) || Object.keys(row).some(k => !['model','effort','scores','cost','latency','remaining','healthy'].includes(k))) fail('OPTIONS_INVALID')
  const model = textOption(row.model, '', 256), effort = row.effort ?? 'high'
  if (!model || [...model].some(c => c.trim() === '' || c.charCodeAt(0) < 33 || c.charCodeAt(0) === 127) || model.includes(':') || !efforts.includes(effort)) fail('OPTIONS_INVALID')
  const key = model + ':' + effort
  if (seen.has(key)) fail('OPTIONS_INVALID'); seen.add(key)
  const nullable = (v, max = 1000000000) => v === undefined || v === null ? null : boundedNumber(v, 0, 0, max, false)
  return { model, effort, scores: axisValues(row.scores, 'OPTIONS_INVALID'), cost: nullable(row.cost), latency: nullable(row.latency), remaining: nullable(row.remaining, 1), healthy: bool(row.healthy, true) }
 })
}
export function normalizeOptions(input = {}) {
 checkOptions(input, ['candidateModels','routeAllModels','injectProtocolEffort'])
 return immutable({ candidateModels: candidateList(input.candidateModels), routeAllModels: bool(input.routeAllModels, false), injectProtocolEffort: bool(input.injectProtocolEffort, true) })
}
export function chooseRoute(profile, candidates, previous = null) {
 if (profile === undefined || profile === null) return null
 validatePayload(profile)
 const demand = axisValues(profile.axis_demand, 'PROFILE_INVALID'), rows = candidateList(candidates).filter(c => c.healthy && c.remaining !== 0)
 if (!rows.length) fail('NO_ELIGIBLE_CANDIDATE')
 const deficit = c => axes.reduce((n, k) => n + Math.max(0, demand[k]-c.scores[k])**2, 0)
 const held = rows.find(c => c.model === previous?.model && c.effort === previous?.effort && deficit(c) === 0)
 if (held) return held
 rows.sort((a,b) => deficit(a)-deficit(b) || (a.cost ?? Infinity)-(b.cost ?? Infinity) || (a.latency ?? Infinity)-(b.latency ?? Infinity) || (b.remaining ?? -1)-(a.remaining ?? -1) || (a.model < b.model ? -1 : a.model > b.model ? 1 : efforts.indexOf(a.effort)-efforts.indexOf(b.effort)))
 return rows[0]
}
function routed(body, options, protocol, previous) {
 const virtual = typeof body.model === 'string' && (body.model === 'agentcompass' || body.model.startsWith('agentcompass/'))
 if (!virtual && !options.routeAllModels || body.profile === undefined) return { body, decision: null }
 if (!options.candidateModels.length) fail('CANDIDATES_REQUIRED')
 const decision = chooseRoute(body.profile, options.candidateModels, previous), out = { ...body, model: decision.model }
 delete out.profile
 if (options.injectProtocolEffort) {
  if (protocol === 'chat') out.reasoning_effort = decision.effort === 'max' ? 'xhigh' : decision.effort
  if (protocol === 'responses') out.reasoning = { ...(record(body.reasoning) ? body.reasoning : {}), effort: decision.effort === 'max' ? 'xhigh' : decision.effort }
  if (protocol === 'anthropic') out.output_config = { ...(record(body.output_config) ? body.output_config : {}), effort: decision.effort === 'xhigh' ? 'max' : decision.effort }
 }
 return { body: out, decision }
}
export function transformRequest(body, configuration = {}, protocol = 'chat') {
 validatePayload(body)
 return routed(body, normalizeOptions(configuration), protocol, null).body
}
export function createRuntime(configuration = {}) {
 const options = normalizeOptions(configuration), sessions = new Map()
 const release = (event, context) => sessions.delete(scopeKey(event, context))
 return controller((id, event, context) => {
  const key = scopeKey(event, context)
  if (id === 'release') { sessions.delete(key); return event.payload }
  if (id === 'outcome') {
   if (context.success === false || context.status >= 400 || event.payload.executeEvent?.type === 'error' || event.payload.response?.error) sessions.delete(key)
   return event.payload
  }
  return envelope(event.payload, ['request','body'], body => {
   const { body: output, decision } = routed(body, options, context.protocol ?? 'chat', sessions.get(key))
   if (decision) { if (!sessions.has(key) && sessions.size >= 256) fail('SESSION_LIMIT'); sessions.set(key, decision) }
   return output
  })
 }, release, () => sessions.clear())
}
