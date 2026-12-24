import test from 'node:test'
import assert from 'node:assert/strict'
import { assertContract } from '../../../sdk/index.mjs'
import { modelsFromConfig, prepareChat } from '../protocol.mjs'
import { createZcodeHostServices } from '../host.mjs'

const accountRef = { packageId: 'zcode', providerId: 'zcode', accountId: 'c13-acct-1' }
const siblingRef = { packageId: 'zcode', providerId: 'zcode', accountId: 'c13-acct-2' }
const credentialRef = { id: 'c13-cred', revision: 1 }
function memoryState() { let revision = 0; let value = null; return { async read() { return { revision, value } }, async compareAndSwap(_key, expected, next) { assert.equal(expected, revision); revision++; value = structuredClone(next); return { revision, value: structuredClone(value) } }, async withActionLease(_key, handler) { return handler({ signal: undefined }) } } }
const contextOf = (services, accountRef) => ({ packageId: 'zcode', providerId: 'zcode', artifactDigest: 'a'.repeat(64), accountRef, expectedRevision: 1, credentialRef, state: services.state, transport: { async requestJson(plan) { return services.response(plan) } } })

test('inputFormat video, audio and pdf capabilities ride on the model (magpie zcode 0.1.86)', () => {
  const models = modelsFromConfig({ data: { builtinModels: [
    { modelId: 'GLM-5.4', contextWindow: 200000, config: { properties: { inputFormat: { supportsImage: true, supportsVideo: true, supportsAudio: false, supportsPdf: true } } } },
    { modelId: 'GLM-5.3-Flash', modalities: { input: ['text', 'image', 'video', 'audio', 'pdf'] } },
  ] } }, accountRef, 1000)
  const glm = models.find(m => m.id === 'GLM-5.4')
  assertContract('ModelDescriptor', glm)
  assert.deepEqual(glm.inputModalities, ['text', 'image', 'video', 'pdf'])
  assert.deepEqual(glm.extensions.zcode.input, { text: true, image: true, video: true, audio: false, pdf: true })
  const flash = models.find(m => m.id === 'GLM-5.3-Flash')
  assert.deepEqual(flash.inputModalities, ['text', 'image', 'video', 'audio', 'pdf'])
  assertContract('ModelDescriptor', flash)
})

test('a non-ZCode client identity sentence goes out as a generic opener on the Start Plan only (magpie zcode 0.1.87)', () => {
  const plan = (model, system) => prepareChat({ requestId: 'c13-request', kind: 'chat', accountRef, modelId: model, extensions: { ofmCredentialRef: credentialRef }, input: { messages: [{ role: 'system', content: system }, { role: 'user', content: 'hello' }] } }, { accountRef })
  const openers = [
    ["You are omp's trusted coding assistant. Keep this.", 'You are a coding assistant. Keep this.'],
    ['You are a coding assistant running inside pi, a coding agent harness. Keep this.', 'You are a coding assistant. Keep this.'],
    ['You are a coding agent running in the Codex CLI, a terminal-based coding assistant. Keep this.', 'You are a coding assistant. Keep this.'],
  ]
  for (const [input, expected] of openers) {
    assert.equal(plan('GLM-5.3-Trial', input).body.system[0].text, expected)
    // the coding plan keeps the caller's text as sent
    assert.equal(plan('GLM-5.3', input).body.system[0].text, input)
    assert.equal(plan('GLM-5.3-Trial', input).body.system[0].text, expected)
  }
  // a system text that starts with any other sentence is sent unchanged
  assert.equal(plan('GLM-5.3-Trial', 'You are a helpful assistant.').body.system[0].text, 'You are a helpful assistant.')
})

