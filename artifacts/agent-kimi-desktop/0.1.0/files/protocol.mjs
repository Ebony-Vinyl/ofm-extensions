export const ID = "agent-kimi-desktop"
export const VERSION = "0.1.0"
export const APP = "kimi-desktop"
const PREFIX = "KIMI_DESKTOP"
export const ACTIVATION = "idle-native-work-runtime"
export const HOST_CONTRACT = "ofm-kimi-desktop-configuration/1"
const EXTRA_INPUTS = ["secondaryModel", "modelOptions"]
const MODEL_REQUIRED = true
const TARGETS = [{"path": "~/.config/magpie-kimi/connection.json", "format": "json", "role": "managed-connection"}]
export const credentialBindings = [{"target": "configuration", "name": "gateway.key", "secret": "gatewayKey", "prefix": ""}]
export const descriptor = {"id": "kimi-desktop", "name": "Kimi desktop Work", "description": "Plan Kimi desktop Work gateway configuration only; authorized native host application and restoration are required.", "tools": [], "hooks": [], "permissions": ["kimi-desktop.configure"], "sessionEvents": true, "inputSchema": {"anyOf": [{"type": "null"}, {"type": "object", "properties": {"requestId": {"type": "string", "minLength": 1, "maxLength": 128}, "action": {"enum": ["connect", "disconnect", "status"]}, "model": {"type": "object", "properties": {"id": {"type": "string", "minLength": 1, "maxLength": 512}, "name": {"type": "string"}, "context": {}, "output": {}, "images": {}, "efforts": {"type": "array", "items": {"type": "string"}, "maxItems": 128}, "defaultEffort": {"type": "string"}, "tools": {"type": "boolean"}}, "required": ["id"], "additionalProperties": false}, "models": {"type": "array", "items": {"type": "object", "properties": {"id": {"type": "string", "minLength": 1, "maxLength": 512}, "name": {"type": "string"}, "context": {}, "output": {}, "images": {}, "efforts": {"type": "array", "items": {"type": "string"}, "maxItems": 128}, "defaultEffort": {"type": "string"}, "tools": {"type": "boolean"}}, "required": ["id"], "additionalProperties": false}, "maxItems": 4096}, "accountRef": {"type": "object", "properties": {"packageId": {"type": "string"}, "providerId": {"type": "string"}, "accountId": {"type": "string"}}, "required": ["packageId", "providerId", "accountId"], "additionalProperties": false}, "secondaryModel": {"type": ["string", "null"]}, "modelOptions": {"type": "object", "properties": {"primary": {"type": "object", "properties": {"reasoningEffort": {"type": "string"}, "contextTokens": {"type": ["integer", "null"], "minimum": 1}}, "additionalProperties": false}, "secondary": {"type": "object", "properties": {"reasoningEffort": {"type": "string"}, "contextTokens": {"type": ["integer", "null"], "minimum": 1}}, "additionalProperties": false}}, "additionalProperties": false}}, "required": ["requestId", "action"], "additionalProperties": false}]}}
export const application = {"id": "kimi-desktop", "name": "Kimi desktop Work", "bin": null, "dir": "~/.config/magpie-kimi", "config": "~/.config/magpie-kimi/connection.json", "base": "gateway.url", "format": "json", "model": "model", "launch": {"binary": null, "args": [], "execute": false}}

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
    if (Array.isArray(node)) {
      const proto = Object.getPrototypeOf(node)
      if (!Array.isArray(proto) || Object.getOwnPropertyDescriptor(proto, 'constructor')?.value?.name !== 'Array') fail(suffix)
      const keys = Object.getOwnPropertyNames(node)
      if (keys.length !== node.length + 1 || keys.some(key => key !== 'length' && (!/^(0|[1-9][0-9]*)$/.test(key) || Number(key) >= node.length))) fail(suffix)
    }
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
const safeIdentifier = value => !['__proto__','constructor','prototype'].includes(value)
const modelFields = ['tools','id', 'name', 'context', 'output', 'images', 'efforts', 'defaultEffort']
function checkModel(value) {
  exact(value, modelFields, 'INPUT_INVALID')
  if (!text(value.id) || !safeIdentifier(value.id) || value.name !== undefined && !text(value.name, 256)) fail('INPUT_INVALID')
  if (value.efforts !== undefined && (!Array.isArray(value.efforts) || value.efforts.length > 128 || value.efforts.some(e => !text(e, 32)))) fail('INPUT_INVALID')
  if (value.defaultEffort !== undefined && !text(value.defaultEffort, 32)) fail('INPUT_INVALID')
}
export function checkInput(value) {
  exact(value, ['requestId', 'action', 'model', 'models', ...EXTRA_INPUTS, 'accountRef'], 'INPUT_INVALID')
  if (!isId(value.requestId) || !['connect', 'disconnect', 'status'].includes(value.action)) fail('INPUT_INVALID')
  if (value.action === 'connect') {
    if (MODEL_REQUIRED || value.model !== undefined) checkModel(value.model)
    if (value.models !== undefined) {
      if (!Array.isArray(value.models) || value.models.length > 4096) fail('INPUT_INVALID')
      value.models.forEach(checkModel)
    }
  } else if (['model', 'models', ...EXTRA_INPUTS].some(key => owns(value, key))) fail('INPUT_INVALID')
  if (value.eco !== undefined && !['on','off'].includes(value.eco)) fail('INPUT_INVALID')
  return copy(value)
}
const capacity = value => Number.isSafeInteger(value) && value > 0 && value <= 4294967295 ? value : null
function facts(value) {
  const out = { id: value.id }
  if (value.name) out.name = value.name
  if (typeof value.tools === 'boolean') out.tools = value.tools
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
  if (!['127.0.0.1','[::1]'].includes(url.hostname)) fail('GATEWAY_INVALID')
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
    patches: [], launch: copy(application.launch), transaction: { idempotencyKey: input.requestId, compareRevision: true, privateJournal: true, conflictPolicy: 'refuse-managed-edits' },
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
  if (event.type === 'session-end') return { agentId: APP, status: 'observed', disconnect: false, applied: false }
  if (event.type !== 'session-start') return { agentId: APP, status: 'ignored', event: event.type, applied: false }
  if (!plain(event.payload) || !owns(event.payload, 'input')) fail('EVENT_INVALID')
  if (event.payload.input === null) return { agentId: APP, status: 'needs-input', applied: false }
  return { agentId: APP, status: 'host-required', applied: false, requiredPort: HOST_CONTRACT, plan: configurationPlan(event.payload.input, context) }
}
export function receiptOf(value, expectedAction) {
  exact(value, ['action', 'revision', 'changed'], 'RESPONSE_INVALID')
  if (!['connect', 'disconnect', 'status'].includes(value.action) || !isId(value.revision) || typeof value.changed !== 'boolean' || value.action === 'status' && value.changed || expectedAction !== undefined && value.action !== expectedAction) fail('RESPONSE_INVALID')
  return copy(value)
}
const publicSuffixes = new Set(['CATALOG_INVALID','RUNTIME_UNSUPPORTED','INPUT_INVALID', 'ACCOUNT_SCOPE', 'GATEWAY_INVALID', 'SNAPSHOT_INVALID', 'RESPONSE_INVALID', 'RESPONSE_INCOMPLETE', 'PERMISSION_DENIED', 'CONCURRENT_EDIT', 'RECOVERY_CONFLICT', 'NOT_INSTALLED', 'CLOSED', 'BUSY'])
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


