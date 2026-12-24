import {
  BROKER_ORIGIN, CLIENT_VERSION, CODING_PLAN_ORIGIN, PACKAGE_ID, PROVIDER_ORIGIN,
  SIGNER_ID, SOURCE_VERSION,
} from './descriptors.mjs'

export class AtomCodeError extends Error {
  constructor(code) { super(code); this.name = 'AtomCodeError'; this.code = code }
}

export function fail(code) { throw new AtomCodeError(code) }
export function isRecord(value) { return value !== null && typeof value === 'object' && !Array.isArray(value) }
export function clone(value) { return structuredClone(value) }

export function atomInstant(value) {
  if (typeof value === 'number' && Number.isFinite(value) && value >= 0) return value < 1e12 ? value * 1000 : value
  if (typeof value !== 'string' || !value.trim()) return null
  const raw = value.trim()
  const text = /^\d{4}-\d{2}-\d{2}$/.test(raw) ? `${raw}T23:59:59.999+08:00`
    : /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?$/.test(raw.replace(' ', 'T')) ? `${raw.replace(' ', 'T')}+08:00` : raw
  const result = Date.parse(text)
  return Number.isFinite(result) && result >= 0 ? result : null
}

export function accountKey(ref) {
  if (!isRecord(ref) || ref.packageId !== PACKAGE_ID || ref.providerId !== PACKAGE_ID || typeof ref.accountId !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(ref.accountId)) fail('ATOMCODE_ACCOUNT_SCOPE')
  return JSON.stringify([ref.packageId, ref.providerId, ref.accountId])
}

export function planTier(planName) {
  const name = typeof planName === 'string' ? planName.toLowerCase() : ''
  if (name.includes('max')) return 'Max'
  if (name.includes('pro')) return 'Pro'
  return 'Lite'
}

export function planNeedsClaim(status, now = Date.now()) {
  if (!isRecord(status)) fail('ATOMCODE_INVALID_STATUS')
  const plan = isRecord(status.codingplan_free) ? status.codingplan_free : isRecord(status.plan) ? status.plan : null
  if (!plan || typeof plan.plan_name !== 'string' || !plan.plan_name.trim()) return true
  const remaining = plan.remaining_days === null || plan.remaining_days === undefined || plan.remaining_days === '' ? null : Number(plan.remaining_days)
  // An unclaimed placeholder plan carries no remaining days and no expiry; its status is -1
  // or it was never claimed, so the daily claim must take it instead of reading it as held
  // (magpie atomcode 0.3.7). A plan with one of the two dates missing stays as it was.
  const datesMissing = remaining === null && (plan.expires_at === null || plan.expires_at === undefined || plan.expires_at === '')
  if (datesMissing && (Number(plan.status) === -1 || plan.claimed_at === null || plan.claimed_at === undefined)) return true
  if (remaining !== null && Number.isFinite(remaining) && remaining <= 0) return true
  const expiresAt = atomInstant(plan.expires_at)
  return expiresAt !== null && now > expiresAt + 24 * 60 * 60 * 1000
}

function numeric(value) {
  if (value === null || value === undefined || value === '') return null
  const number = Number(value)
  return Number.isFinite(number) && number >= 0 ? number : null
}

function modelFromRow(raw, accountRef, fetchedAt) {
  if (!isRecord(raw) || typeof raw.display_model_name !== 'string' || !raw.display_model_name.trim()) return null
  if (raw.plan_available === false || raw.status === 'deprecated') return null
  const id = raw.display_model_name.trim()
  if (id.length > 256) fail('ATOMCODE_MODEL_ID_TOO_LONG')
  const effortLevels = Array.isArray(raw.reasoning_effort_levels)
    ? [...new Set(raw.reasoning_effort_levels.filter(value => typeof value === 'string' && value.trim()).map(value => value.trim()))]
    : []
  const context = numeric(raw.context_window)
  const output = numeric(raw.max_output_tokens ?? raw.max_completion_tokens ?? raw.output_token_limit)
  return {
    id,
    name: id,
    providerId: PACKAGE_ID,
    accountRef: clone(accountRef),
    upstreamId: id,
    region: null,
    wire: 'openai-chat',
    operationKinds: ['chat'],
    contextWindow: context !== null && Number.isSafeInteger(context) && context > 0 ? context : null,
    maxOutput: output !== null && Number.isSafeInteger(output) && output > 0 ? output : null,
    inputModalities: raw.supports_vision === true ? ['text', 'image'] : ['text'],
    outputModalities: ['text'],
    tools: typeof raw.tool_call === 'boolean' ? raw.tool_call : null,
    pricing: null,
    source: { version: SOURCE_VERSION, source: `${CODING_PLAN_ORIGIN}/api/v5/coding-plan/models-v2`, verifiedAt: fetchedAt },
    extensions: { atomcode: { reasoningEffortLevels: effortLevels, type: typeof raw.type === 'string' ? raw.type : null, baseUrlDeclared: typeof raw.base_url === 'string', behavior: 'NOT_RUN' } },
  }
}

