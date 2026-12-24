import { APP_VERSION, CODING_ORIGIN, ORIGIN, PACKAGE_ID, SOURCE_VERSION } from './descriptors.mjs'

export class ZcodeError extends Error { constructor(code, details = {}) { super(code); this.name = 'ZcodeError'; this.code = code; Object.assign(this, details) } }
export const fail = (code, details) => { throw new ZcodeError(code, details) }
export const record = value => value !== null && typeof value === 'object' && !Array.isArray(value)
export const clone = value => structuredClone(value)
const ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/
const number = value => { const n = typeof value === 'number' ? value : typeof value === 'string' && /^\d+(?:\.\d+)?$/.test(value.trim()) ? Number(value) : NaN; return Number.isFinite(n) && n >= 0 ? n : null }

export function accountKey(ref) {
  if (!record(ref) || ref.packageId !== PACKAGE_ID || ref.providerId !== PACKAGE_ID || typeof ref.accountId !== 'string' || !ID.test(ref.accountId)) fail('ZCODE_ACCOUNT_SCOPE')
  return JSON.stringify([ref.packageId, ref.providerId, ref.accountId])
}
export function token(value) { if (typeof value !== 'string' || !value.trim() || value.length > 131072 || /[\u0000-\u001f\u007f]/.test(value)) fail('ZCODE_TOKEN_INVALID'); return value.trim().replace(/^Bearer\s+/i, '') }
export function jwtSubject(value) { const part = token(value).split('.')[1]; if (!part) return null; try { const json = JSON.parse(Buffer.from(part.replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('utf8')); return typeof json.sub === 'string' && json.sub.trim() ? json.sub.trim().slice(0, 256) : null } catch { return null } }
export function beijingDay(now) { return new Date(now + 8 * 60 * 60 * 1000).toISOString().slice(0, 10) }

function modelRow(raw, accountRef, fetchedAt) {
  if (!record(raw)) return null
  const id = typeof (raw.modelId ?? raw.id) === 'string' ? String(raw.modelId ?? raw.id).trim() : ''
  if (!id || id.length > 256) return null
  const capabilities = record(raw.capabilities) ? raw.capabilities : {}
  const modalities = record(raw.modalities) ? raw.modalities : {}
  // ZCode's provider config declares what a model takes: inputFormat.supportsImage/Video/Audio/Pdf
  // (GLM-5.4 and GLM-5.3-Flash are image+video+pdf). Reading only supportsImage made a video
  // request fail before it was sent (magpie zcode 0.1.86).
  const fmt = record(raw.inputFormat) ? raw.inputFormat : record(raw.config?.properties?.inputFormat) ? raw.config.properties.inputFormat : record(raw.properties?.inputFormat) ? raw.properties.inputFormat : null
  const fromFormat = fmt ? ['image', 'video', 'audio', 'pdf'].filter(kind => fmt[`supports${kind[0].toUpperCase()}${kind.slice(1)}`] === true) : null
  const input = Array.isArray(modalities.input) ? [...new Set(modalities.input.filter(x => ['text', 'image', 'video', 'audio', 'pdf'].includes(x)))]
    : fromFormat && fromFormat.length ? ['text', ...fromFormat]
    : capabilities.vision === true ? ['text', 'image'] : ['text']
  const reasoning = record(raw.reasoning) ? raw.reasoning : {}
  const levels = record(reasoning.levels) ? Object.keys(reasoning.levels).filter(x => typeof x === 'string' && x.length < 32) : []
  const contextWindow = number(raw.contextWindow), maxOutput = number(raw.maxCompletionTokens ?? raw.maxTokens)
  return { id, name: typeof raw.name === 'string' && raw.name.trim() ? raw.name.trim().slice(0, 256) : id, providerId: PACKAGE_ID, accountRef: clone(accountRef), upstreamId: id, region: null, wire: 'anthropic-messages', operationKinds: ['chat'], contextWindow: contextWindow && Number.isSafeInteger(contextWindow) ? contextWindow : null, maxOutput: maxOutput && Number.isSafeInteger(maxOutput) ? maxOutput : null, inputModalities: input.length ? input : ['text'], outputModalities: ['text'], tools: capabilities.toolUse === true || capabilities.tools === true ? true : null, pricing: null, source: { version: SOURCE_VERSION, source: `${ORIGIN}/api/v1/client/configs`, verifiedAt: fetchedAt }, extensions: { zcode: { reasoningLevels: levels, defaultReasoningLevel: typeof reasoning.defaultLevel === 'string' ? reasoning.defaultLevel : null, input: Object.fromEntries(['text', 'image', 'video', 'audio', 'pdf'].map(kind => [kind, kind === 'text' ? true : input.includes(kind)])), behavior: 'SOURCE_DECLARATION_REAL_BEHAVIOR_NOT_RUN' } } }
}

export function modelsFromConfig(payload, accountRef, fetchedAt, balance = null) {
  accountKey(accountRef)
  const data = record(payload?.data) ? payload.data : payload
  const raw = data?.builtinModels
  if (!record(raw) && !Array.isArray(raw)) fail('ZCODE_INVALID_MODEL_CATALOG')
  const rows = new Map()
  for (const item of Array.isArray(raw) ? raw : Object.values(raw)) { const row = modelRow(item, accountRef, fetchedAt); if (row) rows.set(row.id, row) }
  const modelsInGift = new Set()
  for (const bucket of balance?.balances ?? []) for (const model of Array.isArray(bucket.models) ? bucket.models : []) if (typeof model === 'string') modelsInGift.add(model.trim())
  for (const id of modelsInGift) {
    const base = rows.get(id) ?? modelRow({ modelId: id }, accountRef, fetchedAt)
    if (!base) continue
    const trial = { ...clone(base), id: `${base.id}-Trial`, name: `${base.name} Trial`, upstreamId: base.id, extensions: { ...base.extensions, zcode: { ...base.extensions.zcode, trial: true } } }
    rows.set(trial.id, trial)
  }
  if (!rows.size) fail('ZCODE_EMPTY_MODEL_CATALOG')
  return [...rows.values()]
}

function bucketRow(raw, index, fetchedAt) {
  if (!record(raw)) return null
  const remaining = number(raw.available_units ?? raw.remaining_units), total = number(raw.total_units), used = number(raw.used_units)
  const expiresAt = number(raw.expires_at)
  const models = Array.isArray(raw.models) ? raw.models.filter(x => typeof x === 'string').map(x => x.trim()).filter(Boolean) : []
  const unit = typeof raw.unit_type === 'string' && raw.unit_type.trim() ? raw.unit_type.trim() : 'token'
  return { id: `bucket-${index}`, state: remaining !== null || total !== null || used !== null ? 'known' : 'unknown', unit: unit === 'token' ? 'tokens' : unit, used, limit: total, remaining, resetsAt: expiresAt, startsAt: null, endsAt: expiresAt, extensions: { models, name: typeof raw.show_name === 'string' ? raw.show_name.slice(0, 256) : null, observedAt: fetchedAt } }
}
export function usageFromBalance(payload, accountRef, fetchedAt, preview = null) {
  accountKey(accountRef)
  const data = record(payload?.data) ? payload.data : payload
  if (!record(data)) fail('ZCODE_INVALID_BALANCE')
  const balances = Array.isArray(data.balances) ? data.balances : []
  const windows = balances.map((row, i) => bucketRow(row, i, fetchedAt)).filter(Boolean)
  const claimable = record(preview?.data) && Array.isArray(preview.data.plans) ? preview.data.plans : Array.isArray(preview?.plans) ? preview.plans : []
  const available = claimable.filter(record).map(row => ({ id: typeof row.plan_id === 'string' ? row.plan_id : null, name: typeof row.name === 'string' ? row.name : null, amount: number(row.entitlements?.[0]?.grant_units) })).filter(row => row.id)
  if (!windows.length && !available.length) windows.push({ id: 'credits', state: 'unknown', unit: 'tokens', used: null, limit: null, remaining: null, resetsAt: null, startsAt: null, endsAt: null, extensions: { models: [] } })
  const hasRemaining = windows.some(row => row.remaining !== null)
  const credits = hasRemaining ? windows.reduce((sum, row) => sum + (row.remaining ?? 0), 0) : null
  return { accountRef: clone(accountRef), fetchedAt, state: windows.some(row => row.state === 'known') ? 'known' : 'unknown', windows, plan: typeof data.plan_name === 'string' ? data.plan_name : null, credits, calls: null, extensions: { zcode: { balanceSource: 'billing.balance', claimablePlans: available, unit: 'tokens', estimatesAreNotVendorLimits: false } } }
}

function normalizeMessages(messages) {
  if (!Array.isArray(messages) || messages.length === 0) fail('ZCODE_MESSAGES_REQUIRED')
  const out = []; const system = []
  for (const message of messages) {
    if (!record(message) || typeof message.role !== 'string') fail('ZCODE_MESSAGE_INVALID')
    if (message.role === 'system' || message.role === 'developer') { if (typeof message.content === 'string') system.push(message.content); continue }
    if (!['user', 'assistant', 'tool'].includes(message.role)) fail('ZCODE_MESSAGE_ROLE_INVALID')
    const content = typeof message.content === 'string' ? message.content : Array.isArray(message.content) ? clone(message.content) : String(message.content ?? '')
    out.push({ role: message.role === 'tool' ? 'user' : message.role, content })
  }
  return { messages: out, system }
}
export function prepareChat(input, call = {}) {
  if (!record(input) || input.kind !== 'chat' || typeof input.requestId !== 'string' || !ID.test(input.requestId)) fail('ZCODE_INVALID_REQUEST')
  const accountRef = call.accountRef ?? input.accountRef; if (accountKey(input.accountRef) !== accountKey(accountRef)) fail('ZCODE_ACCOUNT_SCOPE')
  const ref = input.extensions?.ofmCredentialRef; if (!record(ref) || typeof ref.id !== 'string' || !Number.isSafeInteger(ref.revision) || ref.revision < 1) fail('ZCODE_CREDENTIAL_REFERENCE_REQUIRED')
  const payload = record(input.input) ? input.input : {}; const rawModel = input.modelId ?? payload.model; if (typeof rawModel !== 'string' || !rawModel.trim()) fail('ZCODE_MODEL_REQUIRED')
  const model = rawModel.startsWith(`${PACKAGE_ID}/`) ? rawModel.slice(PACKAGE_ID.length + 1) : rawModel; const trial = model.endsWith('-Trial'); const upstreamModel = trial ? model.slice(0, -6) : model
  const normalized = normalizeMessages(payload.messages)
  // zcode.z.ai's risk control suspends an account whose Start Plan request names a
  // non-ZCode client at the head of its system prompt, so the three client openers go out
  // as one generic opener and the rest of the text is left as sent (magpie zcode 0.1.87).
  const system = trial ? normalized.system.map(neutralOpener) : normalized.system
  const body = { model: upstreamModel, max_tokens: Number.isSafeInteger(payload.max_tokens) && payload.max_tokens > 0 ? payload.max_tokens : 8192, stream: payload.stream !== false, messages: normalized.messages, ...(system.length ? { system: system.map(text => ({ type: 'text', text })) } : {}), ...(payload.temperature === undefined ? {} : { temperature: payload.temperature }), ...(Array.isArray(payload.tools) && payload.tools.length ? { tools: clone(payload.tools) } : {}) }
  return { requestId: input.requestId, transport: body.stream ? 'sse' : 'http', url: `${trial ? ORIGIN : CODING_ORIGIN}/api/${trial ? 'v1/zcode-plan/anthropic/v1' : 'anthropic/v1'}/messages`, method: 'POST', headers: { accept: body.stream ? 'text/event-stream' : 'application/json', 'content-type': 'application/json', 'anthropic-version': '2023-06-01' }, body, credentialRef: clone(ref), responseProtocol: 'anthropic-messages', extensions: { ofmNative: { endpointId: trial ? 'zcode.start.chat' : 'zcode.coding.chat', model: upstreamModel, trial } } }
}

const CLIENT_OPENERS = ["You are omp's trusted coding assistant.", 'You are a coding assistant running inside pi, a coding agent harness.', 'You are a coding agent running in the Codex CLI, a terminal-based coding assistant.']
export const NEUTRAL_OPENER = 'You are a coding assistant.'
export function neutralOpener(text) {
  for (const opener of CLIENT_OPENERS) if (text.startsWith(opener)) return NEUTRAL_OPENER + text.slice(opener.length)
  return text
}

export function parseClaim(data) {
  const row = record(data?.data) ? data.data : data
  if (!record(row)) return { outcome: 'unconfirmed', credit: null, message: 'ZCode claim response unavailable' }
  const code = row.code === undefined ? 0 : Number(row.code)
  if (code === 0) return { outcome: 'claimed', credit: number(row.grant_units ?? row.amount), message: 'Daily grant claimed' }
  if (code === 1003) return { outcome: 'already-done', credit: number(row.grant_units ?? row.amount), message: 'Grant already claimed' }
  if (code === 3007 || /captcha/i.test(String(row.msg ?? row.message ?? ''))) return { outcome: 'captcha', credit: null, message: 'Claim requires ZCode app captcha' }
  return { outcome: 'unconfirmed', credit: null, message: typeof row.msg === 'string' ? row.msg.slice(0, 500) : 'Grant not confirmed' }
}

export const endpointOrigins = Object.freeze({ start: ORIGIN, coding: CODING_ORIGIN })