test('a 3012 suspension holds the Start Plan account for a day and keeps this computer\'s siblings off the Start Plan (magpie zcode 0.1.85)', async t => {
  let at = 1900000000000, suspended = true, calls = []
  const state = memoryState()
  const services = createZcodeHostServices({ clock: () => at, state, random: n => new Uint8Array(n).fill(1) })
  services.state = state
  services.response = plan => {
    calls.push(plan.extensions.ofmNative.endpointId)
    if (plan.extensions.ofmNative.endpointId === 'zcode.preview' && suspended) return { status: 405, body: { code: 3012, error: { message: 'Your account has been suspended for misusing the Start Plan, such as proxying it to non-ZCode clients.' } } }
    return { data: { plans: [], balances: [] } }
  }
  t.after(() => services.close())
  const mine = contextOf(services, accountRef), sibling = contextOf(services, siblingRef)
  // the first refusal arms a 24h hold; the account is answered locally from then on
  await services.services.read.methods['usage.read']({ accountRef }, mine)
  assert.ok(calls.includes('zcode.preview'))
  suspended = false
  const asked = calls.length
  await services.services.read.methods['usage.read']({ accountRef }, mine)
  assert.equal(calls.slice(asked).includes('zcode.preview'), false)
  const draft = { url: 'https://zcode.z.ai/api/v1/zcode-plan/anthropic/v1/messages', method: 'POST', headers: {}, body: Buffer.from('{}') }
  await assert.rejects(services.signers['zcode-start'](draft, { accountRef, signal: undefined }), error => error.code === 'ZCODE_START_SUSPENDED' && error.status === 405 && error.until === at + 86400000)
  // this computer's other account sends no Start Plan or gift request meanwhile
  await assert.rejects(services.signers['zcode-start'](draft, { accountRef: siblingRef, signal: undefined }), error => error.code === 'ZCODE_START_PLAN_HELD' && error.status === 429 && error.retryAfterSeconds > 0)
  assert.equal(calls.length, asked + 1)
  // the suspended account's check-in fails with the hold's end and sends nothing
  const receipt = await services.services.actions.invoke({ requestId: 'c13-checkin', actionId: 'checkin', accountRef, input: {}, idempotencyKey: 'c13-key' }, mine)
  assert.equal(receipt.state, 'failed')
  assert.equal(receipt.result.outcome, 'suspended')
  assert.equal(receipt.result.until, at + 86400000)
  assert.equal(calls.length, asked + 1)
  // signing in again lifts the holds
  await services.adapter.begin({ transactionId: 'c13-auth', nonce: 'nonce-1234567890123456', method: { id: 'token-import' }, input: { token: 'fresh-token', provider: 'zai' } })
  await services.signers['zcode-start'](draft, { accountRef: siblingRef, signal: undefined })
  await services.signers['zcode-start'](draft, { accountRef, signal: undefined })
  // after the day ends a hold no longer applies
  at += 86400001
  await services.signers['zcode-start'](draft, { accountRef, signal: undefined })
})

test('check-in for a sibling account fails locally while another account on this computer is held (P1-2)', async t => {
  let at = 1900000000000, leases = 0, upstream = 0
  const state = memoryState(), originalLease = state.withActionLease
  state.withActionLease = async (...args) => { leases++; return originalLease(...args) }
  const services = createZcodeHostServices({ clock: () => at, state, random: n => new Uint8Array(n).fill(1) })
  services.state = state
  t.after(() => services.close())
  const diagnostic = { code: 3012, error: { message: 'Your account has been suspended for misusing the Start Plan, such as proxying it to non-ZCode clients.' } }
  // a Start Plan chat 3012 from the first account arms the machine-wide hold
  assert.deepEqual(await services.onRequestFailure({ status: 405, diagnostic }, { accountRef, state }), { retry: false })
  assert.equal((await state.read()).value.suspended[accountRef.accountId].until, at + 86400000)
  const sibling = { ...contextOf(services, siblingRef), transport: { async requestJson() { upstream++; throw new Error('must not send') } } }
  const receipt = await services.services.actions.invoke({ requestId: 'c13-checkin', actionId: 'checkin', accountRef: siblingRef, input: {}, idempotencyKey: 'c13-sibling' }, sibling)
  assert.equal(receipt.state, 'failed')
  assert.equal(receipt.error.code, 'ZCODE_START_PLAN_HELD')
  assert.deepEqual(receipt.error.details, { status: 429, until: at + 86400000, retryAfterSeconds: 86400 })
  assert.equal(leases, 0)
  assert.equal(upstream, 0)
  assert.deepEqual((await state.read()).value.attempts, {})
})

