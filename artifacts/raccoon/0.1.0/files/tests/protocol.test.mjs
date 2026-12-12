import test from 'node:test'
import assert from 'node:assert/strict'
import {
  RaccoonError, billRecords, modelsFromCatalogue, parseManual, prepareChat,
  reconcileCheckin, tokenClaims, unwrap, usageFromObservations,
} from '../protocol.mjs'

const accountRef = { packageId: 'raccoon', providerId: 'raccoon', accountId: 'account-1' }
const jwt = claims => `e30.${Buffer.from(JSON.stringify(claims)).toString('base64url')}.signature`
const errorCode = code => error => error instanceof RaccoonError && error.code === code

test('200109 is a temporary restriction with no refresh or fabricated recovery time', () => {
  for (const payload of [{ code: 200109 }, { code: '200109' }, { error: { data: { code: 200109 } } }, { code: 401, message: '{"code":200109}' }]) {
    assert.throws(() => unwrap(payload), error => {
      assert.equal(error.code, 'RACCOON_ACCOUNT_RESTRICTED')
      assert.match(error.message, /账号暂时受限.*等待/)
      assert.equal(error.retryable, false)
      assert.equal(error.retryAfterMs, undefined)
      assert.equal(error.recoverAt, undefined)
      return true
    })
  }
  assert.throws(() => unwrap({ code: 429 }), errorCode('RACCOON_UPSTREAM_REJECTED'))
  assert.throws(() => unwrap({ code: 200003 }), errorCode('RACCOON_AUTH_EXPIRED'))
  assert.throws(() => unwrap({ code: 2001090 }), errorCode('RACCOON_UPSTREAM_REJECTED'))
  assert.deepEqual(unwrap({ code: 0, data: { message: 'reference 200109' } }), { message: 'reference 200109' })
})

test('JWT claims are decoded only for bounded identity and expiry hints', () => {
  const parsed = tokenClaims(`Bearer ${jwt({ sub: 'account-1', name: 'Raccoon user', exp: 1900000000 })}`)
  assert.equal(parsed.subject, 'account-1')
  assert.equal(parsed.name, 'Raccoon user')
  assert.equal(parsed.expiresAt, 1900000000000)
  assert.equal(parsed.identityVerified, false)
  assert.throws(() => tokenClaims('not-a-jwt'), errorCode('RACCOON_INVALID_TOKEN'))
})

test('manual callback import requires the complete exact callback and correlated state', () => {
  const result = parseManual({ format: 'callback-url', value: 'office-raccoon://auth/callback?code=abc&state=xyz' }, 'xyz')
  assert.deepEqual(result, { code: 'abc' })
  assert.throws(() => parseManual({ format: 'callback-url', value: 'office-raccoon://auth/callback?code=abc&state=other' }, 'xyz'), errorCode('RACCOON_CALLBACK_MISMATCH'))
  assert.throws(() => parseManual({ format: 'callback-url', value: 'office-raccoon://auth/callback?code=abc&state=xyz&state=xyz' }, 'xyz'), errorCode('RACCOON_CALLBACK_MISMATCH'))
  assert.throws(() => parseManual({ format: 'callback-url', value: 'https://example.test/callback?code=abc&state=xyz' }, 'xyz'), errorCode('RACCOON_CALLBACK_MISMATCH'))
})

test('token-pair import accepts one access/refresh key spelling and rejects extra fields', () => {
  const access = jwt({ sub: 'account-1' })
  assert.deepEqual(parseManual({ format: 'token-pair', value: JSON.stringify({ access_token: access, refresh_token: 'refresh-1' }) }, null), { access, refresh: 'refresh-1' })
  assert.throws(() => parseManual({ format: 'token-pair', value: JSON.stringify({ access_token: access, accessToken: access }) }, null), errorCode('RACCOON_INVALID_INPUT'))
  assert.throws(() => parseManual({ format: 'token-pair', value: JSON.stringify({ access_token: access, refresh_token: 'r', password: 'extra' }) }, null), errorCode('RACCOON_INVALID_INPUT'))
})

test('catalogue-derived models preserve unknown limits and stay account-scoped', () => {
  const models = modelsFromCatalogue({ code: 0, data: { categories: [{ models: [
    { name: 'SenseNova-Raccoon-1', display_name: 'SenseNova Raccoon', tags: ['vision'], tool_call: true },
  ] }] } }, { accountRef, fetchedAt: 1900000000000, origin: 'https://xiaohuanxiong.com/api/web/llm/v2' })
  assert.equal(models.length, 1)
  assert.equal(models[0].id, 'SenseNova-Raccoon-1')
  assert.equal(models[0].providerId, 'raccoon')
  assert.deepEqual(models[0].accountRef, accountRef)
  assert.equal(models[0].contextWindow, null)
  assert.equal(models[0].maxOutput, null)
  assert.deepEqual(models[0].inputModalities, ['text', 'image'])
  assert.equal(models[0].tools, true)
})

