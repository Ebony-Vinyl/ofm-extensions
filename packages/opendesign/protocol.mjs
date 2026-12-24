export const PACKAGE_ID = 'opendesign'
export const VERSION = '0.1.1'
export const CONTROL_ORIGIN = 'https://amr-api.open-design.ai'
export const MODEL_ORIGIN = 'https://amr-link.open-design.ai'
export const clone = value => structuredClone(value)
export const isRecord = value => value !== null && typeof value === 'object' && !Array.isArray(value)
export function fail(code, status) { throw Object.assign(new Error(code), { code, ...(status ? { status } : {}) }) }
export function checkAbort(signal) { if (signal?.aborted) fail('OPENDESIGN_CANCELLED') }
export function accountKey(ref) {
  if (ref?.packageId !== PACKAGE_ID || ref.providerId !== PACKAGE_ID || typeof ref.accountId !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._:@+-]{0,255}$/.test(ref.accountId)) fail('OPENDESIGN_ACCOUNT_SCOPE')
  return JSON.stringify([ref.packageId, ref.providerId, ref.accountId])
}
export function scoped(input, context) {
  if (accountKey(input?.accountRef) !== accountKey(context?.accountRef)) fail('OPENDESIGN_ACCOUNT_MISMATCH')
  checkAbort(context?.signal)
  return context.accountRef
}
const validModel = value => typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9._:-]{0,191}$/.test(value)
const positive = value => Number.isSafeInteger(value) && value > 0 ? value : null
const quantity = value => (typeof value === 'number' || typeof value === 'string' && value.trim()) && Number.isFinite(Number(value)) && Number(value) >= 0 ? Number(value) : null
export const evidence = { version: '0.1.37', source: 'npm:@magpie-community/opencode-opendesign-auth@0.1.37; static protocol review, not live validation', verifiedAt: null, evidenceRef: 'source.json' }
const outputCaps = { 'glm-5.3-flash': 131072, 'gemini-3.8-flash': 65536 }
const preferredWires = { 'claude-haiku-5.5': 'openai-responses', 'deepseek-v4-pro': 'openai-responses', 'glm-5.3-flash': 'anthropic-messages' }
// Magpie 0.1.30/0.1.31/0.1.35 (plugins#2700, #2754, #2856): the Design Plan's
// own deduction multipliers from open-design.ai/zh/model-credits. The rate
// table wins over any catalog word, and a model it does not name has no rate.
export const RATES = {
  'claude-haiku-5.5': 4,
  'deepseek-v4-flash': 1,
  'deepseek-v4-flash-vision-exp': 1,
  'deepseek-v4-pro': 1,
  'deepseek-v4.1-flash': 0.42,
  'deepseek-v4.1-flash-1214': 0.42,
  'deepseek-v4.1-flash-eco': 0.27,
  'deepseek-v4.1-flash-eco-1214': 0.27,
  'glm-5.3-flash': 1,
  'gpt-6-luna': 4,
  'hy4-flash': 1,
  'hy4-preview': 1,
  'kimi-k2.7-code': 1,
  'kimi-k3.2-flash': 0.75,
  'mimo-v2.6-flash': 4,
  'mimo-v2.6-pro': 4,
  'minimax-m3.1-flash': 1,
  'minimax-m4': 1,
}
const seeds = [
  ['claude-haiku-5.5', 'Claude Haiku 5.5', 1000000, 132000, ['image'], 4, ['low', 'high', 'max']],
  ['deepseek-v4-flash', 'DeepSeek V4 Flash', 1048000, 232000, [], 1, ['low', 'high', 'max']],
  ['deepseek-v4-flash-vision-exp', 'DeepSeek V4 Flash Vision (exp)', 1048000, 232000, ['image'], 1, ['low', 'high', 'max']],
  ['deepseek-v4-pro', 'DeepSeek V4 Pro', 1048000, 232000, [], 1, ['low', 'high', 'max']],
  ['deepseek-v4.1-flash', 'DeepSeek V4.1 Flash', 1048000, 232000, ['image'], 0.42, ['none', 'low', 'high', 'max']],
  ['deepseek-v4.1-flash-1214', 'DeepSeek V4.1 Flash 1214', 1048000, 232000, ['image'], 0.42, ['none', 'low', 'high', 'max']],
  ['deepseek-v4.1-flash-eco', 'DeepSeek V4.1 Flash Eco', 1048000, 232000, ['image'], 0.27, ['none', 'low', 'high', 'max']],
  ['deepseek-v4.1-flash-eco-1214', 'DeepSeek V4.1 Flash Eco 1214', 1048000, 328000, ['image'], 0.27, ['none', 'low', 'high', 'max']],
  ['glm-5.3-flash', 'GLM 5.3 Flash', 1048000, 131072, ['image', 'video'], 1, ['low', 'high', 'max']],
  ['glm-5.3-flashx', 'GLM 5.3 FlashX', 1000000, 232000, ['image', 'video'], null, ['low', 'high', 'max']],
  ['gpt-6-luna', 'GPT-6 Luna', 1050000, 304000, ['image'], 4, []],
  ['kimi-k2.7-code', 'Kimi K2.7 Code', 262000, 262000, ['image'], 1, ['low', 'high', 'max']],
  ['mimo-v2.6-flash', 'MiMo V2.6 Flash', 1048000, 232000, ['image', 'audio', 'video'], 4, ['low', 'high', 'max']],
  ['mimo-v2.6-pro', 'MiMo V2.6 Pro', 1048000, 232000, ['image', 'audio', 'video'], 4, ['low', 'high', 'max']],
]
function modelDescriptor(id, name, contextWindow, maxOutput, modalities, source, multiplier = null, efforts = null) {
  return { id: `${PACKAGE_ID}/${id}`, upstreamId: id, providerId: PACKAGE_ID, name, wire: preferredWires[id] ?? 'openai-chat', operationKinds: ['chat', 'responses', 'messages'], contextWindow, maxOutput: maxOutput === null ? null : Math.min(maxOutput, outputCaps[id] ?? Infinity), inputModalities: [...new Set(['text', ...modalities])], outputModalities: ['text'], tools: false, pricing: null, source: clone(source), extensions: { quotaMultiplier: multiplier, reasoningEfforts: efforts === null ? null : [...efforts], liveEntitlement: 'NOT_RUN', toolsVerified: false } }
}
export const models = seeds.map(([id, name, capacity, output, modalities, multiplier, efforts]) => modelDescriptor(id, name, capacity, output, modalities, evidence, multiplier, efforts))
export const descriptor = {
  id: PACKAGE_ID, name: 'Open Design', regions: ['global'], operationKinds: ['chat', 'responses', 'messages'],
  authMethods: [
    { id: 'device', label: 'Open Design account', kind: 'device-code', resumable: true, expiresInMs: 600000, inputSchema: { type: 'object', properties: {}, additionalProperties: false } },
    { id: 'api-key', label: 'Open Design runtime API key', kind: 'api-key', resumable: false, inputSchema: { type: 'object', properties: { key: { type: 'string', minLength: 1, format: 'password' } }, required: ['key'], additionalProperties: false } },
  ],
  models: clone(models), actions: [], requiredCapabilities: [], evidence: clone(evidence),
  extensions: { responseProtocols: ['openai-chat', 'openai-responses', 'anthropic-messages'], usage: 'device-login-control-key-required', accountKeysExpire: false, productionRegistration: 'NOT_RUN', realUpstream: 'NOT_RUN' },
}
export function modelsFromCatalog(body, accountRef, at) {
  accountKey(accountRef)
  if (!Array.isArray(body?.data)) fail('OPENDESIGN_CATALOG_INVALID')
  const rows = new Map()
  for (const row of body.data) {
    if (!validModel(row?.id)) fail('OPENDESIGN_MODEL_INVALID')
    const seed = models.find(item => item.upstreamId === row.id), metadata = row.metadata ?? {}
    const modalities = [...new Set([...(seed?.inputModalities ?? []), ...(Array.isArray(row.architecture?.input_modalities) ? row.architecture.input_modalities.filter(value => ['text', 'image', 'audio', 'video', 'pdf'].includes(value)) : [])])]
    const item = modelDescriptor(row.id, seed?.name ?? row.id, positive(Number(metadata.context_limit)) ?? seed?.contextWindow ?? null, positive(Number(metadata.context_budget)) ?? seed?.maxOutput ?? null, modalities, { ...evidence, source: MODEL_ORIGIN + '/v1/models', verifiedAt: at }, RATES[row.id] ?? seed?.extensions.quotaMultiplier ?? null, seed?.extensions.reasoningEfforts ?? null)
    item.accountRef = clone(accountRef); rows.set(row.id, item)
  }
  if (!rows.size) fail('OPENDESIGN_CATALOG_EMPTY')
  return [...rows.values()]
}

