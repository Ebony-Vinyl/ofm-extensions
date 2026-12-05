import { copy, fail, errorCode, exact, owns, localId, routeId, checkScope, abortCheck, gatewayOf, identityProperties, modelIdSchema, modelSchema, validateModels, reasoningLevels, knownLimits } from './common.mjs'

export const ID = 'agent-plugin-pink'
export const VERSION = '0.1.0'
export const AGENT_ID = 'pink'
export const LABEL = 'PinK'
export const ACTIVATION = 'application-reload-may-be-required'
export const HOST_CONTRACT = 'ofm-pink-configuration/1'
export const PERMISSION = 'pink.configure'
export const credentialBindings = Object.freeze([Object.freeze({ target: 'configuration', name: 'group.models.*.requestHeaders.Authorization', secret: 'gatewayKey', prefix: 'Bearer ' })])
export const inputSchema = { anyOf: [
  { type: 'null' },
  { type: 'object', properties: { ...identityProperties, action: { enum: ['connect'] }, models: { type: 'array', minItems: 1, maxItems: 1024, items: modelSchema }, selectedModel: modelIdSchema, profileIds: { type: 'array', minItems: 1, maxItems: 128, uniqueItems: true, items: { type: 'string', minLength: 1, maxLength: 128 } } }, required: ['action', 'models'], additionalProperties: false },
  { type: 'object', properties: { ...identityProperties, action: { enum: ['restore', 'status'] } }, required: ['action'], additionalProperties: false },
] }
export function checkInput(value, { requireRequest = false, accountRef } = {}) {
  const code = errorCode('INPUT_INVALID')
  exact(value, ['requestId', 'action', 'models', 'selectedModel', 'profileIds', 'accountRef'], code)
  if (!['connect', 'restore', 'status'].includes(value.action)) fail(code)
  if ((requireRequest || owns(value, 'requestId')) && !localId(value.requestId)) fail(code)
  checkScope(value.accountRef, accountRef)
  if (value.action === 'connect') {
    validateModels(value.models)
    if (owns(value, 'selectedModel') && (!routeId(value.selectedModel) || !value.models.some(model => model.id === value.selectedModel))) fail(code)
    if (owns(value, 'profileIds') && (!Array.isArray(value.profileIds) || !value.profileIds.length || value.profileIds.length > 128 || new Set(value.profileIds).size !== value.profileIds.length || value.profileIds.some(id => !localId(id) || id.includes('..') || id.includes(':')))) fail(code)
  } else if (['models', 'selectedModel', 'profileIds'].some(key => owns(value, key))) fail(code)
  return copy(value)
}
function catalogEntry(model) {
  const levels = reasoningLevels(model)
  return {
    id: model.id, name: model.name ?? model.id, toolCalling: model.tools === true, vision: model.images === true,
    ...knownLimits(model, 'contextWindow', 'maxOutputTokens'),
    ...(levels.length ? { supportsReasoningEffort: levels, reasoningEffortFormat: 'chat-completions' } : {}),
  }
}
export function configurationPlan(input, context = {}) {
  const checked = checkInput(input, context)
  const plan = {
    action: checked.action, targetId: AGENT_ID, format: 'jsonc', configLocation: 'native-discovery:pink-registered-profiles',
    targetFiles: ['chatLanguageModels.json', 'settings.json'],
    managedKeys: ['model-group:OFM (PinK)', 'chat.defaultModel'], restorePolicy: 'restore-owned-profile-fields-preserve-user-edits', set: {},
  }
  if (checked.action === 'connect') {
    plan.profileSelection = { ids: checked.profileIds ?? null, registeredOnly: true, followInheritance: true, deduplicateTargets: true }
    plan.group = { name: 'OFM (PinK)', vendor: 'customendpoint', apiType: 'chat-completions', models: checked.models.map(catalogEntry) }
    if (checked.selectedModel) plan.set['chat.defaultModel'] = checked.selectedModel
  }
  return plan
}
export function prepareRequest(input, context = {}) {
  abortCheck(context.signal)
  const checked = checkInput(input, { requireRequest: true, accountRef: context.accountRef })
  const body = configurationPlan(checked, { accountRef: context.accountRef })
  const gateway = checked.action === 'connect' ? gatewayOf(context.gateway) : null
  if (gateway) for (const model of body.group.models) model.url = gateway.baseUrl + '/chat/completions'
  return { requestId: checked.requestId, transport: 'host', url: 'ofm-host://pink/configuration', method: checked.action === 'status' ? 'GET' : 'PATCH', body, responseProtocol: HOST_CONTRACT, credentialRef: gateway?.credentialRef ?? null }
}