export function modelsFromResponse(response, accountRef, fetchedAt) {
  accountKey(accountRef)
  if (!Array.isArray(response)) fail('ATOMCODE_INVALID_MODEL_CATALOG')
  const rows = new Map()
  for (const raw of response) {
    const model = modelFromRow(raw, accountRef, fetchedAt)
    if (!model) continue
    const old = rows.get(model.id)
    if (old && JSON.stringify(old) !== JSON.stringify(model)) fail('ATOMCODE_CONFLICTING_MODEL_ROW')
    rows.set(model.id, model)
  }
  if (!rows.size) fail('ATOMCODE_EMPTY_MODEL_CATALOG')
  return [...rows.values()]
}

function windowUnit(raw) {
  const value = String(raw.unit ?? raw.quota_unit ?? raw.limit_type ?? raw.resource ?? '').toLowerCase()
  if (/token|词元/.test(value)) return 'tokens'
  if (/call|request|次/.test(value)) return 'calls'
  return 'unknown'
}

function limitWindow(raw, index, now) {
  if (!isRecord(raw)) fail('ATOMCODE_INVALID_QUOTA_WINDOW')
  const unit = windowUnit(raw)
  const amount = numeric(unit === 'tokens'
    ? raw.window_tokens_used ?? raw.tokens_used ?? raw.token_count_used ?? raw.tokens ?? raw.used_tokens
    : raw.calls_used ?? raw.requests_used ?? raw.request_count_used)
  const limit = numeric(unit === 'tokens'
    ? raw.window_token_limit ?? raw.token_limit ?? raw.token_count_limit ?? raw.tokens_limit ?? raw.limit_tokens
    : raw.call_limit ?? raw.requests_limit ?? raw.request_count_limit)
  const usedPercent = numeric(unit === 'tokens'
    ? raw.token_usage_percent ?? raw.tokens_usage_percent
    : raw.call_usage_percent ?? raw.requests_usage_percent ?? raw.usage_percent)
  const resetAt = atomInstant(raw.reset_at)
  const hours = numeric(raw.window_hours)
  const seconds = numeric(raw.window_size_seconds)
  const span = seconds ?? (hours === null ? null : hours * 3600)
  const hasObservation = amount !== null || limit !== null || usedPercent !== null || resetAt !== null
  const window = {
    id: `window-${index}`,
    state: hasObservation ? 'known' : 'unknown',
    unit,
    used: amount,
    limit,
    remaining: amount !== null && limit !== null ? Math.max(0, limit - amount) : null,
    resetsAt: resetAt,
    ...(raw.start_at !== undefined && atomInstant(raw.start_at) !== null ? { startsAt: atomInstant(raw.start_at) } : {}),
    ...(raw.end_at !== undefined && atomInstant(raw.end_at) !== null ? { endsAt: atomInstant(raw.end_at) } : {}),
  }
  return { window, observation: { windowId: window.id, spanSeconds: span, usedPercent, observedAt: now } }
}

export function usageFromStatus(status, accountRef, fetchedAt) {
  accountKey(accountRef)
  if (!isRecord(status)) fail('ATOMCODE_INVALID_STATUS')
  const plan = isRecord(status.codingplan_free) ? status.codingplan_free : isRecord(status.plan) ? status.plan : null
  const rawWindows = Array.isArray(status.rate_limit_windows) ? status.rate_limit_windows : []
  const current = isRecord(status.current_usage) ? status.current_usage : null
  const mapped = rawWindows.map((row, index) => limitWindow(row, index, fetchedAt))
  if (!mapped.length && current) mapped.push(limitWindow(current, 0, fetchedAt))
  if (!mapped.length) mapped.push({ window: { id: 'current-window', state: 'unknown', unit: 'unknown', used: null, limit: null, remaining: null, resetsAt: null }, observation: { windowId: 'current-window', spanSeconds: null, usedPercent: null, observedAt: fetchedAt } })
  return {
    accountRef: clone(accountRef),
    fetchedAt,
    state: 'known',
    windows: mapped.map(row => row.window),
    plan: typeof plan?.plan_name === 'string' ? plan.plan_name : null,
    credits: null,
    calls: null,
    extensions: { atomcode: { planType: typeof plan?.plan_type === 'string' ? plan.plan_type : null, expiresAt: atomInstant(plan?.expires_at), remainingDays: numeric(plan?.remaining_days), rawUsagePercent: numeric(current?.usage_percent), windowObservations: mapped.map(row => row.observation) } },
  }
}

