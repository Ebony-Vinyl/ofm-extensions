import test from 'node:test'
import assert from 'node:assert/strict'
import { accountKey, modelsFromConfig, parseClaim, prepareChat, usageFromBalance } from '../protocol.mjs'

const accountRef = { packageId: 'zcode', providerId: 'zcode', accountId: 'acct-1' }
const ref = { id: 'credential-1', revision: 2 }

test('dynamic catalog maps upstream model capabilities and gift trial entries', () => {
  const rows = modelsFromConfig({ data: { builtinModels: { 0: { modelId: 'GLM-5.3', contextWindow: 1000000, maxCompletionTokens: 128000, reasoning: { levels: { low: {}, max: {} } } } } } }, accountRef, 1900000000000, { balances: [{ models: ['GLM-5.3'] }] })
  assert.deepEqual(rows.map(row => row.id), ['GLM-5.3', 'GLM-5.3-Trial'])
  assert.equal(rows[0].contextWindow, 1000000)
  assert.deepEqual(rows[1].extensions.zcode.reasoningLevels, ['low', 'max'])
})

test('chat preparation routes trial and coding models without exposing tokens', () => {
  const prepared = prepareChat({ kind: 'chat', requestId: 'request-1', accountRef, modelId: 'zcode/GLM-5.3-Trial', extensions: { ofmCredentialRef: ref }, input: { messages: [{ role: 'system', content: 'be brief' }, { role: 'user', content: 'hello' }], stream: true } }, { accountRef })
  assert.equal(prepared.url, 'https://zcode.z.ai/api/v1/zcode-plan/anthropic/v1/messages')
  assert.equal(prepared.body.model, 'GLM-5.3')
  assert.equal(prepared.responseProtocol, 'anthropic-messages')
  assert.equal(JSON.stringify(prepared).includes('zcodeToken'), false)
})

test('usage preserves token units and unknown observations', () => {
  const snapshot = usageFromBalance({ data: { balances: [{ show_name: 'Start Plan', unit_type: 'token', total_units: 1000, remaining_units: 800, used_units: 200, models: ['GLM-5.3'] }] } }, accountRef, 1900000000000, { data: { plans: [{ plan_id: 'daily', entitlements: [{ grant_units: 100 }] }] } })
  assert.equal(snapshot.credits, 800)
  assert.equal(snapshot.windows[0].unit, 'tokens')
  assert.equal(snapshot.extensions.zcode.claimablePlans[0].amount, 100)
})

test('claim parser distinguishes success, duplicate and captcha', () => {
  assert.equal(parseClaim({ code: 0, grant_units: 100 }).outcome, 'claimed')
  assert.equal(parseClaim({ code: 1003 }).outcome, 'already-done')
  assert.equal(parseClaim({ code: 3007, msg: 'captcha verify failed' }).outcome, 'captcha')
})

test('account scope rejects another package', () => { assert.throws(() => accountKey({ ...accountRef, packageId: 'other' }), /ZCODE_ACCOUNT_SCOPE/) })
