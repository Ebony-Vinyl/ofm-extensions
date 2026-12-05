import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { prepareLegacyImport } from '../legacy-import.mjs'

test('migration identity remains byte-for-byte SHA-256 compatible across UTF-8 and padding boundaries', () => {
  const identifiers = ['fixture-user', '迁移用户😀', 'é', 'e\u0301', '\ud800', '\udfff', '\u0000\"\\\n', 'x'.repeat(100000)]
  for (let length = 1; length <= 140; length++) identifiers.push('x'.repeat(length))
  for (const userId of identifiers) {
    const raw = { zcode_jwt: 'fixture-zcode-session', device_mid: 'fixture-device', user_id: userId }
    const input = { sourceKind: 'accounts', provider: 'zcode', account: { provider: 'zcode' }, credentialRaw: JSON.stringify(raw) }
    const result = prepareLegacyImport(input)
    assert.equal(result.identity, createHash('sha256').update(JSON.stringify(['zcode', userId])).digest('hex'), `user id length ${userId.length}`)
    assert.equal(result.identityKind, 'account')
    assert.equal(prepareLegacyImport(input).identity, result.identity)
  }
  for (const userId of [undefined, '', null, 42]) {
    const raw = { zcode_jwt: '  Bearer fixture-session😀  ', device_mid: 'fixture-device', user_id: userId }
    const result = prepareLegacyImport({ sourceKind: 'accounts', provider: 'zcode', account: { provider: 'zcode' }, credentialRaw: JSON.stringify(raw) })
    assert.equal(result.identity, createHash('sha256').update(JSON.stringify(['zcode', raw.zcode_jwt])).digest('hex'))
    assert.equal(result.identityKind, 'credential')
    assert.equal(result.value.token, 'fixture-session😀')
  }
})

test('migration retains the 192 KiB credential limit in UTF-8 bytes', () => {
  const limit = 192 * 1024
  const raw = { zcode_jwt: 'fixture-zcode-session', device_mid: 'fixture-device', user_id: '' }
  const available = limit - Buffer.byteLength(JSON.stringify(raw))
  raw.user_id = '界'.repeat(Math.floor(available / 3)) + 'a'.repeat(available % 3)
  const input = { sourceKind: 'accounts', provider: 'zcode', account: { provider: 'zcode' }, credentialRaw: JSON.stringify(raw) }
  assert.equal(Buffer.byteLength(input.credentialRaw), limit)
  assert.equal(prepareLegacyImport(input).identity, createHash('sha256').update(JSON.stringify(['zcode', raw.user_id])).digest('hex'))
  raw.user_id += 'a'
  assert.throws(() => prepareLegacyImport({ ...input, credentialRaw: JSON.stringify(raw) }), /ZCODE_LEGACY_CREDENTIAL_INVALID/)
})

test('ZCode migration retains real session JWT/device and never mistakes coding-plan or third-party keys for a session', () => {
  const input = { sourceKind: 'accounts', provider: 'zcode', account: { provider: 'zcode' }, credentialRaw: JSON.stringify({ zcode_jwt: 'fixture-zcode-session', device_mid: 'fixture-device', user_id: 'fixture-user', bigmodel_access_token: 'must-not-import-identity-token' }) }
  const result = prepareLegacyImport(input)
  assert.equal(result.methodId, 'token-import'); assert.equal(result.identityKind, 'account')
  assert.deepEqual(result.value, { token: 'fixture-zcode-session', deviceMid: 'fixture-device', provider: 'bigmodel' })
  const withoutUid = { ...JSON.parse(input.credentialRaw) }; delete withoutUid.user_id
  assert.equal(prepareLegacyImport({ ...input, credentialRaw: JSON.stringify(withoutUid) }).identityKind, 'credential')
  assert.throws(() => prepareLegacyImport({ ...input, credentialRaw: JSON.stringify({ access_token: 'coding-key', device_mid: 'fixture-device' }) }), /CREDENTIAL_INCOMPLETE/)
  assert.throws(() => prepareLegacyImport(input, { scope: { packageId: 'zcode', providerId: 'other-provider' } }), /SCOPE_DENIED/)
})