export function prepareChat(request, { accountRef = request?.accountRef } = {}) {
  if (!isRecord(request) || request.kind !== 'chat' || typeof request.requestId !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(request.requestId)) fail('ATOMCODE_INVALID_REQUEST')
  if (accountKey(request.accountRef) !== accountKey(accountRef)) fail('ATOMCODE_ACCOUNT_SCOPE')
  const credentialRef = request.extensions?.ofmCredentialRef
  if (!isRecord(credentialRef) || typeof credentialRef.id !== 'string' || !Number.isSafeInteger(credentialRef.revision) || credentialRef.revision < 1) fail('ATOMCODE_CREDENTIAL_REFERENCE_REQUIRED')
  if (!isRecord(request.input) || !Array.isArray(request.input.messages) || request.input.messages.length === 0) fail('ATOMCODE_MESSAGES_REQUIRED')
  const model = request.modelId ?? request.input.model
  if (typeof model !== 'string' || !model.trim() || model.length > 256 || request.input.model !== undefined && request.input.model !== model) fail('ATOMCODE_MODEL_REQUIRED')
  if (request.protocol !== undefined && !['openai-chat', 'chat'].includes(request.protocol)) fail('ATOMCODE_PROTOCOL_NOT_READY')
  if (request.input.stream !== undefined && typeof request.input.stream !== 'boolean') fail('ATOMCODE_INVALID_STREAM_FLAG')
  const body = { ...clone(request.input), model }
  if (body.stream === true) {
    if (body.stream_options !== undefined && !isRecord(body.stream_options)) fail('ATOMCODE_INVALID_STREAM_OPTIONS')
    if (!Object.hasOwn(body.stream_options ?? {}, 'include_usage')) body.stream_options = { ...(body.stream_options ?? {}), include_usage: true }
  }
  if (Object.hasOwn(body, 'base_url')) fail('ATOMCODE_MODEL_ORIGIN_OVERRIDE_DENIED')
  return {
    requestId: request.requestId,
    transport: body.stream === false ? 'http' : 'sse',
    url: `${PROVIDER_ORIGIN}/v1/chat/completions`,
    method: 'POST',
    headers: { accept: body.stream === false ? 'application/json' : 'text/event-stream', 'content-type': 'application/json' },
    body,
    credentialRef: clone(credentialRef),
    responseProtocol: 'openai-chat',
  }
}

export function validateLoginUrl(value) {
  if (typeof value !== 'string' || value.length > 4096) fail('ATOMCODE_LOGIN_URL_INVALID')
  let url
  try { url = new URL(value) } catch { fail('ATOMCODE_LOGIN_URL_INVALID') }
  if (url.protocol !== 'https:' || !/(^|\.)atomgit\.com$/.test(url.hostname) || url.username || url.password || url.port) fail('ATOMCODE_LOGIN_URL_UNTRUSTED')
  url.searchParams.delete('force_login')
  return url.href
}

export function validateCredential(value) {
  if (!isRecord(value) || !isRecord(value.secrets)) fail('ATOMCODE_INVALID_CREDENTIAL')
  const secrets = value.secrets
  if (typeof secrets.accessToken !== 'string' || !secrets.accessToken || typeof secrets.userId !== 'string' || !secrets.userId || secrets.userId.length > 256) fail('ATOMCODE_INVALID_CREDENTIAL')
  if (secrets.refreshToken !== undefined && (typeof secrets.refreshToken !== 'string' || !secrets.refreshToken)) fail('ATOMCODE_INVALID_CREDENTIAL')
  return { ...clone(value), secrets: clone(secrets) }
}

export function endpointUrl(origin, path, query = {}) {
  if (![BROKER_ORIGIN, CODING_PLAN_ORIGIN, PROVIDER_ORIGIN].includes(origin)) fail('ATOMCODE_ORIGIN_DENIED')
  const url = new URL(path, origin)
  if (url.origin !== origin || url.username || url.password || url.hash) fail('ATOMCODE_ENDPOINT_DENIED')
  for (const [key, value] of Object.entries(query)) {
    if (typeof value !== 'string' || !value || value.length > 512 || /[\u0000-\u001f\u007f]/.test(value)) fail('ATOMCODE_INVALID_QUERY')
    url.searchParams.set(key, value)
  }
  return url.href
}

export const PROVIDER_CONTRACT = Object.freeze({
  sourceVersion: SOURCE_VERSION,
  clientVersion: CLIENT_VERSION,
  signerId: SIGNER_ID,
  hostServices: ['auth.begin', 'auth.step', 'accounts.refresh', 'models.list', 'usage.read', 'actions.invoke'],
  limitations: ['automatic daily claims require a host scheduler', 'automatic client-version tracking is not implemented in this package'],
})
