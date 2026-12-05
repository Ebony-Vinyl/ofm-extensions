export const PACKAGE_ID = 'middleware-output-strategy'
export const VERSION = '0.1.0'
const ERROR_PREFIX = 'OUTPUT_STRATEGY'
export const hookDescriptors = Object.freeze([{"id": "styles", "event": "messages", "priority": 0, "errorPolicy": "fail-closed", "cancellable": false}].map(Object.freeze))
const hookPhases = {"styles": ["request"]}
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

const styleRules = Object.freeze({
 'terse-prose': 'Lead with the answer. Remove ceremony and filler while retaining grammar, negation, units and technical detail. Use the requested language. Switch to full prose for warnings, questions and ordered procedures.',
 'less-code': 'Prefer not adding code, then existing features, the standard library and native platform capabilities. Write only what this task requires. Keep changes small and explain deliberate omissions briefly.',
 ponytail: 'Read affected callers, configuration and tests. Complete the requested path with the smallest maintainable change. Fix causes rather than symptoms and retain one executable check for nontrivial logic. State important unchecked risks.',
 'i-have-adhd': 'Put the immediately actionable step first. Break work into short numbered actions with explicit state. Avoid tangents and vague timing. When work remains, end with one concrete next action.',
 'terse-cjk': '用精炼的简体文言表达非技术叙述；以清楚、不失实为先，不更改技术字面量。',
 'antislop-ui': 'Use decoration only for hierarchy, identity or legibility. Build composition around actual content instead of generic landing-page patterns. Use a coherent small palette, consistent radii and restrained shadows or glass.',
 'antislop-copy': 'Write specific honest human copy without generic AI slogans, inflated claims or automatic closers. Preserve facts. Use accessible contrast, visible keyboard focus, usable touch targets and layouts that survive zoom and narrow screens.',
})
const marker = '[Output Strategy]'
const newline = String.fromCharCode(10)
export function normalizeOptions(input = {}) {
 checkOptions(input, ['styles'])
 const raw = jsonValue(input.styles, [])
 let selected
 if (Array.isArray(raw)) {
  if (raw.some(id => typeof id !== 'string' || !Object.hasOwn(styleRules, id))) fail('OPTIONS_INVALID')
  selected = new Set(raw)
 } else if (record(raw)) {
  validatePayload(raw)
  if (Object.entries(raw).some(([id, enabled]) => !Object.hasOwn(styleRules, id) || typeof enabled !== 'boolean')) fail('OPTIONS_INVALID')
  selected = new Set(Object.keys(raw).filter(id => raw[id]))
 } else fail('OPTIONS_INVALID')
 return immutable({ styles: Object.keys(styleRules).filter(id => selected.has(id)) })
}
export function buildInstruction(configuration = {}) {
 const options = normalizeOptions(configuration)
 if (!options.styles.length) return ''
 return [marker, ...options.styles.map(id => '[' + id + '] ' + styleRules[id]), 'Security, validation, loss-preventing error handling and accessibility remain mandatory. Keep code, commands, identifiers, paths and quoted errors exact. Never invent working controls, statistics or endorsements. Explicit user requests for normal style end the style preference.'].join(newline + newline)
}
function hasMarker(value) {
 if (typeof value === 'string') return value.includes(marker)
 return Array.isArray(value) && value.some(part => record(part) && (hasMarker(part.text) || hasMarker(part.content)))
}
function privilegedMarker(body) {
 return hasMarker(body.instructions) || hasMarker(body.system) || ['messages','input'].some(key => Array.isArray(body[key]) && body[key].some(row => ['system','developer'].includes(row?.role) && hasMarker(row.content)))
}
export function transformRequest(body, configuration = {}, protocol = 'chat') {
 validatePayload(body)
 const instruction = buildInstruction(configuration)
 if (!instruction || privilegedMarker(body)) return body
 const append = text => text.trimEnd() ? text.trimEnd() + newline + newline + instruction : instruction
 const rows = Array.isArray(body.messages) ? body.messages : null
 if ((!rows || !rows.length) && (Object.hasOwn(body, 'input') || Object.hasOwn(body, 'instructions'))) {
  if (body.instructions !== undefined && typeof body.instructions !== 'string' || typeof body.input !== 'string' && !Array.isArray(body.input)) return body
  const input = Array.isArray(body.input) ? body.input : [{ role: 'user', content: body.input }]
  return { ...body, input: [{ role: 'developer', content: [{ type: 'input_text', text: instruction }] }, ...input] }
 }
 if (!rows) return body
 if (rows[0]?.role === 'system' && typeof rows[0].content === 'string') return { ...body, messages: [{ ...rows[0], content: append(rows[0].content) }, ...rows.slice(1)] }
 if (typeof body.system === 'string') return { ...body, system: append(body.system) }
 if (Array.isArray(body.system)) return { ...body, system: [...body.system, { type: 'text', text: instruction }] }
 if (body.system !== undefined && body.system !== null) return body
 const at = rows.findIndex(row => row?.role === 'system' && typeof row.content === 'string')
 if (at >= 0) return { ...body, messages: rows.map((row, i) => i === at ? { ...row, content: append(row.content) } : row) }
 return protocol === 'anthropic' ? { ...body, system: instruction } : { ...body, messages: [{ role: 'system', content: instruction }, ...rows] }
}
export function createRuntime(configuration = {}) {
 const options = normalizeOptions(configuration)
 return controller((_id, event, context) => envelope(event.payload, ['request','body'], body => transformRequest(body, options, context.protocol)))
}
