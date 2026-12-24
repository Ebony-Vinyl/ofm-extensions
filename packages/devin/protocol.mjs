import snapshot from './models.mjs'

export const ID = 'devin', VERSION = '0.1.1'
export const SERVER = 'https://server.codeium.com'
export const CHAT_PATH = '/exa.api_server_pb.ApiServerService/GetChatMessage'
export const MODELS_PATH = '/exa.api_server_pb.ApiServerService/GetCliModelConfigs'
export const STATUS_PATH = '/exa.seat_management_pb.SeatManagementService/GetUserStatus'
export const EXCHANGE_PATH = '/exa.seat_management_pb.SeatManagementService/ExchangeDevinCLIPKCECode'
export const WIRE = 'devin-connect-chat/1', CLI_VERSION = '3000.11.3'
export const clone = value => structuredClone(value)
export const record = value => value !== null && typeof value === 'object' && !Array.isArray(value)
export const evidence = { version: '0.1.57', source: 'npm:@magpie-community/opencode-devin-auth@0.1.57; static protocol review, real upstream NOT_RUN', verifiedAt: null, evidenceRef: 'source.json' }
export function fail(code, status) { throw Object.assign(new Error(code), { code, ...(status ? { status } : {}) }) }
const localId = value => typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(value)
const modelId = value => typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9._:-]{0,219}$/.test(value)
export function scope(ref) {
  if (ref?.packageId !== ID || ref.providerId !== ID || !localId(ref.accountId)) fail('DEVIN_ACCOUNT_SCOPE_MISMATCH')
  return JSON.stringify([ID, ID, ref.accountId])
}
export function sameAccount(input, context) { if (scope(input?.accountRef) !== scope(context?.accountRef)) fail('DEVIN_ACCOUNT_SCOPE_MISMATCH') }
export function secret(value) {
  if (typeof value !== 'string' || !value.trim() || value.length > 65536 || /[\u0000-\u0020\u007f]/.test(value)) fail('DEVIN_CREDENTIAL_INVALID')
  return value
}
const positive = value => Number.isSafeInteger(value) && value > 0 ? value : null
function model(row, at = null, accountRef) {
  return {
    id: `${ID}/${row.id}`, upstreamId: row.id, name: String(row.name || row.id).slice(0, 200), providerId: ID,
    ...(accountRef ? { accountRef: clone(accountRef) } : {}), wire: WIRE, operationKinds: ['chat'],
    contextWindow: positive(row.context), maxOutput: positive(row.output), inputModalities: ['text'], outputModalities: ['text'], tools: true,
    pricing: null, source: { ...evidence, source: at === null ? evidence.source : SERVER + MODELS_PATH, verifiedAt: at },
    extensions: { family: row.family || row.id, fallback: at === null, entitlementVerified: at !== null, free: row.free === true, upstreamSupportsImages: row.images ?? null, textOnlyImplementation: true },
  }
}
export const models = snapshot.map(row => model(row))
export const descriptor = {
  id: ID, name: 'Devin', regions: ['global'], operationKinds: ['chat'],
  authMethods: [
    { id: 'browser', label: 'Devin browser sign-in (PKCE)', kind: 'browser', resumable: false, expiresInMs: 600000, inputSchema: { type: 'object', properties: {}, additionalProperties: false } },
    { id: 'api-key', label: 'Devin API key or session token', kind: 'api-key', resumable: false, inputSchema: { type: 'object', properties: { apiKey: { type: 'string', minLength: 1, format: 'password' } }, required: ['apiKey'], additionalProperties: false } },
  ],
  models, actions: [], evidence,
  extensions: { upstreamEndpoint: SERVER + CHAT_PATH, responseProtocol: WIRE, modelList: 'GetCliModelConfigs; 300 reviewed fallback variants are not account entitlements', liveBehavior: 'NOT_RUN', textOnly: true, refresh: 'No upstream token-renewal protocol; revalidate then sign in again when refused' },
}

