import test from 'node:test'
import assert from 'node:assert/strict'
import { createGumloopHostServices, REQUEST_PROFILES } from '../host.mjs'

const catalog = { model_groups: [{ options: [{ value: 'glm-5.3', label: 'GLM 5.3', status: 'active', metadata: { capabilities: ['functions'], short_context_window: 65536 } }] }] }
const authContext = {
  packageId: 'gumloop', providerId: 'gumloop', method: { id: 'api-key' },
  transactionId: 'transaction-1', nonce: 'fixture-nonce-1234567890', signal: new AbortController().signal,
  input: { apiKey: 'fixture-api-key', userId: 'fixture-user-id', email: 'fixture@example.invalid' },
}
const providerContext = revision => {
  const accountRef = { packageId: 'gumloop', providerId: 'gumloop', accountId: 'account-1' }
  return {
    packageId: 'gumloop', providerId: 'gumloop', accountRef,
    artifactDigest: 'a'.repeat(64), expectedRevision: revision,
    credentialRef: { id: 'credential-1', revision }, requestId: 'request-1',
    signal: new AbortController().signal,
    transport: { requestJson: async plan => {
      assert.equal(plan.url, 'https://api.gumloop.com/api/v1/models')
      assert.equal(plan.method, 'GET')
      assert.equal(plan.headers.authorization, undefined)
      return catalog
    } },
  }
}

test('authentication validates the two secrets before returning them for vault commit', async () => {
  let observed
  const host = createGumloopHostServices({ authPorts: { bootstrapJson: async (plan, options) => {
    observed = { plan, options }
    return { status: 200, data: catalog }
  } }, clock: () => 100 })
  const result = await host.adapter.begin(authContext)
  assert.deepEqual(observed.plan, { endpointId: 'gumloop.models' })
  assert.deepEqual(observed.options.credential.secrets, { apiKey: 'fixture-api-key', userId: 'fixture-user-id', accountEmail: 'fixture@example.invalid' })
  assert.equal(result.state, 'completed')
  assert.deepEqual(result.credential.secrets, observed.options.credential.secrets)
  assert.deepEqual(REQUEST_PROFILES.chat.credentialBindings.map(row => row.name), ['authorization', 'x-auth-key'])
  await host.close()
})

test('invalid credentials and empty catalogs are rejected without committing secrets', async () => {
  const rejected = createGumloopHostServices({ authPorts: { bootstrapJson: async () => ({ status: 401, data: {} }) }, clock: () => 100 })
  await assert.rejects(rejected.adapter.begin(authContext), { code: 'GUMLOOP_CREDENTIAL_REJECTED' })
  await rejected.close()
  const empty = createGumloopHostServices({ authPorts: { bootstrapJson: async () => ({ status: 200, data: { model_groups: [] } }) }, clock: () => 100 })
  await assert.rejects(empty.adapter.begin(authContext), { code: 'GUMLOOP_NO_USABLE_MODELS' })
  await empty.close()
})

test('model service is account-scoped and refresh re-reads the live catalog', async () => {
  let calls = 0
  const host = createGumloopHostServices({ clock: () => 500 })
  const context = providerContext(2)
  context.transport.requestJson = async plan => { calls++; assert.equal(plan.credentialRef.revision, 2); return catalog }
  const input = { accountRef: context.accountRef }
  const models = await host.services.read.methods['models.list'](input, context)
  assert.equal(models[0].id, 'gumloop/glm-5.3')
  assert.equal(models[0].contextWindow, 65536)
  await host.services.read.methods['models.refresh'](input, context)
  assert.equal(calls, 2)
  await host.close()
})