export function runtimeFamily(runner) {
  const type=runner?.kernel?.agentKernel
  return type==='kimi-code-v2'?'v2':type==='kimi-code'?'legacy':'unknown'
}
function kimiOptions(value,model) {
  exact(value,['reasoningEffort','contextTokens'],'INPUT_INVALID')
  const effort=value.reasoningEffort??'',tokens=value.contextTokens??null
  if(typeof effort!=='string'||effort!==''&&!(model.efforts??[]).includes(effort))fail('INPUT_INVALID')
  if(tokens!==null&&(capacity(tokens)===null||capacity(model.context)===null||tokens>model.context))fail('INPUT_INVALID')
  return {model:model.id,reasoningEffort:effort,contextTokens:tokens}
}
function kimiPolicy(plan) {
  plan.nativeIntegration={status:'NOT_READY',requiredPort:HOST_CONTRACT,surface:'Work-only',requiresIdle:true,secondaryEnabled:false,writeNativeModelPools:false,requiresAuthenticatedProfiles:true,requiresReloadAcknowledgements:true,restoreRecordedHistoricalObligations:true,countTokensRequired:false}
  plan.restorePolicy='restore-owned-work-address-and-confirmed-role-registration'
}
function configure(plan,input,snapshot,gateway) {
  kimiPolicy(plan)
  if(!/^[^/]+\/[^/].*$/.test(input.model.id))fail('INPUT_INVALID')
  const catalog=new Map(catalogOf(input,true).map(row=>[row.id,row]))
  const set={enabled:true,model:input.model.id,...(gateway?{'gateway.url':gateway.v1}:{})}
  if(owns(input,'secondaryModel')) {
    if(input.secondaryModel!==null&&(!text(input.secondaryModel)||!catalog.has(input.secondaryModel)))fail('INPUT_INVALID')
    set.secondaryModel=input.secondaryModel
    if(input.secondaryModel!==null) {
      if(runtimeFamily(snapshot.base?.runner)!=='v2')fail('RUNTIME_UNSUPPORTED')
      plan.nativeIntegration.secondaryEnabled=true
    }
  }
  if(input.modelOptions!==undefined) {
    exact(input.modelOptions,['primary','secondary'],'INPUT_INVALID')
    set.modelOptions={}
    for(const role of Object.keys(input.modelOptions)) {
      const id=role==='primary'?input.model.id:input.secondaryModel
      if(!id||!catalog.has(id))fail('INPUT_INVALID')
      set.modelOptions[role]=kimiOptions(input.modelOptions[role],catalog.get(id))
      if(set.modelOptions[role].contextTokens!==null)plan.nativeIntegration.countTokensRequired=true
    }
  }
  plan.patches=[{target:application.config,format:'json',managedKeys:Object.keys(set),privateManagedKeys:['gateway.key'],set}]
}
function disconnected(plan) {kimiPolicy(plan)}
