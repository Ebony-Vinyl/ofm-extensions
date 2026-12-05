export const PACKAGE_ID = 'middleware-hooks-mail-watch'
export const VERSION = '0.1.0'
const ERROR_PREFIX = 'MAIL_WATCH'
export const hookDescriptors = Object.freeze([{"id": "watch", "event": "response", "priority": 0, "errorPolicy": "fail-open", "cancellable": false}, {"id": "release", "event": "session-end", "priority": 0, "errorPolicy": "fail-open", "cancellable": false}].map(Object.freeze))
const hookPhases = {"watch": ["response", "stream", "cleanup"], "release": ["event", "cleanup"]}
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

const watchDefaults = Object.freeze({ errors: true, quotaExhausted: true, quotaLow: false, quotaLowPct: 90, providers: [] })
export function normalizeOptions(input = {}) {
 checkOptions(input, ['to','watch','cooldownMinutes','maxMailsPerHour','subject','body','reportHours'])
 const watch = jsonValue(input.watch, {}), cooldown = jsonValue(input.cooldownMinutes, {})
 checkOptions(watch, Object.keys(watchDefaults)); checkOptions(cooldown, ['error','quota'])
 const to = stringList(input.to).map(s => s.trim())
 if (to.some(s => !s.includes('@') || [...s].some(c => c.charCodeAt(0) <= 32 || '<>,'.includes(c)))) fail('OPTIONS_INVALID')
 const subject = textOption(input.subject, '[OFM] {{kind}} {{provider}}', 1024)
 if ([...subject].some(c => c.charCodeAt(0) < 32 || c.charCodeAt(0) === 127)) fail('OPTIONS_INVALID')
 return immutable({ to, watch: { errors: bool(watch.errors, true), quotaExhausted: bool(watch.quotaExhausted, true), quotaLow: bool(watch.quotaLow, false), quotaLowPct: boundedNumber(watch.quotaLowPct, 90, 0.01, 99.99, false), providers: stringList(watch.providers) }, cooldownMinutes: { error: boundedNumber(cooldown.error, 10, 0, 10080, false), quota: boundedNumber(cooldown.quota, 240, 0, 10080, false) }, maxMailsPerHour: boundedNumber(input.maxMailsPerHour, 20, 1, 1000), subject, body: textOption(input.body, '{{detail}}'), reportHours: boundedNumber(input.reportHours, 0, 0, 8760, false) })
}
export function createWatchState() { return { sent: [], mailed: [] } }
export function selectAlerts(input, configuration = {}, previous = createWatchState(), now = Date.now()) {
 validatePayload(input); validatePayload(previous)
 const options = normalizeOptions(configuration), sent = new Map(previous.sent), mailed = previous.mailed.filter(t => typeof t === 'number' && t > now-3600000), alerts = []
 const maxAge = Math.max(options.cooldownMinutes.error, options.cooldownMinutes.quota)*60000
 for (const [k,t] of sent) if (now-t > maxAge) sent.delete(k)
 const listed = provider => !options.watch.providers.length || options.watch.providers.includes(provider)
 const offer = (alert, key, kind) => {
  if (now-(sent.get(key) ?? -Infinity) < options.cooldownMinutes[kind]*60000) return
  if (!sent.has(key) && sent.size >= 2048) fail('STATE_LIMIT')
  sent.set(key, now)
  if (mailed.length >= options.maxMailsPerHour) return
  mailed.push(now); alerts.push(alert)
 }
 if (options.watch.errors && Array.isArray(input.errors)) for (const row of input.errors) {
  if (!record(row) || row.handedOn === true || row.handed_on === true || typeof row.status !== 'number' || row.status < 400 || !listed(row.provider ?? '')) continue
  const provider = String(row.provider ?? ''), errType = String(row.errType ?? row.err_type ?? '')
  offer({ kind: 'error', provider, account: String(row.account ?? ''), model: String(row.model ?? ''), status: row.status, errType, detail: String(row.err ?? '').slice(0,400) }, JSON.stringify(['error',provider,errType || row.status]), 'error')
 }
 const snapshots = Array.isArray(input.usage) ? input.usage : record(input.usage) ? [input.usage] : []
 for (const snapshot of snapshots) {
  if (!record(snapshot)) continue
  const provider = snapshot.accountRef?.providerId ?? '', account = snapshot.accountRef?.accountId ?? ''
  if (snapshot.state !== 'known' || !listed(provider) || !Array.isArray(snapshot.windows)) continue
  for (const window of snapshot.windows) {
   if (!record(window) || window.state !== 'known' || typeof window.used !== 'number' || !Number.isFinite(window.used) || window.used < 0 || typeof window.limit !== 'number' || !Number.isFinite(window.limit) || window.limit <= 0) continue
   const reset = window.resetsAt
   const at = reset === null || reset === undefined || reset === '' ? NaN : typeof reset === 'number' ? reset > 1e12 ? reset : reset*1000 : Date.parse(reset)
   if (Number.isFinite(at) && at <= now) continue
   const used = window.used/window.limit*100, kind = used >= 100 && options.watch.quotaExhausted ? 'quotaExhausted' : used < 100 && options.watch.quotaLow && used >= options.watch.quotaLowPct ? 'quotaLow' : null
   if (!kind) continue
   const id = window.id ?? window.name ?? ''
   offer({ kind, provider, account, window: id, used, resetsAt: reset ?? null, detail: String(used) + '% of quota window ' + id + ' used' }, JSON.stringify(['quota',kind,provider,account,id]), 'quota')
  }
 }
 return { alerts, state: { sent: [...sent], mailed } }
}
export function renderMail(alert, configuration = {}, now = Date.now()) {
 const options = normalizeOptions(configuration)
 const vars = { ...alert, time: new Date(now).toISOString(), detail: alert.detail ?? alert.err ?? '' }
 const fill = template => template.replace(/{{([A-Za-z0-9_]+)}}/g, (_match,key) => Object.hasOwn(vars,key) && ['string','number','boolean'].includes(typeof vars[key]) ? String(vars[key]) : '')
 const subject = fill(options.subject)
 if (!subject || subject.length > 1024 || [...subject].some(c => c.charCodeAt(0) < 32 || c.charCodeAt(0) === 127)) fail('HEADER_INVALID')
 return { to: [...options.to], subject, body: fill(options.body) }
}
export function summarizeRows(rows) {
 validatePayload(rows)
 if (!Array.isArray(rows) || rows.length > 10000 || rows.some(r => !record(r))) fail('PAYLOAD_INVALID')
 const total = field => {
  if (!rows.length || rows.some(r => typeof r[field] !== 'number' || !Number.isFinite(r[field]) || r[field] < 0)) return null
  const result = rows.reduce((n,r) => n+r[field],0); return Number.isFinite(result) ? result : null
 }
 const count = field => { const out = Object.create(null); for (const row of rows) { const key = String(row[field] ?? '(unknown)'); out[key] = (out[key] ?? 0)+1 }; return out }
 return { rows: rows.length, failed: rows.filter(r => typeof r.status === 'number' && r.status >= 400).length, tokensIn: total('tokensIn'), tokensOut: total('tokensOut'), credits: total('credits'), providers: count('provider'), models: count('model'), agents: count('agent') }
}
export function createRuntime(configuration = {}, ports = {}) {
 const options = normalizeOptions(configuration), clock = typeof ports.clock === 'function' ? ports.clock : () => Date.now()
 let state = createWatchState(), rows = [], due = null, digestBusy = false, stopped = false, queue = Promise.resolve()
 const observed = new Map(), deliveries = new Set()
 const cleanup = (event, context) => {
  const session = scopeKey(event, context)
  const key = event.turnId === undefined && context.requestId === undefined ? null : scopeKey(event, context, true)
  for (const [id, scope] of observed) if (key ? id === key : scope === session) observed.delete(id)
  for (const job of deliveries) if (key ? job.key === key : job.session === session) job.control.abort()
 }
 const clear = () => {
  stopped = true; for (const job of deliveries) job.control.abort()
  deliveries.clear(); observed.clear(); state = createWatchState(); rows = []; due = null; digestBusy = false
 }
 return controller(async (id, event, context) => {
  if (id === 'release') { cleanup(event, context); return event.payload }
  if (!options.to.length) return event.payload
  const now = clock()
  if (!Number.isFinite(now)) fail('CLOCK_INVALID')
  const payload = event.payload, native = payload.executeEvent, input = { errors: payload.errors ?? [], usage: payload.usage ?? [] }
  if (native?.type === 'usage') input.usage = native.usage
  if (native?.type === 'error') input.errors = [{ provider: context.providerId ?? context.accountRef?.providerId ?? '', account: context.accountRef?.accountId ?? '', model: context.model ?? '', status: context.status >= 400 ? context.status : 500, errType: native.error?.code ?? '', err: native.error?.message ?? '' }]
  const selected = selectAlerts(input, options, state, now), messages = selected.alerts.map(a => renderMail(a, options, now))
  const session = scopeKey(event, context), key = scopeKey(event, context, true)
  let nextRows = rows, nextDue = due, receipt = false
  if (options.reportHours > 0) {
   if (Array.isArray(payload.rows) && !observed.has(key)) {
    if (payload.rows.some(row => !record(row))) fail('PAYLOAD_INVALID')
    if (rows.length+payload.rows.length > 10000 || observed.size >= 256) fail('STATE_LIMIT')
    nextRows = [...rows, ...payload.rows.filter(r => !options.watch.providers.length || options.watch.providers.includes(r.provider))]; receipt = true
   }
   if (nextDue === null) nextDue = now+options.reportHours*3600000
  }
  const digestCount = options.reportHours > 0 && !digestBusy && now >= nextDue && nextRows.length ? nextRows.length : 0
  if (digestCount) messages.push({ to: [...options.to], subject: 'OFM usage digest: '+digestCount+' calls', body: JSON.stringify(summarizeRows(nextRows)) })
  if (messages.length && typeof ports.mailPort?.send !== 'function') fail('MAIL_PORT_REQUIRED')
  if (messages.length && deliveries.size >= 256) fail('STATE_LIMIT')
  state = selected.state; rows = nextRows; due = nextDue
  if (receipt) observed.set(key, session)
  if (!messages.length) return payload
  if (digestCount) digestBusy = true
  const job = { key, session, control: new AbortController() }, abort = () => job.control.abort()
  deliveries.add(job); context.signal?.addEventListener('abort', abort, { once: true })
  const send = async () => {
   for (const message of messages) {
    if (stopped || job.control.signal.aborted) fail('CANCELLED')
    const result = await ports.mailPort.send(message, { signal: job.control.signal })
    if (job.control.signal.aborted) fail('CANCELLED')
    if (result?.ok === false) fail('DELIVERY_FAILED')
   }
  }
  const sending = queue.then(send); queue = sending.catch(() => {})
  try {
   await sending
   if (digestCount && !stopped) { rows = rows.slice(digestCount); due = now+options.reportHours*3600000 }
   return payload
  } finally {
   context.signal?.removeEventListener('abort', abort); deliveries.delete(job)
   if (digestCount) digestBusy = false
  }
 }, cleanup, clear)
}
