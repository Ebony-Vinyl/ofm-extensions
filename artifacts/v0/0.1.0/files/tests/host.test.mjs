import assert from 'node:assert/strict'
import test from 'node:test'
import { createV0HostServices } from '../host.mjs'

const auth = input => ({
  packageId: 'v0',
  providerId: 'v0',
  transactionId: 'tx-v0-1',
  nonce: '0123456789abcdef',
  method: { id: 'api-key' },
  input,
})

test('API-key adapter returns a scoped private credential only to host authority', async () => {
  const host = createV0HostServices()
  const key = 'fixture-secret-do-not-log'
  const result = await host.adapter.begin(auth({ key }))
  assert.deepEqual(result, { state: 'completed', credential: { secrets: { apiKey: key } } })
  assert.equal(JSON.stringify(host.requestProfiles).includes(key), false)
  await host.close()
  await assert.rejects(host.adapter.begin(auth({ key })), { code: 'V0_HOST_CLOSED' })
})

test('API-key adapter rejects malformed, extra-field, or cancelled auth input', async () => {
  const host = createV0HostServices()
  for (const input of [null, {}, { key: ' ' }, { key: 'good', extra: true }, { key: 'bad\nkey' }]) {
    await assert.rejects(host.adapter.begin(auth(input)), { code: 'V0_API_KEY_INVALID' })
  }
  await assert.rejects(host.adapter.begin({ ...auth({ key: 'good' }), signal: AbortSignal.abort() }), { code: 'V0_CANCELLED' })
  await assert.rejects(host.adapter.step(auth({ key: 'good' })), { code: 'V0_AUTH_RESTART_REQUIRED' })
  await host.close()
})
