import test from 'node:test'
import assert from 'node:assert/strict'
import { prepareThinking, prepareRequest, thinkingFor, usageFromResponse } from '../protocol.mjs'

// C13 parity with Magpie gcp-ai 0.2.16 (plugins#2900): a Gemini model is asked
// to think the way it takes, on every request this provider sends.

test('C13 gcp-ai 0.2.16: a Gemini 3 or later model is asked at a level, a 2.5 at a budget', () => {
  assert.deepEqual(prepareThinking({ generationConfig: { thinkingConfig: { thinkingBudget: 10000 } } }, 'gemini-4-argon').body.generationConfig.thinkingConfig, { thinkingLevel: 'medium' })
  assert.deepEqual(prepareThinking({ generationConfig: { thinkingConfig: { thinkingBudget: 4096, includeThoughts: true } } }, 'gemini-3.8-flash').body.generationConfig.thinkingConfig, { includeThoughts: true, thinkingLevel: 'low' })
  assert.deepEqual(prepareThinking({ generationConfig: { thinkingConfig: { thinkingLevel: 'high' } } }, 'gemini-2.5-flash').body.generationConfig.thinkingConfig, { thinkingBudget: 24000 })
  assert.deepEqual(prepareThinking({ generationConfig: { thinkingConfig: { thinkingBudget: 0 } } }, 'gemini-2.5-pro').body.generationConfig.thinkingConfig, { thinkingBudget: 128 })
  const old = { generationConfig: { thinkingConfig: { thinkingBudget: 1024 } } }
  assert.equal(prepareThinking(old, 'gemini-2.0-flash').changed, false)
  assert.equal(prepareThinking(old, 'gemini-1.5-pro').changed, false)
  const body = { generationConfig: { thinkingConfig: { thinkingBudget: 10000 } } }, before = structuredClone(body)
  assert.equal(prepareThinking(body, 'gemini-4-argon').changed, true)
  assert.deepEqual(body, before)
})

test('C13 gcp-ai 0.2.16: a request that leaves the model no room to think is asked at the least it takes', () => {
  assert.deepEqual(prepareThinking({ generationConfig: { maxOutputTokens: 16 } }, 'gemini-3.8-flash').body.generationConfig.thinkingConfig, { thinkingLevel: 'low' })
  assert.deepEqual(prepareThinking({ generationConfig: { maxOutputTokens: 16 } }, 'gemini-4-argon').body.generationConfig.thinkingConfig, { thinkingLevel: 'low' })
  assert.deepEqual(prepareThinking({ generationConfig: { maxOutputTokens: 16 } }, 'gemini-2.5-flash').body.generationConfig.thinkingConfig, { thinkingBudget: 0 })
  assert.deepEqual(prepareThinking({ generationConfig: { maxOutputTokens: 16 } }, 'gemini-2.5-pro').body.generationConfig.thinkingConfig, { thinkingBudget: 128 })
  assert.equal(prepareThinking({ generationConfig: { maxOutputTokens: 4096 } }, 'gemini-3.8-flash').changed, false)
  assert.equal(prepareThinking({ contents: [] }, 'gemini-3.8-flash').changed, false)
})

test('C13 gcp-ai 0.2.16: a budget of -1 stays the model choice, and a level the model lacks goes as its nearest', () => {
  for (const model of ['gemini-2.5-pro', 'gemini-2.5-flash', 'gemini-2.5-flash-lite']) {
    assert.equal(prepareThinking({ generationConfig: { thinkingConfig: { thinkingBudget: -1, includeThoughts: true } } }, model).changed, false, model)
  }
  assert.deepEqual(prepareThinking({ generationConfig: { temperature: 1, thinkingConfig: { thinkingBudget: -1, includeThoughts: true } } }, 'gemini-3.8-flash').body.generationConfig, { temperature: 1, thinkingConfig: { includeThoughts: true } })
  const at = (thinkingLevel, model) => prepareThinking({ generationConfig: { thinkingConfig: { thinkingLevel } } }, model).body.generationConfig.thinkingConfig
  for (const model of ['gemini-3.8-flash', 'gemini-3.1-pro-preview', 'gemini-helium', 'gemini-4-argon']) {
    assert.deepEqual(at('xhigh', model), { thinkingLevel: 'high' }, model)
    assert.deepEqual(at('max', model), { thinkingLevel: 'high' }, model)
  }
  assert.deepEqual(at('xhigh', 'gemini-4-neon'), { thinkingLevel: 'xhigh' })
  assert.deepEqual(at('minimal', 'gemini-3.6-flash'), { thinkingLevel: 'minimal' })
  assert.deepEqual(at('minimal', 'gemini-3.8-flash'), { thinkingLevel: 'low' })
  assert.deepEqual(at('minimal', 'gemini-2.5-pro'), { thinkingBudget: 128 })
  assert.deepEqual(at('loud', 'gemini-3.8-flash'), { thinkingLevel: 'loud' })
})

