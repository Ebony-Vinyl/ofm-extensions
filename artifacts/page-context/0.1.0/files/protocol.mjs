export const PACKAGE_ID = 'page-context'
export const VERSION = '0.1.0'
export const PAGE = {
  id: 'context', title: 'Context 上下文透视', entry: 'page/index.html',
  rpcMethods: ['sessions.list', 'sessions.read', 'sessions.import', 'sessions.remove'],
  csp: { connectSrc: ["'none'"], scriptSrc: ["'self'"] }
}
export const fail = code => { throw new Error(code) }
export const record = value => value !== null && typeof value === 'object' && !Array.isArray(value)
export function keysOf(value, allowed) {
  if (!record(value) || Object.keys(value).some(key => !allowed.includes(key))) fail('CONTEXT_INPUT_INVALID')
}
function text(value, max, empty = false) {
  if (typeof value !== 'string' || value.length > max || (!empty && !value.trim())) fail('CONTEXT_INPUT_INVALID')
  return value
}
function identifier(value) {
  if (typeof value !== 'string' || !/^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,127}$/.test(value)) fail('CONTEXT_INPUT_INVALID')
  return value
}
function count(value, positive = false) {
  if (value == null) return null
  if (!Number.isSafeInteger(value) || value < (positive ? 1 : 0)) fail('CONTEXT_INPUT_INVALID')
  return value
}
export function sessionOf(value) {
  keysOf(value, ['id', 'title', 'agent', 'modelId', 'contextWindow', 'turns'])
  if (!Array.isArray(value.turns) || value.turns.length > 500) fail('CONTEXT_INPUT_INVALID')
  const seen = new Set()
  const turns = value.turns.map(turn => {
    keysOf(turn, ['id', 'role', 'content', 'tokens', 'contextTokens', 'timestamp', 'event'])
    const id = identifier(turn.id)
    if (seen.has(id) || !['system', 'user', 'assistant', 'tool'].includes(turn.role)) fail('CONTEXT_INPUT_INVALID')
    seen.add(id)
    const event = turn.event ?? null
    if (event !== null && !['compaction', 'prune', 'injection'].includes(event)) fail('CONTEXT_INPUT_INVALID')
    return { id, role: turn.role, content: text(turn.content, 65536, true), tokens: count(turn.tokens), contextTokens: count(turn.contextTokens), timestamp: count(turn.timestamp), event }
  })
  const result = { id: identifier(value.id), title: text(value.title, 200), agent: text(value.agent, 80), modelId: text(value.modelId ?? '', 200, true), contextWindow: count(value.contextWindow, true), turns }
  if (new TextEncoder().encode(JSON.stringify(result)).length > 524288) fail('CONTEXT_INPUT_INVALID')
  return result
}
export function libraryOf(value) {
  if (value == null) return { sessions: [] }
  keysOf(value, ['sessions'])
  if (!Array.isArray(value.sessions) || value.sessions.length > 50) fail('CONTEXT_INPUT_INVALID')
  const sessions = value.sessions.map(sessionOf)
  if (new Set(sessions.map(row => row.id)).size !== sessions.length || new TextEncoder().encode(JSON.stringify(sessions)).length > 2097152) fail('CONTEXT_INPUT_INVALID')
  return { sessions }
}
export function usageOf(session) {
  const used = session.turns.at(-1)?.contextTokens ?? null, limit = session.contextWindow ?? null
  return { state: used === null ? 'unknown' : 'known', used, limit, remaining: used === null || limit === null ? null : Math.max(0, limit - used) }
}
export function summaryOf(session) {
  return { id: session.id, title: session.title, agent: session.agent, modelId: session.modelId, turnCount: session.turns.length,
    compactionCount: session.turns.filter(turn => turn.event === 'compaction').length, usage: usageOf(session) }
}
export function prepareRequest(method, input = {}, context = {}) {
  if (context.owner !== true) fail('CONTEXT_SCOPE_DENIED')
  if (record(input) && Object.hasOwn(input, 'accountRef')) {
    const ref = input.accountRef, expected = context.accountRef
    if (!record(ref) || !record(expected) || ['packageId', 'providerId', 'accountId'].some(key => ref[key] !== expected[key])) fail('CONTEXT_ACCOUNT_SCOPE_DENIED')
  }
  if (!PAGE.rpcMethods.includes(method)) fail('CONTEXT_METHOD_DENIED')
  if (method === 'sessions.list') { keysOf(input, []); return { pageId: PAGE.id, method, input: {} } }
  if (method === 'sessions.read') {
    keysOf(input, ['sessionId'])
    return { pageId: PAGE.id, method, input: { sessionId: identifier(input.sessionId) } }
  }
  keysOf(input, method === 'sessions.import' ? ['expectedRevision', 'document'] : ['expectedRevision', 'sessionId'])
  if (!Number.isSafeInteger(input.expectedRevision) || input.expectedRevision < 0) fail('CONTEXT_INPUT_INVALID')
  let planned
  if (method === 'sessions.import') {
    text(input.document, 524288)
    if (new TextEncoder().encode(input.document).length > 524288) fail('CONTEXT_INPUT_INVALID')
    let value
    try { value = JSON.parse(input.document) } catch { fail('CONTEXT_INPUT_INVALID') }
    planned = { expectedRevision: input.expectedRevision, document: sessionOf(value) }
  } else planned = { expectedRevision: input.expectedRevision, sessionId: identifier(input.sessionId) }
  return { pageId: PAGE.id, method, input: planned }
}

// Finite internal RPC events, not an upstream HTTP/SSE protocol. Results are
// withheld until the single terminal event has been validated, including EOF.
export async function* responseEvents(source, { signal } = {}) {
  let result, seen = false, terminal = false, errorCode
  for await (let event of source) {
    if (signal?.aborted) fail('CANCELLED')
    if (terminal) fail('CONTEXT_RESPONSE_INVALID')
    try {
      if (ArrayBuffer.isView(event)) event = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(event))
      else if (typeof event === 'string') event = JSON.parse(event)
    } catch { fail('CONTEXT_RESPONSE_INVALID') }
    if (!record(event)) fail('CONTEXT_RESPONSE_INVALID')
    if (event.type === 'result') {
      if (seen || !record(event.value)) fail('CONTEXT_RESPONSE_INVALID')
      result = event.value; seen = true
    } else if (event.type === 'error') {
      terminal = true
      errorCode = /^CONTEXT_[A-Z_]+$/.test(event.code) || event.code === 'CANCELLED' ? event.code : 'CONTEXT_READ_FAILED'
    } else if (event.type === 'finish' && seen) terminal = true
    else fail('CONTEXT_RESPONSE_INVALID')
  }
  if (signal?.aborted) fail('CANCELLED')
  if (!terminal) fail('CONTEXT_RESPONSE_INVALID')
  if (errorCode) { yield { type: 'error', code: errorCode }; return }
  yield { type: 'result', value: result }; yield { type: 'finish' }
}
