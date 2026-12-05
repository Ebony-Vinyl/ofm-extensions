export const ID = "agent-cowork"
export const VERSION = "0.1.0"
export const APP = "cowork"
const PREFIX = "COWORK"
export const ACTIVATION = "restart-or-new-session"
export const HOST_CONTRACT = "ofm-" + APP + "-configuration/1"
const TARGETS = [{"path": "~/.codely/ide-settings.json", "format": "json", "role": "selection"}, {"path": "~/.codely/settings.json", "format": "json", "role": "model-store"}]
export const credentialBindings = [{"target": "provider-record", "name": "customModelProviders[id=magpie].apiKey", "secret": "gatewayKey", "prefix": ""}]
export const descriptor = {"id": "cowork", "name": "Tuanjie Cowork", "description": "Plan Tuanjie Cowork configuration without writing files or executing an application. Applying or restoring changes requires an authorized native configuration port.", "tools": [], "hooks": [], "permissions": ["cowork.configure"], "sessionEvents": true, "inputSchema": {"anyOf": [{"type": "null"}, {"type": "object", "properties": {"requestId": {"type": "string", "minLength": 1, "maxLength": 128}, "action": {"enum": ["connect", "disconnect", "status"]}, "model": {"type": "object", "properties": {"id": {"type": "string", "minLength": 1, "maxLength": 512}, "name": {"type": "string"}, "context": {}, "output": {}, "images": {}, "efforts": {"type": "array", "items": {"type": "string"}, "maxItems": 128}, "defaultEffort": {"type": "string"}}, "required": ["id"], "additionalProperties": false}, "models": {"type": "array", "items": {"type": "object", "properties": {"id": {"type": "string", "minLength": 1, "maxLength": 512}, "name": {"type": "string"}, "context": {}, "output": {}, "images": {}, "efforts": {"type": "array", "items": {"type": "string"}, "maxItems": 128}, "defaultEffort": {"type": "string"}}, "required": ["id"], "additionalProperties": false}, "maxItems": 4096}, "accountRef": {"type": "object", "properties": {"packageId": {"type": "string"}, "providerId": {"type": "string"}, "accountId": {"type": "string"}}, "required": ["packageId", "providerId", "accountId"], "additionalProperties": false}, "prune": {"type": "boolean"}}, "required": ["requestId", "action"], "additionalProperties": false}]}}