const requestKeys = new Set(['requestId', 'accountRef', 'kind', 'modelId', 'sessionId', 'turnId', 'timeoutMs', 'input', 'protocol', 'extensions'])
const allowedFields = {
  chat: new Set(['messages', 'temperature', 'top_p', 'max_tokens', 'max_completion_tokens', 'stop', 'stream', 'stream_options', 'reasoning_effort', 'response_format', 'seed', 'frequency_penalty', 'presence_penalty']),
  responses: new Set(['input', 'instructions', 'temperature', 'top_p', 'max_output_tokens', 'reasoning', 'text', 'stream', 'store', 'previous_response_id', 'truncation']),
  messages: new Set(['messages', 'system', 'max_tokens', 'temperature', 'top_p', 'top_k', 'stop_sequences', 'thinking', 'stream']),
}
const wires = { chat: 'openai-chat', responses: 'openai-responses', messages: 'anthropic-messages' }
const paths = { chat: '/v1/chat/completions', responses: '/v1/responses', messages: '/v1/messages' }
function checkJson(value, depth = 0, budget = { nodes: 0 }) {
  if (++budget.nodes > 100000 || depth > 48) fail('OPENDESIGN_INPUT_INVALID')
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return
  if (typeof value === 'number' && Number.isFinite(value)) return
  if (Array.isArray(value)) { for (const child of value) checkJson(child, depth + 1, budget); return }
  if (!isRecord(value)) fail('OPENDESIGN_INPUT_INVALID')
  const prototype = Object.getPrototypeOf(value)
  if (prototype !== null && Object.getPrototypeOf(prototype) !== null) fail('OPENDESIGN_INPUT_INVALID')
  for (const key of Object.keys(value)) { if (['__proto__', 'constructor', 'prototype'].includes(key)) fail('OPENDESIGN_PARAMETER_DENIED'); checkJson(value[key], depth + 1, budget) }
}
export function prepareRequest(request, context = {}) {
  scoped(request, context)
  if (Object.keys(request).some(key => !requestKeys.has(key))) fail('OPENDESIGN_PARAMETER_DENIED')
  if (!allowedFields[request.kind]) fail('OPENDESIGN_OPERATION_UNSUPPORTED')
  if (typeof request.requestId !== 'string' || !request.requestId || !isRecord(request.input)) fail('OPENDESIGN_INPUT_INVALID')
  if (Object.keys(request.input).some(key => !allowedFields[request.kind].has(key))) fail('OPENDESIGN_PARAMETER_DENIED')
  checkJson(request.input)
  const id = typeof request.modelId === 'string' ? request.modelId.replace(/^opendesign\//, '') : ''
  if (!validModel(id)) fail('OPENDESIGN_MODEL_INVALID')
  if (request.protocol && request.protocol !== wires[request.kind]) fail('OPENDESIGN_PROTOCOL_MISMATCH')
  const input = request.input
  if (request.kind === 'responses') {
    if (!(typeof input.input === 'string' && input.input.trim() || Array.isArray(input.input) && input.input.length)) fail('OPENDESIGN_INPUT_INVALID')
  } else if (!Array.isArray(input.messages) || !input.messages.length || input.messages.some(row => !isRecord(row) || !['system', 'developer', 'user', 'assistant'].includes(row.role) || !(typeof row.content === 'string' || Array.isArray(row.content)))) fail('OPENDESIGN_INPUT_INVALID')
  if (request.kind === 'messages' && !positive(input.max_tokens)) fail('OPENDESIGN_INPUT_INVALID')
  for (const key of ['max_tokens', 'max_completion_tokens', 'max_output_tokens']) if (input[key] !== undefined && (!positive(input[key]) || outputCaps[id] && input[key] > outputCaps[id])) fail('OPENDESIGN_INPUT_INVALID')
  const ref = context.credentialRef ?? request.extensions?.ofmCredentialRef
  if (!ref || typeof ref.id !== 'string' || !ref.id || !positive(ref.revision)) fail('OPENDESIGN_CREDENTIAL_REF_REQUIRED')
  if (context.credentialRef && request.extensions?.ofmCredentialRef && JSON.stringify(context.credentialRef) !== JSON.stringify(request.extensions.ofmCredentialRef)) fail('OPENDESIGN_CREDENTIAL_REF_MISMATCH')
  const body = { ...clone(input), model: id, stream: true }
  if (request.kind === 'chat') body.stream_options = { include_usage: true }
  return { requestId: request.requestId, transport: 'sse', url: MODEL_ORIGIN + paths[request.kind], method: 'POST', body, responseProtocol: wires[request.kind], credentialRef: clone(ref) }
}

export function errorOf(error = {}, stage = 'request') {
  const status = Number(error.status ?? error.details?.status ?? error.error?.status), raw = error.error?.code ?? error.code ?? ''
  let code = typeof raw === 'string' && /^OPENDESIGN_[A-Z_]+$/.test(raw) ? raw : status === 401 || status === 403 || ['invalid_api_key', 'authentication_error', 'permission_error'].includes(raw) ? 'OPENDESIGN_AUTH_REJECTED' : status === 402 ? 'OPENDESIGN_BALANCE_EXHAUSTED' : status === 429 || ['rate_limit_error', 'rate_limit_exceeded', 'insufficient_quota'].includes(raw) ? 'OPENDESIGN_USAGE_LIMIT' : 'OPENDESIGN_UPSTREAM_FAILED'
  return { code, message: code, stage, retryable: status === 429 || status >= 500, ...(Number.isInteger(status) && status >= 400 && status <= 599 ? { details: { status } } : {}) }
}
function timestamp(value) { const result = typeof value === 'number' ? value < 1e11 ? value * 1000 : value : typeof value === 'string' && value.trim() ? Date.parse(value) : NaN; return Number.isFinite(result) && result >= 0 ? result : null }
export function usageFromBilling(preflight, summary, accountRef, at) {
  accountKey(accountRef); const windows = []
  for (const row of Array.isArray(preflight?.codingPlan?.windows) ? preflight.codingPlan.windows : []) {
    const used = quantity(row?.usedCredits), limit = quantity(row?.limitCredits), duration = positive(Number(row?.durationSeconds))
    if (!duration) continue
    windows.push({ id: 'allowance-' + duration, state: used === null || limit === null ? 'unknown' : 'known', unit: 'credits', used, limit, remaining: used === null || limit === null ? null : Math.max(0, limit - used), resetsAt: timestamp(row.resetsAt) })
  }
  const balance = quantity(preflight?.balanceUsd ?? summary?.balanceUsd)
  if (balance !== null) windows.push({ id: 'wallet', state: 'known', unit: 'USD', currency: 'USD', used: null, limit: null, remaining: balance, resetsAt: null })
  return { accountRef: clone(accountRef), fetchedAt: at, state: windows.some(row => row.state === 'known') ? 'known' : 'unknown', windows, plan: typeof summary?.membershipTier === 'string' ? summary.membershipTier : null, credits: null, calls: null, extensions: { allowanceEligible: typeof preflight?.codingPlan?.eligible === 'boolean' ? preflight.codingPlan.eligible : null, subscriptionEndsAt: timestamp(summary?.subscriptionCurrentPeriodEnd), autoRenew: typeof summary?.subscriptionCancelAtPeriodEnd === 'boolean' ? !summary.subscriptionCancelAtPeriodEnd : null } }
}
export function tokenUsage(tokens, accountRef, at) {
  accountKey(accountRef)
  const facts = { input_tokens: tokens.prompt_tokens ?? tokens.input_tokens, output_tokens: tokens.completion_tokens ?? tokens.output_tokens, cached_tokens: tokens.prompt_tokens_details?.cached_tokens ?? tokens.input_tokens_details?.cached_tokens ?? tokens.cache_read_input_tokens, cache_write_tokens: tokens.cache_creation_input_tokens, reasoning_tokens: tokens.completion_tokens_details?.reasoning_tokens ?? tokens.output_tokens_details?.reasoning_tokens }
  const windows = Object.entries(facts).map(([id, value]) => ({ id, state: Number.isSafeInteger(value) && value >= 0 ? 'known' : 'unknown', unit: 'tokens', used: Number.isSafeInteger(value) && value >= 0 ? value : null, limit: null, remaining: null, resetsAt: null }))
  const known = windows.some(row => row.state === 'known')
  return { accountRef: clone(accountRef), fetchedAt: at, state: known ? 'known' : 'unknown', windows, plan: null, credits: null, calls: known ? 1 : null }
}

// Race each read with cancellation; return() is invoked without waiting for a
// possibly stuck upstream next(). This function never opens a network connection.
async function* cancellableBytes(source, signal) {
  const iterator = source?.[Symbol.asyncIterator]?.()
  if (!iterator) fail('OPENDESIGN_STREAM_PORT_INVALID')
  let done = false
  try {
    while (true) {
      checkAbort(signal)
      // A fresh, removed listener per read avoids retaining one pending
      // Promise.race reaction for every chunk of a long-lived stream.
      const item = !signal ? await iterator.next() : await new Promise((resolve, reject) => {
        const abort = () => { signal.removeEventListener('abort', abort); reject(Object.assign(new Error('OPENDESIGN_CANCELLED'), { code: 'OPENDESIGN_CANCELLED' })) }
        signal.addEventListener('abort', abort, { once: true })
        Promise.resolve().then(() => iterator.next()).then(value => { signal.removeEventListener('abort', abort); resolve(value) }, error => { signal.removeEventListener('abort', abort); reject(error) })
        if (signal.aborted) abort()
      })
      checkAbort(signal)
      if (item.done) { done = true; break }
      yield item.value
    }
  } finally {
    if (!done) { try { Promise.resolve(iterator.return?.()).catch(() => {}) } catch {} }
  }
}
async function* sseFrames(source, signal) {
  const decoder = new TextDecoder('utf-8', { fatal: true }); let fragments = [], lineLength = 0, data = [], size = 0
  const line = text => {
    if (text.startsWith('data:')) { const part = text.slice(5).replace(/^ /, ''); size += part.length; if (size > 1048576) fail('OPENDESIGN_FRAME_TOO_LARGE'); data.push(part) }
    if (text === '' && data.length) { const result = data.join('\n'); data = []; size = 0; return result }
  }
  function* append(text) {
    let cursor = 0, index
    while ((index = text.indexOf('\n', cursor)) >= 0) {
      const part = text.slice(cursor, index); lineLength += part.length
      if (lineLength + size > 1048576) fail('OPENDESIGN_FRAME_TOO_LARGE')
      fragments.push(part)
      const result = line(fragments.join('').replace(/\r$/, '')); fragments = []; lineLength = 0
      if (result !== undefined) yield result
      cursor = index + 1
    }
    if (cursor < text.length) { const part = text.slice(cursor); fragments.push(part); lineLength += part.length }
    if (lineLength + size > 1048576) fail('OPENDESIGN_FRAME_TOO_LARGE')
  }
  // Search only the newly decoded chunk. Partial lines are joined once, at
  // their delimiter, rather than repeatedly flattened/scanned from byte zero.
  for await (const bytes of cancellableBytes(source, signal)) yield* append(typeof bytes === 'string' ? bytes : decoder.decode(bytes, { stream: true }))
  yield* append(decoder.decode())
  if (fragments.length) { const result = line(fragments.join('').replace(/\r$/, '')); if (result !== undefined) yield result }
  if (data.length) yield data.join('\n')
}

export async function* responseEvents(source, { request, signal, at = null } = {}) {
  let sequence = 0, terminal = false, reason = 'stop', tokens = {}, sawUsage = false
  const event = value => ({ requestId: request.requestId, sequence: sequence++, ...value })
  yield event({ type: 'start', payload: { providerId: PACKAGE_ID, modelId: request.modelId ?? null } })
  try {
    accountKey(request.accountRef); checkAbort(signal)
    for await (const text of sseFrames(source, signal)) {
      checkAbort(signal)
      if (text === '[DONE]') { terminal = true; break }
      let value
      try { value = JSON.parse(text) } catch { fail('OPENDESIGN_STREAM_JSON_INVALID') }
      if (!isRecord(value)) fail('OPENDESIGN_STREAM_JSON_INVALID')
      if (value.error || ['error', 'response.failed', 'response.error'].includes(value.type)) { yield event({ type: 'error', error: errorOf(value.response?.error ? { error: value.response.error } : value) }); return }
      if (request.kind === 'chat') {
        if (isRecord(value.usage)) { tokens = { ...tokens, ...value.usage }; sawUsage = true }
        for (const choice of value.choices ?? []) {
          if (choice.index && choice.index !== 0) continue
          const delta = choice.delta ?? {}
          if (delta.tool_calls?.length) fail('OPENDESIGN_TOOLS_UNVERIFIED')
          if (typeof delta.content === 'string' && delta.content) yield event({ type: 'text', payload: { text: delta.content } })
          if (typeof (delta.reasoning_content ?? delta.reasoning) === 'string' && (delta.reasoning_content ?? delta.reasoning)) yield event({ type: 'reasoning', payload: { text: delta.reasoning_content ?? delta.reasoning } })
          if (choice.finish_reason) { terminal = true; reason = String(choice.finish_reason) }
        }
      } else if (request.kind === 'responses') {
        if (value.type === 'response.output_text.delta' && typeof value.delta === 'string') yield event({ type: 'text', payload: { text: value.delta } })
        if (['response.reasoning_summary_text.delta', 'response.reasoning_text.delta'].includes(value.type) && typeof value.delta === 'string') yield event({ type: 'reasoning', payload: { text: value.delta } })
        if (value.type?.startsWith('response.function_call')) fail('OPENDESIGN_TOOLS_UNVERIFIED')
        if (['response.completed', 'response.incomplete'].includes(value.type)) {
          if (isRecord(value.response?.usage)) { tokens = value.response.usage; sawUsage = true }
          terminal = true; reason = value.type === 'response.incomplete' ? String(value.response?.incomplete_details?.reason ?? 'incomplete') : 'stop'; break
        }
      } else if (request.kind === 'messages') {
        if (isRecord(value.message?.usage) || isRecord(value.usage)) { tokens = { ...tokens, ...(value.message?.usage ?? {}), ...(value.usage ?? {}) }; sawUsage = true }
        if (value.type === 'content_block_start') {
          const block = value.content_block ?? {}, index = value.index ?? 0
          if (block.type === 'tool_use') fail('OPENDESIGN_TOOLS_UNVERIFIED')
          if (block.type === 'redacted_thinking' && typeof block.thinking !== 'string') yield event({ type: 'reasoning', payload: { index, blockType: 'redacted_thinking', ...(typeof block.data === 'string' ? { data: block.data } : {}) } })
          else if (['thinking', 'redacted_thinking'].includes(block.type)) yield event({ type: 'reasoning', payload: { index, blockType: 'thinking', text: block.thinking ?? '', signature: block.signature ?? '' } })
          else if (block.type === 'text' && block.text) yield event({ type: 'text', payload: { text: block.text, index } })
        }
        if (value.type === 'content_block_delta') {
          const delta = value.delta ?? {}, index = value.index ?? 0
          if (delta.type === 'text_delta' && typeof delta.text === 'string') yield event({ type: 'text', payload: { text: delta.text, index } })
          if (delta.type === 'thinking_delta' && typeof delta.thinking === 'string') yield event({ type: 'reasoning', payload: { text: delta.thinking, index, blockType: 'thinking' } })
          if (delta.type === 'signature_delta' && typeof delta.signature === 'string') yield event({ type: 'reasoning', payload: { signature: delta.signature, index, blockType: 'thinking' } })
        }
        if (value.type === 'message_delta' && value.delta?.stop_reason) reason = String(value.delta.stop_reason)
        if (value.type === 'message_stop') { terminal = true; break }
      } else fail('OPENDESIGN_OPERATION_UNSUPPORTED')
    }
    checkAbort(signal)
    if (!terminal) fail('OPENDESIGN_STREAM_TRUNCATED')
    if (sawUsage) yield event({ type: 'usage', usage: tokenUsage(tokens, request.accountRef, at) })
    yield event({ type: 'finish', reason })
  } catch (error) {
    if (signal?.aborted || error.code === 'OPENDESIGN_CANCELLED') yield event({ type: 'cancelled', reason: 'OPENDESIGN_CANCELLED' })
    else yield event({ type: 'error', error: errorOf(error) })
  }
}