const encodeText = value => new TextEncoder().encode(value)
const decodeText = value => new TextDecoder('utf-8', { fatal: true }).decode(value)
export const concatenate = parts => { const out = new Uint8Array(parts.reduce((n, b) => n + b.length, 0)); let at = 0; for (const part of parts) { out.set(part, at); at += part.length }; return out }
export class Message {
  constructor() { this.parts = [] }
  uint(n) { let value = BigInt(n); const bytes = []; do { const b = Number(value & 127n); value >>= 7n; bytes.push(b | (value ? 128 : 0)) } while (value); this.parts.push(Uint8Array.from(bytes)); return this }
  int(field, value) { return this.uint(field * 8).uint(value) }
  bytes(field, data) { const value = typeof data === 'string' ? encodeText(data) : data instanceof Message ? data.done() : data; this.uint(field * 8 + 2).uint(value.length); this.parts.push(value); return this }
  double(field, n) { const value = new Uint8Array(8); new DataView(value.buffer).setFloat64(0, n, true); this.uint(field * 8 + 1); this.parts.push(value); return this }
  done() { return concatenate(this.parts) }
}
export function fields(input) {
  const bytes = input instanceof Uint8Array ? input : new Uint8Array(input)
  const out = []; let at = 0
  function readInt() {
    let n = 0n
    for (let shift = 0n; shift < 70n; shift += 7n) {
      if (at >= bytes.length) fail('DEVIN_PROTOBUF_TRUNCATED')
      const b = bytes[at++]; n |= BigInt(b & 127) << shift
      if (!(b & 128)) { if (n > BigInt(Number.MAX_SAFE_INTEGER)) fail('DEVIN_PROTOBUF_OVERFLOW'); return Number(n) }
    }
    fail('DEVIN_PROTOBUF_OVERFLOW')
  }
  while (at < bytes.length) {
    const key = readInt(), number = Math.floor(key / 8), wire = key & 7
    if (number < 1 || number > 536870911) fail('DEVIN_PROTOBUF_INVALID')
    if (wire === 0) out.push({ number, wire, value: readInt() })
    else if ([1, 2, 5].includes(wire)) {
      const length = wire === 1 ? 8 : wire === 5 ? 4 : readInt()
      if (length > bytes.length - at) fail('DEVIN_PROTOBUF_TRUNCATED')
      const data = bytes.subarray(at, at + length); at += length
      out.push({ number, wire, data, ...(wire === 1 ? { value: new DataView(data.buffer, data.byteOffset, 8).getFloat64(0, true) } : {}) })
    } else fail('DEVIN_PROTOBUF_WIRE_UNSUPPORTED')
  }
  return out
}
export function metadata(token, os) {
  return new Message().bytes(1, 'devin-cli').bytes(2, CLI_VERSION).bytes(3, secret(token)).bytes(4, 'en').bytes(5, os).bytes(7, CLI_VERSION).bytes(12, 'chisel').bytes(28, 'chisel')
}
export function encodeModels(token, os = 'unknown') { return new Message().bytes(1, metadata(token, os)).done() }
export function parseModels(bytes, accountRef, at) {
  scope(accountRef); const rows = [], seen = new Set(); let sawConfig = false
  for (const root of fields(bytes)) {
    if (root.number !== 1 || root.wire !== 2) continue
    sawConfig = true
    const row = { context: null, output: null, images: false }; let explicitContext
    for (const field of fields(root.data)) {
      if (field.number === 22 && field.wire === 2) row.id = decodeText(field.data)
      else if (field.number === 1 && field.wire === 2) row.name = decodeText(field.data)
      else if (field.number === 18 && field.wire === 0) explicitContext = positive(field.value)
      else if (field.number === 5 && field.wire === 0) row.images = !!field.value
      else if (field.number === 24 && field.wire === 0) row.free = field.value === 4
      // Devin's GetCliModelConfigs names every model and marks those the account's plan does
      // not serve as disabled (field 4, with disabled_reason 33: "Upgrade to Pro to access this
      // model"). Offering them made a request fail as "no longer available" (magpie devin 0.1.57).
      else if (field.number === 4 && field.wire === 0) row.disabled = field.value === 1
      else if (field.number === 33 && field.wire === 2) row.disabledReason = decodeText(field.data)
      else if (field.number === 23 && field.wire === 2) {
        for (const nested of fields(field.data)) {
          if (nested.number === 4 && nested.wire === 0) row.context = positive(nested.value)
          else if (nested.number === 13 && nested.wire === 0) row.output = positive(nested.value)
          else if (nested.number === 23 && nested.wire === 2) row.family = decodeText(nested.data)
        }
      }
    }
    if (row.disabled || !modelId(row.id) || seen.has(row.id) || /^(adaptive|fusion)$/i.test(row.family ?? row.id)) continue
    row.context = explicitContext ?? row.context; seen.add(row.id); rows.push(model(row, at, accountRef))
  }
  // A reply whose every config is disabled is a list of none, not an unread reply.
  if (!rows.length && !sawConfig) fail('DEVIN_EMPTY_MODEL_CATALOG')
  return rows
}

