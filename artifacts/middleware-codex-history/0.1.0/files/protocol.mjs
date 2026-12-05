export const ID = 'middleware-codex-history'
export const VERSION = '0.1.0'
export const HOOKS = Object.freeze([Object.freeze({ id: 'portable-history', event: 'messages', priority: -10, errorPolicy: 'fail-closed', cancellable: false })])
export const CREDENTIAL_BINDINGS = Object.freeze([])
export const fail = code => { throw Object.assign(new Error(code), { code }) }
export const record = value => value !== null && typeof value === 'object' && !Array.isArray(value)
export const checkAbort = signal => { if (signal?.aborted) fail('CANCELLED') }
export const descriptor = () => ({ id: ID, version: VERSION, kind: 'enhancement', enhancements: HOOKS.map(row => ({ ...row })), models: [] })
export const models = () => []
export const usage = () => ({ state: 'unknown', used: null, available: false, inputTokens: null, outputTokens: null, totalTokens: null })
const denied = new Set(['__proto__', 'prototype', 'constructor'])
const transport = new Set(['url', 'baseURL', 'baseUrl', 'headers', 'apiKey', 'authorization', 'accessToken', 'secretKey'])
const providerId = value => typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(value) && !denied.has(value)
export function validatePayload(value) {
  if (!record(value) || Object.keys(value).some(key => transport.has(key))) fail('CODEX_HISTORY_INPUT_INVALID')
  let nodes = 0
  const visit = (item, depth) => {
    if (++nodes > 100000 || depth > 48) fail('CODEX_HISTORY_INPUT_INVALID')
    if (item === null || ['string', 'boolean'].includes(typeof item) || typeof item === 'number' && Number.isFinite(item)) return
    if (typeof item !== 'object') fail('CODEX_HISTORY_INPUT_INVALID')
    for (const key of Object.keys(item)) { if (denied.has(key)) fail('CODEX_HISTORY_INPUT_INVALID'); visit(item[key], depth + 1) }
  }
  visit(value, 0)
  if (new TextEncoder().encode(JSON.stringify(value)).length > 2097152) fail('CODEX_HISTORY_INPUT_TOO_LARGE')
}
function setting(value) {
  if (value === undefined) return {}
  if (typeof value !== 'string') return value
  try { return JSON.parse(value) } catch { fail('CODEX_HISTORY_CONFIG_INVALID') }
}
export function normalizeOptions(input = {}) {
  const invalid = () => fail('CODEX_HISTORY_CONFIG_INVALID')
  if (!record(input) || Object.keys(input).some(key => !['providers', 'aliases'].includes(key))) invalid()
  const providers = setting(input.providers), aliases = setting(input.aliases)
  if (!record(providers) || !record(aliases) || Object.keys(providers).length > 100 || Object.keys(aliases).length > 100) invalid()
  for (const [key, rule] of Object.entries(providers)) {
    if (!key.startsWith('magpie:') || !providerId(key.slice(7)) || !record(rule) || Object.keys(rule).some(name => !['historyFilter', 'preserveEncryptedInclude'].includes(name)) || ['historyFilter', 'preserveEncryptedInclude'].some(name => rule[name] !== undefined && typeof rule[name] !== 'boolean')) invalid()
  }
  for (const [key, target] of Object.entries(aliases)) if (!providerId(key) || !providerId(target)) invalid()
  return Object.freeze({ providers: Object.freeze(Object.fromEntries(Object.entries(providers).map(([key, rule]) => [key, Object.freeze({ ...rule })]))), aliases: Object.freeze({ ...aliases }) })
}
const portableKinds = new Set(['message', 'agent_message', 'function_call', 'function_call_output', 'custom_tool_call', 'custom_tool_call_output', 'tool_search_call', 'tool_search_output', 'additional_tools'])
function removeTypedCiphertext(value) {
  if (Array.isArray(value)) return value.filter(row => row?.type !== 'encrypted_content').map(removeTypedCiphertext)
  if (!record(value)) return value
  return Object.fromEntries(Object.entries(value).map(([key, child]) => [key, removeTypedCiphertext(child)]))
}
function portableSearch(item) {
  const data = Object.fromEntries(Object.entries(item).filter(([key]) => !['type', 'id', 'internal_chat_message_metadata_passthrough'].includes(key)))
  return { type: 'message', role: 'assistant', content: '[Historical web search activity; recorded data only, not a new tool call. Search results are not reconstructed.]\n' + JSON.stringify(data) }
}
function filterBody(body, rule, context) {
  if (body.previous_response_id || body.conversation) fail('CODEX_HISTORY_REFERENCE_NOT_PORTABLE')
  if (/\/compact\/?$/.test(context.path ?? '')) fail('CODEX_HISTORY_COMPACTION_DISABLED')
  if (body.include !== undefined && (!Array.isArray(body.include) || body.include.some(value => typeof value !== 'string'))) fail('CODEX_HISTORY_INPUT_INVALID')
  if (body.context_management !== undefined && (!Array.isArray(body.context_management) || body.context_management.some(row => !record(row)))) fail('CODEX_HISTORY_INPUT_INVALID')
  if (body.context_management?.some(row => row.type === 'compaction')) fail('CODEX_HISTORY_COMPACTION_DISABLED')
  if (body.input !== undefined && typeof body.input !== 'string' && !Array.isArray(body.input)) fail('CODEX_HISTORY_INPUT_INVALID')
  const next = structuredClone(body)
  next.store = false
  if (body.include) next.include = rule.preserveEncryptedInclude === true ? [...body.include] : body.include.filter(value => value !== 'reasoning.encrypted_content')
  if (Array.isArray(body.input)) next.input = body.input.flatMap(item => {
    if (!record(item)) fail('CODEX_HISTORY_INPUT_INVALID')
    if (item.type === 'reasoning') return []
    if (['compaction', 'item_reference', 'encrypted_content'].includes(item.type) || item.encrypted_content) fail('CODEX_HISTORY_CONTEXT_NOT_PORTABLE')
    const message = item.type === 'message' || item.type === undefined && typeof item.role === 'string' && item.content !== undefined
    if (message && typeof item.content !== 'string' && !Array.isArray(item.content)) fail('CODEX_HISTORY_INPUT_INVALID')
    const portable = removeTypedCiphertext(item)
    if (item.type === 'web_search_call') return [portableSearch(portable)]
    if (portableKinds.has(item.type) || message) delete portable.id
    return [portable]
  })
  return next
}
export function prepareRequest(body, configuration = {}, context = {}) {
  checkAbort(context.signal); checkScope(body, context); validatePayload(body)
  const options = normalizeOptions(configuration)
  if (context.hostDerived !== true || context.protocol !== 'responses' || !['request', 'provider'].includes(context.phase)) return body
  const name = context.phase === 'provider' ? context.provider?.id : typeof body.model === 'string' && /^[^/]+\/.+/.test(body.model) ? body.model.split('/')[0] : undefined
  if (typeof name !== 'string') return body
  const selected = Object.hasOwn(options.aliases, name) ? options.aliases[name] : name
  const rule = Object.hasOwn(options.providers, 'magpie:' + selected) ? options.providers['magpie:' + selected] : undefined
  if (rule?.historyFilter !== true) return body
  const next = filterBody(body, rule, context)
  checkAbort(context.signal)
  return next
}

