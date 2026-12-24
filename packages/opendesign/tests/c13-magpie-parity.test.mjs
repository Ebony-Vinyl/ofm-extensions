import test from 'node:test'
import assert from 'node:assert/strict'
import { RATES, models, modelsFromCatalog } from '../protocol.mjs'

// C13 parity with Magpie opendesign 0.1.30, 0.1.31, 0.1.35, 0.1.36 and 0.1.37.

const accountRef = { packageId: 'opendesign', providerId: 'opendesign', accountId: 'fixture' }
const seed = id => models.find(row => row.upstreamId === id)

test('C13 opendesign 0.1.30/0.1.31/0.1.35: plan credit multipliers follow the published rate table', () => {
  assert.equal(seed('claude-haiku-5.5').extensions.quotaMultiplier, 4)
  assert.equal(seed('gpt-6-luna').extensions.quotaMultiplier, 4)
  assert.equal(seed('mimo-v2.6-flash').extensions.quotaMultiplier, 4)
  assert.equal(seed('mimo-v2.6-pro').extensions.quotaMultiplier, 4)
  assert.equal(seed('deepseek-v4.1-flash').extensions.quotaMultiplier, 0.42)
  assert.equal(seed('deepseek-v4.1-flash-1214').extensions.quotaMultiplier, 0.42)
  assert.equal(seed('deepseek-v4.1-flash-eco').extensions.quotaMultiplier, 0.27)
  assert.equal(seed('deepseek-v4.1-flash-eco-1214').extensions.quotaMultiplier, 0.27)
  assert.equal(seed('glm-5.3-flash').extensions.quotaMultiplier, 1)
  assert.equal(seed('glm-5.3-flashx').extensions.quotaMultiplier, null)
  assert.equal(RATES['kimi-k3.2-flash'], 0.75)
  assert.equal(RATES['hy4-flash'], 1)
  assert.equal(RATES['minimax-m4'], 1)
})

test('C13 opendesign 0.1.36/0.1.37: the 1214 seeds take images and the V4.1 Flash family can turn thinking off', () => {
  const flash = seed('deepseek-v4.1-flash'), flash1214 = seed('deepseek-v4.1-flash-1214')
  const eco = seed('deepseek-v4.1-flash-eco'), eco1214 = seed('deepseek-v4.1-flash-eco-1214')
  for (const row of [flash, flash1214, eco, eco1214]) {
    assert.equal(row.inputModalities.includes('image'), true, row.upstreamId)
    assert.equal(row.extensions.reasoningEfforts.includes('none'), true, row.upstreamId)
  }
  assert.equal(eco1214.maxOutput, 328000)
  assert.equal(eco1214.inputModalities.includes('image'), true)
  assert.equal(seed('deepseek-v4-pro').extensions.reasoningEfforts.includes('none'), false)
  assert.deepEqual(seed('gpt-6-luna').extensions.reasoningEfforts, [])
})

test('C13 opendesign 0.1.35: a catalog model the seed table lacks still takes its published rate', () => {
  const rows = modelsFromCatalog({ data: [
    { id: 'kimi-k3.2-flash', metadata: { context_limit: 262000, context_budget: 262000 }, architecture: { input_modalities: ['text', 'image'] } },
    { id: 'hy4-flash', metadata: { context_limit: 1048000, context_budget: 232000 }, architecture: { input_modalities: ['text'] } },
    { id: 'minimax-m4', metadata: { context_limit: 1048000, context_budget: 232000 }, architecture: { input_modalities: ['text'] } },
    { id: 'mystery-model', metadata: { context_limit: 128000, context_budget: 16000 }, architecture: { input_modalities: ['text'] } },
  ] }, accountRef, 1000)
  const byId = Object.fromEntries(rows.map(row => [row.upstreamId, row]))
  assert.equal(byId['kimi-k3.2-flash'].extensions.quotaMultiplier, 0.75)
  assert.equal(byId['hy4-flash'].extensions.quotaMultiplier, 1)
  assert.equal(byId['minimax-m4'].extensions.quotaMultiplier, 1)
  assert.equal(byId['mystery-model'].extensions.quotaMultiplier, null)
  assert.equal(byId['kimi-k3.2-flash'].inputModalities.includes('image'), true)
})
