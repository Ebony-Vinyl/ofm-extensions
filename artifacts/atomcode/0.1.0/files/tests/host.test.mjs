import assert from 'node:assert/strict'
import test from 'node:test'
import { createAtomCodeHostServices, requestProfiles } from '../host.mjs'
import { prepareChat } from '../protocol.mjs'

const accountRef = { packageId: 'atomcode', providerId: 'atomcode', accountId: 'acct-1' }
const credentialRef = { id: 'cred-1', revision: 1 }
const digest = 'a'.repeat(64)

function context(requestJson, extra = {}) {
  return {
    packageId: 'atomcode', providerId: 'atomcode', artifactDigest: digest, accountRef,
    expectedRevision: 1, credentialRef, transport: { requestJson }, ...extra,
  }
}

test('host services expose request profiles and map models/usage through the transport port', async () => {
  const calls = []
  const service = createAtomCodeHostServices({ clock: () => 1700000000000 })
  const requestJson = async plan => {
    calls.push(plan.extensions.ofmNative.endpointId)
    if (plan.extensions.ofmNative.endpointId.endsWith('.status')) return { data: { codingplan_free: { plan_name: 'CodingPlan Lite', plan_type: 'Lite', remaining_days: 2 }, rate_limit_windows: [{ unit: 'tokens', tokens_used: 2, token_limit: 10 }] } }
    return { data: [{ display_model_name: 'atom-1', context_window: 8192, max_output_tokens: 1000 }] }
  }
  const ctx = context(requestJson)
  const models = await service.services.read.methods['models.list']({ accountRef }, ctx)
  assert.equal(models[0].id, 'atom-1')
  const usage = await service.services.read.methods['usage.read']({ accountRef }, ctx)
  assert.equal(usage.windows[0].remaining, 8)
  assert.deepEqual(calls, ['atomcode.codingplan.status', 'atomcode.codingplan.models', 'atomcode.codingplan.status'])
  assert.equal(service.requestProfiles['atomcode.chat'].signerId, 'atomcode-signing-v1')
  await service.close()
})

test('browser OAuth flow uses the broker port and validates the callback state', async () => {
  const calls = []
  const service = createAtomCodeHostServices({ clock: () => 1700000000000, authPorts: { brokerJson: async request => { calls.push(request.endpointId); if (request.endpointId.endsWith('.start')) return { login_url: 'https://acs.atomgit.com/login?force_login=1', state: 'state-1' }; if (request.endpointId.endsWith('.check')) return { valid: true }; return { access_token: 'token-1', refresh_token: 'refresh-1', user: { id: 'user-1' }, expires_in: 3600 } } } })
  const started = await service.adapter.begin({ transactionId: 'tx-1', nonce: 'nonce-1', method: { id: 'atomgit-browser-oauth' } })
  assert.equal(started.state, 'waiting')
  const done = await service.adapter.step({ transactionId: 'tx-1', nonce: 'nonce-1', privateState: started.privateState })
  assert.equal(done.state, 'completed')
  assert.equal(done.credential.secrets.userId, 'user-1')
  assert.deepEqual(calls, ['atomcode.oauth.start', 'atomcode.oauth.check', 'atomcode.oauth.exchange'])
  await service.close()
})

test('CLI import reads only the explicitly selected profile through the host port', async () => {
  const selected = []
  const service = createAtomCodeHostServices({ authPorts: { atomcodeCli: { readSelected: async input => { selected.push(input.selection); assert.equal(input.maximumBytes, 262144); return { accessToken: 'fixture-token', refreshToken: 'fixture-refresh', userId: 'user-2' } } } } })
  const result = await service.adapter.begin({ transactionId: 'tx-cli', nonce: 'nonce-cli', method: { id: 'atomcode-cli-import' }, input: { selection: 'profile-1' } })
  assert.equal(result.state, 'completed')
  assert.equal(result.credential.secrets.source, 'cli-import')
  assert.deepEqual(selected, ['profile-1'])
  await service.close()
})

test('check-in attempts tiers and records duplicate claims without hiding transport errors', async () => {
  const seen = []
  const service = createAtomCodeHostServices({ clock: () => 1700000000000 })
  const ctx = context(async plan => {
    seen.push(plan.body.plan_type)
    if (plan.body.plan_type === 'Max') { const error = new Error('tier unavailable'); error.status = 422; throw error }
    return { data: { success: plan.body.plan_type === 'Pro', duplicate: false, plan_type: plan.body.plan_type } }
  })
  const result = await service.services.actions.invoke({ actionId: 'checkin', requestId: 'req-1', idempotencyKey: 'idem-1', accountRef, input: {} }, ctx)
  assert.equal(result.state, 'succeeded')
  assert.equal(result.result.claimed, true)
  assert.deepEqual(seen, ['Max', 'Pro'])
  await service.close()
})

test('host rejects missing artifact binding and cancellation before network', async () => {
  const service = createAtomCodeHostServices()
  await assert.rejects(service.services.read.methods['usage.read']({ accountRef }, { ...context(async () => { throw new Error('network') }), artifactDigest: 'bad' }), /ATOMCODE_HOST_CONTEXT_NOT_READY/)
  const controller = new AbortController(); controller.abort()
  await assert.rejects(service.services.read.methods['usage.read']({ accountRef }, context(async () => { throw new Error('network') }, { signal: controller.signal })), /ATOMCODE_CANCELLED/)
  await service.close()
})

test('chat request binds the trusted signer after serialization without package credentials in headers', () => {
  const prepared = prepareChat({ kind: 'chat', requestId: 'req-1', accountRef, modelId: 'atom-1', input: { model: 'atom-1', messages: [{ role: 'user', content: 'hi' }] }, extensions: { ofmCredentialRef: credentialRef } })
  const profile = requestProfiles['atomcode.chat']
  assert.equal(profile.signerId, 'atomcode-signing-v1')
  assert.equal(profile.origin, 'https://llm-api.atomgit.com')
  assert.equal(profile.path, '/v1/chat/completions')
  assert.deepEqual(profile.credentialBindings, [{ target: 'header', name: 'authorization', secret: 'accessToken', prefix: 'Bearer ' }])
  assert.equal(prepared.url, `${profile.origin}${profile.path}`)
  assert.equal(prepared.headers.authorization, undefined)
  assert.equal(prepared.headers['x-atomcode-signature'], undefined)
  assert.equal(prepared.body.model, 'atom-1')
})

test('claim cascade stops on success and does not retry tiers after an auth/server failure', async () => {
  const seen = []
  const service = createAtomCodeHostServices()
  const ctx = context(async plan => { seen.push(plan.body.plan_type); const error = new Error('unauthorized'); error.status = 401; throw error })
  const result = await service.services.actions.invoke({ actionId: 'checkin', requestId: 'req-1', idempotencyKey: 'idem-1', accountRef, input: {} }, ctx)
  assert.equal(result.state, 'failed')
  assert.deepEqual(seen, ['Max'])
  await service.close()
})
