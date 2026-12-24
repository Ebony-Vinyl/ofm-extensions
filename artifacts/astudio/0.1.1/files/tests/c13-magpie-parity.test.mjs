import test from 'node:test'
import assert from 'node:assert/strict'
import { sparkExpiry } from '../protocol.mjs'

// C13 parity with Magpie astudio 0.2.20 (plugins#2894): the soonest lapse
// counts what is left, not what was granted.

const now = Date.parse('2026-11-29T00:30:00+08:00')
const grant = (amount, expireTime) => ({ assetCode: 'SPARK_POINTS', amount, expireTime })
const at = (iso) => Date.parse(iso)

test('C13 astudio 0.2.20: balance is spread from the latest grant, so a spent early batch is skipped', () => {
  const early = grant(100, '2026-12-01 00:00:00')
  const late = grant(200, '2026-12-05 00:00:00')
  // balance 30 fits entirely in the later batch; the earlier batch has nothing left.
  assert.deepEqual(sparkExpiry([early, late], 30, now), { expiresAt: at('2026-12-05T00:00:00+08:00'), amount: 30 })
  // balance 150 fills the later batch (200 cap -> 150 held) and leaves the early batch empty.
  assert.deepEqual(sparkExpiry([early, late], 150, now), { expiresAt: at('2026-12-05T00:00:00+08:00'), amount: 150 })
  // balance 250: later batch holds its full 200, earlier batch keeps 50.
  assert.deepEqual(sparkExpiry([early, late], 250, now), { expiresAt: at('2026-12-01T00:00:00+08:00'), amount: 50 })
})

test('C13 astudio 0.2.20: grants sharing the soonest expiry add their remaining points', () => {
  const out = sparkExpiry([grant(60, '2026-12-01 00:00:00'), grant(40, '2026-12-01 00:00:00'), grant(100, '2026-12-09 00:00:00')], 200, now)
  assert.deepEqual(out, { expiresAt: at('2026-12-01T00:00:00+08:00'), amount: 100 })
})

test('C13 astudio 0.2.20: an unreadable or empty balance makes no expiry claim', () => {
  const row = grant(100, '2026-12-01 00:00:00')
  assert.equal(sparkExpiry([row], null, now), null)
  assert.equal(sparkExpiry([row], 0, now), null)
  assert.equal(sparkExpiry([row], -1, now), null)
  assert.equal(sparkExpiry([grant(100, '2026-01-01 00:00:00')], 30, now), null)
})
