const ERROR_PREFIX = 'KAKU'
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
