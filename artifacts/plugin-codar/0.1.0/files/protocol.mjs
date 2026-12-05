import { decodeEvents } from './stream.mjs'

export const PACKAGE_ID = 'plugin-codar'
export const PROVIDER_ID = 'codar'
export const VERSION = '0.1.0'
export const MODEL_ORIGIN = 'https://api.claw.speedai.com'
export const ACCOUNT_ORIGIN = 'https://api.kuaipaper.com'
export const clone = value => structuredClone(value)
export const record = value => value !== null && typeof value === 'object' && !Array.isArray(value)
export const fail = code => { throw Object.assign(new Error(code), { code }) }
export const checkAbort = signal => { if (signal?.aborted) fail('CODAR_CANCELLED') }
const safeId = value => typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(value)
const capacity = value => Number.isSafeInteger(value) && value > 0 && value <= 10000000 ? value : null
const source = { version: '0.3.4', source: 'npm:magpie-plugin-codar@0.3.4; static review, not live validation', verifiedAt: null, evidenceRef: 'source.json' }
const seeds = [
  ['auto', 1000000, 393216],
  ['claude-opus-5-5', 1000000, 128000, 'messages'], ['claude-opus-5-5-kiro', 1000000, 128000, 'messages'],
  ['claude-sonnet-5-5', 1000000, 128000, 'messages'], ['claude-sonnet-5-5-kiro', 1000000, 128000, 'messages'],
  ['deepseek-v4-flash', 1000000, 393216], ['deepseek-v4-pro', 1000000, 393216], ['deepseek-v4.1-flash', 1000000, 393216], ['deepseek-v4.1-flash-economy', 1000000, 393216],
  ['gemini-4-argon', 1048576, 65536], ['gemini-4-argon-official', 1048576, 65536],
  ['glm-5.2', 1000000, 131072], ['glm-5.3', 1000000, 131072], ['glm-5.3-flash', 1000000, 131072],
  ['gpt-5.6-sol', 1050000, 128000], ['gpt-6-astra', 1050000, 128000], ['gpt-6-sol', 1050000, 128000],
  ['gpt-6.1-sol', 1050000, 128000], ['gpt-6.2-astra', 1050000, 128000], ['gpt-6.2-sol', 1050000, 128000],
]
const wires = { chat: 'openai-chat', messages: 'anthropic-messages', responses: 'openai-responses' }
function model(id, name, context, output, kind, accountRef) {
  return { id: PROVIDER_ID + '/' + id, upstreamId: id, providerId: PROVIDER_ID, name, wire: wires[kind], operationKinds: [kind], contextWindow: capacity(context), maxOutput: capacity(output), inputModalities: ['text'], outputModalities: ['text'], tools: false, pricing: null, source: clone(source), ...(accountRef ? { accountRef: clone(accountRef) } : {}) }
}
export const models = seeds.map(([id, context, output, kind = 'chat']) => model(id, id, context, output, kind))
export const descriptor = {
  id: PROVIDER_ID, name: 'Codar', operationKinds: ['chat', 'messages', 'responses'],
  authMethods: [
    { id: 'api-key', label: 'Explicit Codar API key or access token', kind: 'api-key', resumable: false, inputSchema: { type: 'object', properties: { key: { type: 'string', minLength: 1, format: 'password' }, username: { type: 'string', minLength: 1 } }, required: ['key'], additionalProperties: false } },
    { id: 'password', label: 'Codar account password', kind: 'form', resumable: false, inputSchema: { type: 'object', properties: { username: { type: 'string', minLength: 1 }, password: { type: 'string', minLength: 1, format: 'password' } }, required: ['username', 'password'], additionalProperties: false } },
  ], models, actions: [], requiredCapabilities: [], evidence: clone(source),
  extensions: { realUpstream: 'NOT_RUN', productionRegistration: 'NOT_RUN', media: 'text-only subset', tools: 'not implemented', usage: 'remaining general/agent points; consumed amount unknown' },
}

