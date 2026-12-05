export const ID = 'agent-tianshu-harness'
export const VERSION = '0.1.0'
export const AGENT_ID = 'tianshu'
export const HOST_CONTRACT = 'tianshu-configuration/1'
export const PERMISSION = 'tianshu.configure'
export const credentialBindings = Object.freeze([Object.freeze({ target: 'configuration', name: 'managed-provider-key', secret: 'gatewayKey', prefix: '' })])
const modelSchema = { type: 'object', properties: { id: { type: 'string', minLength: 1 }, context: { type: 'integer' }, output: { type: 'integer' }, images: { type: 'boolean' }, efforts: { type: 'array', items: { type: 'string' } }, pricing: { type: 'object' }, status: { type: 'string' }, deprecationNote: { type: 'string' } }, required: ['id'], additionalProperties: false }
export const inputSchema = { anyOf: [{ type: 'null' }, { type: 'object', properties: { requestId: { type: 'string', minLength: 1 }, action: { enum: ['connect', 'restore', 'status'] }, selectedModel: { type: 'string', minLength: 1 }, models: { type: 'array', maxItems: 1024, items: modelSchema } }, required: ['action'], additionalProperties: false }] }
export const descriptor = Object.freeze({ id: AGENT_ID, name: '天枢 Tianshu Harness', description: 'Plan Tianshu 4.1.54+ model channels and reversible configuration updates. External writes require an authorized native configuration port; the isolated agent does not edit local files.', tools: Object.freeze([]), hooks: Object.freeze([]), permissions: Object.freeze([PERMISSION]), sessionEvents: true, inputSchema })
export const modelsOf = () => []
export const usageOf = () => ({ requests: null, inputTokens: null, outputTokens: null, source: 'not-provided' })
export function fail(code) { throw Object.assign(new Error(code), { code }) }
export const copy = value => structuredClone(value)
const object = value => value !== null && typeof value === 'object' && !Array.isArray(value)
const owns = (value, key) => Object.hasOwn(value, key)
const cleanText = (value, max = 512) => typeof value === 'string' && value.length > 0 && value.length <= max && value === value.trim() && !/[\u0000-\u001f\u007f]/.test(value)
const localId = value => typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(value)
const ownedChannel = value => typeof value === 'string' && /^[a-z0-9][a-z0-9-]*-ofm$/.test(value)
function exact(value, keys, code) { if (!object(value) || Object.keys(value).some(key => !keys.includes(key))) fail(code) }
function jsonSafe(value, code, depth = 0, budget = { left: 50000 }) {
  if (--budget.left < 0 || depth > 32) fail(code)
  if (value === null || typeof value === 'boolean' || typeof value === 'string' || typeof value === 'number' && Number.isFinite(value)) return
  if (Array.isArray(value)) { for (const item of value) jsonSafe(item, code, depth + 1, budget); return }
  if (!object(value) || Object.prototype.toString.call(value) !== '[object Object]') fail(code)
  for (const key of Object.keys(value)) {
    if (['__proto__', 'constructor', 'prototype', 'apikey', 'gatewaykey', 'authorization', 'cookie', 'secrets', 'access_token', 'refresh_token'].includes(key.toLowerCase())) fail(code)
    jsonSafe(value[key], code, depth + 1, budget)
  }
}
const canonical = value => JSON.stringify(value, (_key, item) => object(item) ? Object.fromEntries(Object.keys(item).sort().map(key => [key, item[key]])) : item)
const equal = (a, b) => canonical(a) === canonical(b)
export function abortCheck(signal) { if (signal?.aborted) fail('CANCELLED') }
export async function waitFor(value, signal) {
  const promise = Promise.resolve(value)
  // Observe a supplied promise even if cancellation has already won.
  promise.catch(() => {})
  abortCheck(signal)
  if (!signal) return promise
  let cancel
  try {
    return await Promise.race([promise, new Promise((_resolve, reject) => {
      cancel = () => reject(Object.assign(new Error('CANCELLED'), { code: 'CANCELLED' }))
      signal.addEventListener('abort', cancel, { once: true })
      if (signal.aborted) cancel()
    })])
  } finally { if (cancel) signal.removeEventListener('abort', cancel) }
}
export function checkInput(value) {
  exact(value, ['requestId', 'action', 'models', 'selectedModel'], 'TIANSHU_INPUT_INVALID')
  jsonSafe(value, 'TIANSHU_INPUT_INVALID')
  if (!['connect', 'restore', 'status'].includes(value.action) || value.requestId !== undefined && !localId(value.requestId)) fail('TIANSHU_INPUT_INVALID')
  if (value.action !== 'connect' && (owns(value, 'models') || owns(value, 'selectedModel'))) fail('TIANSHU_INPUT_INVALID')
  if (value.selectedModel !== undefined && !cleanText(value.selectedModel)) fail('TIANSHU_INPUT_INVALID')
  if (value.models !== undefined && (!Array.isArray(value.models) || value.models.length > 1024)) fail('TIANSHU_INPUT_INVALID')
  return value
}
export function channelFor(id) {
  const split = String(id).indexOf('/')
  if (split <= 0 || split === id.length - 1) return 'auto-ofm'
  const prefix = id.slice(0, split).toLowerCase()
  const safe = prefix.replace(/[^a-z0-9-]/g, '-').replace(/-+/g, '-').replace(/^-|-$/g, '').slice(0, 96)
  return !safe || prefix === 'auto' ? 'auto-ofm' : safe + '-ofm'
}
const positive = value => Number.isSafeInteger(value) && value > 0 ? value : null
function convertedModel(value) {
  exact(value, ['id', 'context', 'output', 'images', 'efforts', 'pricing', 'status', 'deprecationNote'], 'TIANSHU_INPUT_INVALID')
  if (!cleanText(value.id)) fail('TIANSHU_INPUT_INVALID')
  const model = { id: value.id }, context = positive(value.context), output = positive(value.output)
  if (context) model.contextWindow = context
  if (output) model.maxTokens = context ? Math.min(context, output) : output
  if (value.images === true) model.supportsVision = true
  if (value.efforts !== undefined && (!Array.isArray(value.efforts) || value.efforts.length > 32 || !value.efforts.every(item => cleanText(item, 64)))) fail('TIANSHU_INPUT_INVALID')
  const levels = [...new Set(value.efforts ?? [])]
  if (levels.length) {
    const aliases = {}
    if (levels.includes('minimal') && !levels.includes('low')) aliases.low = 'minimal'
    if (levels.includes('xhigh') && !levels.includes('max')) aliases.max = 'xhigh'
    model.capabilities = { effortFormat: 'reasoning_effort', effortLevels: levels, reasoningSplit: true, ...(Object.keys(aliases).length ? { effortCap: aliases } : {}) }
  }
  if (value.pricing !== undefined) {
    exact(value.pricing, ['prompt', 'completion', 'input_cache_read', 'input_cache_write'], 'TIANSHU_INPUT_INVALID')
    const prices = {}
    for (const [input, outputKey] of [['prompt', 'input'], ['completion', 'output'], ['input_cache_read', 'cacheRead'], ['input_cache_write', 'cacheWrite']]) {
      const raw = value.pricing[input], n = typeof raw === 'string' && raw.trim() ? Number(raw) : raw
      if (typeof n === 'number' && Number.isFinite(n) && n >= 0 && Number.isFinite(n * 1000000)) prices[outputKey] = Number((n * 1000000).toPrecision(12))
    }
    if (Object.keys(prices).length) model.pricing = prices
  }
  if (value.status === 'deprecated') { model.deprecated = true; if (cleanText(value.deprecationNote, 1024)) model.deprecationNote = value.deprecationNote }
  return model
}
export function catalogOf(input = {}) {
  const catalog = { providers: {}, channelKeys: [], defaultProvider: 'auto-ofm', defaultModel: null }
  if (input.models !== undefined && (!Array.isArray(input.models) || input.models.length > 1024)) fail('TIANSHU_INPUT_INVALID')
  jsonSafe(input, 'TIANSHU_INPUT_INVALID')
  if (input.selectedModel !== undefined && !cleanText(input.selectedModel)) fail('TIANSHU_INPUT_INVALID')
  const seen = new Set()
  for (const raw of input.models ?? []) {
    const model = convertedModel(raw)
    if (seen.has(model.id)) continue
    seen.add(model.id)
    const key = channelFor(model.id)
    if (!owns(catalog.providers, key)) { catalog.channelKeys.push(key); catalog.providers[key] = { name: key, protocol: 'openai', userSaved: true, models: [] } }
    catalog.providers[key].models.push(model)
  }
  if (input.selectedModel && !seen.has(input.selectedModel)) {
    const key = channelFor(input.selectedModel)
    if (!owns(catalog.providers, key)) { catalog.channelKeys.push(key); catalog.providers[key] = { name: key, protocol: 'openai', userSaved: true, models: [] } }
    catalog.providers[key].models.push({ id: input.selectedModel })
  }
  if (!catalog.channelKeys.length) { catalog.channelKeys.push('auto-ofm'); catalog.providers['auto-ofm'] = { name: 'auto-ofm', protocol: 'openai', userSaved: true, models: [] } }
  const chosen = input.selectedModel ?? catalog.providers[catalog.channelKeys[0]].models[0]?.id
  catalog.defaultProvider = chosen ? channelFor(chosen) : catalog.channelKeys[0]
  catalog.defaultModel = chosen ? catalog.defaultProvider + ':' + chosen : null
  for (const provider of Object.values(catalog.providers)) if (provider.models.some(model => model.capabilities)) provider.capabilities = { effortFormat: 'reasoning_effort', reasoningSplit: true }
  return catalog
}
function privateHost(host) {
  host = host.toLowerCase().replace(/^\[|\]$/g, '').replace(/\.$/, '')
  if (host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local')) return true
  if (host.includes(':')) {
    if (host.startsWith('::ffff:')) {
      const pair = host.slice(7).split(':')
      if (pair.length === 2 && pair.every(part => /^[a-f0-9]{1,4}$/.test(part))) {
        const high = parseInt(pair[0], 16), low = parseInt(pair[1], 16)
        return privateHost([high >> 8, high & 255, low >> 8, low & 255].join('.'))
      }
    }
    return host === '::' || host === '::1' || /^(?:fc|fd)/.test(host) || /^fe[89ab]/.test(host)
  }
  const bytes = host.split('.').map(Number)
  if (bytes.length !== 4 || bytes.some(n => !Number.isInteger(n) || n < 0 || n > 255)) return false
  return [0, 10, 127].includes(bytes[0]) || bytes[0] === 100 && bytes[1] >= 64 && bytes[1] <= 127 || bytes[0] === 172 && bytes[1] >= 16 && bytes[1] <= 31 || bytes[0] === 192 && bytes[1] === 168 || bytes[0] === 169 && bytes[1] === 254
}
export function gatewayOf(value) {
  exact(value, ['baseUrl', 'credentialRef'], 'TIANSHU_GATEWAY_INVALID')
  if (!cleanText(value.baseUrl, 2048) || !localId(value.credentialRef)) fail('TIANSHU_GATEWAY_INVALID')
  let parsed
  try { parsed = new URL(value.baseUrl) } catch { fail('TIANSHU_GATEWAY_INVALID') }
  if (!['http:', 'https:'].includes(parsed.protocol) || parsed.username || parsed.password || parsed.search || parsed.hash || !/^\/v1\/?$/.test(parsed.pathname)) fail('TIANSHU_GATEWAY_INVALID')
  return { baseUrl: parsed.origin + '/v1', credentialRef: value.credentialRef, ...(privateHost(parsed.hostname) ? { endpointNetworkPolicy: { origin: parsed.origin, allowPrivateNetwork: true } } : {}) }
}
function validateLedger(ledger) {
  if (ledger === null) return
  const code = 'TIANSHU_SNAPSHOT_INVALID'
  exact(ledger, ['version', 'providers', 'cache', 'defaults', 'sections', 'selection', 'credentialRef'], code)
  if (ledger.version !== 1 || !object(ledger.providers) || !object(ledger.cache) || !object(ledger.defaults) || !object(ledger.sections) || !object(ledger.selection) || !localId(ledger.credentialRef)) fail(code)
  for (const entries of [ledger.providers, ledger.cache]) for (const [key, saved] of Object.entries(entries)) {
    if (!ownedChannel(key)) fail(code)
    exact(saved, ['exists', 'value'], code)
    if (typeof saved.exists !== 'boolean' || saved.exists !== owns(saved, 'value')) fail(code)
  }
  if (!equal(Object.keys(ledger.providers).sort(), Object.keys(ledger.cache).sort())) fail(code)
  exact(ledger.defaults, ['provider', 'model'], code)
  for (const saved of Object.values(ledger.defaults)) { exact(saved, ['exists', 'value'], code); if (typeof saved.exists !== 'boolean' || saved.exists !== owns(saved, 'value')) fail(code) }
  if (!ledger.defaults.provider || !ledger.defaults.model) fail(code)
  exact(ledger.sections, ['provider', 'providers', 'agent'], code)
  if (!['provider', 'providers', 'agent'].every(key => typeof ledger.sections[key] === 'boolean')) fail(code)
  exact(ledger.selection, ['provider', 'model'], code)
  if (!ownedChannel(ledger.selection.provider) || ledger.selection.model !== null && !cleanText(ledger.selection.model, 640)) fail(code)
}
export function snapshotOf(value) {
  const code = 'TIANSHU_SNAPSHOT_INVALID'
  exact(value, ['revision', 'targets'], code); jsonSafe(value, code)
  if (!localId(value.revision) || !Array.isArray(value.targets) || value.targets.length > 32) fail(code)
  const ids = new Set()
  for (const target of value.targets) {
    exact(target, ['id', 'config', 'providerKeys', 'ledger', 'changed'], code)
    if (!localId(target.id) || ids.has(target.id) || !object(target.config) || target.providerKeys !== null && !object(target.providerKeys)) fail(code)
    ids.add(target.id)
    const config = target.config
    if (owns(config, 'provider') && !object(config.provider) || owns(config, 'agent') && !object(config.agent) || config.provider && owns(config.provider, 'providers') && !object(config.provider.providers) || target.providerKeys && owns(target.providerKeys, 'providers') && !object(target.providerKeys.providers)) fail(code)
    validateLedger(target.ledger)
  }
  return copy(value)
}
const savedAt = (map, key) => owns(map, key) ? { exists: true, value: copy(map[key]) } : { exists: false }
function restoreAt(map, key, saved) { if (saved.exists) map[key] = copy(saved.value); else delete map[key] }
function normalizedModels(models) {
  if (!Array.isArray(models)) return null
  return models.map(model => {
    if (!object(model) || !cleanText(model.id)) return null
    const match = model.id.toLowerCase().match(/(\d+)\s*([km])(?=$|[-_.\s@:])/)
    const inferred = match && Number(match[1]) > 0 && Number(match[1]) <= 4096 ? Number(match[1]) * (match[2] === 'k' ? 1024 : 1048576) : null
    const context = positive(model.contextWindow) ?? inferred ?? 524288
    return { ...model, contextWindow: context, maxTokens: Math.min(positive(model.maxTokens) ?? 65536, context) }
  })
}
function matchingProvider(live, desired) {
  if (!object(live) || live.keyRef !== desired.name) return false
  for (const key of ['name', 'baseUrl', 'protocol', 'endpointNetworkPolicy', 'capabilities']) if (!equal(live[key], desired[key])) return false
  return equal(normalizedModels(live.models), normalizedModels(desired.models))
}
function matchingCache(entries, desired) {
  if (entries === undefined) return true
  if (!Array.isArray(entries)) return false
  const pool = [], seen = new Set()
  for (const row of entries) {
    if (!object(row) || row.keyRef !== desired.name || !Array.isArray(row.models)) return false
    for (const model of row.models) { if (!object(model) || !cleanText(model.id)) return false; if (!seen.has(model.id)) { pool.push(model); seen.add(model.id) } }
  }
  return equal(normalizedModels(pool), normalizedModels(desired.models))
}
function reconcile(target, catalog, gateway) {
  const before = copy(target), config = target.config, old = target.ledger
  const ledger = old ?? { version: 1, providers: {}, cache: {}, defaults: { provider: savedAt(config.provider ?? {}, 'default'), model: savedAt(config.agent ?? {}, 'defaultModel') }, sections: { provider: !owns(config, 'provider'), providers: !owns(config.provider ?? {}, 'providers'), agent: !owns(config, 'agent') }, selection: { provider: catalog.defaultProvider, model: catalog.defaultModel }, credentialRef: gateway.credentialRef }
  config.provider ??= {}; config.provider.providers ??= {}
  const providers = config.provider.providers, cache = target.providerKeys?.providers
  const oldKeys = Object.keys(ledger.providers)
  for (const key of oldKeys) if (!owns(catalog.providers, key)) {
    restoreAt(providers, key, ledger.providers[key]); if (cache) restoreAt(cache, key, ledger.cache[key])
    delete ledger.providers[key]; delete ledger.cache[key]
  }
  for (const key of catalog.channelKeys) {
    if (!owns(ledger.providers, key)) { ledger.providers[key] = savedAt(providers, key); ledger.cache[key] = savedAt(cache ?? {}, key) }
    const desired = { ...copy(catalog.providers[key]), baseUrl: gateway.baseUrl, keyRef: key, ...(gateway.endpointNetworkPolicy ? { endpointNetworkPolicy: copy(gateway.endpointNetworkPolicy) } : {}) }
    if (old?.credentialRef !== gateway.credentialRef || !matchingProvider(providers[key], desired) || !matchingCache(cache?.[key], desired)) {
      providers[key] = desired
      if (cache) delete cache[key]
    }
  }
  const selectedChanged = !old || old.selection.provider !== catalog.defaultProvider || old.selection.model !== catalog.defaultModel
  const currentModel = config.agent?.defaultModel
  const removedModel = typeof currentModel === 'string' && [...oldKeys, ...catalog.channelKeys].some(key => currentModel.startsWith(key + ':') && !catalog.providers[key]?.models.some(model => currentModel === key + ':' + model.id))
  const brokenProvider = !cleanText(config.provider.default) || oldKeys.includes(config.provider.default) && !owns(catalog.providers, config.provider.default)
  if (selectedChanged || brokenProvider || removedModel) config.provider.default = catalog.defaultProvider
  if (catalog.defaultModel && (selectedChanged || removedModel || currentModel === undefined)) { config.agent ??= {}; config.agent.defaultModel = catalog.defaultModel }
  else if (!catalog.defaultModel && config.agent && removedModel) restoreAt(config.agent, 'defaultModel', ledger.defaults.model)
  ledger.selection = { provider: catalog.defaultProvider, model: catalog.defaultModel }; ledger.credentialRef = gateway.credentialRef
  target.ledger = ledger
  target.changed = !equal({ config: before.config, providerKeys: before.providerKeys, ledger: before.ledger }, { config: target.config, providerKeys: target.providerKeys, ledger: target.ledger })
  return target
}
function restoreTarget(target) {
  const before = copy(target), ledger = target.ledger
  if (!ledger) return { ...target, changed: false }
  const providers = target.config.provider?.providers, cache = target.providerKeys?.providers, keys = Object.keys(ledger.providers)
  if (providers) for (const key of keys) restoreAt(providers, key, ledger.providers[key])
  if (cache) for (const key of keys) restoreAt(cache, key, ledger.cache[key])
  if (target.config.provider && keys.includes(target.config.provider.default)) restoreAt(target.config.provider, 'default', ledger.defaults.provider)
  if (target.config.agent && keys.some(key => String(target.config.agent.defaultModel).startsWith(key + ':'))) restoreAt(target.config.agent, 'defaultModel', ledger.defaults.model)
  if (ledger.sections.agent && target.config.agent && !Object.keys(target.config.agent).length) delete target.config.agent
  if (ledger.sections.providers && providers && !Object.keys(providers).length) delete target.config.provider.providers
  if (ledger.sections.provider && target.config.provider && !Object.keys(target.config.provider).length) delete target.config.provider
  target.ledger = null
  target.changed = !equal(before.config, target.config) || !equal(before.providerKeys, target.providerKeys) || before.ledger !== null
  return target
}
export function prepareRequest(input, context = {}) {
  checkInput(input)
  if (!localId(input.requestId)) fail('TIANSHU_INPUT_INVALID')
  const snapshot = snapshotOf(context.snapshot)
  if (!snapshot.targets.length && input.action === 'connect') fail('TIANSHU_NOT_INSTALLED')
  const gateway = input.action === 'connect' ? gatewayOf(context.gateway) : null
  const catalog = gateway ? catalogOf(input) : null
  const targets = snapshot.targets.map(target => input.action === 'connect' ? reconcile(target, catalog, gateway) : input.action === 'restore' ? restoreTarget(target) : target)
  return { requestId: input.requestId, transport: 'host', url: 'ofm-host://tianshu/configuration', method: input.action === 'status' ? 'GET' : 'PATCH', body: { action: input.action, expectedRevision: snapshot.revision, targets }, responseProtocol: HOST_CONTRACT, credentialRef: gateway?.credentialRef ?? null }
}
export async function onSessionEvent(event, context = {}) {
  abortCheck(context.signal)
  if (!object(event) || !localId(event.sessionId) || !cleanText(event.type, 64) || !owns(event, 'payload')) fail('TIANSHU_EVENT_INVALID')
  if (event.type === 'session-start') {
    if (event.payload?.input == null) return { agentId: AGENT_ID, status: 'needs-input', applied: false }
    const input = checkInput(event.payload.input)
    return { agentId: AGENT_ID, status: 'host-required', action: input.action, applied: false, requiredPort: HOST_CONTRACT, ...(input.action === 'connect' ? { catalog: catalogOf(input) } : {}) }
  }
  if (event.type === 'session-end') return { agentId: AGENT_ID, status: 'observed', event: event.type, disconnect: false }
  return { agentId: AGENT_ID, status: 'ignored', event: event.type }
}
const publicErrors = new Set(['CANCELLED', 'TIANSHU_PERMISSION_DENIED', 'TIANSHU_CONCURRENT_EDIT', 'TIANSHU_RECOVERY_CONFLICT', 'TIANSHU_LOCKED', 'TIANSHU_RESPONSE_INVALID', 'TIANSHU_CLOSED', 'TIANSHU_INPUT_INVALID', 'TIANSHU_SNAPSHOT_INVALID', 'TIANSHU_GATEWAY_INVALID', 'TIANSHU_NOT_INSTALLED', 'TIANSHU_BUSY'])
export const safeCode = error => publicErrors.has(error?.code) ? error.code : 'TIANSHU_HOST_FAILED'
export function receiptOf(value) {
  const code = 'TIANSHU_RESPONSE_INVALID'
  exact(value, ['state', 'revision', 'targets'], code); jsonSafe(value, code)
  if (!['connected', 'disconnected'].includes(value.state) || !localId(value.revision) || !Array.isArray(value.targets) || value.targets.length > 32) fail(code)
  const ids = new Set()
  for (const row of value.targets) {
    exact(row, ['id', 'status'], code)
    if (!localId(row.id) || ids.has(row.id) || !['synced', 'up_to_date', 'restored', 'idle'].includes(row.status)) fail(code)
    ids.add(row.id)
  }
  return copy(value)
}
/** Synthetic receipt events, not Tianshu token streaming or native tool events. */
export async function* responseEvents(source, { signal } = {}) {
  const result = Promise.resolve(source); result.catch(() => {})
  yield { type: 'start' }
  try {
    const receipt = receiptOf(await waitFor(result, signal))
    for (const row of receipt.targets) { abortCheck(signal); yield { type: 'target', targetId: row.id, status: row.status } }
    abortCheck(signal)
    yield { type: 'finish', state: receipt.state, revision: receipt.revision }
  } catch (error) {
    const code = signal?.aborted ? 'CANCELLED' : safeCode(error)
    if (code === 'CANCELLED') yield { type: 'cancelled', code }
    else yield { type: 'error', error: { code, message: code } }
  }
}
