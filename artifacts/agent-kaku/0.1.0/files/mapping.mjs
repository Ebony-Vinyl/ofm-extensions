import { copy, fail, errorCode, exact, owns, localId, routeId, checkScope, abortCheck, gatewayOf, identityProperties, modelIdSchema } from './common.mjs'

export const ID = 'agent-kaku'
export const VERSION = '0.1.0'
export const AGENT_ID = 'kaku'
export const LABEL = 'Kaku'
export const ACTIVATION = 'reopen-overlay-or-next-command'
export const HOST_CONTRACT = 'ofm-kaku-configuration/1'
export const PERMISSION = 'kaku.configure'
export const credentialBindings = Object.freeze([Object.freeze({ target: 'configuration', name: 'api_key', secret: 'gatewayKey', prefix: '' })])
const rolesSchema = { type: 'object', properties: { simple: modelIdSchema, deep: modelIdSchema, memory: modelIdSchema }, required: ['simple', 'deep'], additionalProperties: false }
export const inputSchema = { anyOf: [
  { type: 'null' },
  { type: 'object', properties: { ...identityProperties, action: { enum: ['connect'] }, roles: rolesSchema }, required: ['action', 'roles'], additionalProperties: false },
  { type: 'object', properties: { ...identityProperties, action: { enum: ['restore', 'status'] } }, required: ['action'], additionalProperties: false },
] }
export function checkInput(value, { requireRequest = false, accountRef } = {}) {
  const code = errorCode('INPUT_INVALID')
  exact(value, ['requestId', 'action', 'roles', 'accountRef'], code)
  if (!['connect', 'restore', 'status'].includes(value.action)) fail(code)
  if ((requireRequest || owns(value, 'requestId')) && !localId(value.requestId)) fail(code)
  checkScope(value.accountRef, accountRef)
  if (value.action === 'connect') {
    exact(value.roles, ['simple', 'deep', 'memory'], code)
    if (!routeId(value.roles.simple) || !routeId(value.roles.deep) || owns(value.roles, 'memory') && !routeId(value.roles.memory)) fail(code)
  } else if (owns(value, 'roles')) fail(code)
  return copy(value)
}
export function configurationPlan(input, context = {}) {
  const checked = checkInput(input, context), connected = checked.action === 'connect'
  return {
    action: checked.action, targetId: AGENT_ID, format: 'toml', configLocation: '~/.config/kaku/assistant.toml',
    managedKeys: ['auth_type', 'api_key', 'base_url', 'model', 'chat_model', 'memory_curator_model', 'fast_model'],
    restorePolicy: 'restore-original-managed-values-preserve-user-edits',
    set: connected ? { auth_type: 'api_key', model: checked.roles.simple, chat_model: checked.roles.deep, ...(checked.roles.memory ? { memory_curator_model: checked.roles.memory } : {}) } : {},
    remove: connected ? ['fast_model'] : [],
    restoreWhenOmitted: connected && !checked.roles.memory ? ['memory_curator_model'] : [],
  }
}
export function prepareRequest(input, context = {}) {
  abortCheck(context.signal)
  const checked = checkInput(input, { requireRequest: true, accountRef: context.accountRef })
  const body = configurationPlan(checked, { accountRef: context.accountRef })
  const gateway = checked.action === 'connect' ? gatewayOf(context.gateway) : null
  if (gateway) body.set.base_url = gateway.baseUrl
  return { requestId: checked.requestId, transport: 'host', url: 'ofm-host://kaku/configuration', method: checked.action === 'status' ? 'GET' : 'PATCH', body, responseProtocol: HOST_CONTRACT, credentialRef: gateway?.credentialRef ?? null }
}
