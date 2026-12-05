import test from 'node:test'
import assert from 'node:assert/strict'
import { createZcodeHostServices } from '../host.mjs'

const accountRef = { packageId: 'zcode', providerId: 'zcode', accountId: 'acct-1' }
function state() { let revision = 0; let value = null; return { async read() { return { revision, value } }, async compareAndSwap(_key, expected, next) { assert.equal(expected, revision); revision++; value = structuredClone(next); return { revision, value } }, async withActionLease(_key, run) { return run({ signal: undefined }) } } }
function fixture(response) { const calls = []; const services = createZcodeHostServices({ clock: () => 1900000000000, state: state() }); const context = { packageId: 'zcode', providerId: 'zcode', artifactDigest: 'a'.repeat(64), accountRef, expectedRevision: 1, credentialRef: { id: 'c1', revision: 1 }, state: services.state, transport: { async requestJson(plan) { calls.push(plan); return response(plan) } } }; return { services, context, calls } }

test('host model and usage services use fixed endpoint profiles', async t => {
  const f = fixture(plan => plan.extensions.ofmNative.endpointId === 'zcode.catalog' ? { data: { builtinModels: { 0: { modelId: 'GLM-5.3', contextWindow: 1000 } } } } : { data: { balances: [{ unit_type: 'token', remaining_units: 3 }] } })
  t.after(() => f.services.close())
  const models = await f.services.services.read.methods['models.list']({ accountRef }, f.context)
  assert.equal(models[0].id, 'GLM-5.3')
  const usage = await f.services.services.read.methods['usage.read']({ accountRef }, f.context)
  assert.equal(usage.credits, 3)
  assert.ok(f.calls.every(plan => new URL(plan.url).origin === 'https://zcode.z.ai'))
})

test('token auth uses explicit import and does not persist refresh material', async t => {
  const services = createZcodeHostServices({ clock: () => 1, random: n => new Uint8Array(n).fill(1) })
  t.after(() => services.close())
  const done = await services.adapter.begin({ transactionId: 'auth-1', nonce: 'nonce-1234567890123456', method: { id: 'token-import' }, input: { token: 'Bearer opaque-token', provider: 'zai' } })
  assert.equal(done.credential.secrets.zcodeToken, 'opaque-token')
  assert.equal(Object.hasOwn(done.credential.secrets, 'refreshToken'), false)
  assert.match(done.credential.secrets.deviceMid, /^[a-f0-9-]{36}$/)
})

const authInput = { transactionId: 'oauth-1', nonce: 'nonce-1234567890123456', method: { id: 'browser-oauth' }, input: { provider: 'bigmodel' } }

test('generic bootstrap device OAuth pins init and dynamic poll profiles, then returns a scoped credential', async t => {
  let at = 1900000000000
  const calls = []
  const services = createZcodeHostServices({ clock: () => at, random: n => new Uint8Array(n).fill(2), authPorts: {
    async bootstrapJson(plan, options) {
      calls.push({ plan, options })
      if (plan.endpointId === 'zcode.oauth.init') return { code: 0, data: { flow_id: 'flow_123', authorize_url: 'https://bigmodel.cn/login?state=upstream-state', expires_at: at / 1000 + 300, poll_interval_sec: 2 } }
      return calls.filter(row => row.plan.endpointId === 'zcode.oauth.poll').length === 1
        ? { code: 0, data: { status: 'pending' } }
        : { code: 0, data: { status: 'ready', token: 'zcode-jwt', user: { user_id: 'subject-1' }, bigmodel: { access_token: 'vendor-secret' } } }
    },
  } })
  t.after(() => services.close())
  const begun = await services.adapter.begin(authInput)
  assert.equal(begun.state, 'waiting')
  assert.equal(begun.presentation.pollIntervalMs, 2000)
  assert.equal(new URL(begun.presentation.authorizationUrl).origin, 'https://bigmodel.cn')
  assert.equal(calls[0].plan.endpointId, 'zcode.oauth.init')
  assert.deepEqual(calls[0].plan.body, { provider: 'bigmodel' })
  assert.equal(calls[0].plan.headers, undefined)
  assert.match(calls[0].options.credential.secrets.flowSecret, /^[a-f0-9]{64}$/)
  assert.equal(services.requestProfiles['zcode.oauth.poll'].path, '/api/v1/oauth/cli/poll/{flowId}')
  assert.deepEqual(services.requestProfiles['zcode.oauth.poll'].pathParams, { flowId: { pattern: '^[A-Za-z0-9_-]{1,256}$' } })
  assert.deepEqual(services.requestProfiles['zcode.catalog'].queryKeys, ['app_version', 'platform'])
  assert.equal(services.requestProfiles['zcode.start.chat'].staticHeaders['anthropic-version'], '2023-06-01')
  assert.deepEqual(services.requestProfiles['zcode.start.chat'].headers.accept.enum, ['text/event-stream', 'application/json'])
  assert.ok(services.requestProfiles['zcode.balance'].credentialBindings.some(row => row.name === 'x-device-mid' && row.secret === 'deviceMid'))
  const early = await services.adapter.step({ ...authInput, input: {}, privateState: begun.privateState })
  assert.equal(early.state, 'waiting')
  assert.equal(calls.length, 1)
  at += 2000
  const pending = await services.adapter.step({ ...authInput, input: {}, privateState: early.privateState })
  assert.equal(pending.state, 'waiting')
  assert.deepEqual(calls[1].plan.pathParams, { flowId: 'flow_123' })
  assert.equal(calls[1].plan.url, undefined)
  assert.deepEqual(calls[1].options.credential, calls[0].options.credential)
  at += 2000
  const done = await services.adapter.step({ ...authInput, input: {}, privateState: pending.privateState })
  assert.equal(done.state, 'completed')
  assert.equal(done.credential.secrets.zcodeToken, 'zcode-jwt')
  assert.equal(done.credential.secrets.subject, 'subject-1')
  assert.equal(done.credential.secrets.deviceMid, calls[0].options.credential.secrets.deviceMid)
  assert.equal(Object.hasOwn(done.credential.secrets, 'flowSecret'), false)
})

