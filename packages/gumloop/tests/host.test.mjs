import test from 'node:test'
import assert from 'node:assert/strict'
import { createGumloopHostServices, REQUEST_PROFILES } from '../host.mjs'
import { createProductionAuthPorts } from '../../../../dsh-our-free-model/src/plugin-platform/production-auth.mjs'
import { normalizeModels } from '../../../../dsh-our-free-model/src/plugin-platform/adapters/models.mjs'
import { mapAdapterError } from '../../../../dsh-our-free-model/src/plugin-platform/adapters/errors.mjs'

const catalog = { model_groups: [{ options: [{ value: 'glm-5.3', label: 'GLM 5.3', status: 'active', metadata: { capabilities: ['functions'], short_context_window: 65536 } }] }] }
const adapters = { models: { normalize: normalizeModels } }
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
  } }, adapters, clock: () => 100 })
  const result = await host.adapter.begin(authContext)
  assert.deepEqual(observed.plan, { endpointId: 'models' })
  assert.deepEqual(observed.options.credential.secrets, { apiKey: 'fixture-api-key', userId: 'fixture-user-id', accountEmail: 'fixture@example.invalid' })
  assert.equal(result.state, 'completed')
  assert.deepEqual(result.credential.secrets, observed.options.credential.secrets)
  assert.deepEqual(REQUEST_PROFILES.chat.credentialBindings.map(row => row.name), ['authorization', 'x-auth-key'])
  await host.close()
})

test('login uses the real production auth port with its registered models profile key', async t => {
  const manifest = {
    permissions: { network: ['https://api.gumloop.com'] },
    contributes: { providers: [{ id: 'gumloop' }] },
  }
  let service, networkCalls = 0
  const productionAuth = createProductionAuthPorts({
    packageId: 'gumloop', manifest, host: () => service, environment: {},
    resolveNetwork: async () => {
      networkCalls++
      throw Object.assign(new Error('offline production-port fixture'), { code: 'GUMLOOP_TEST_OFFLINE' })
    },
  })
  t.after(() => productionAuth.close())
  service = createGumloopHostServices({ authPorts: productionAuth, adapters, clock: () => 100 })
  assert.ok(Object.hasOwn(service.requestProfiles, 'models'))
  assert.equal(Object.hasOwn(service.requestProfiles, 'gumloop.models'), false)
  await assert.rejects(service.adapter.begin(authContext), error => error.code === 'NETWORK_FAILED')
  assert.equal(networkCalls, 1)
  await service.close()
})

test('invalid credentials and empty catalogs are rejected without committing secrets', async () => {
  const rejected = createGumloopHostServices({ authPorts: { bootstrapJson: async () => ({ status: 401, data: {} }) }, adapters, clock: () => 100 })
  await assert.rejects(rejected.adapter.begin(authContext), { code: 'GUMLOOP_CREDENTIAL_REJECTED' })
  await rejected.close()
  const empty = createGumloopHostServices({ authPorts: { bootstrapJson: async () => ({ status: 200, data: { model_groups: [] } }) }, adapters, clock: () => 100 })
  await assert.rejects(empty.adapter.begin(authContext), { code: 'GUMLOOP_NO_USABLE_MODELS' })
  await empty.close()
})

