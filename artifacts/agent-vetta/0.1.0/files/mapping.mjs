import { copy, fail, errorCode, exact, owns, localId, routeId, clean, checkScope, abortCheck, gatewayOf, identityProperties, modelIdSchema, modelSchema, validateModels, reasoningLevels, knownLimits } from './common.mjs'

export const ID = 'agent-vetta'
export const VERSION = '0.1.0'
export const AGENT_ID = 'vetta'
export const LABEL = 'Vetta'
export const ACTIVATION = 'application-model-picker'
export const HOST_CONTRACT = 'ofm-vetta-configuration/1'
export const PERMISSION = 'vetta.configure'
export const credentialBindings = Object.freeze([Object.freeze({ target: 'configuration', name: 'providers.ofm.apiKey', secret: 'gatewayKey', prefix: '' })])
export const inputSchema = { anyOf: [
  { type: 'null' },
  { type: 'object', properties: { ...identityProperties, action: { enum: ['connect'] }, models: { type: 'array', minItems: 1, maxItems: 1024, items: modelSchema }, decisionModels: { type: 'array', maxItems: 1024, items: { type: 'object', properties: { id: modelIdSchema, name: { type: 'string', minLength: 1, maxLength: 512 }, group: { type: 'boolean' } }, required: ['id', 'group'], additionalProperties: false } } }, required: ['action', 'models'], additionalProperties: false },
  { type: 'object', properties: { ...identityProperties, action: { enum: ['restore', 'status'] } }, required: ['action'], additionalProperties: false },
] }
export function checkInput(value, { requireRequest = false, accountRef } = {}) {
  const code = errorCode('INPUT_INVALID')
  exact(value, ['requestId', 'action', 'models', 'decisionModels', 'accountRef'], code)
  if (!['connect', 'restore', 'status'].includes(value.action)) fail(code)
  if ((requireRequest || owns(value, 'requestId')) && !localId(value.requestId)) fail(code)
  checkScope(value.accountRef, accountRef)
  if (value.action === 'connect') {
    validateModels(value.models)
    if (owns(value, 'decisionModels')) {
      if (!Array.isArray(value.decisionModels) || value.decisionModels.length > 1024) fail(code)
      for (const group of value.decisionModels) {
        exact(group, ['id', 'name', 'group'], code)
        if (!routeId(group.id) || typeof group.group !== 'boolean' || owns(group, 'name') && !clean(group.name, 512)) fail(code)
      }
    }
  } else if (owns(value, 'models') || owns(value, 'decisionModels')) fail(code)
  return copy(value)
}
function catalogEntry(model) {
  const levels = reasoningLevels(model)
  const entry = { id: model.id, name: model.name ?? model.id, input: model.images === true ? ['text', 'image'] : ['text'], reasoning: levels.length > 0, ...knownLimits(model, 'contextWindow', 'maxTokens') }
  if (levels.length) entry.reasoningLevels = levels
  const price = model.pricing
  if (price?.prompt != null && price.completion != null) {
    entry.cost = { input: price.prompt * 1000000, output: price.completion * 1000000 }
    if (price.input_cache_read != null) entry.cost.cacheRead = price.input_cache_read * 1000000
    if (price.input_cache_write != null) entry.cost.cacheWrite = price.input_cache_write * 1000000
  }
  return entry
}
export function configurationPlan(input, context = {}) {
  const checked = checkInput(input, context)
  const plan = { action: checked.action, targetId: AGENT_ID, format: 'json', configLocation: '~/.vetta/agent/models.json', managedKeys: ['providers.ofm'], restorePolicy: 'restore-owned-provider-unit-preserve-user-edits', set: {} }
  if (checked.action === 'connect') {
    const models = checked.models.map(catalogEntry), seen = new Set(models.map(model => model.id))
    for (const group of checked.decisionModels ?? []) {
      if (!group.group || seen.has(group.id)) continue
      seen.add(group.id)
      models.push({ id: group.id, name: group.name ?? group.id, input: ['text'], reasoning: false })
    }
    // Compatibility ownership tag recognized by Vetta 0.6.27+; no Magpie runtime.
    plan.set['providers.ofm'] = { source: 'magpie', displayName: 'OFM', api: 'openai-completions', headers: { 'User-Agent': 'Vetta' }, models }
  }
  return plan
}
export function prepareRequest(input, context = {}) {
  abortCheck(context.signal)
  const checked = checkInput(input, { requireRequest: true, accountRef: context.accountRef })
  const body = configurationPlan(checked, { accountRef: context.accountRef })
  const gateway = checked.action === 'connect' ? gatewayOf(context.gateway) : null
  if (gateway) body.set['providers.ofm'].baseUrl = gateway.baseUrl
  return { requestId: checked.requestId, transport: 'host', url: 'ofm-host://vetta/configuration', method: checked.action === 'status' ? 'GET' : 'PATCH', body, responseProtocol: HOST_CONTRACT, credentialRef: gateway?.credentialRef ?? null }
}