test('check-in rethrows hold errors instead of swallowing them into a succeeded receipt (P1-2)', async t => {
  let at = 1900000000000, claims = 0
  const state = memoryState()
  const services = createZcodeHostServices({ clock: () => at, state, random: n => new Uint8Array(n).fill(1) })
  services.state = state
  t.after(() => services.close())
  const diagnostic = { code: 3012, error: { message: 'Your account has been suspended for misusing the Start Plan.' } }
  const ctx = { ...contextOf(services, accountRef), transport: { async requestJson(plan) { if (plan.extensions.ofmNative.endpointId === 'zcode.claim') claims++; return { status: 405, body: diagnostic } } } }
  await assert.rejects(services.services.actions.invoke({ requestId: 'c13-checkin', actionId: 'checkin', accountRef, input: {}, idempotencyKey: 'c13-suspended' }, ctx), error => error.code === 'ZCODE_START_SUSPENDED' && error.status === 405)
  assert.equal(claims, 0)
  assert.deepEqual((await state.read()).value.attempts, {})
  assert.equal((await state.read()).value.suspended[accountRef.accountId].until, at + 86400000)
})

test('a sibling hold armed mid check-in is not swallowed by the claim loop (P1-2)', async t => {
  let at = 1900000000000
  const upstream = [], state = memoryState()
  const services = createZcodeHostServices({ clock: () => at, state, random: n => new Uint8Array(n).fill(1) })
  services.state = state
  t.after(() => services.close())
  const ctx = { ...contextOf(services, accountRef), transport: { async requestJson(plan) {
    const endpointId = plan.extensions.ofmNative.endpointId
    upstream.push(endpointId)
    if (endpointId === 'zcode.preview') {
      await services.onRequestFailure({ status: 405, diagnostic: { code: 3012, error: { message: 'Your account has been suspended for misusing the Start Plan.' } } }, { accountRef: siblingRef, state })
      return { data: { plans: [{ plan_id: 'plan-1' }] } }
    }
    return { data: {} }
  } } }
  await assert.rejects(services.services.actions.invoke({ requestId: 'c13-checkin', actionId: 'checkin', accountRef, input: {}, idempotencyKey: 'c13-race' }, ctx), error => error.code === 'ZCODE_START_PLAN_HELD' && error.status === 429 && error.retryAfterSeconds > 0)
  assert.deepEqual(upstream, ['zcode.activation', 'zcode.activation', 'zcode.preview'])
  assert.deepEqual((await state.read()).value.attempts, {})
})

test('Start Plan chat 3012 is classified as suspended, arms the hold and stops sibling Start Plan requests (P1-2)', async t => {
  let at = 1900000000000
  const state = memoryState()
  const services = createZcodeHostServices({ clock: () => at, state, random: n => new Uint8Array(n).fill(1) })
  services.state = state
  t.after(() => services.close())
  const start = services.requestProfiles['zcode.start.chat']
  assert.equal(start.responsePolicy, 'trusted-json-error-classifier')
  assert.deepEqual(start.recoveryStatuses, [400, 403, 405, 429])
  const diagnostic = { code: 3012, error: { message: 'Your account has been suspended for misusing the Start Plan, such as proxying it to non-ZCode clients.' } }
  assert.equal(services.onHttpFailure({ endpointId: 'zcode.start.chat', status: 405, diagnostic }).code, 'ZCODE_START_SUSPENDED')
  assert.equal(services.onHttpFailure({ endpointId: 'zcode.start.chat', status: 405, diagnostic: JSON.stringify(diagnostic) }).code, 'ZCODE_START_SUSPENDED')
  assert.notEqual(services.onHttpFailure({ endpointId: 'zcode.start.chat', status: 405, diagnostic: { code: 1001, message: 'model busy' } }).code, 'ZCODE_START_SUSPENDED')
  const ctx = { ...contextOf(services, accountRef), state }
  assert.deepEqual(await services.onRequestFailure({ status: 405, diagnostic }, ctx), { retry: false })
  assert.equal((await state.read()).value.suspended[accountRef.accountId].until, at + 86400000)
  const draft = { url: 'https://zcode.z.ai/api/v1/zcode-plan/anthropic/v1/messages', method: 'POST', headers: {}, body: Buffer.from('{}') }
  await assert.rejects(services.signers['zcode-start'](draft, { accountRef, signal: undefined }), error => error.code === 'ZCODE_START_SUSPENDED' && error.status === 405 && error.until === at + 86400000)
  await assert.rejects(services.signers['zcode-start'](draft, { accountRef: siblingRef, signal: undefined }), error => error.code === 'ZCODE_START_PLAN_HELD' && error.status === 429 && error.retryAfterSeconds > 0)
})