export function prepareRequest(request, context = {}) {
  sameAccount(request, context)
  if (context.signal?.aborted) fail('DEVIN_CANCELLED')
  if (!localId(request.requestId) || request.kind !== 'chat' || request.protocol !== undefined && !['chat', 'openai-chat'].includes(request.protocol) || !record(request.input)) fail('DEVIN_REQUEST_INVALID')
  const input = request.input
  const denied = ['url', 'baseURL', 'baseUrl', 'headers', 'apiKey', 'authorization', 'sessionToken', 'endpoint', '_ofm']
  if (denied.some(key => Object.hasOwn(input, key) || Object.hasOwn(request, key))) fail('DEVIN_PARAMETER_DENIED')
  if (request.extensions && Object.keys(request.extensions).some(key => key !== 'ofmCredentialRef')) fail('DEVIN_EXTENSION_UNVERIFIED')
  const allowed = new Set(['model', 'messages', 'tools', 'tool_choice', 'stream', 'temperature', 'top_p', 'max_tokens', 'max_completion_tokens'])
  if (Object.keys(input).some(key => !allowed.has(key))) fail('DEVIN_PARAMETER_UNVERIFIED')
  if (input.tool_choice !== undefined && !['auto', 'none'].includes(input.tool_choice)) fail('DEVIN_TOOL_CHOICE_UNSUPPORTED')
  const upstreamId = String(request.modelId ?? input.model ?? '').replace(/^devin\//, '')
  if (!modelId(upstreamId)) fail('DEVIN_MODEL_INVALID')
  if (input.model !== undefined && input.model.replace(/^devin\//, '') !== upstreamId) fail('DEVIN_MODEL_MISMATCH')
  if (input.stream !== undefined && typeof input.stream !== 'boolean') fail('DEVIN_STREAM_INVALID')
  const max = input.max_completion_tokens ?? input.max_tokens ?? 128000, temperature = input.temperature ?? 1, topP = input.top_p ?? 0.95
  if (!Number.isSafeInteger(max) || max < 1 || max > 1000000) fail('DEVIN_MAX_TOKENS_INVALID')
  if (!Number.isFinite(temperature) || temperature < 0 || temperature > 2 || !Number.isFinite(topP) || topP < 0 || topP > 1) fail('DEVIN_SAMPLING_INVALID')
  const ref = request.extensions?.ofmCredentialRef
  if (!localId(ref?.id) || !Number.isSafeInteger(ref.revision) || ref.revision < 0) fail('DEVIN_CREDENTIAL_REFERENCE_REQUIRED')
  const tools = toolsOf(input), messages = messagesOf(input.messages, tools)
  return { requestId: request.requestId, transport: 'binary', url: SERVER + CHAT_PATH, method: 'POST', body: { model: upstreamId, messages, tools, max, temperature, topP, requestId: request.requestId }, responseProtocol: WIRE, credentialRef: clone(ref) }
}
function toolsOf(input) {
  if (input.tools !== undefined && (!Array.isArray(input.tools) || input.tools.length > 256)) fail('DEVIN_TOOLS_INVALID')
  if (input.tool_choice === 'none') return []
  const names = new Set()
  return (input.tools ?? []).map(tool => {
    const fn = tool?.function
    if (tool.type !== 'function' || !/^[A-Za-z0-9_-]{1,128}$/.test(fn?.name ?? '') || names.has(fn.name) || fn.description !== undefined && typeof fn.description !== 'string' || fn.parameters !== undefined && !record(fn.parameters)) fail('DEVIN_TOOL_INVALID')
    names.add(fn.name)
    return { name: fn.name, description: fn.description ?? '', schema: clone(fn.parameters ?? { type: 'object', properties: {} }) }
  })
}
function textOf(value) {
  if (typeof value === 'string') return value
  if (Array.isArray(value) && value.every(part => part?.type === 'text' && typeof part.text === 'string')) return value.map(part => part.text).join('\n\n')
  fail('DEVIN_TEXT_ONLY')
}
function messagesOf(input, tools) {
  if (!Array.isArray(input) || !input.length || input.length > 10000) fail('DEVIN_MESSAGES_REQUIRED')
  const out = [], system = [], pending = new Map(); let users = 0
  const settle = () => { for (const id of pending.keys()) out.push({ role: 4, callId: id, text: 'Tool use was interrupted and did not produce a result.' }); pending.clear() }
  for (const row of input) {
    if (!record(row) || !['system', 'developer', 'user', 'assistant', 'tool'].includes(row.role)) fail('DEVIN_ROLE_UNSUPPORTED')
    if (Object.keys(row).some(key => !['role', 'content', 'tool_calls', 'tool_call_id', 'reasoning_content'].includes(key))) fail('DEVIN_MESSAGE_FIELD_UNVERIFIED')
    if (row.role === 'system' || row.role === 'developer') { system.push(textOf(row.content)); continue }
    if (row.role === 'tool') {
      if (!pending.has(row.tool_call_id)) fail('DEVIN_TOOL_RESULT_UNMATCHED')
      out.push({ role: 4, callId: row.tool_call_id, text: textOf(row.content) || '(no output)' }); pending.delete(row.tool_call_id); continue
    }
    settle()
    const text = row.content == null && row.role === 'assistant' ? '' : textOf(row.content)
    if (row.role === 'user') { if (row.tool_calls) fail('DEVIN_TOOL_CALL_INVALID'); if (text.trim()) { users++; out.push({ role: 1, text }) }; continue }
    if (row.tool_calls !== undefined && !Array.isArray(row.tool_calls)) fail('DEVIN_TOOL_CALL_INVALID')
    const calls = (row.tool_calls ?? []).map(call => {
      const fn = call?.function
      if (typeof call?.id !== 'string' || !call.id || call.id.length > 256 || !/^[A-Za-z0-9_-]{1,128}$/.test(fn?.name ?? '') || pending.has(call.id) || typeof fn.arguments !== 'string') fail('DEVIN_TOOL_CALL_INVALID')
      try { JSON.parse(fn.arguments) } catch { fail('DEVIN_TOOL_ARGUMENTS_INVALID') }
      pending.set(call.id, fn.name); return { id: call.id, name: fn.name, arguments: fn.arguments }
    })
    if (row.reasoning_content !== undefined) fail('DEVIN_REASONING_REPLAY_UNVERIFIED')
    if (text || calls.length) out.push({ role: 2, text, calls })
  }
  settle()
  if (!users) fail('DEVIN_USER_MESSAGE_REQUIRED')
  if (out.at(-1)?.role === 2 && !out.at(-1).calls?.length) out.push({ role: 1, text: 'Please proceed with the task.' })
  if (tools.length) system.push('<tool_descriptions>\n' + tools.map(tool => `<tool name="${tool.name}">\n${tool.description}\n</tool>`).join('\n') + '\n</tool_descriptions>')
  const first = out.find(row => row.role === 1)
  if (system.length) first.text = [...system, first.text].filter(Boolean).join('\n\n')
  return out
}

function abortable(promise, signal) {
  if (!signal) return promise
  if (signal.aborted) return Promise.reject(Object.assign(new Error('DEVIN_CANCELLED'), { code: 'DEVIN_CANCELLED' }))
  return new Promise((resolve, reject) => {
    const abort = () => reject(Object.assign(new Error('DEVIN_CANCELLED'), { code: 'DEVIN_CANCELLED' }))
    signal.addEventListener('abort', abort, { once: true })
    Promise.resolve(promise).then(resolve, reject).finally(() => signal.removeEventListener('abort', abort))
  })
}
export async function* responseEvents(source, signal, inflate) {
  if (!source?.[Symbol.asyncIterator]) fail('DEVIN_STREAM_REQUIRED')
  const iterator = source[Symbol.asyncIterator](); let pending = new Uint8Array(), end = false, content = false, stop = 0, toolIndex = -1, hasUsage = false
  const tokens = { input: 0, output: 0, cacheWrite: 0, cacheRead: 0 }
  try {
    for (;;) {
      const next = await abortable(iterator.next(), signal)
      if (next.done) break
      if (!(next.value instanceof Uint8Array)) fail('DEVIN_STREAM_BYTES_INVALID')
      if (end && next.value.length) fail('DEVIN_STREAM_AFTER_TERMINAL')
      pending = concatenate([pending, next.value])
      while (pending.length >= 5) {
        if (signal?.aborted) fail('DEVIN_CANCELLED')
        const flags = pending[0], size = new DataView(pending.buffer, pending.byteOffset, pending.byteLength).getUint32(1)
        if (flags & ~3 || size > 64 * 1024 * 1024) fail('DEVIN_STREAM_FRAME_INVALID')
        if (pending.length < size + 5) break
        const raw = pending.slice(5, size + 5); pending = pending.slice(size + 5)
        let data
        try { if (flags & 1 && typeof inflate !== 'function') fail('DEVIN_STREAM_GZIP_PORT_REQUIRED'); data = flags & 1 ? inflate(raw) : raw } catch { fail('DEVIN_STREAM_GZIP_INVALID') }
        if (flags & 2) {
          let tail; try { tail = JSON.parse(decodeText(data)) } catch { fail('DEVIN_STREAM_TERMINAL_INVALID') }
          if (!record(tail)) fail('DEVIN_STREAM_TERMINAL_INVALID')
          if (tail.error || tail.code) { const error = errorOf(200, tail); fail(error.code, error.details.status) }
          end = true; if (pending.length) fail('DEVIN_STREAM_AFTER_TERMINAL'); break
        }
        for (const field of fields(data)) {
          if ([3, 9].includes(field.number) && field.wire === 2 && field.data.length) {
            content = true; yield { type: field.number === 3 ? 'text' : 'reasoning', payload: { text: decodeText(field.data) } }
          } else if (field.number === 5 && field.wire === 0) stop = field.value
          else if (field.number === 6 && field.wire === 2) {
            let id = '', name = '', fragment = ''
            for (const part of fields(field.data)) {
              if (part.wire !== 2) continue
              if (part.number === 1) id = decodeText(part.data)
              else if (part.number === 2) name = decodeText(part.data)
              else if (part.number === 3) fragment += decodeText(part.data)
            }
            if (name) { content = true; toolIndex++; yield { type: 'tool-call', payload: { index: toolIndex, id: id || `devin_call_${toolIndex}`, name, fragment } } }
            else if (fragment && toolIndex >= 0) yield { type: 'tool-call', payload: { index: toolIndex, fragment } }
            else if (fragment) fail('DEVIN_STREAM_TOOL_FRAGMENT_INVALID')
          } else if (field.number === 7 && field.wire === 2) {
            hasUsage = true
            for (const part of fields(field.data)) if (part.wire === 0) {
              const name = { 2: 'input', 3: 'output', 4: 'cacheWrite', 5: 'cacheRead' }[part.number]
              if (name) tokens[name] = part.value
            }
          }
        }
      }
    }
    if (signal?.aborted) fail('DEVIN_CANCELLED')
    if (pending.length || !end) fail('DEVIN_STREAM_TRUNCATED')
    if (!content) fail('DEVIN_RESPONSE_EMPTY', 502)
    // A whole reply's last frame counts its tokens (field 7). A clean Connect end with no count
    // after text, reasoning or a call is a reply broken off, not a finished one (magpie devin 0.1.55).
    if (!hasUsage) fail('DEVIN_STREAM_TRUNCATED', 502)
    if (hasUsage) yield { type: 'tokens', tokens }
    yield { type: 'finish', reason: toolIndex >= 0 || stop === 10 ? 'tool_calls' : stop === 3 ? 'length' : 'stop' }
  } finally {
    if (signal?.aborted) { try { Promise.resolve(iterator.return?.()).catch(() => {}) } catch {} }
    else await iterator.return?.()
  }
}
export function errorOf(status, diagnostic) {
  let body = diagnostic
  if (typeof body === 'string') { try { body = JSON.parse(body) } catch { body = {} } }
  const code = body?.error?.code ?? body?.code, text = String(body?.error?.message ?? body?.message ?? '').toLowerCase()
  let name = 'DEVIN_UPSTREAM_ERROR', http = status >= 400 ? status : 502
  if (status === 401 || code === 'unauthenticated') { name = 'DEVIN_AUTH_REJECTED'; http = 401 }
  else if (status === 429 || code === 'resource_exhausted' || /quota|rate limit/.test(text)) { name = 'DEVIN_USAGE_LIMIT'; http = 429 }
  else if (status === 403 || code === 'permission_denied') { name = 'DEVIN_PERMISSION_DENIED'; http = 403 }
  else if (status === 400 || status === 413 || code === 'invalid_argument' || /too long|context length|content policy/.test(text)) { name = 'DEVIN_REQUEST_REJECTED'; http = status === 413 ? 413 : 400 }
  else if (status === 503 || code === 'unavailable') { name = 'DEVIN_UPSTREAM_UNAVAILABLE'; http = 503 }
  return { code: name, message: name, stage: http === 401 ? 'authentication' : 'request', retryable: [429, 503, 504].includes(http), details: { status: http } }
}
const numberOf = value => (typeof value === 'number' || typeof value === 'string' && value.trim()) && Number.isFinite(Number(value)) && Number(value) >= 0 ? Number(value) : null
function timestamp(value) { if (typeof value === 'string' && /^\d{4}-\d\d-/.test(value)) { const n = Date.parse(value); return Number.isFinite(n) ? n : null }; const n = numberOf(value); return n > 0 ? Math.trunc(n < 1e12 ? n * 1000 : n) : null }
export function usageOf(answer, accountRef, at) {
  scope(accountRef); const user = answer?.userStatus ?? {}, status = user.planStatus ?? {}, info = status.planInfo ?? {}, windows = []
  for (const [id, left, reset, hidden] of [['daily', status.dailyQuotaRemainingPercent, status.dailyQuotaResetAtUnix, info.hideDailyQuota], ['weekly', status.weeklyQuotaRemainingPercent, status.weeklyQuotaResetAtUnix, info.hideWeeklyQuota]]) {
    const n = numberOf(left), time = timestamp(reset)
    if (hidden || n === null && !(info.billingStrategy === 'BILLING_STRATEGY_QUOTA' && left === undefined && time)) continue
    const remaining = Math.max(0, Math.min(100, n ?? 0))
    windows.push({ id, state: 'known', unit: 'percent', used: 100 - remaining, limit: 100, remaining, resetsAt: time })
  }
  const limit = numberOf(status.acuLimit), consumed = numberOf(status.acuConsumed)
  if (limit > 0) windows.push({ id: 'acus', state: 'known', unit: 'ACU', used: consumed ?? (status.acuConsumed === undefined ? 0 : null), limit, remaining: consumed !== null ? Math.max(0, limit - consumed) : status.acuConsumed === undefined ? limit : null, resetsAt: timestamp(status.planEnd) })
  const extra = numberOf(status.overageBalanceMicros)
  if (extra !== null) windows.push({ id: 'overage', state: 'known', unit: 'USD', currency: 'USD', used: null, limit: null, remaining: extra / 1e6, resetsAt: timestamp(status.planEnd) })
  return { accountRef: clone(accountRef), fetchedAt: at, state: windows.length ? 'known' : 'unknown', windows, plan: typeof info.planName === 'string' ? info.planName : null, credits: null, calls: null, extensions: { quotaBilling: info.billingStrategy === 'BILLING_STRATEGY_QUOTA', planEndsAt: timestamp(status.planEnd) } }
}
export function tokenUsage(accountRef, tokens, at) {
  scope(accountRef)
  const input = tokens.input + tokens.cacheRead + tokens.cacheWrite
  const windows = [['input_tokens', input], ['output_tokens', tokens.output], ['cache_read_tokens', tokens.cacheRead], ['cache_write_tokens', tokens.cacheWrite]].map(([id, used]) => ({ id, state: 'known', unit: 'tokens', used, limit: null, remaining: null, resetsAt: null }))
  return { accountRef: clone(accountRef), fetchedAt: at, state: 'known', windows, plan: null, credits: null, calls: null, extensions: { inputTokens: input, outputTokens: tokens.output } }
}