test('usage keeps daily pool and aggregate credits separate and marks unknown totals null', () => {
  const now = 1900000000000
  const bills = billRecords({ code: 0, data: { has_more: false, items: [
    { bill_id: 'daily-1', points: 300, biz_type: 'daily_grant', created_at: now - 1000, expire_at: now + 86400000 },
    { bill_id: 'older-1', points: 50, biz_type: 'reward_grant', created_at: now - 86400000, expire_at: now - 1000 },
  ] } })
  const result = usageFromObservations({
    balance: { code: 0, data: { available_points: 120, daily_points: 45 } },
    balanceSource: 'balance', entitlement: null, bills, accountRef, now,
    grantFingerprint: 'grant-fingerprint', deriveLimits: true,
  }).snapshot
  assert.equal(result.state, 'known')
  assert.equal(result.credits, 120)
  assert.equal(result.windows.find(row => row.id === 'daily-pool').remaining, 45)
  assert.equal(result.windows.find(row => row.id === 'daily-pool').limit, 2100)
  assert.equal(result.windows.find(row => row.id === 'credits').remaining, 120)
  assert.equal(result.windows.find(row => row.id === 'credits').limit, 300)
  assert.equal(result.extensions.raccoon.windowMeta.credits.routingRole, 'display-only')
  const unknown = usageFromObservations({
    balance: { code: 0, data: { available_points: 8 } }, balanceSource: 'balance',
    entitlement: null, bills: null, accountRef, now,
  }).snapshot
  assert.deepEqual(unknown.windows.map(row => [row.id, row.limit, row.used]), [['credits', null, null]])
})

test('bill parsing retains pagination uncertainty and detects conflicting IDs', () => {
  assert.equal(billRecords({ data: { items: [] } }).complete, null)
  assert.equal(billRecords({ data: { has_more: true, items: [] } }).complete, false)
  assert.throws(() => billRecords({ data: { items: [
    { bill_id: 'same', points: 10 }, { bill_id: 'same', points: 11 },
  ] } }), errorCode('RACCOON_CONFLICTING_BILL'))
})

test('checkin reconciliation confirms only observed grants and otherwise remains uncertain', () => {
  const day = '2030-03-17', created = Date.parse('2030-03-16T16:00:00.000Z')
  const before = billRecords({ data: { has_more: false, items: [{ bill_id: 'old', points: 20, biz_type: 'daily_grant', created_at: created }] } })
  const after = billRecords({ data: { has_more: false, items: [
    { bill_id: 'old', points: 20, biz_type: 'daily_grant', created_at: created },
    { bill_id: 'new-daily', points: 300, biz_type: 'daily_grant', created_at: created + 1000 },
    { bill_id: 'new-reward', points: 100, biz_type: 'reward_grant', created_at: created + 1000 },
  ] } })
  const confirmed = reconcileCheckin({ before, after, day, onboarding: { settled: true, granted: true, points: 100 } })
  assert.equal(confirmed.outcome, 'claimed')
  assert.equal(confirmed.credit, 400)
  assert.deepEqual(confirmed.dailyReceipt.newBillIds, ['new-daily'])
  assert.equal(confirmed.dailyReceipt.evidenceAvailable, true)
  assert.equal(confirmed.dailyReceipt.beforeComplete, true)
  assert.equal(confirmed.dailyReceipt.afterComplete, true)
  const uncertain = reconcileCheckin({ before, after: null, day, onboarding: { settled: true, granted: false, points: 0 } })
  assert.equal(uncertain.outcome, 'unconfirmed')
  assert.equal(uncertain.credit, null)
})

test('checkin never confirms a grant from incomplete bill pages', () => {
  const day = '2030-03-17', created = Date.parse('2030-03-16T16:00:00.000Z')
  const before = billRecords({ data: { has_more: true, items: [{ bill_id: 'old', points: 20, biz_type: 'daily_grant', created_at: created }] } })
  const after = billRecords({ data: { has_more: true, items: [
    { bill_id: 'old', points: 20, biz_type: 'daily_grant', created_at: created },
    { bill_id: 'new', points: 300, biz_type: 'daily_grant', created_at: created + 1000 },
  ] } })
  const result = reconcileCheckin({ before, after, day, onboarding: { settled: true, granted: false, points: 0 } })
  assert.equal(result.outcome, 'unconfirmed')
  assert.equal(result.credit, null)
  assert.equal(result.dailyReceipt.evidenceAvailable, false)
  assert.equal(result.dailyReceipt.beforeComplete, false)
  assert.equal(result.dailyReceipt.afterComplete, false)
})

test('request preparation is account-correlated and keeps the credential opaque', () => {
  const input = {
    requestId: 'request-1', kind: 'chat', accountRef, modelId: 'model-1', sessionId: 'session-1', turnId: 'turn-1',
    extensions: { ofmCredentialRef: { id: 'credential-1', revision: 3 } },
    input: { messages: [{ role: 'user', content: 'hello' }], stream: false },
  }
  const prepared = prepareChat(input, { accountRef })
  assert.equal(prepared.url, 'https://xiaohuanxiong.com/api/web/llm/v2/chat/completions')
  assert.equal(prepared.method, 'POST')
  assert.equal(prepared.transport, 'http')
  assert.deepEqual(prepared.credentialRef, { id: 'credential-1', revision: 3 })
  assert.equal(JSON.stringify(prepared).includes('accessToken'), false)
  assert.throws(() => prepareChat(input, { accountRef: { ...accountRef, accountId: 'other' } }), errorCode('RACCOON_ACCOUNT_SCOPE'))
})