test('a failed model read keeps the account own last list and never reuses another account or auth/cancel failures (#1642)', async () => {
  const host = createGumloopHostServices({ clock: () => 500 })
  const catalogFor = (value, label) => ({ model_groups: [{ options: [{ value, label, status: 'active', metadata: { capabilities: ['functions'] } }] }] })
  const contextFor = (accountId, requestJson) => {
    const context = providerContext(2)
    context.accountRef = { packageId: 'gumloop', providerId: 'gumloop', accountId }
    context.transport = { requestJson }
    return context
  }
  let dataA = catalogFor('glm-5.3', 'GLM 5.3'), failureA = null
  let dataB = catalogFor('claude-sonnet-5', 'Claude Sonnet 5'), failureB = null
  const contextA = contextFor('account-a', async () => { if (failureA) throw failureA; return dataA })
  const contextB = contextFor('account-b', async () => { if (failureB) throw failureB; return dataB })
  const list = (context, method = 'models.list') => host.services.read.methods[method]({ accountRef: context.accountRef }, context)

  assert.deepEqual((await list(contextA)).map(row => row.upstreamId), ['glm-5.3'])
  assert.deepEqual((await list(contextB)).map(row => row.upstreamId), ['claude-sonnet-5'])

  dataA = catalogFor('glm-5.4', 'GLM 5.4')
  assert.deepEqual((await list(contextA, 'models.refresh')).map(row => row.upstreamId), ['glm-5.4'])
  failureA = Object.assign(new Error('temporary outage'), { status: 503 })
  failureB = Object.assign(new Error('temporary outage'), { status: 502 })
  assert.deepEqual((await list(contextA, 'models.refresh')).map(row => row.upstreamId), ['glm-5.4'])
  assert.deepEqual((await list(contextB, 'models.refresh')).map(row => row.upstreamId), ['claude-sonnet-5'])
  assert.deepEqual((await list(contextA)).map(row => row.upstreamId), ['glm-5.4'])

  const contextC = contextFor('account-c', async () => { throw Object.assign(new Error('temporary outage'), { status: 503 }) })
  await assert.rejects(list(contextC), { code: 'GUMLOOP_MODEL_LIST_FAILED' })

  for (const status of [401, 403]) {
    failureA = Object.assign(new Error('auth rejected'), { status })
    await assert.rejects(list(contextA, 'models.refresh'), { code: 'GUMLOOP_CREDENTIAL_REJECTED' })
  }
  failureA = Object.assign(new Error('cancelled'), { code: 'CANCELLED' })
  await assert.rejects(list(contextA, 'models.refresh'), { code: 'GUMLOOP_CANCELLED' })
  const controller = new AbortController(); controller.abort()
  await assert.rejects(list({ ...contextA, signal: controller.signal }, 'models.refresh'), { code: 'GUMLOOP_CANCELLED' })
  await host.close()
})

test('mismatched account scope and missing transport fail closed', async () => {
  const host = createGumloopHostServices({ clock: () => 500 })
  const context = providerContext(2)
  await assert.rejects(host.services.read.methods['models.list']({ accountRef: { ...context.accountRef, accountId: 'other' } }, context), { code: 'GUMLOOP_HOST_SCOPE_REQUIRED' })
  context.transport = undefined
  await assert.rejects(host.services.read.methods['models.list']({ accountRef: context.accountRef }, context), { code: 'GUMLOOP_TRANSPORT_NOT_READY' })
  await host.close()
})

test('usage reports unknown rather than treating no balance endpoint as zero', async () => {
  const host = createGumloopHostServices({ clock: () => 123456 })
  const context = providerContext(2)
  const snapshot = await host.services.read.methods['usage.read']({ accountRef: context.accountRef }, context)
  assert.equal(snapshot.state, 'unknown')
  assert.equal(snapshot.credits, null)
  assert.equal(snapshot.calls, null)
  assert.equal(snapshot.fetchedAt, 123456)
  await host.close()
})

test('the trusted failure classifier preserves provider-specific 402 semantics', async () => {
  const host = createGumloopHostServices({ clock: () => 1 })
  assert.deepEqual(host.onHttpFailure({ endpointId: 'chat', status: 402, diagnostic: { error: { code: 'credit_limit_exceeded' } }, signal: new AbortController().signal }), {
    code: 'GUMLOOP_CHAT_REFUSED', status: 402, retryable: false,
  })
  assert.equal(host.onHttpFailure({ endpointId: 'chat', status: 403, diagnostic: { error: { code: 'credit_limit_exceeded' } }, signal: new AbortController().signal }).code, 'GUMLOOP_CREDITS_EXHAUSTED')
  await host.close()
})