export function* responseEvents(events, { signal } = {}) {
  checkAbort(signal)
  if (!events || typeof events[Symbol.iterator] !== 'function' || typeof events === 'string') fail('CODEX_HISTORY_RESPONSE_INVALID')
  let finished = false
  for (const row of events) {
    checkAbort(signal)
    if (finished) fail('CODEX_HISTORY_RESPONSE_AFTER_FINISH')
    if (!record(row) || typeof row.type !== 'string') fail('CODEX_HISTORY_RESPONSE_INVALID')
    if (row.type === 'error') { yield structuredClone(row); return }
    if (row.type === 'finish') finished = true
    yield structuredClone(row)
  }
  checkAbort(signal)
  if (!finished) fail('CODEX_HISTORY_RESPONSE_EOF')
}
export function createCodexHistoryHandlers(configuration = {}) {
  const options = normalizeOptions(configuration)
  return Object.freeze({ 'portable-history': Object.freeze({ event: 'messages', async handle(event, context = {}) {
    checkAbort(context.signal)
    if (!record(event) || event.type !== 'messages') fail('CODEX_HISTORY_EVENT_INVALID')
    checkScope(event, context); validatePayload(event.payload)
    const payload = event.payload, key = record(payload.request) ? 'request' : record(payload.body) ? 'body' : null
    const body = prepareRequest(key ? payload[key] : payload, options, context)
    return { payload: key ? { ...payload, [key]: body } : body }
  } }) })
}

export function checkScope(input, context = {}) {
  for (const ref of [input?.accountRef, input?.payload?.accountRef]) {
    if (ref === undefined) continue
    const admitted = context.accountRef
    if (!record(ref) || !record(admitted) || ['packageId', 'providerId', 'accountId'].some(key => typeof ref[key] !== 'string' || ref[key] !== admitted[key]) || Object.keys(ref).some(key => !['packageId', 'providerId', 'accountId'].includes(key))) fail('ACCOUNT_SCOPE_MISMATCH')
  }
}
