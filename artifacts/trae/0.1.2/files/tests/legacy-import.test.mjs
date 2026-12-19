import test from 'node:test'
import assert from 'node:assert/strict'
import { prepareLegacyImport } from '../legacy-import.mjs'
test('old OFM Trae is CN and maps uid/refresh/session into the existing import schema without guessing missing fields', () => {
  const input = { sourceKind: 'accounts', provider: 'trae', account: { provider: 'trae' }, credentialRaw: JSON.stringify({ access_token: 'fixture-access', refresh_token: 'fixture-refresh', uid: 'fixture-user', enterprise_id: 'fixture-enterprise', device_id: 'retained-only-in-old-source' }) }
  const result = prepareLegacyImport(input, { scope: { packageId: 'trae', providerId: 'trae-cn' } })
  assert.equal(result.methodId, 'trae-cn-import'); assert.match(result.identity, /^[a-f0-9]{64}$/)
  assert.deepEqual(result.value, { token: 'fixture-access', refreshToken: 'fixture-refresh', userId: 'fixture-user', region: 'CN', enterprise: true })
  assert.throws(() => prepareLegacyImport(input, { scope: { packageId: 'trae', providerId: 'trae-global' } }), /SCOPE_DENIED/)
  assert.throws(() => prepareLegacyImport({ ...input, credentialRaw: JSON.stringify({ ...JSON.parse(input.credentialRaw), region: 'US' }) }), /REGION_REVIEW_REQUIRED/)
  assert.throws(() => prepareLegacyImport({ ...input, credentialRaw: JSON.stringify({ access_token: 'only-access' }) }), /CREDENTIAL_INCOMPLETE/)
})
