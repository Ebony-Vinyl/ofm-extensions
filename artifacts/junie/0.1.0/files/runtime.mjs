// Sandbox-safe primitives shared by this package's protocol and trusted host.
export const ID = 'junie', PREFIX = 'JUNIE', VERSION = '0.1.0'
export const clone = value => structuredClone(value)
export const record = value => value !== null && typeof value === 'object' && !Array.isArray(value)
export const validId = value => typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9._:-]{0,191}$/.test(value)
export function fail(suffix, status) { throw Object.assign(new Error(`${PREFIX}_${suffix}`), { code: `${PREFIX}_${suffix}`, ...(status ? { status } : {}) }) }
export function checkAbort(signal) { if (signal?.aborted) fail('CANCELLED') }
export function secret(value) {
  if (typeof value !== 'string' || !value || value.length > 65536 || /[\u0000-\u0020\u007f]/.test(value)) fail('AUTH_INPUT_INVALID')
  return value
}
export function accountKey(ref) {
  if (ref?.packageId !== ID || ref.providerId !== ID || !validId(ref.accountId)) fail('ACCOUNT_SCOPE')
  return JSON.stringify([ref.packageId, ref.providerId, ref.accountId])
}
export function scoped(input, context) {
  if (accountKey(input?.accountRef) !== accountKey(context?.accountRef)) fail('ACCOUNT_MISMATCH')
  checkAbort(context?.signal); return context.accountRef
}
export const quantity = value => typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null
export const positive = value => Number.isSafeInteger(value) && value > 0 ? value : null
export function windowOf(id, unit, used = null, limit = null, remaining = null, resetsAt = null) {
  const known = [used, limit, remaining].some(value => value !== null)
  return { id, unit, state: known ? 'known' : 'unknown', used, limit, remaining, resetsAt }
}
export function snapshot(accountRef, windows = [], at = null, plan = null) {
  accountKey(accountRef)
  const known = windows.some(row => row.state === 'known')
  return { accountRef: clone(accountRef), fetchedAt: at, state: known ? 'known' : 'unknown', windows: windows.length ? windows : [windowOf('unknown', 'unknown')], plan, credits: null, calls: null }
}
export function tokenUsage(value, accountRef, at) {
  const facts = { input_tokens: value.input_tokens ?? value.prompt_tokens, output_tokens: value.output_tokens ?? value.completion_tokens, cached_tokens: value.input_tokens_details?.cached_tokens ?? value.prompt_tokens_details?.cached_tokens, cache_write_tokens: value.input_tokens_details?.cache_write_tokens, reasoning_tokens: value.output_tokens_details?.reasoning_tokens }
  return snapshot(accountRef, Object.entries(facts).map(([id, amount]) => windowOf(id, 'tokens', quantity(amount))), at)
}
export function errorOf(error = {}) {
  const status = Number(error.status ?? error.error?.status)
  const raw = error.error?.code ?? error.code ?? error.error?.type ?? (typeof error.error === 'string' ? error.error : null)
  const owned = typeof raw === 'string' && new RegExp('^' + PREFIX + '_[A-Z_]+$').test(raw)
  const suffix = [401, 403].includes(status) || ['invalid_grant', 'invalid_token', 'invalid_api_key', 'authentication_error', 40100, 40101].includes(raw) ? 'AUTH_REJECTED' : status === 429 || ['rate_limit_exceeded', 'insufficient_quota'].includes(raw) ? 'USAGE_LIMIT' : status === 402 ? 'BALANCE_EXHAUSTED' : raw === 'UPDATE_REQUIRED' ? 'CLIENT_UPDATE_REQUIRED' : raw === 'NO_LICENSE' ? 'LICENSE_REQUIRED' : 'UPSTREAM_FAILED'
  const code = owned ? raw : `${PREFIX}_${suffix}`
  return { code, message: code, stage: 'request', retryable: status === 429 || status >= 500, ...(status >= 400 && status <= 599 ? { details: { status } } : {}) }
}
export function assertKeys(value, keys, code = 'PARAMETER_DENIED') {
  if (!record(value)) fail('INPUT_INVALID')
  if (Object.keys(value).some(key => !keys.includes(key))) fail(code)
}
function checkJson(value, depth = 0, budget = { nodes: 0 }) {
  if (++budget.nodes > 100000 || depth > 40) fail('INPUT_INVALID')
  if (value === null || ['string', 'boolean'].includes(typeof value)) return
  if (typeof value === 'number' && Number.isFinite(value)) return
  if (Array.isArray(value)) { for (const child of value) checkJson(child, depth + 1, budget); return }
  if (!record(value)) fail('INPUT_INVALID')
  for (const [key, child] of Object.entries(value)) {
    if (['__proto__', 'constructor', 'prototype'].includes(key)) fail('PARAMETER_DENIED')
    checkJson(child, depth + 1, budget)
  }
}
export function validateRequest(request, context, fields, kinds) {
  scoped(request, context)
  assertKeys(request, ['requestId', 'accountRef', 'kind', 'modelId', 'sessionId', 'turnId', 'timeoutMs', 'input', 'protocol', 'extensions'])
  if (!validId(request.requestId)) fail('INPUT_INVALID')
  if (!kinds.includes(request.kind)) fail('OPERATION_UNSUPPORTED')
  assertKeys(request.input, fields); checkJson(request.input)
  const input = request.input
  for (const key of ['max_tokens', 'max_completion_tokens', 'max_output_tokens']) if (input[key] !== undefined && !positive(input[key])) fail('INPUT_INVALID')
  if (input.stream !== undefined && typeof input.stream !== 'boolean') fail('INPUT_INVALID')
  if (input.n !== undefined && input.n !== 1) fail('INPUT_INVALID')
  const ref = context.credentialRef ?? request.extensions?.ofmCredentialRef
  if (!validId(ref?.id) || !positive(ref.revision)) fail('CREDENTIAL_REF_REQUIRED')
  const other = request.extensions?.ofmCredentialRef
  if (other && (other.id !== ref.id || other.revision !== ref.revision)) fail('CREDENTIAL_REF_MISMATCH')
  return clone(ref)
}
export function textMessages(messages) {
  if (!Array.isArray(messages) || !messages.length) fail('INPUT_INVALID')
  const rows = messages.map(row => {
    assertKeys(row, ['role', 'content'])
    if (!['system', 'developer', 'user', 'assistant'].includes(row.role)) fail('INPUT_INVALID')
    const content = typeof row.content === 'string' ? row.content : Array.isArray(row.content) && row.content.length && row.content.every(part => record(part) && part.type === 'text' && typeof part.text === 'string' && Object.keys(part).every(key => ['type', 'text'].includes(key))) ? row.content.map(part => part.text).join('\n') : null
    if (content === null) fail('INPUT_INVALID')
    return { role: row.role, content }
  })
  if (!rows.some(row => row.role === 'user' && row.content.trim())) fail('INPUT_INVALID')
  return rows
}
export function responsesFromChat(messages) {
  const rows = textMessages(messages)
  return { instructions: rows.filter(row => ['system', 'developer'].includes(row.role)).map(row => row.content).join('\n'), input: rows.filter(row => !['system', 'developer'].includes(row.role)) }
}
export function nativeResponses(input) {
  if (!(typeof input.input === 'string' && input.input.trim()) && !(Array.isArray(input.input) && input.input.length)) fail('INPUT_INVALID')
  if (Array.isArray(input.input)) for (const row of input.input) {
    assertKeys(row, ['role', 'content', 'type', 'id', 'summary', 'encrypted_content'])
    if (row.type === 'reasoning') {
      if (row.encrypted_content !== undefined && typeof row.encrypted_content !== 'string') fail('INPUT_INVALID')
      continue
    }
    if (!['system', 'developer', 'user', 'assistant'].includes(row.role) || typeof row.content !== 'string') fail('INPUT_INVALID')
  }
  if (input.instructions !== undefined && typeof input.instructions !== 'string') fail('INPUT_INVALID')
  return clone(input)
}
export function waitFor(promise, signal) {
  checkAbort(signal)
  if (!signal) return Promise.resolve(promise)
  return new Promise((resolve, reject) => {
    const stop = () => { signal.removeEventListener('abort', stop); try { fail('CANCELLED') } catch (error) { reject(error) } }
    signal.addEventListener('abort', stop, { once: true })
    Promise.resolve(promise).then(value => { signal.removeEventListener('abort', stop); resolve(value) }, error => { signal.removeEventListener('abort', stop); reject(error) })
    if (signal.aborted) stop()
  })
}
async function* sseData(source, signal) {
  const iterator = source?.[Symbol.asyncIterator]?.()
  if (!iterator) fail('STREAM_INVALID')
  const decoder = new TextDecoder('utf-8', { fatal: true }); let pending = '', eof = false
  try {
    while (!eof) {
      checkAbort(signal)
      const item = await waitFor(iterator.next(), signal); eof = item.done === true
      pending += eof ? decoder.decode() : typeof item.value === 'string' ? item.value : decoder.decode(item.value, { stream: true })
      if (pending.length > 1048576) fail('STREAM_TOO_LARGE')
      let match
      while ((match = /\r?\n\r?\n/.exec(pending))) {
        const raw = pending.slice(0, match.index); pending = pending.slice(match.index + match[0].length)
        const parts = raw.split(/\r?\n/).filter(line => line.startsWith('data:')).map(line => line.slice(5).trimStart())
        if (parts.length) yield parts.join('\n')
      }
    }
    if (pending.trim()) fail('STREAM_TRUNCATED')
  } finally {
    if (!eof) { try { Promise.resolve(iterator.return?.()).catch(() => {}) } catch {} }
  }
}
export async function* streamEvents(source, { request, signal, at = null, format = 'responses', allowance } = {}) {
  let sequence = 0, finish = null, doneMarker = false
  const emit = value => ({ requestId: request.requestId, sequence: sequence++, ...value })
  yield emit({ type: 'start', payload: { providerId: ID } })
  try {
    for await (const data of sseData(source, signal)) {
      checkAbort(signal)
      if (data === '[DONE]') { if (!finish || doneMarker) fail('STREAM_DUPLICATE_FINISH'); doneMarker = true; continue }
      let body; try { body = JSON.parse(data) } catch { fail('STREAM_INVALID') }
      if (!record(body)) fail('STREAM_INVALID')
      if (body.error || ['error', 'response.failed', 'response.error'].includes(body.type)) throw Object.assign(new Error('upstream'), errorOf({ ...body, error: body.response?.error ?? body.error }))
      if (doneMarker) fail('STREAM_AFTER_FINISH')
      if (body.type === 'response.subscription_usage' && allowance) {
        if (finish) fail('STREAM_AFTER_FINISH')
        yield emit({ type: 'usage', usage: allowance(body.subscription, request.accountRef, at) }); continue
      }
      if (format === 'responses') {
        if (['response.completed', 'response.incomplete'].includes(body.type)) {
          if (finish) fail('STREAM_DUPLICATE_FINISH')
          if (['failed', 'cancelled'].includes(body.response?.status)) fail('UPSTREAM_FAILED')
          finish = body.type === 'response.incomplete' ? 'length' : 'stop'
          if (body.response?.usage) yield emit({ type: 'usage', usage: tokenUsage(body.response.usage, request.accountRef, at) })
          continue
        }
        if (finish) fail('STREAM_AFTER_FINISH')
        if (['response.output_text.delta', 'response.reasoning_summary_text.delta', 'response.reasoning_text.delta'].includes(body.type)) {
          if (typeof body.delta !== 'string') fail('STREAM_INVALID')
          yield emit({ type: body.type === 'response.output_text.delta' ? 'text' : 'reasoning', payload: { text: body.delta, index: body.output_index ?? 0 } })
        } else if (body.type?.includes('function_call') || body.item?.type === 'function_call') fail('TOOLS_UNSUPPORTED')
      } else {
        if (body.usage) yield emit({ type: 'usage', usage: tokenUsage(body.usage, request.accountRef, at) })
        if (!Array.isArray(body.choices)) { if (body.usage) continue; fail('STREAM_INVALID') }
        for (const row of body.choices) {
          if (row.delta?.tool_calls?.length) fail('TOOLS_UNSUPPORTED')
          if (finish && (row.delta?.content || row.delta?.reasoning_content)) fail('STREAM_AFTER_FINISH')
          for (const [field, type] of [['content', 'text'], ['reasoning_content', 'reasoning']]) if (row.delta?.[field] !== undefined && row.delta[field] !== null) {
            if (typeof row.delta[field] !== 'string') fail('STREAM_INVALID')
            yield emit({ type, payload: { text: row.delta[field], index: row.index ?? 0 } })
          }
          if (row.finish_reason !== undefined && row.finish_reason !== null) {
            if (finish) fail('STREAM_DUPLICATE_FINISH')
            if (!['stop', 'length', 'content_filter'].includes(row.finish_reason)) fail('STREAM_INVALID')
            finish = row.finish_reason
          }
        }
      }
    }
    checkAbort(signal)
    if (!finish) fail('STREAM_TRUNCATED')
    yield emit({ type: 'finish', reason: finish })
  } catch (error) {
    if (signal?.aborted || error.code === `${PREFIX}_CANCELLED`) yield emit({ type: 'cancelled', reason: `${PREFIX}_CANCELLED` })
    else yield emit({ type: 'error', error: errorOf(error) })
  }
}
export function createHostRuntime() {
  let closed = false
  const controllers = new Set()
  const open = signal => { if (closed) fail('HOST_CLOSED'); checkAbort(signal) }
  function lease(signal) {
    open(signal)
    const controller = new AbortController(), stop = () => controller.abort()
    signal?.addEventListener('abort', stop, { once: true }); controllers.add(controller)
    if (signal?.aborted) stop()
    return { signal: controller.signal, release() { controllers.delete(controller); signal?.removeEventListener('abort', stop) } }
  }
  async function run(signal, operation) {
    const current = lease(signal)
    try { const result = await waitFor(operation(current.signal), current.signal); open(current.signal); return result }
    finally { current.release() }
  }
  return { open, lease, run, close() { closed = true; for (const controller of controllers) controller.abort(); controllers.clear() } }
}
export function authScope(context, methods) {
  if (context?.packageId !== ID || context.providerId !== ID || !validId(context.transactionId) || typeof context.nonce !== 'string' || context.nonce.length < 16 || !methods.includes(context.method?.id)) fail('AUTH_SCOPE')
}
// The transport normally JSON-encodes objects. OAuth form endpoints need this
// private signer after credential bindings, not a JSON string labelled as a form.
export function formSigner(draft) {
  let fields; try { fields = JSON.parse(new TextDecoder().decode(draft.body)) } catch { fail('FORM_INVALID') }
  if (!record(fields) || Object.values(fields).some(value => typeof value !== 'string')) fail('FORM_INVALID')
  return { ...draft, body: new TextEncoder().encode(new URLSearchParams(fields).toString()) }
}
export async function* executeStream(request, context, runtime, prepareRequest, responseEvents, observeUsage) {
  let stream, active, sequence = 0, terminal
  const emit = row => ({ ...row, requestId: request.requestId, sequence: sequence++ })
  try {
    active = runtime.lease(context.signal)
    const signal = active.signal, plan = prepareRequest(request, { ...context, signal })
    if (typeof context.transport?.requestStream !== 'function') fail('STREAM_PORT_REQUIRED')
    stream = await waitFor(context.transport.requestStream(plan, { signal, timeoutMs: request.timeoutMs ?? 600000, retry: { maxAttempts: 1 } }), signal)
    const completion = Promise.resolve(stream.completion).then(() => null, error => error)
    for await (const row of responseEvents(stream.body, { request, signal, at: Date.now() })) {
      if (row.type === 'finish') terminal = row
      else { if (row.type === 'usage') observeUsage?.(row.usage); yield emit(row) }
    }
    if (terminal) { const error = await waitFor(completion, signal); if (error) throw error; checkAbort(signal); yield emit(terminal) }
  } catch (error) {
    if (!sequence) yield emit({ type: 'start', payload: { providerId: ID } })
    const cancelled = active?.signal.aborted || context.signal?.aborted || error.code === `${PREFIX}_CANCELLED`
    yield emit(cancelled ? { type: 'cancelled', reason: `${PREFIX}_CANCELLED` } : { type: 'error', error: errorOf(error) })
  } finally { active?.release(); try { await stream?.cancel?.() } catch {} }
}
