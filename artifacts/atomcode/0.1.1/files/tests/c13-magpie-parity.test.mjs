import test from 'node:test'
import assert from 'node:assert/strict'
import { createAtomCodeHostServices } from '../host.mjs'
import { planNeedsClaim } from '../protocol.mjs'

const accountRef = { packageId: 'atomcode', providerId: 'atomcode', accountId: 'c13-acct' }
const credentialRef = { id: 'c13-cred', revision: 1 }
const ctxOf = requestJson => ({ packageId: 'atomcode', providerId: 'atomcode', artifactDigest: 'a'.repeat(64), accountRef, expectedRevision: 1, credentialRef, transport: { requestJson } })

test('an unclaimed placeholder plan is claimed, and a plan missing one date stays as it was (magpie atomcode 0.3.7)', () => {
  // both dates null, status -1 or never claimed: an unclaimed placeholder
  assert.equal(planNeedsClaim({ codingplan_free: { plan_name: 'CodingPlan Free', remaining_days: null, expires_at: null, status: -1 } }), true)
  assert.equal(planNeedsClaim({ codingplan_free: { plan_name: 'CodingPlan Free', remaining_days: null, expires_at: null, claimed_at: null } }), true)
  assert.equal(planNeedsClaim({ codingplan_free: { plan_name: 'CodingPlan Free', remaining_days: null, expires_at: null } }), true)
  // a plan held and claimed is left alone
  assert.equal(planNeedsClaim({ codingplan_free: { plan_name: 'CodingPlan Pro', remaining_days: null, expires_at: null, status: 1, claimed_at: '2026-12-01T00:00:00Z' } }), false)
  // one date missing is not a placeholder
  assert.equal(planNeedsClaim({ codingplan_free: { plan_name: 'CodingPlan Pro', remaining_days: 3, expires_at: null, status: -1 } }), false)
  assert.equal(planNeedsClaim({ codingplan_free: { plan_name: 'CodingPlan Pro', remaining_days: null, expires_at: '2099-01-01T00:00:00Z', status: -1 } }), false)
  // an absent plan still needs a claim
  assert.equal(planNeedsClaim({}), true)
})

test('a failed claim says the HTTP status and the body\'s own words with credentials masked (magpie atomcode 0.3.5)', async () => {
  const token = 'fixture-secret-token-value-1234567890'
  const jwt = 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJmaXh0dXJlLXVzZXIifQ.signaturevalue12345678'
  const service = createAtomCodeHostServices({ clock: () => 1700000000000 })
  const ctx = ctxOf(async () => { const error = new Error('HTTP 400'); error.status = 400; error.details = { body: { error_description: `bad token ${token} jwt ${jwt} Bearer abcdefghijkl access_token=zzzzzzzzzz` } }; throw error })
  const result = await service.services.actions.invoke({ actionId: 'checkin', requestId: 'req-1', idempotencyKey: 'idem-1', accountRef, input: {} }, ctx)
  assert.equal(result.state, 'failed')
  assert.equal(result.error.message.startsWith('HTTP 400: '), true)
  assert.match(result.error.message, /bad token/)
  assert.equal(result.error.message.includes(token), false)
  assert.equal(result.error.message.includes(jwt), false)
  assert.equal(result.error.message.includes('abcdefghijkl'), false)
  assert.equal(result.error.message.includes('zzzzzzzzzz'), false)
  assert.match(result.error.message, /[redacted]/)
  assert.match(result.result.attempts[0].message, /HTTP 400|\(redacted\)|\[redacted\]/)
  await service.close()
})

test('a refresh token spent by another process while the access token still lives keeps the credential (magpie atomcode 0.3.4)', async () => {
  let refreshed = 0
  const service = createAtomCodeHostServices({ clock: () => 10_000, authPorts: { brokerJson: async () => { refreshed++; const error = new Error('spent'); error.status = 401; throw error } } })
  const credential = { secrets: { accessToken: 'old-access', refreshToken: 'spent-refresh', userId: 'u1', source: 'browser-oauth' }, expiresAt: 60_000 }
  const kept = await service.adapter.refresh({ accountRef, expectedRevision: 1, credential })
  assert.equal(kept.expiresAt, 60_000)
  assert.equal(kept.secrets.accessToken, 'old-access')
  assert.equal(refreshed, 1)
  // once the access token has ended, the refusal is a real sign-out error
  await assert.rejects(service.adapter.refresh({ accountRef, expectedRevision: 1, credential: { ...credential, expiresAt: 5_000 } }))
  await service.close()
})