test('generic OAuth rejects transaction mismatch, malformed flow, denial and expired flow without credential leakage', async t => {
  let at = 1900000000000, polls = 0
  const services = createZcodeHostServices({ clock: () => at, random: n => new Uint8Array(n).fill(3), authPorts: { async bootstrapJson(plan) {
    if (plan.endpointId === 'zcode.oauth.init') return { code: 0, data: { flow_id: 'flow-1', authorize_url: 'https://chat.z.ai/authorize', expires_at: at / 1000 + 3, poll_interval_sec: 1 } }
    polls++; return { code: 0, data: { status: 'failed', msg: 'private-token-should-not-leak' } }
  } } })
  t.after(() => services.close())
  const begun = await services.adapter.begin(authInput)
  await assert.rejects(services.adapter.step({ ...authInput, nonce: 'different-nonce-123456', privateState: begun.privateState }), { code: 'ZCODE_AUTH_TRANSACTION_MISMATCH' })
  at += 1000
  await assert.rejects(services.adapter.step({ ...authInput, privateState: begun.privateState }), { code: 'ZCODE_AUTH_DENIED' })
  at += 3000
  await assert.rejects(services.adapter.step({ ...authInput, privateState: begun.privateState }), { code: 'ZCODE_AUTH_EXPIRED' })
  assert.equal(polls, 1)
  const bad = createZcodeHostServices({ clock: () => at, random: n => new Uint8Array(n).fill(1), authPorts: { async bootstrapJson() { return { data: { flow_id: '../escape', authorize_url: 'https://chat.z.ai/authorize' } } } } })
  t.after(() => bad.close())
  await assert.rejects(bad.adapter.begin(authInput), { code: 'ZCODE_OAUTH_START_INVALID' })
})

test('refresh uses explicit endpoint ID and private body credential binding, preserving device identity', async t => {
  const calls = []
  const services = createZcodeHostServices({ clock: () => 1, authPorts: { async bootstrapJson(plan, options) { calls.push({ plan, options }); return { code: 0, data: { zcode_jwt: 'new-token' } } } } })
  t.after(() => services.close())
  const old = { zcodeToken: 'old-token', provider: 'zai', deviceMid: 'stable-device', subject: 'user-1' }
  const next = await services.adapter.refresh({ accountRef, credential: { secrets: old } })
  assert.equal(next.secrets.zcodeToken, 'new-token')
  assert.equal(next.secrets.deviceMid, 'stable-device')
  assert.deepEqual(calls[0].plan, { endpointId: 'zcode.oauth.refresh', body: {} })
  assert.deepEqual(calls[0].options.credential.secrets, old)
  assert.ok(services.requestProfiles['zcode.oauth.refresh'].credentialBindings.some(row => row.target === 'body' && row.path[0] === 'token' && row.secret === 'zcodeToken'))
})

test('legacy OAuth injection remains compatible without generic bootstrap', async t => {
  const services = createZcodeHostServices({ clock: () => 1, authPorts: {
    async oauthStart() { return { flowId: 'old-flow', authorizationUrl: 'https://chat.z.ai/authorize' } },
    async oauthPoll() { return { token: 'old-port-token', deviceMid: 'old-device', subject: 'old-subject' } },
    async oauthRefresh() { return { token: 'old-port-renewed' } },
  } })
  t.after(() => services.close())
  const done = await services.adapter.begin(authInput)
  assert.equal(done.credential.secrets.zcodeToken, 'old-port-token')
  const renewed = await services.adapter.refresh({ credential: done.credential })
  assert.equal(renewed.secrets.zcodeToken, 'old-port-renewed')
})