export const copy = value => structuredClone(value)
export function fail(suffix) { const code = suffix === 'CANCELLED' ? suffix : PREFIX + '_' + suffix; throw Object.assign(new Error(code), { code }) }
const owns = (value, key) => Object.hasOwn(value, key)
const isId = value => typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9._:@+-]{0,127}$/.test(value)
const text = (value, max = 512) => typeof value === 'string' && value.length > 0 && value.length <= max && value === value.trim() && !/[\u0000-\u001f\u007f]/.test(value)
function plain(value) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false
  const proto = Object.getPrototypeOf(value)
  return proto === null || Object.getPrototypeOf(proto) === null && Object.getOwnPropertyDescriptor(proto, 'constructor')?.value?.name === 'Object'
}
/** Reject accessors, custom prototypes and pollution keys before reading values. */
export function safeData(value, suffix = 'INPUT_INVALID') {
  let count = 0
  function visit(node, depth) {
    if (++count > 100000 || depth > 24) fail(suffix)
    if (node === null || ['string', 'boolean', 'undefined'].includes(typeof node)) return
    if (typeof node === 'number' && Number.isFinite(node)) return
    if (typeof node !== 'object' || !Array.isArray(node) && !plain(node)) fail(suffix)
    if (Object.getOwnPropertySymbols(node).length) fail(suffix)
    for (const key of Object.getOwnPropertyNames(node)) {
      if (Array.isArray(node) && key === 'length') continue
      const d = Object.getOwnPropertyDescriptor(node, key)
      if (['__proto__', 'constructor', 'prototype'].includes(key) || !owns(d, 'value')) fail(suffix)
      visit(d.value, depth + 1)
    }
  }
  visit(value, 0)
  return value
}
function exact(value, keys, suffix) {
  safeData(value, suffix)
  if (!plain(value) || Object.keys(value).some(key => !keys.includes(key))) fail(suffix)
}
export function validateConfig(value) { if (value === undefined) return; exact(value, [], 'CONFIG_INVALID') }
export function accountOf(input, context = {}) {
  const keys = ['packageId', 'providerId', 'accountId'], owner = context.accountRef
  exact(owner, keys, 'ACCOUNT_SCOPE')
  if (!keys.every(key => isId(owner[key]))) fail('ACCOUNT_SCOPE')
  if (input?.accountRef !== undefined) {
    exact(input.accountRef, keys, 'ACCOUNT_SCOPE')
    if (!keys.every(key => input.accountRef[key] === owner[key])) fail('ACCOUNT_SCOPE')
  }
  return copy(owner)
}
const modelFields = ['id', 'name', 'context', 'output', 'images', 'efforts', 'defaultEffort']
function checkModel(value) {
  exact(value, modelFields, 'INPUT_INVALID')
  if (!text(value.id) || value.name !== undefined && !text(value.name, 256)) fail('INPUT_INVALID')
  if (value.efforts !== undefined && (!Array.isArray(value.efforts) || value.efforts.length > 128 || value.efforts.some(e => !text(e, 32)))) fail('INPUT_INVALID')
  if (value.defaultEffort !== undefined && !text(value.defaultEffort, 32)) fail('INPUT_INVALID')
}
export function checkInput(value) {
  exact(value, ['requestId', 'action', 'model', 'models', ...(APP === 'cowork' ? ['prune'] : []), 'accountRef'], 'INPUT_INVALID')
  if (!isId(value.requestId) || !['connect', 'disconnect', 'status'].includes(value.action)) fail('INPUT_INVALID')
  if (value.action === 'connect') {
    if (APP !== 'pi-desktop-app' || value.model !== undefined) checkModel(value.model)
    if (value.models !== undefined) {
      if (!Array.isArray(value.models) || value.models.length > 4096) fail('INPUT_INVALID')
      value.models.forEach(checkModel)
    }
    if (value.prune !== undefined && typeof value.prune !== 'boolean') fail('INPUT_INVALID')
  } else if (['model', 'models', 'prune'].some(key => owns(value, key))) fail('INPUT_INVALID')
  return copy(value)
}
const capacity = value => Number.isSafeInteger(value) && value > 0 && value <= 4294967295 ? value : null
function facts(value) {
  const out = { id: value.id }
  if (value.name) out.name = value.name
  if (capacity(value.context) !== null) out.context = value.context
  if (capacity(value.output) !== null) out.output = value.output
  if (typeof value.images === 'boolean') out.images = value.images
  if (value.efforts) out.efforts = [...new Set(value.efforts)]
  if (value.defaultEffort) out.defaultEffort = value.defaultEffort
  return out
}
function catalogOf(input, addSelected = false) {
  const entries = new Map()
  for (const row of input.models ?? []) if (!entries.has(row.id)) entries.set(row.id, facts(row))
  if (addSelected && input.model && !entries.has(input.model.id)) entries.set(input.model.id, facts(input.model))
  return [...entries.values()]
}
function snapshotOf(value = {}) {
  exact(value, ['base', 'store', 'seeded', 'selected'], 'SNAPSHOT_INVALID')
  // Native snapshots are public projections, never raw credential-bearing files.
  function noSecrets(node) {
    if (!node || typeof node !== 'object') return
    for (const [key, child] of Object.entries(node)) {
      if (/^(?:api[_-]?key|gatewayKey|token|secret|password)$/i.test(key)) fail('SNAPSHOT_INVALID')
      noSecrets(child)
    }
  }
  noSecrets(value)
  return copy(value)
}
export function gatewayOf(value) {
  exact(value, ['baseUrl', 'credentialRef'], 'GATEWAY_INVALID')
  if (!text(value.baseUrl, 2048) || /\s/.test(value.baseUrl) || !isId(value.credentialRef)) fail('GATEWAY_INVALID')
  let url; try { url = new URL(value.baseUrl) } catch { fail('GATEWAY_INVALID') }
  if (url.username || url.password || url.search || url.hash || !/^\/v1\/?$/.test(url.pathname)) fail('GATEWAY_INVALID')
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname))) fail('GATEWAY_INVALID')
  return { origin: url.origin, v1: url.origin + '/v1', credentialRef: value.credentialRef }
}
export function abortCheck(signal) { if (signal?.aborted) fail('CANCELLED') }
export async function interruptible(work, signal) {
  const pending = Promise.resolve(work); pending.catch(() => {})
  abortCheck(signal)
  if (!signal) return pending
  let listener
  try {
    return await Promise.race([pending, new Promise((_resolve, reject) => {
      listener = () => reject(Object.assign(new Error('CANCELLED'), { code: 'CANCELLED' }))
      signal.addEventListener('abort', listener, { once: true }); if (signal.aborted) listener()
    })])
  } finally { if (listener) signal.removeEventListener('abort', listener) }
}
export function configurationPlan(value, context = {}, gateway = null) {
  const input = checkInput(value); accountOf(input, context)
  const snapshot = snapshotOf(context.snapshot)
  const plan = {
    action: input.action, targetId: APP, targets: copy(TARGETS), activation: ACTIVATION,
    restorePolicy: 'restore-original-managed-values', preserveUnrelated: true,
    patches: [], transaction: { idempotencyKey: input.requestId, compareRevision: true, privateJournal: true, conflictPolicy: 'refuse-managed-edits' },
  }
  if (input.action === 'connect') configure(plan, input, snapshot, gateway)
  else disconnected(plan, input, snapshot)
  return plan
}
export function prepareRequest(value, context = {}) {
  abortCheck(context.signal)
  const input = checkInput(value)
  accountOf(input, context)
  const gateway = input.action === 'connect' ? gatewayOf(context.gateway) : null
  return {
    requestId: input.requestId, transport: 'host', url: 'ofm-host://' + APP + '/configuration',
    method: input.action === 'status' ? 'GET' : 'PATCH', body: configurationPlan(input, context, gateway),
    responseProtocol: HOST_CONTRACT, credentialRef: gateway?.credentialRef ?? null,
  }
}
export async function onSessionEvent(event, context = {}) {
  abortCheck(context.signal); safeData(event, 'EVENT_INVALID')
  if (!plain(event) || !isId(event.sessionId) || !text(event.type, 64) || !owns(event, 'payload')) fail('EVENT_INVALID')
  accountOf(event, context)
  if (event.type === 'session-end') return { agentId: APP, status: 'observed', disconnect: false }
  if (event.type !== 'session-start') return { agentId: APP, status: 'ignored', event: event.type }
  if (!plain(event.payload) || !owns(event.payload, 'input')) fail('EVENT_INVALID')
  if (event.payload.input === null) return { agentId: APP, status: 'needs-input', applied: false }
  return { agentId: APP, status: 'host-required', applied: false, requiredPort: HOST_CONTRACT, plan: configurationPlan(event.payload.input, context) }
}
export function receiptOf(value, expectedAction) {
  exact(value, ['action', 'revision', 'changed'], 'RESPONSE_INVALID')
  if (!['connect', 'disconnect', 'status'].includes(value.action) || !isId(value.revision) || typeof value.changed !== 'boolean' || value.action === 'status' && value.changed || expectedAction !== undefined && value.action !== expectedAction) fail('RESPONSE_INVALID')
  return copy(value)
}
const publicSuffixes = new Set(['INPUT_INVALID', 'ACCOUNT_SCOPE', 'GATEWAY_INVALID', 'SNAPSHOT_INVALID', 'RESPONSE_INVALID', 'RESPONSE_INCOMPLETE', 'PERMISSION_DENIED', 'CONCURRENT_EDIT', 'RECOVERY_CONFLICT', 'NOT_INSTALLED', 'CLOSED', 'BUSY'])
export function publicError(error) {
  if (error?.code === 'CANCELLED') return 'CANCELLED'
  const suffix = typeof error?.code === 'string' && error.code.startsWith(PREFIX + '_') ? error.code.slice(PREFIX.length + 1) : ''
  return publicSuffixes.has(suffix) ? suffix : 'HOST_FAILED'
}
/** This is a bounded native receipt protocol, not an application token stream. */
export async function* responseEvents(source, { signal } = {}) {
  yield { type: 'start' }
  let iterator
  try {
    const resolved = await interruptible(source, signal)
    iterator = resolved?.[Symbol.asyncIterator]?.() ?? (typeof resolved !== 'string' ? resolved?.[Symbol.iterator]?.() : null)
    if (!iterator || typeof iterator.next !== 'function') fail('RESPONSE_INVALID')
    const decoder = new TextDecoder('utf-8', { fatal: true })
    let pending = '', terminal = null, chunks = 0
    function accept(packet) {
      safeData(packet, 'RESPONSE_INVALID')
      if (packet?.type === 'error') fail(publicError(packet))
      exact(packet, ['type', 'action', 'revision', 'changed'], 'RESPONSE_INVALID')
      if (packet.type !== 'finish' || terminal) fail('RESPONSE_INVALID')
      const { type: _type, ...value } = packet
      terminal = receiptOf(value)
    }
    function line(value) { let packet; try { packet = JSON.parse(value) } catch { fail('RESPONSE_INVALID') }; accept(packet) }
    for (;;) {
      const next = await interruptible(iterator.next(), signal)
      if (!next || typeof next.done !== 'boolean') fail('RESPONSE_INVALID')
      if (next.done) break
      if (++chunks > 1024) fail('RESPONSE_INVALID')
      if (typeof next.value === 'string' || ArrayBuffer.isView(next.value)) {
        pending += typeof next.value === 'string' ? decoder.decode() + next.value : decoder.decode(next.value, { stream: true })
        if (pending.length > 65536) fail('RESPONSE_INVALID')
        const rows = pending.split('\n'); pending = rows.pop()
        for (const row of rows) if (row.trim()) line(row)
      } else {
        if ((pending + decoder.decode()).trim()) fail('RESPONSE_INVALID')
        pending = ''; accept(next.value)
      }
    }
    pending += decoder.decode(); if (pending.trim()) line(pending)
    abortCheck(signal)
    if (!terminal) fail('RESPONSE_INCOMPLETE')
    yield { type: 'finish', ...terminal }
  } catch (error) {
    const suffix = signal?.aborted ? 'CANCELLED' : error?.name === 'TypeError' ? 'RESPONSE_INVALID' : publicError(error)
    const code = suffix === 'CANCELLED' ? suffix : PREFIX + '_' + suffix
    yield suffix === 'CANCELLED' ? { type: 'cancelled', code } : { type: 'error', error: { code, message: code } }
  } finally {
    if (iterator?.return) { try { Promise.resolve(iterator.return()).catch(() => {}) } catch {} }
  }
}
export const modelsOf = () => []
export const usageOf = () => ({ state: 'unknown', used: null, limit: null, remaining: null })