export function accountKey(ref) {
  if (!record(ref) || ref.packageId !== PACKAGE_ID || ref.providerId !== PROVIDER_ID || !safeId(ref.accountId)) fail('CODAR_ACCOUNT_SCOPE')
  return JSON.stringify([ref.packageId, ref.providerId, ref.accountId])
}
export function scoped(input, context) {
  const key = accountKey(context?.accountRef)
  if (input?.accountRef && accountKey(input.accountRef) !== key) fail('CODAR_ACCOUNT_MISMATCH')
  return context.accountRef
}
export function credentialReference(request, context) {
  const ref = context?.credentialRef ?? request?.extensions?.ofmCredentialRef
  if (!record(ref) || !safeId(ref.id) || !Number.isSafeInteger(ref.revision) || ref.revision < 1) fail('CODAR_CREDENTIAL_REF_REQUIRED')
  if (context?.credentialRef && request?.extensions?.ofmCredentialRef && JSON.stringify(context.credentialRef) !== JSON.stringify(request.extensions.ofmCredentialRef)) fail('CODAR_CREDENTIAL_REF_MISMATCH')
  return clone(ref)
}
const envelopeKeys = new Set(['requestId', 'accountRef', 'kind', 'modelId', 'sessionId', 'turnId', 'timeoutMs', 'input', 'protocol', 'extensions'])
const chatKeys = new Set(['model', 'messages', 'stream', 'temperature', 'top_p', 'max_tokens', 'max_completion_tokens', 'stop', 'n', 'seed'])
const messageKeys = new Set(['model', 'messages', 'system', 'stream', 'max_tokens', 'temperature', 'top_p', 'top_k', 'stop_sequences'])
const responseKeys = new Set(['model', 'input', 'instructions', 'stream', 'max_output_tokens', 'temperature', 'top_p'])
function textContent(value) {
  return typeof value === 'string' || Array.isArray(value) && value.length > 0 && value.every(part => record(part) && Object.keys(part).every(key => ['type', 'text'].includes(key)) && ['text', 'input_text', 'output_text'].includes(part.type) && typeof part.text === 'string')
}
function validateMessages(value, kind) {
  if (!Array.isArray(value) || !value.length || value.length > 10000) fail('CODAR_INPUT_INVALID')
  for (const row of value) {
    if (!record(row) || Object.keys(row).some(key => !['role', 'content'].includes(key)) || !(kind === 'messages' ? ['user', 'assistant'] : ['system', 'developer', 'user', 'assistant']).includes(row.role) || !textContent(row.content)) fail('CODAR_INPUT_INVALID')
  }
}
export function prepareRequest(request, context) {
  if (!record(request) || !safeId(request.requestId)) fail('CODAR_REQUEST_INVALID')
  if (Object.keys(request).some(key => !envelopeKeys.has(key))) fail('CODAR_PARAMETER_DENIED')
  accountKey(request.accountRef); scoped(request, context); checkAbort(context?.signal)
  const kind = request.kind
  if (!Object.hasOwn(wires, kind)) fail('CODAR_OPERATION_UNSUPPORTED')
  if (request.protocol !== undefined && ![kind, wires[kind]].includes(request.protocol)) fail('CODAR_PROTOCOL_UNSUPPORTED')
  if (!record(request.input)) fail('CODAR_INPUT_INVALID')
  const keys = kind === 'chat' ? chatKeys : kind === 'messages' ? messageKeys : responseKeys
  if (Object.keys(request.input).some(key => !keys.has(key))) fail('CODAR_PARAMETER_DENIED')
  const body = clone(request.input), raw = request.modelId ?? body.model
  if (typeof raw !== 'string') fail('CODAR_MODEL_INVALID')
  const id = raw.startsWith(PROVIDER_ID + '/') ? raw.slice(PROVIDER_ID.length + 1) : raw
  if (!safeId(id)) fail('CODAR_MODEL_INVALID')
  if (body.model !== undefined && ![id, PROVIDER_ID + '/' + id].includes(body.model)) fail('CODAR_MODEL_MISMATCH')
  const known = models.find(row => row.upstreamId === id)
  if (known && !known.operationKinds.includes(kind)) fail('CODAR_MODEL_PROTOCOL_MISMATCH')
  if (kind === 'responses') {
    if (!(typeof body.input === 'string' && body.input.trim()) && !Array.isArray(body.input)) fail('CODAR_INPUT_INVALID')
    if (Array.isArray(body.input)) validateMessages(body.input, 'chat')
    if (body.instructions !== undefined && typeof body.instructions !== 'string') fail('CODAR_INPUT_INVALID')
  } else validateMessages(body.messages, kind)
  if (body.stream !== undefined && typeof body.stream !== 'boolean') fail('CODAR_INPUT_INVALID')
  for (const key of ['temperature', 'top_p']) if (body[key] !== undefined && (typeof body[key] !== 'number' || !Number.isFinite(body[key]) || body[key] < 0 || body[key] > (key === 'top_p' ? 1 : 2))) fail('CODAR_INPUT_INVALID')
  for (const key of ['max_tokens', 'max_completion_tokens', 'max_output_tokens', 'top_k']) if (body[key] !== undefined && (!Number.isSafeInteger(body[key]) || body[key] < 1)) fail('CODAR_INPUT_INVALID')
  if (kind === 'messages' && body.max_tokens === undefined || body.n !== undefined && body.n !== 1 || body.seed !== undefined && !Number.isSafeInteger(body.seed)) fail('CODAR_INPUT_INVALID')
  if (body.system !== undefined && !textContent(body.system)) fail('CODAR_INPUT_INVALID')
  for (const key of ['stop', 'stop_sequences']) if (body[key] !== undefined && !(typeof body[key] === 'string' || Array.isArray(body[key]) && body[key].every(item => typeof item === 'string'))) fail('CODAR_INPUT_INVALID')
  body.model = id; body.stream = true
  if (new TextEncoder().encode(JSON.stringify(body)).byteLength > 4194304) fail('CODAR_INPUT_TOO_LARGE')
  return { requestId: request.requestId, transport: 'sse', url: MODEL_ORIGIN + '/v1/' + ({ chat: 'chat/completions', messages: 'messages', responses: 'responses' })[kind], method: 'POST', body, responseProtocol: wires[kind], credentialRef: credentialReference(request, context) }
}

