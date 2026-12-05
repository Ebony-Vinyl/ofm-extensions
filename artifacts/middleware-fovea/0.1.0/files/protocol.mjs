export const PACKAGE_ID = 'middleware-fovea'
export const VERSION = '0.1.0'
const ERROR_PREFIX = 'FOVEA'
export const hookDescriptors = Object.freeze([{"id": "thin", "event": "messages", "priority": 0, "errorPolicy": "fail-closed", "cancellable": false}].map(Object.freeze))
const hookPhases = {"thin": ["request"]}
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

const defaults = Object.freeze({ threshold: 96000, keep_recent: 12, keep_recent_tokens: 16000, cut_step: 24, tool_head: 600, tool_tail: 300, text_head: 1200, text_tail: 400, drop_old_images: true, protect: [], state_marker: '', saccade: 'off' })
export function normalizeOptions(input = {}) {
 checkOptions(input, Object.keys(defaults))
 const out = {}
 for (const key of ['threshold','keep_recent','keep_recent_tokens','cut_step','tool_head','tool_tail','text_head','text_tail']) out[key] = boundedNumber(input[key], defaults[key], key === 'cut_step' ? 1 : 0, 10000000)
 out.drop_old_images = bool(input.drop_old_images, true)
 out.protect = stringList(input.protect)
 for (const pattern of out.protect) { try { new RegExp(pattern) } catch { fail('OPTIONS_INVALID') } }
 out.state_marker = textOption(input.state_marker, '', 256)
 out.saccade = input.saccade ?? 'off'
 if (!['off','auto','always'].includes(out.saccade)) fail('OPTIONS_INVALID')
 return immutable(out)
}
function estimatedSize(value) {
 if (value === null) return 0
 if (typeof value === 'string') return value.length
 if (typeof value !== 'object') return 8
 return 8 + Object.entries(value).reduce((total, [key, child]) => total + (Array.isArray(value) ? 0 : key.length + 2) + estimatedSize(child), 0)
}
function ownText(row) {
 if (typeof row?.content === 'string') return row.content
 const parts = row?.parts ?? row?.content
 return Array.isArray(parts) ? parts.filter(p => record(p) && !p.thought && (p.type === undefined || ['text','input_text','output_text'].includes(p.type)) && typeof p.text === 'string').map(p => p.text).join(' ') : ''
}
function beginsAnswer(row) {
 return ['assistant','model','tool','function'].includes(row?.role) || ['function_call','function_call_output','custom_tool_call','custom_tool_call_output','computer_call','computer_call_output','local_shell_call','local_shell_call_output','web_search_call','reasoning'].includes(row?.type) || row?.parts?.some(p => p?.functionCall)
}
function taskBoundary(rows) { const at = rows.findIndex(beginsAnswer); return at < 0 ? rows.length : at }
function carriesState(row, marker) {
 if (!marker || !['assistant','model'].includes(row?.role) || row.type !== undefined && row.type !== 'message') return false
 if (typeof row.content === 'string') return row.content.trimStart().startsWith(marker)
 const parts = row.parts ?? row.content
 return Array.isArray(parts) && parts.some(p => record(p) && !p.thought && (p.type === undefined || ['text','output_text'].includes(p.type)) && typeof p.text === 'string' && p.text.trimStart().startsWith(marker))
}
function spoken(text) { return text.replace(/<system-reminder>[^]*?<[/]system-reminder>/gi, ' ').replace(/<system-reminder-sudo>[^]*?<[/]system-reminder-sudo>/gi, ' ').trim() }
function shifted(rows) {
 const users = rows.filter(r => r?.role === 'user').map(r => spoken(ownText(r))).filter(Boolean)
 const preamble = rows.slice(0, taskBoundary(rows)).filter(r => r?.role === 'user').map(r => spoken(ownText(r))).filter(Boolean)
 const first = preamble.at(-1) ?? users[0], last = users.at(-1)
 if (!first || !last) return false
 const tokens = text => new Set(text.toLowerCase().match(/[a-z0-9_]{3,}|[一-鿿]/g) ?? [])
 const a = tokens(first), b = tokens(last)
 if (Math.min(a.size, b.size) < 4) return false
 return [...a].filter(w => b.has(w)).length / Math.min(a.size, b.size) < 0.08
}
function changeField(value, key, apply) {
 if (typeof value?.[key] !== 'string') return value
 const next = apply(value[key]); return next === value[key] ? value : { ...value, [key]: next }
}
function mapped(list, apply) { const next = list.map(apply); return next.some((row, i) => row !== list[i]) ? next : list }
function recursiveStrings(value, apply) {
 if (typeof value === 'string') return apply(value)
 if (value === null || typeof value !== 'object') return value
 let result = value
 for (const [key, child] of Object.entries(value)) { const next = recursiveStrings(child, apply); if (next !== child) { if (result === value) result = Array.isArray(value) ? value.slice() : { ...value }; result[key] = next } }
 return result
}
function safeCut(text, head, tail, label) {
 if (text.length <= head + tail + 80) return text
 const split = n => n > 0 && n < text.length && text.charCodeAt(n-1) >= 0xd800 && text.charCodeAt(n-1) <= 0xdbff && text.charCodeAt(n) >= 0xdc00 && text.charCodeAt(n) <= 0xdfff
 const left = split(head) ? head - 1 : head, boundary = text.length - tail, right = split(boundary) ? boundary + 1 : boundary
 return text.slice(0, left) + String.fromCharCode(10) + '[fovea: ' + (right-left) + ' chars of old ' + label + ' omitted]' + String.fromCharCode(10) + text.slice(right)
}
export function transformRequest(body, configuration = {}) {
 validatePayload(body)
 const options = normalizeOptions(configuration)
 const key = ['messages','input','contents'].find(k => Array.isArray(body[k]))
 if (!key || estimatedSize(body) < options.threshold) return body
 const rows = body[key], byCount = Math.max(0, rows.length - options.keep_recent)
 let byTokens = byCount
 if (options.keep_recent_tokens > 0) {
  let used = 0, i = rows.length - 1
  for (; i >= 0; i--) { used += Math.ceil(estimatedSize(rows[i])/4); if (used > options.keep_recent_tokens) break }
  byTokens = i + 1
 }
 const cut = Math.floor(Math.min(byCount, byTokens)/options.cut_step)*options.cut_step
 if (cut <= 0) return body
 const collapse = options.saccade === 'always' || options.saccade === 'auto' && shifted(rows)
 const taskEnd = rows.some(row => carriesState(row, options.state_marker)) ? 0 : taskBoundary(rows)
 const patterns = options.protect.map(p => new RegExp(p))
 const apply = tool => text => {
  if (patterns.some(re => re.test(text))) return text
  return collapse ? text.length > 160 ? '[fovea: prior topic not carried]' : text : safeCut(text, tool ? options.tool_head : options.text_head, tool ? options.tool_tail : options.text_tail, tool ? 'tool output' : 'text')
 }
 const imageNote = part => ({ type: part.type === 'input_image' ? 'input_text' : 'text', text: collapse ? '[fovea: prior topic not carried]' : '[fovea: old image omitted]', ...(part.cache_control ? { cache_control: part.cache_control } : {}) })
 const content = (value, tool = false, assistant = false) => {
  if (typeof value === 'string') return apply(tool)(value)
  if (!Array.isArray(value)) return value
  return mapped(value, part => {
   if (!record(part)) return part
   if (['text','input_text','output_text'].includes(part.type)) return changeField(part, 'text', apply(tool))
   if (!assistant && part.type === 'tool_result') { const next = content(part.content, true); return next === part.content ? part : { ...part, content: next } }
   if (!assistant && ['image','image_url','input_image'].includes(part.type) && (collapse || options.drop_old_images)) return imageNote(part)
   return part
  })
 }
 const next = mapped(rows, (row, i) => {
  if (i >= cut || !record(row) || ['system','developer'].includes(row.role) || !collapse && i < taskEnd || carriesState(row, options.state_marker)) return row
  if (key === 'contents') {
   if (!Array.isArray(row.parts)) return row
   const parts = mapped(row.parts, p => {
    if (!record(p) || p.thought || p.thoughtSignature || p.functionCall) return p
    if (record(p.functionResponse)) { const response = recursiveStrings(p.functionResponse.response, apply(true)); return response === p.functionResponse.response ? p : { ...p, functionResponse: { ...p.functionResponse, response } } }
    if (typeof p.text === 'string') return changeField(p, 'text', apply(false))
    if ((collapse || options.drop_old_images) && p.inlineData?.mimeType?.startsWith('image/')) { const { inlineData, ...rest } = p; return { ...rest, text: imageNote({}).text } }
    return p
   }); return parts === row.parts ? row : { ...row, parts }
  }
  if (key === 'input' && ['function_call_output','custom_tool_call_output'].includes(row.type)) { const output = content(row.output, true); return output === row.output ? row : { ...row, output } }
  if (key === 'input' && row.type !== undefined && row.type !== 'message') return row
  const next = content(row.content, ['tool','function'].includes(row.role), row.role === 'assistant')
  return next === row.content ? row : { ...row, content: next }
 })
 return next === rows ? body : { ...body, [key]: next }
}
export function createRuntime(configuration = {}) {
 const options = normalizeOptions(configuration)
 return controller((_id, event) => envelope(event.payload, ['request','body'], body => transformRequest(body, options)))
}
