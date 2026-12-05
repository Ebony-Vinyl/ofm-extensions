import { createHash } from 'node:crypto'
import { descriptor } from './protocol.mjs'
const fail = code => { throw Object.assign(new Error(code), { code }) }
export const legacyMappings = [{ sourceKind: 'accounts', provider: 'qoder', packageId: 'qoder', providerId: 'qoder' }, { sourceKind: 'accounts', provider: 'qodercn', packageId: 'qoder', providerId: 'qoder-cn' }]
const text = value => typeof value === 'string' && value.length > 0 && value.length <= 64000 && !/[\u0000-\u001f\u007f]/.test(value) ? value : fail('QODER_LEGACY_CREDENTIAL_INCOMPLETE')
// Old OFM buildQoderCredential stored access_token/refresh_token/uid/machine_id.
// The existing explicit import adapter remains the validation/refresh authority.
export function prepareLegacyImport(input, { signal, scope = input?.target } = {}) {
  if (signal?.aborted) fail('CANCELLED')
  const mapping = legacyMappings.find(row => row.sourceKind === input?.sourceKind && row.provider === input?.provider)
  if (!mapping || input.account?.provider !== input.provider || scope && (scope.packageId !== mapping.packageId || scope.providerId !== mapping.providerId)) fail('QODER_LEGACY_SCOPE_DENIED')
  let raw
  try { if (typeof input.credentialRaw !== 'string' || Buffer.byteLength(input.credentialRaw) > 192 * 1024) fail('QODER_LEGACY_CREDENTIAL_INVALID'); raw = JSON.parse(input.credentialRaw) } catch { fail('QODER_LEGACY_CREDENTIAL_INVALID') }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) fail('QODER_LEGACY_CREDENTIAL_INVALID')
  const value = { token: text(raw.access_token), refreshToken: text(raw.refresh_token), userId: text(raw.uid), machineId: text(raw.machine_id) }
  const methodId = `${mapping.providerId}-import`
  if (!descriptor(mapping.providerId).authMethods.some(row => row.id === methodId)) fail('QODER_LEGACY_METHOD_UNAVAILABLE')
  return { kind: 'auth-input', value, methodId, identity: createHash('sha256').update(JSON.stringify([mapping.providerId, raw.uid])).digest('hex') }
}
