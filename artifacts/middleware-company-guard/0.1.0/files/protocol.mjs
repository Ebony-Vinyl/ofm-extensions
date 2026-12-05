export const PACKAGE_ID = 'middleware-company-guard'
export const VERSION = '0.1.0'
const ERROR_PREFIX = 'COMPANY_GUARD'
export const hookDescriptors = Object.freeze([{"id": "mask", "event": "messages", "priority": 0, "errorPolicy": "fail-closed", "cancellable": false}, {"id": "restore", "event": "response", "priority": 0, "errorPolicy": "fail-closed", "cancellable": false}, {"id": "release", "event": "session-end", "priority": 0, "errorPolicy": "fail-closed", "cancellable": false}].map(Object.freeze))
const hookPhases = {"mask": ["request"], "restore": ["response", "stream", "cleanup"], "release": ["event", "cleanup"]}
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

const tokenPrefix = '[[OFM_ORG_'
const note = '[OFM Company Guard] Organization labels are local opaque references. Reproduce labels exactly, without guessing their originals.'
export function normalizeOptions(input = {}) {
 checkOptions(input, ['companies'])
 const list = jsonValue(input.companies, []), names = []
 if (!Array.isArray(list) || list.length > 512) fail('OPTIONS_INVALID')
 for (const row of list) {
  if (typeof row === 'string') names.push(row)
  else if (record(row) && Object.keys(row).every(k => ['name','aliases'].includes(k)) && typeof row.name === 'string' && (row.aliases === undefined || Array.isArray(row.aliases))) names.push(row.name, ...(row.aliases ?? []))
  else fail('OPTIONS_INVALID')
 }
 if (names.length > 512 || names.some(n => typeof n !== 'string' || n.length < 2 || n.length > 120 || n.trim() !== n || [...n].some(c => c.charCodeAt(0) < 32) || n.includes(tokenPrefix))) fail('OPTIONS_INVALID')
 return immutable({ companies: [...new Set(names)] })
}
function inferredNames(text) {
 const names = []
 for (const match of text.matchAll(/[一-鿿A-Za-z0-9（(][一-鿿A-Za-z0-9（）()·&.-]{1,79}?(?:股份有限公司|有限责任公司|有限公司|股份公司|集团公司)/g)) names.push(match[0])
 for (const match of text.matchAll(/[A-Z][A-Za-z0-9&.'-]*(?:[ ]+[A-Z][A-Za-z0-9&.'-]*){0,5}[ ,]+(?:Corporation|Corp[.]?|Incorporated|Inc[.]?|Ltd[.]?|LLC|PLC|GmbH)(?![A-Za-z])/g)) names.push(match[0])
 return names
}
const opaqueKeys = new Set(['id','type','role','name','model','call_id','tool_call_id','tool_use_id','signature','thoughtSignature','encrypted_content','data','image_url','file_data','file_id','mime_type','mimeType','media_type','source','inlineData','fileData'])
function walkText(value, apply, key = '', data = false) {
 if (typeof value === 'string') {
  if (key === 'arguments') {
   let parsed
   try { parsed = JSON.parse(value) } catch {}
   if (parsed !== null && typeof parsed === 'object') {
    // Decode string values only: never round-trip numbers or rewrite object keys.
    return value.replace(/"(?:[^"\\]|\\[^])*"/g, (raw, at) => {
     if (/^\s*:/.test(value.slice(at + raw.length))) return raw
     const text = JSON.parse(raw), next = apply(text)
     return next === text ? raw : JSON.stringify(next)
    })
   }
  }
  return apply(value)
 }
 if (value === null || typeof value !== 'object') return value
 if (value.type && ['image','image_url','input_image','input_audio','input_file','file','audio','video'].includes(value.type)) return value
 let out = value
 for (const [childKey, child] of Object.entries(value)) {
  if (opaqueKeys.has(childKey) && !data) continue
  const next = walkText(child, apply, childKey, data || childKey === 'args' || childKey === 'input' && value.type === 'tool_use')
  if (next !== child) { if (out === value) out = Array.isArray(value) ? value.slice() : { ...value }; out[childKey] = next }
 }
 if (out !== value && (value.signature || value.thoughtSignature)) fail('SIGNED_CONTENT')
 return out
}
function substitute(text, names, tokenFor) {
 const lower = text.toLowerCase(), pieces = []; let after = 0, cursor = 0
 while (cursor < text.length) {
  if (text.startsWith(tokenPrefix, cursor)) { const end = text.indexOf(']]', cursor); if (end >= 0) { cursor = end + 2; continue } }
  let found = null
  for (const name of names) {
   if (!lower.startsWith(name.toLowerCase(), cursor)) continue
   const end = cursor + name.length
   if (/[A-Za-z0-9_]/.test(name[0]) && cursor > 0 && /[A-Za-z0-9_]/.test(text[cursor-1]) || /[A-Za-z0-9_]/.test(name.at(-1)) && /[A-Za-z0-9_]/.test(text[end] ?? '')) continue
   found = text.slice(cursor, end); break
  }
  if (!found) { cursor++; continue }
  pieces.push(text.slice(after, cursor), tokenFor(found)); cursor += found.length; after = cursor
 }
 return after ? pieces.join('') + text.slice(after) : text
}
function addLabelNote(body, protocol) {
 if (protocol === 'responses' && body.instructions !== undefined && typeof body.instructions !== 'string') fail('INPUT_SHAPE_UNSUPPORTED')
 if (protocol === 'anthropic' && body.system !== undefined && typeof body.system !== 'string' && !Array.isArray(body.system)) fail('INPUT_SHAPE_UNSUPPORTED')
 if (protocol === 'gemini' && body.systemInstruction !== undefined && (!record(body.systemInstruction) || body.systemInstruction.parts !== undefined && !Array.isArray(body.systemInstruction.parts))) fail('INPUT_SHAPE_UNSUPPORTED')
 if (protocol === 'responses') return { ...body, instructions: (typeof body.instructions === 'string' && body.instructions ? body.instructions + String.fromCharCode(10,10) : '') + note }
 if (protocol === 'anthropic') return { ...body, system: Array.isArray(body.system) ? [...body.system, { type: 'text', text: note }] : (typeof body.system === 'string' && body.system ? body.system + String.fromCharCode(10,10) : '') + note }
 if (protocol === 'gemini') return { ...body, systemInstruction: { ...(body.systemInstruction ?? {}), parts: [...(body.systemInstruction?.parts ?? []), { text: note }] } }
 return Array.isArray(body.messages) ? { ...body, messages: [{ role: 'system', content: note }, ...body.messages] } : body
}
function restoreText(text, reverse, json = false) {
 let out = text
 for (const [token, original] of reverse) out = out.split(token).join(json ? JSON.stringify(original).slice(1,-1) : original)
 return out
}
function heldPrefix(text) {
 for (let n = Math.min(48, text.length); n > 0; n--) {
  const tail = text.slice(-n)
  if (tokenPrefix.startsWith(tail)) return n
  if (tail.startsWith(tokenPrefix) && !tail.endsWith(']]')) {
   const rest = tail.slice(tokenPrefix.length), digits = rest.endsWith(']') ? rest.slice(0,-1) : rest
   if ([...digits].every(c => c >= '0' && c <= '9')) return n
  }
 }
 return 0
}
function streamFrame(frame, request, session, context) {
 if (!record(frame)) fail('EVENT_INVALID')
 if (request.terminal) fail('STREAM_TERMINATED')
 const piece = (text, key, json = false) => {
  if (typeof text !== 'string') return text
  const joined = (request.carries.get(key) ?? '') + text, held = heldPrefix(joined)
  if (!request.carries.has(key) && request.carries.size >= 256) fail('SLOT_LIMIT')
  request.carries.set(key, held ? joined.slice(-held) : '')
  return restoreText(held ? joined.slice(0,-held) : joined, session.reverse, json)
 }
 const terminal = () => { if ([...request.carries.values()].some(Boolean)) fail('RESTORATION_INCOMPLETE'); request.terminal = true }
 if (frame.requestId !== undefined && context.requestId !== undefined && frame.requestId !== context.requestId) fail('IDENTITY_MISMATCH')
 if (frame.type === 'text' && record(frame.payload)) return { ...frame, payload: { ...frame.payload, text: piece(frame.payload.text, 'native:' + (frame.payload.index ?? 0)) } }
 if (typeof frame.type === 'string' && (frame.type.startsWith('response.') && frame.type.endsWith('.done') || frame.type === 'response.completed')) {
  // Snapshot text replaces its delta stream; it is never appended to a carry.
  const item = frame.item_id ?? frame.item?.id, index = frame.content_index ?? frame.summary_index ?? 0
  for (const key of request.carries.keys()) {
   if (!key.startsWith('responses:')) continue
   const [id, output, part, type] = JSON.parse(key.slice('responses:'.length))
   const sameItem = item !== undefined ? id === item : frame.output_index !== undefined ? output === frame.output_index : id === '' && output === null
   if (frame.type === 'response.completed' ? Array.isArray(frame.response?.output) && frame.response.output.length > 0 : sameItem && (frame.type === 'response.output_item.done' || part === index && (frame.type === 'response.content_part.done' || type === frame.type.replace(/\.done$/, '.delta')))) request.carries.delete(key)
  }
 }
 if (['finish','error','cancelled','message_stop','response.completed','response.failed','response.incomplete'].includes(frame.type)) {
  if (['error','cancelled','response.failed','response.incomplete'].includes(frame.type)) { request.carries.clear(); request.terminal = true } else terminal()
  return walkText(frame, text => restoreText(text, session.reverse))
 }
 if (Array.isArray(frame.choices)) {
  const choices = frame.choices.map(choice => {
   if (!record(choice)) return choice
   const delta = { ...(choice.delta ?? {}) }, prefix = 'chat:' + (choice.index ?? 0)
   for (const key of ['content','reasoning','reasoning_content','refusal']) if (typeof delta[key] === 'string') delta[key] = piece(delta[key], prefix + ':' + key)
   if (Array.isArray(delta.tool_calls)) delta.tool_calls = delta.tool_calls.map((call, i) => !record(call.function) ? call : { ...call, function: { ...call.function, arguments: piece(call.function.arguments, prefix + ':tool:' + (call.index ?? i), true) } })
   if (choice.finish_reason != null && [...request.carries].some(([key, text]) => key.startsWith(prefix + ':') && text)) fail('RESTORATION_INCOMPLETE')
   return { ...choice, delta }
  })
  if (choices.length && choices.every(c => c.finish_reason != null)) request.terminal = true
  return { ...frame, choices }
 }
 if (frame.type === 'content_block_delta' && record(frame.delta)) {
  const delta = { ...frame.delta }
  for (const field of ['text','thinking','partial_json']) if (typeof delta[field] === 'string') delta[field] = piece(delta[field], 'anthropic:' + (frame.index ?? 0) + ':' + field, field === 'partial_json')
  return { ...frame, delta }
 }
 if (frame.type === 'content_block_stop' && [...request.carries].some(([key, text]) => key.startsWith('anthropic:' + (frame.index ?? 0) + ':') && text)) fail('RESTORATION_INCOMPLETE')
 if (Array.isArray(frame.candidates)) {
  const candidates = frame.candidates.map((candidate, ci) => {
   if (!record(candidate)) return candidate
   const prefix = 'gemini:' + (candidate.index ?? ci) + ':'
   let content = candidate.content
   if (Array.isArray(content?.parts)) {
    const parts = content.parts.map((part, pi) => {
     if (!record(part)) return part
     let next = walkText(part, text => restoreText(text, session.reverse))
     if (typeof part.text === 'string') {
      const text = piece(part.text, prefix + pi + ':' + (part.thought === true))
      if (text !== next.text) next = { ...next, text }
     }
     if (next !== part && (part.signature || part.thoughtSignature)) fail('SIGNED_CONTENT')
     return next
    })
    content = { ...content, parts }
   }
   if (candidate.finishReason != null && [...request.carries].some(([key, text]) => key.startsWith(prefix) && text)) fail('RESTORATION_INCOMPLETE')
   return { ...candidate, ...(content === undefined ? {} : { content }) }
  })
  if (candidates.length && candidates.every(candidate => candidate?.finishReason != null)) request.terminal = true
  return { ...frame, candidates }
 }
 if (typeof frame.delta === 'string' && typeof frame.type === 'string' && frame.type.startsWith('response.') && frame.type.endsWith('.delta')) return { ...frame, delta: piece(frame.delta, 'responses:' + JSON.stringify([frame.item_id ?? '', frame.output_index ?? null, frame.content_index ?? frame.summary_index ?? 0, frame.type]), frame.type === 'response.function_call_arguments.delta') }
 return walkText(frame, text => restoreText(text, session.reverse))
}
export function createRuntime(configuration = {}) {
 const options = normalizeOptions(configuration), sessions = new Map()
 const getSession = key => {
  if (!sessions.has(key)) { if (sessions.size >= 256) fail('SESSION_LIMIT'); sessions.set(key, { forward: new Map(), reverse: new Map(), requests: new Map(), next: 1 }) }
  return sessions.get(key)
 }
 const cleanup = (event, context) => { const s = sessions.get(scopeKey(event, context)); if (s) s.requests.delete(scopeKey(event, context, true)) }
 return controller((id, event, context) => {
  const key = scopeKey(event, context)
  if (id === 'release') { sessions.delete(key); return event.payload }
  if (id === 'mask') return envelope(event.payload, ['request','body'], body => {
   if (Object.hasOwn(body, '__nero_company_guard') || Object.hasOwn(body, '__nero_company_prepared')) fail('AUTHORIZATION_UNAVAILABLE')
   const session = getSession(key), names = new Set(options.companies)
   walkText(body, text => { for (const name of inferredNames(text)) names.add(name); return text })
   if (names.size > 512) fail('ALIAS_LIMIT')
   const ordered = [...names].sort((a,b) => b.length-a.length), allText = JSON.stringify(body)
   const nextForward = new Map(session.forward), nextReverse = new Map(session.reverse); let sequence = session.next, replacements = 0
   const tokenFor = name => {
    replacements++
    if (nextForward.has(name)) return nextForward.get(name)
    if (nextForward.size >= 512) fail('ALIAS_LIMIT')
    let token
    do { token = tokenPrefix + sequence++ + ']]' } while (allText.includes(token) || nextReverse.has(token))
    nextForward.set(name, token); nextReverse.set(token, name); return token
   }
   const output = walkText(body, text => substitute(text, ordered, tokenFor))
   const result = replacements ? addLabelNote(output, context.protocol ?? 'chat') : body
   session.forward = nextForward; session.reverse = nextReverse; session.next = sequence
   return result
  })
  const session = sessions.get(key)
  if (!session) return event.payload
  if (context.phase === 'response') return envelope(event.payload, ['response','body'], body => walkText(body, text => restoreText(text, session.reverse)))
  const requestKey = scopeKey(event, context, true)
  if (!session.requests.has(requestKey)) { if (session.requests.size >= 256) fail('REQUEST_LIMIT'); session.requests.set(requestKey, { carries: new Map(), terminal: false }) }
  const original = session.requests.get(requestKey), request = { carries: new Map(original.carries), terminal: original.terminal }
  let payload
  if (record(event.payload.executeEvent)) payload = { ...event.payload, executeEvent: streamFrame(event.payload.executeEvent, request, session, context) }
  else if (Array.isArray(event.payload.events)) payload = { ...event.payload, events: event.payload.events.map(frame => streamFrame(frame, request, session, context)) }
  else fail('STREAM_PAYLOAD_INVALID')
  session.requests.set(requestKey, request)
  return payload
 }, cleanup, () => sessions.clear())
}
