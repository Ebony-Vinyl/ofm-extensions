const ERROR_PREFIX = "VETTA"
export const copy = value => structuredClone(value)
export function fail(code) { throw Object.assign(new Error(code), { code }) }
export const errorCode = suffix => ERROR_PREFIX + '_' + suffix
export const record = value => value !== null && typeof value === 'object' && !Array.isArray(value) && Object.prototype.toString.call(value) === '[object Object]'
export const owns = (value, key) => Object.hasOwn(value, key)
export const localId = value => typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(value)
export const clean = (value, max) => typeof value === 'string' && value.length > 0 && value.length <= max && value === value.trim() && !/[\u0000-\u001f\u007f]/.test(value)
export const routeId = value => clean(value, 512) && /^[A-Za-z0-9][A-Za-z0-9._:@/+\-]*$/.test(value) && !value.includes('..') && !value.includes('//') && !value.endsWith('/')
export function exact(value, keys, code) {
  if (!record(value) || Object.keys(value).some(key => !keys.includes(key))) fail(code)
}
export function abortCheck(signal) { if (signal?.aborted) fail('CANCELLED') }
export async function waitFor(value, signal) {
  const pending = Promise.resolve(value)
  pending.catch(() => {})
  abortCheck(signal)
  if (!signal) return pending
  let cancel
  try {
    return await Promise.race([pending, new Promise((_resolve, reject) => {
      cancel = () => reject(Object.assign(new Error('CANCELLED'), { code: 'CANCELLED' }))
      signal.addEventListener('abort', cancel, { once: true })
      if (signal.aborted) cancel()
    })])
  } finally { if (cancel) signal.removeEventListener('abort', cancel) }
}
function accountOf(value) {
  const code = errorCode('ACCOUNT_SCOPE')
  exact(value, ['packageId', 'providerId', 'accountId'], code)
  if (!['packageId', 'providerId', 'accountId'].every(key => localId(value[key]))) fail(code)
  return copy(value)
}
export function checkScope(supplied, trusted) {
  const owner = trusted == null ? null : accountOf(trusted)
  if (supplied !== undefined) {
    const requested = accountOf(supplied)
    if (!owner || ['packageId', 'providerId', 'accountId'].some(key => requested[key] !== owner[key])) fail(errorCode('ACCOUNT_SCOPE'))
  }
  return owner
}
export function gatewayOf(value) {
  const code = errorCode('GATEWAY_INVALID')
  exact(value, ['baseUrl', 'credentialRef'], code)
  if (!clean(value.baseUrl, 2048) || !localId(value.credentialRef)) fail(code)
  let parsed
  try { parsed = new URL(value.baseUrl) } catch { fail(code) }
  if (parsed.username || parsed.password || parsed.search || parsed.hash || !/^\/v1\/?$/.test(parsed.pathname)) fail(code)
  const loopback = ['localhost', '127.0.0.1', '[::1]'].includes(parsed.hostname)
  if (parsed.protocol !== 'https:' && !(parsed.protocol === 'http:' && loopback)) fail(code)
  return { baseUrl: parsed.origin + '/v1', credentialRef: value.credentialRef }
}
export const accountSchema = { type: 'object', properties: { packageId: { type: 'string' }, providerId: { type: 'string' }, accountId: { type: 'string' } }, required: ['packageId', 'providerId', 'accountId'], additionalProperties: false }
export const identityProperties = { requestId: { type: 'string', minLength: 1, maxLength: 128 }, accountRef: accountSchema }
export const modelIdSchema = { type: 'string', minLength: 1, maxLength: 512 }
const nullableNumber = { anyOf: [{ type: 'number', minimum: 0 }, { type: 'null' }] }
export const modelSchema = { type: 'object', required: ['id'], additionalProperties: false, properties: {
  id: modelIdSchema, name: { type: 'string', minLength: 1, maxLength: 512 },
  images: { anyOf: [{ type: 'boolean' }, { type: 'null' }] }, tools: { anyOf: [{ type: 'boolean' }, { type: 'null' }] },
  context: nullableNumber, output: nullableNumber, efforts: { type: 'array', maxItems: 32, uniqueItems: true, items: { type: 'string', minLength: 1, maxLength: 64 } },
  pricing: { type: 'object', additionalProperties: false, properties: { prompt: nullableNumber, completion: nullableNumber, input_cache_read: nullableNumber, input_cache_write: nullableNumber } },
} }
export function validateModels(value) {
  const code = errorCode('INPUT_INVALID')
  if (!Array.isArray(value) || !value.length || value.length > 1024) fail(code)
  const ids = new Set()
  for (const model of value) {
    exact(model, ['id', 'name', 'images', 'tools', 'context', 'output', 'efforts', 'pricing'], code)
    if (!routeId(model.id) || ids.has(model.id)) fail(code)
    ids.add(model.id)
    if (owns(model, 'name') && !clean(model.name, 512)) fail(code)
    for (const key of ['images', 'tools']) if (owns(model, key) && model[key] !== null && typeof model[key] !== 'boolean') fail(code)
    for (const key of ['context', 'output']) if (owns(model, key) && model[key] !== null && (!Number.isSafeInteger(model[key]) || model[key] <= 0)) fail(code)
    if (owns(model, 'efforts') && (!Array.isArray(model.efforts) || model.efforts.length > 32 || new Set(model.efforts).size !== model.efforts.length || model.efforts.some(effort => !clean(effort, 64) || !/^[a-z][a-z0-9-]*$/.test(effort)))) fail(code)
    if (owns(model, 'pricing')) {
      exact(model.pricing, ['prompt', 'completion', 'input_cache_read', 'input_cache_write'], code)
      for (const value of Object.values(model.pricing)) if (value !== null && (typeof value !== 'number' || !Number.isFinite(value * 1000000) || value < 0)) fail(code)
    }
  }
}
export function reasoningLevels(model) { return (model.efforts ?? []).filter(level => !['none', 'off'].includes(level)) }
export function knownLimits(model, contextKey, outputKey) {
  const result = {}
  if (model.context != null) result[contextKey] = model.context
  if (model.output != null) result[outputKey] = model.context == null ? model.output : Math.min(model.output, model.context)
  return result
}