test('model service is account-scoped and refresh re-reads the live catalog', async () => {
  let calls = 0
  const host = createGumloopHostServices({ adapters, clock: () => 500 })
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

test('mismatched account scope and missing transport fail closed', async () => {
  const host = createGumloopHostServices({ adapters, clock: () => 500 })
  const context = providerContext(2)
  await assert.rejects(host.services.read.methods['models.list']({ accountRef: { ...context.accountRef, accountId: 'other' } }, context), { code: 'GUMLOOP_HOST_SCOPE_REQUIRED' })
  context.transport = undefined
  await assert.rejects(host.services.read.methods['models.list']({ accountRef: context.accountRef }, context), { code: 'GUMLOOP_TRANSPORT_NOT_READY' })
  await host.close()
})

test('usage reports unknown rather than treating no balance endpoint as zero', async () => {
  const host = createGumloopHostServices({ adapters, clock: () => 123456 })
  const context = providerContext(2)
  const snapshot = await host.services.read.methods['usage.read']({ accountRef: context.accountRef }, context)
  assert.equal(snapshot.state, 'unknown')
  assert.equal(snapshot.credits, null)
  assert.equal(snapshot.calls, null)
  assert.equal(snapshot.fetchedAt, 123456)
  await host.close()
})

test('the trusted failure classifier preserves provider-specific 402 semantics', async () => {
  const host = createGumloopHostServices({ adapters, clock: () => 1 })
  assert.deepEqual(host.onHttpFailure({ endpointId: 'chat', status: 402, diagnostic: { error: { code: 'credit_limit_exceeded' } }, signal: new AbortController().signal }), {
    code: 'GUMLOOP_CHAT_REFUSED', status: 402, retryable: false,
  })
  assert.equal(host.onHttpFailure({ endpointId: 'chat', status: 403, diagnostic: { error: { code: 'credit_limit_exceeded' } }, signal: new AbortController().signal }).code, 'GUMLOOP_CREDITS_EXHAUSTED')
  await host.close()
})

test('Gumloop maps public HTTP categories and keeps credit and retry semantics', async t => {
  const mapped = []
  const host = createGumloopHostServices({ adapters: { errors: { map(error, context) { mapped.push(context.status); return mapAdapterError(error, context) } } } })
  t.after(() => host.close())
  const failure = (status, diagnostic = {}) => host.onHttpFailure({ endpointId: 'chat', status, diagnostic, signal: new AbortController().signal })
  assert.deepEqual(failure(402, { error: { code: 'credit_limit_exceeded' } }), { code: 'GUMLOOP_CHAT_REFUSED', status: 402, retryable: false })
  assert.equal(failure(403, { error: { code: 'credit_limit_exceeded' } }).code, 'GUMLOOP_CREDITS_EXHAUSTED')
  assert.equal(failure(403).code, 'GUMLOOP_CHAT_REFUSED')
  assert.equal(failure(401).code, 'GUMLOOP_CHAT_FAILED')
  assert.equal(failure(429).code, 'GUMLOOP_CHAT_FAILED')
  assert.deepEqual(mapped, [403, 403, 401, 429])
})

test('Gumloop maps bootstrap HTTP failures without treating rate limits as credential failures', async t => {
  const mapped = []
  const host = createGumloopHostServices({ authPorts: { bootstrapJson: async () => ({ status: 429, data: {} }) }, adapters: {
    models: { normalize: rows => rows }, errors: { map(error, context) { mapped.push(context.status); return mapAdapterError(error, context) } },
  } })
  t.after(() => host.close())
  const input = { apiKey: 'fixture-api-key', userId: 'fixture-user-id' }
  await assert.rejects(host.adapter.begin({ packageId: 'gumloop', providerId: 'gumloop', method: { id: 'api-key' }, transactionId: 'transaction-429', nonce: 'fixture-nonce-1234567890', input, signal: new AbortController().signal }), { code: 'GUMLOOP_UPSTREAM_REJECTED' })
  assert.deepEqual(mapped, [429])
})

test('Gumloop models.list and login classify numeric HTTP status through the shared mapper', async t => {
  const mapped = []
  const host = createGumloopHostServices({
    authPorts: { bootstrapJson: async () => ({ status: 403, data: {} }) },
    adapters: { models: { normalize: rows => rows }, errors: { map(error, context) { mapped.push([error.status, context.status]); return mapAdapterError(error, context) } } },
    clock: () => 100,
  })
  t.after(() => host.close())
  const context = providerContext(1)
  context.transport.requestJson = async () => { throw Object.assign(new Error('private HTTP detail'), { status: 403 }) }
  await assert.rejects(host.services.read.methods['models.list']({ accountRef: context.accountRef }, context), { code: 'GUMLOOP_CREDENTIAL_REJECTED' })
  await assert.rejects(host.adapter.begin({ ...authContext, transactionId: 'transaction-http-403' }), { code: 'GUMLOOP_CREDENTIAL_REJECTED' })
  assert.deepEqual(mapped, [[403, 403], [403, 403]])
})