export function errorOf(error, stage = 'request') {
  let code = error?.code, status = error?.status ?? error?.statusCode
  const word = error?.error?.code ?? error?.detail?.code ?? code
  if (word === 'account_restricted') code = 'CODAR_ACCOUNT_RESTRICTED'
  else if (word === 'client_not_supported') code = 'CODAR_CLIENT_NOT_SUPPORTED'
  else if ([401, 403].includes(Number(status)) || ['invalid_token', 'token_expired', 'unauthorized', 'invalid_api_key'].includes(word)) code = 'CODAR_AUTH_REJECTED'
  else if (Number(status) === 429 || word === 'concurrent_limit_exceeded') code = 'CODAR_RATE_LIMITED'
  else if (typeof code !== 'string' || !/^CODAR_[A-Z_]+$/.test(code)) code = 'CODAR_UPSTREAM_ERROR'
  return { code, message: code, stage, retryable: code === 'CODAR_RATE_LIMITED' || code === 'CODAR_UPSTREAM_ERROR' }
}
export function unwrap(payload) {
  let value = payload
  for (let depth = 0; depth < 9 && record(value); depth++) {
    if (value.error || value.detail?.code || value.success === false || value.success === 0 || value.success === 'false' || Object.hasOwn(value, 'code') && Number(value.code) !== 200) {
      const error = errorOf({ ...value, status: Number(value.code), code: value.error?.code ?? value.detail?.code ?? value.code })
      fail(error.code)
    }
    if (!record(value.data)) return value
    value = value.data
  }
  return value
}
export function modelsFromCatalog(payload, accountRef) {
  accountKey(accountRef); unwrap(payload); if (payload?.catalog) unwrap(payload.catalog)
  const rows = payload?.catalog?.data ?? payload?.data
  if (!Array.isArray(rows) || rows.length > 2000) fail('CODAR_CATALOG_INVALID')
  const seen = new Set(), result = []
  for (const row of rows) {
    const kind = ({ openai_chat_completions: 'chat', anthropic_messages: 'messages', openai_responses: 'responses' })[row?.protocol]
    if (!safeId(row?.id) || !kind || seen.has(row.id)) continue
    seen.add(row.id)
    result.push(model(row.id, row.id, row.context_window, row.request_schema?.properties?.max_tokens?.maximum, kind, accountRef))
  }
  if (!result.length) fail('CODAR_CATALOG_EMPTY')
  return result
}
const numeric = value => (typeof value === 'number' || typeof value === 'string' && value.trim()) && Number.isFinite(Number(value)) && Number(value) >= 0 ? Number(value) : null
const window = (id, unit, remaining) => ({ id, state: remaining === null ? 'unknown' : 'known', unit, used: null, limit: null, remaining, resetsAt: null })
export function usageFromPoints(payload, accountRef, at = null) {
  accountKey(accountRef)
  const value = unwrap(payload), general = numeric(value?.token ?? value?.remaining_points ?? value?.points ?? value?.balance), agent = numeric(value?.agent_token ?? value?.agentToken ?? value?.agent_points)
  return { accountRef: clone(accountRef), fetchedAt: Number.isSafeInteger(at) && at >= 0 ? at : null, state: general === null && agent === null ? 'unknown' : 'known', windows: [window('general-points', 'points', general), window('agent-points', 'points', agent)], plan: null, credits: null, calls: null }
}
export function tokenUsage(payload, accountRef) {
  const rows = [['input_tokens', payload.prompt_tokens ?? payload.input_tokens], ['output_tokens', payload.completion_tokens ?? payload.output_tokens]].map(([id, value]) => {
    const used = numeric(value)
    return { id, unit: 'tokens', state: used === null ? 'unknown' : 'known', used, limit: null, remaining: null, resetsAt: null }
  })
  return { accountRef: clone(accountRef), fetchedAt: null, state: rows.some(row => row.state === 'known') ? 'known' : 'unknown', windows: rows, plan: null, credits: null, calls: null }
}
export function responseEvents(source, options) {
  return decodeEvents(source, { ...options, prefix: 'CODAR', providerId: PROVIDER_ID, usage: counters => tokenUsage(counters, options.request.accountRef), classify: errorOf })
}

export function decodeBase64Url(value) {
  if (typeof value !== 'string' || !/^[A-Za-z0-9_-]*$/.test(value) || value.length % 4 === 1 || value.length > 65536) fail('CODAR_TOKEN_INVALID')
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_', result = []
  let accumulator = 0, bits = 0
  for (const ch of value) {
    accumulator = (accumulator << 6) | alphabet.indexOf(ch); bits += 6
    if (bits >= 8) { bits -= 8; result.push((accumulator >>> bits) & 255) }
  }
  if (bits && (accumulator & ((1 << bits) - 1)) !== 0) fail('CODAR_TOKEN_INVALID')
  return new Uint8Array(result)
}
export function tokenClaims(value) {
  const parts = typeof value === 'string' ? value.split('.') : []
  if (parts.length !== 3) return null
  try { const claims = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(decodeBase64Url(parts[1]))); return record(claims) ? claims : null } catch { return null }
}