test('C13 gcp-ai 0.2.16: non-thinking models and snake_case thinking are left as they came', () => {
  const small = { generationConfig: { maxOutputTokens: 16 } }
  for (const model of ['gemini-2.5-flash-image', 'gemini-2.5-flash-preview-tts', 'gemini-2.0-flash', 'text-embedding-005']) assert.equal(prepareThinking(small, model).changed, false, model)
  assert.equal(prepareThinking({ generationConfig: { maxOutputTokens: 16, thinking_config: { thinking_level: 'low' } } }, 'gemini-3.8-flash').changed, false)
  assert.equal(thinkingFor('gemini-2.5-pro').kind, 'budget')
  assert.equal(thinkingFor('gemini-3.8-flash').kind, 'level')
  assert.equal(thinkingFor('gemini-1.5-pro'), null)
})

test('C13 gcp-ai 0.2.16: every prepared request carries the thinking configuration its model takes', () => {
  const ref = { packageId: 'gcp-ai', providerId: 'gcp-ai', accountId: 'fixture' }, credentialRef = { id: 'cred', revision: 1 }
  const context = { accountRef: ref, credentialRef, configuration: { project: 'fixture-project', location: 'global' } }
  const base = { requestId: 'r', accountRef: ref, kind: 'chat', extensions: { ofmCredentialRef: credentialRef } }
  const native = prepareRequest({ ...base, modelId: 'gemini-3.8-flash', input: { contents: [{ role: 'user', parts: [{ text: 'hi' }] }], generationConfig: { maxOutputTokens: 16 } } }, context)
  assert.deepEqual(native.body.generationConfig, { maxOutputTokens: 16, thinkingConfig: { thinkingLevel: 'low' } })
  const envelope = prepareRequest({ ...base, modelId: 'gemini-2.5-pro', input: { messages: [{ role: 'user', content: 'hi' }], reasoning_effort: 'minimal' } }, context)
  assert.deepEqual(envelope.body.generationConfig.thinkingConfig, { thinkingBudget: 128 })
  const off = prepareRequest({ ...base, modelId: 'gemini-4-argon', input: { messages: [{ role: 'user', content: 'hi' }], thinking: { type: 'disabled' } } }, context)
  assert.deepEqual(off.body.generationConfig.thinkingConfig, { thinkingLevel: 'low' })
})

test('C13 gcp-ai 0.2.17: FreeTrial credits from 2026-11-16 on are excluded from Gemini balance', () => {
  const ref = { packageId: 'gcp-ai', providerId: 'gcp-ai', accountId: 'fixture' }
  const credit = (id, remaining, original, start, scope = '', eligible = true) => ({ id, remaining, original, start, scope, eligible })
  const both = usageFromResponse({ original: 400, remaining: 400, currency: 'USD', credits: [
    credit('FreeTrial:0123', 300, 300, '2026-11-22T00:00:00Z'),
    credit('developer', 100, 100, '2026-12-01T00:00:00Z'),
  ] }, ref, 1000)
  assert.equal(both.state, 'known')
  assert.equal(both.windows[0].used, 0)
  assert.equal(both.windows[0].limit, 100)
  assert.equal(both.windows[0].remaining, 100)
  assert.equal(both.windows[0].currency, 'USD')
  assert.equal(both.extensions.trialUnusable, 300)
  for (const trial of [
    credit('FreeTrialUpgrade:0123', 300, 300, '2026-12-02T00:00:00Z'),
    credit('FreeTrial:0123', 300, 300, '2026-11-16T00:00:00Z'),
    credit('other', 300, 300, '2026-11-22T00:00:00Z', 'Certain usage; see the terms for free trial.'),
  ]) {
    const only = usageFromResponse({ credits: [trial] }, ref, 1000)
    assert.equal(only.windows[0].remaining, 0)
    assert.equal(only.windows[0].used, 0)
    assert.equal(only.windows[0].limit, 0)
    assert.equal(only.extensions.trialUnusable, 300)
  }
  for (const usable of [
    credit('FreeTrial:0123', 300, 300, '2026-11-15T00:00:00Z'),
    credit('promo', 300, 300, '2026-11-22T00:00:00Z', 'All Google Cloud services'),
  ]) {
    const only = usageFromResponse({ credits: [usable] }, ref, 1000)
    assert.equal(only.windows[0].remaining, 300)
    assert.equal(only.windows[0].limit, 300)
    assert.equal(only.extensions, undefined)
  }
  const zero = usageFromResponse({ credits: [
    credit('FreeTrial:0123', 0, 0, '2026-11-22T00:00:00Z'),
    credit('developer', 100, 100, '2026-12-01T00:00:00Z'),
  ] }, ref, 1000)
  assert.equal(zero.extensions, undefined)
  const legacy = usageFromResponse({ original: 100, remaining: 70, currency: 'USD' }, ref, 1000)
  assert.equal(legacy.windows[0].used, 30)
  assert.equal(legacy.extensions, undefined)
})