function storeOf(store = {}) {
  safeData(store, 'SNAPSHOT_INVALID')
  if (!plain(store) || ['customModels', 'customModelProviders'].some(key => owns(store, key) && !Array.isArray(store[key]))) fail('SNAPSHOT_INVALID')
  if ((store.customModels?.length ?? 0) > 8192 || (store.customModelProviders?.length ?? 0) > 4096) fail('SNAPSHOT_INVALID')
  for (const row of store.customModels ?? []) if (!plain(row) || !text(row.id) || !text(row.model) || !text(row.providerId) || row.displayName !== undefined && !text(row.displayName)) fail('SNAPSHOT_INVALID')
  for (const row of store.customModelProviders ?? []) if (!plain(row) || !text(row.id)) fail('SNAPSHOT_INVALID')
  return copy(store)
}
function recordedOf(seeded) {
  if (!Array.isArray(seeded) || seeded.length > 8192 || seeded.some(id => !text(id))) fail('SNAPSHOT_INVALID')
  return new Set(seeded)
}
function reasoning(model) {
  const choices = [...new Set(model.efforts ?? [])]
  if (!choices.length) return null
  const fallback = choices.filter(x => x !== 'none').at(-1) ?? choices[0]
  const preferred = choices.includes(model.defaultEffort) ? model.defaultEffort : choices.includes('medium') ? 'medium' : choices.includes('high') ? 'high' : fallback
  return { default: preferred, options: choices }
}
export function coworkModel(model) {
  checkModel(model)
  const row = { id: 'magpie:' + model.id, model: model.id, providerId: 'magpie', displayName: model.id, authType: 'openai', roles: ['model'], wireApi: 'chat' }
  if (capacity(model.context) !== null) row.contextLength = model.context
  if (typeof model.images === 'boolean') row.supportsMultimodal = model.images
  const thinking = reasoning(model); if (thinking) row.extras = { thinkingEfforts: thinking }
  return row
}
export function reconcileCatalog(value, models, seeded = [], options = {}) {
  const store = storeOf(value), recorded = recordedOf(seeded)
  if (!Array.isArray(models) || models.length > 4096) fail('SNAPSHOT_INVALID')
  models.forEach(checkModel); safeData(options, 'SNAPSHOT_INVALID')
  const catalog = new Map(models.map(m => [m.id, m])), kept = [], pruned = [], held = [], added = [], renamed = []
  for (const row of store.customModels ?? []) {
    const owned = row.providerId === 'magpie' && recorded.has(row.id)
    const selected = [row.id, row.model, row.displayName].includes(options.selected)
    if (owned && !catalog.has(row.model) && !selected) {
      if (options.prune === true) { pruned.push(row.id); continue }
      held.push(row.id)
    }
    const next = copy(row)
    if (owned) {
      if (next.displayName !== next.model) { renamed.push({ from: next.displayName ?? next.model, to: next.model }); next.displayName = next.model }
      if (catalog.has(next.model) && (next.extras === undefined || plain(next.extras))) {
        const extra = { ...(next.extras ?? {}) }; delete extra.thinkingEfforts
        const thinking = reasoning(catalog.get(next.model)); if (thinking) extra.thinkingEfforts = thinking
        if (Object.keys(extra).length) next.extras = extra; else delete next.extras
      }
    }
    kept.push(next)
  }
  const present = new Set(kept.map(row => row.model))
  for (const model of catalog.values()) if (!present.has(model.id)) {
    const row = coworkModel(model)
    if (kept.some(existing => existing.id === row.id)) fail('SNAPSHOT_INVALID')
    present.add(model.id); kept.push(row); added.push(row.id); recorded.add(row.id)
  }
  for (const id of pruned) recorded.delete(id)
  return { models: kept, seeded: [...recorded], added, pruned, held, renamed }
}
export function removeRecorded(value, seeded = []) {
  const store = storeOf(value), recorded = recordedOf(seeded)
  const models = (store.customModels ?? []).filter(row => !(row.providerId === 'magpie' && recorded.has(row.id)))
  const providerUsed = models.some(row => row.providerId === 'magpie')
  return { models, providers: (store.customModelProviders ?? []).filter(row => providerUsed || row.id !== 'magpie') }
}
function configure(plan, input, snapshot, gateway) {
  const store = storeOf(snapshot.store), seeded = owns(snapshot, 'seeded') ? snapshot.seeded : []
  if (snapshot.selected !== undefined && snapshot.selected !== null && !text(snapshot.selected)) fail('SNAPSHOT_INVALID')
  const update = reconcileCatalog(store, catalogOf(input, true), seeded, { selected: snapshot.selected, prune: input.prune === true })
  const chosen = update.models.find(row => row.displayName === input.model.id) ?? update.models.find(row => row.model === input.model.id)
  if (!chosen) fail('SNAPSHOT_INVALID')
  const provider = { id: 'magpie', name: 'magpie', authType: 'openai' }
  if (gateway) provider.baseUrl = gateway.v1
  const providers = [...(store.customModelProviders ?? []).filter(row => row.id !== 'magpie'), provider]
  plan.patches = [
    { target: TARGETS[0].path, format: 'json', set: { defaultChatModelTitle: chosen.displayName ?? chosen.model }, managedKeys: ['defaultChatModelTitle'] },
    { target: TARGETS[1].path, format: 'json', set: { customModels: update.models, customModelProviders: providers }, managedKeys: ['recorded-customModels', 'customModelProviders[id=magpie]'], preservePrivateProviderFields: true, ownership: { seeded: update.seeded, added: update.added, pruned: update.pruned, held: update.held } },
  ]
  coworkPolicy(plan)
  plan.catalogWarnings = { held: update.held, titleUsesDisplayName: true, reasoningPicker: 'Cowork-2.1.6-stable-ignores-extras' }
}
function coworkPolicy(plan) {
  plan.transaction.multiFile = true
  plan.transaction.selectionMustBeReadable = true
  plan.transaction.recordPolicy = 'never-infer-entry-ownership-from-provider-or-address'
  plan.restorePolicy = 'restore-title-and-remove-only-recorded-models-preserve-used-provider'
  plan.platform = 'win32'; plan.applicationMustBeClosed = true
}
function disconnected(plan, input, snapshot) {
  coworkPolicy(plan)
  if (input.action === 'disconnect' && snapshot.store !== undefined) plan.cleanup = removeRecorded(snapshot.store, snapshot.seeded)
}
