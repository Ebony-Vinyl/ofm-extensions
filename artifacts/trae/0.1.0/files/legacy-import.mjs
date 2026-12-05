import { createHash } from 'node:crypto'
import { descriptor } from './protocol.mjs'
const fail = code => { throw Object.assign(new Error(code), { code }) }
export const legacyMappings = [{ sourceKind: 'accounts', provider: 'trae', packageId: 'trae', providerId: 'trae-cn' }]
const text = value => typeof value === 'string' && value.length > 0 && value.length <= 64000 && !/[\u0000-\u001f\u007f]/.test(value) ? value : fail('TRAE_LEGACY_CREDENTIAL_INCOMPLETE')
// Old OFM's Trae product uses fixed trae.cn endpoints and persisted uid.
export function prepareLegacyImport(input, { signal, scope = input?.target } = {}) {
  if (signal?.aborted) fail('CANCELLED')
  if (input?.sourceKind !== 'accounts' || input.provider !== 'trae' || input.account?.provider !== 'trae' || scope && (scope.packageId !== 'trae' || scope.providerId !== 'trae-cn')) fail('TRAE_LEGACY_SCOPE_DENIED')
  let raw
  try { if (typeof input.credentialRaw !== 'string' || Buffer.byteLength(input.credentialRaw) > 192 * 1024) fail('TRAE_LEGACY_CREDENTIAL_INVALID'); raw = JSON.parse(input.credentialRaw) } catch { fail('TRAE_LEGACY_CREDENTIAL_INVALID') }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) fail('TRAE_LEGACY_CREDENTIAL_INVALID')
  if (raw.region !== undefined && raw.region !== 'CN') fail('TRAE_LEGACY_REGION_REVIEW_REQUIRED')
  const value = { token: text(raw.access_token), refreshToken: text(raw.refresh_token), userId: text(raw.uid), region: 'CN', enterprise: typeof raw.enterprise_id === 'string' && raw.enterprise_id.length > 0 }
  const methodId = 'trae-cn-import'
  if (!descriptor('trae-cn').authMethods.some(row => row.id === methodId)) fail('TRAE_LEGACY_METHOD_UNAVAILABLE')
  return { kind: 'auth-input', value, methodId, identity: createHash('sha256').update(JSON.stringify(['trae-cn', raw.uid])).digest('hex') }
}
