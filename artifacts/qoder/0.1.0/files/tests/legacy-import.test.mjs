import test from 'node:test'
import assert from 'node:assert/strict'
import { prepareLegacyImport } from '../legacy-import.mjs'
test('legacy Qoder region, provider uid and stable machine identity map only to the existing explicit import fields', () => {
  const credentialRaw = JSON.stringify({ access_token: 'fixture-access', refresh_token: 'fixture-refresh', uid: 'fixture-user', machine_id: 'fixture-machine', ignoredPrivateField: 'must-not-copy' })
  const input = { sourceKind: 'accounts', provider: 'qodercn', account: { provider: 'qodercn' }, credentialRaw }
  const result = prepareLegacyImport(input, { scope: { packageId: 'qoder', providerId: 'qoder-cn' } })
  assert.equal(result.methodId, 'qoder-cn-import'); assert.equal(result.kind, 'auth-input'); assert.match(result.identity, /^[a-f0-9]{64}$/)
  assert.deepEqual(result.value, { token: 'fixture-access', refreshToken: 'fixture-refresh', userId: 'fixture-user', machineId: 'fixture-machine' })
  assert.equal(input.credentialRaw, credentialRaw)
  assert.throws(() => prepareLegacyImport(input, { scope: { packageId: 'qoder', providerId: 'qoder' } }), /SCOPE_DENIED/)
  assert.throws(() => prepareLegacyImport({ ...input, credentialRaw: '{bad}' }), /CREDENTIAL_INVALID/)
  assert.throws(() => prepareLegacyImport({ ...input, credentialRaw: JSON.stringify({ access_token: 'only-access' }) }), /CREDENTIAL_INCOMPLETE/)
  const controller = new AbortController(); controller.abort(); assert.throws(() => prepareLegacyImport(input, { signal: controller.signal }), /CANCELLED/)
})
