import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { authMethods } from '../descriptors.mjs'
import { createRaccoonHostServices } from '../host.mjs'

const now = Date.parse('2026-11-28T12:00:00.000Z')
const accountRef = { packageId: 'raccoon', providerId: 'raccoon', accountId: 'account-1' }
const jwt = claims => `e30.${Buffer.from(JSON.stringify(claims)).toString('base64url')}.signature`

function memoryState() {
  let revision = 0, value = null
  const tails = new Map()
  const clone = item => item === null ? null : structuredClone(item)
  return {
    async read(key) { assert.equal(key, 'raccoon-v1'); return { revision, value: clone(value) } },
    async compareAndSwap(key, expected, next) {
      assert.equal(key, 'raccoon-v1')
      if (expected !== revision) throw Object.assign(new Error('conflict'), { code: 'HOST_STATE_REVISION_CONFLICT' })
      revision++
      value = clone(next)
      return { revision, value: clone(value) }
    },
    withActionLease(key, handler) {
      const previous = tails.get(key) ?? Promise.resolve()
      let release
      const gate = new Promise(resolve => { release = resolve })
      const current = previous.catch(() => {}).then(() => handler({ signal: undefined }))
      tails.set(key, gate)
      return current.finally(() => release())
    },
  }
}

function host({ authPorts = {}, requestJson, state = memoryState() } = {}) {
  const calls = []
  const services = createRaccoonHostServices({
    clock: () => now,
    random: length => new Uint8Array(length).fill(1),
    hash: value => createHash('sha256').update(value).digest('hex'),
    state,
    authPorts,
  })
  return {
    services, calls, state,
    context(extra = {}) {
      return {
        packageId: 'raccoon', providerId: 'raccoon', artifactDigest: 'a'.repeat(64),
        accountRef, expectedRevision: 1, credentialRef: { id: 'credential-1', revision: 1 },
        requestId: 'request-1', signal: undefined, state,
        transport: {
          async requestJson(plan, options) {
            calls.push({ plan, options })
            return requestJson ? requestJson(plan, options) : { code: 0, data: {} }
          },
        },
        ...extra,
      }
    },
  }
}

test('host model service uses the captured account context and dynamic catalogue', async t => {
  const fixture = host({ requestJson: async plan => {
    assert.match(plan.url, /\/api\/web\/llm\/v2\/model_catalog$/)
    return { code: 0, data: { categories: [{ models: [{ name: 'raccoon-live-model' }] }] } }
  } })
  t.after(() => fixture.services.close())
  const models = await fixture.services.services.read.methods['models.list']({ accountRef }, fixture.context())
  assert.equal(models.length, 1)
  assert.equal(models[0].id, 'raccoon-live-model')
  assert.deepEqual(models[0].accountRef, accountRef)
  assert.equal(models[0].contextWindow, null)
  assert.equal(fixture.calls.length, 1)
  assert.equal(fixture.calls[0].options.retry.maxAttempts, 1)
})

test('usage fallback caches the side-effectful setting observation for the day', async t => {
  let settings = 0
  const fixture = host({ requestJson: async plan => {
    if (plan.url.endsWith('/api/web/points/v1/balance')) throw new Error('balance unavailable')
    if (plan.url.endsWith('/api/web/office/v3/setting_info')) { settings++; return { code: 0, data: { available_points: 800, daily_points: 240 } } }
    throw new Error('optional endpoint unavailable')
  } })
  t.after(() => fixture.services.close())
  const read = fixture.services.services.read.methods['usage.read']
  const first = await read({ accountRef }, fixture.context())
  const second = await read({ accountRef }, fixture.context())
  assert.equal(settings, 1)
  assert.equal(first.credits, 800)
  assert.equal(second.credits, 800)
  assert.equal(first.extensions.raccoon.balanceSource, 'setting-info')
  assert.equal(second.extensions.raccoon.balanceSource, 'setting-info-cache')
})

test('temporary restriction stops usage fallbacks and checkin grants', async t => {
  for (const thrown of [false, true]) {
    const fixture = host({ requestJson: async () => {
      if (thrown) throw Object.assign(new Error('upstream rejected'), { status: 401, details: { error: { code: 200109 } } })
      return { code: 200109 }
    } })
    t.after(() => fixture.services.close())
    await assert.rejects(fixture.services.services.read.methods['usage.read']({ accountRef }, fixture.context()), { code: 'RACCOON_ACCOUNT_RESTRICTED', retryable: false })
    assert.equal(fixture.calls.some(({ plan }) => /setting_info|\/auth\/refresh/.test(plan.url)), false)
    assert.equal(fixture.calls.filter(({ plan }) => plan.url.includes('/bills')).length, 1)
    fixture.calls.length = 0
    const result = await fixture.services.services.actions.invoke({ requestId: 'action-restricted', actionId: 'checkin', accountRef, input: {}, idempotencyKey: 'restricted' }, fixture.context())
    assert.equal(result.error.code, 'RACCOON_ACCOUNT_RESTRICTED')
    assert.match(result.error.message, /账号暂时受限.*等待/)
    assert.equal(result.error.retryable, false)
    assert.equal(fixture.calls.length, 1)
  }
})

test('checkin persists its receipt and replays by idempotency key without repeating grants', async t => {
  let settingCalls = 0, onboardingCalls = 0, billCalls = 0
  const created = Date.parse('2026-11-28T03:00:00.000Z')
  const fixture = host({ requestJson: async plan => {
    const pathname = new URL(plan.url).pathname
    if (pathname === '/api/web/points/v1/bills') {
      billCalls++
      return { code: 0, data: { has_more: false, items: billCalls === 1 ? [] : [
        { bill_id: 'daily-new', points: 300, biz_type: 'daily_grant', created_at: created },
        { bill_id: 'reward-new', points: 100, biz_type: 'reward_grant', created_at: created },
      ] } }
    }
    if (pathname === '/api/web/office/v3/setting_info') { settingCalls++; return { code: 0, data: { available_points: 900, daily_points: 300 } } }
    if (pathname === '/api/web/desktop/v1/login/points/grant') { onboardingCalls++; return { code: 0, data: { granted: true, popup: { points: 100 } } } }
    throw new Error(`unexpected endpoint: ${plan.url}`)
  } })
  t.after(() => fixture.services.close())
  const action = fixture.services.services.actions.invoke
  const request = { requestId: 'action-1', actionId: 'checkin', accountRef, input: {}, idempotencyKey: 'once-1' }
  const first = await action(request, fixture.context())
  const replay = await action({ ...request, requestId: 'action-2' }, fixture.context())
  assert.equal(first.state, 'succeeded', JSON.stringify(first))
  assert.equal(first.result.outcome, 'claimed')
  assert.equal(first.result.credit, 400)
  assert.equal(replay.requestId, 'action-2')
  assert.equal(replay.result.credit, 400)
  assert.equal(settingCalls, 1)
  assert.equal(onboardingCalls, 1)
  assert.equal(billCalls, 2)
})

test('uncertain setting failure is never blindly retried', async t => {
  let settingCalls = 0
  const fixture = host({ requestJson: async plan => {
    if (plan.url.endsWith('/api/web/points/v1/bills')) return { code: 0, data: { has_more: false, items: [] } }
    if (plan.url.endsWith('/api/web/office/v3/setting_info')) { settingCalls++; throw new Error('response lost') }
    throw new Error('unexpected endpoint')
  } })
  t.after(() => fixture.services.close())
  const action = fixture.services.services.actions.invoke
  const first = await action({ requestId: 'action-1', actionId: 'checkin', accountRef, input: {}, idempotencyKey: 'once-1' }, fixture.context())
  const second = await action({ requestId: 'action-2', actionId: 'checkin', accountRef, input: {}, idempotencyKey: 'once-2' }, fixture.context())
  assert.equal(first.result.outcome, 'unconfirmed')
  assert.equal(second.result.reconciliationRequired, true)
  assert.equal(settingCalls, 1)
})

test('browser adapter keeps vendor state separate and validates exchanged credentials privately', async t => {
  const token = jwt({ sub: 'account-subject', exp: Math.floor(now / 1000) + 3600 })
  let callbackState, openedUrl
  const authPorts = {
    async authorizeLoopback(input) {
      openedUrl = input.authorizationUrl
      callbackState = input.state
      return { state: callbackState, code: 'authorization-code' }
    },
    async bootstrapJson(plan, options) {
      assert.equal(options.signal, undefined)
      assert.equal(typeof plan.endpointId, 'string')
      if (plan.endpointId === 'raccoon.auth.exchange') return { code: 0, data: { access_token: token, refresh_token: 'refresh-private' } }
      if (plan.endpointId === 'raccoon.auth.user_info') return { code: 0, data: { phone: '13800138000' } }
      throw new Error('unexpected bootstrap endpoint')
    },
  }
  const fixture = host({ authPorts })
  t.after(() => fixture.services.close())
  const authContext = { transactionId: 'auth-1', nonce: 'host-correlation-nonce-123456789', method: authMethods[0], input: null, signal: undefined }
  const done = await fixture.services.adapter.begin(authContext)
  assert.equal(done.state, 'completed')
  assert.match(callbackState, /^[a-f0-9]{64}$/)
  assert.notEqual(callbackState, authContext.nonce)
  assert.match(openedUrl, /\/code\/authorize\?/)
  assert.equal(done.credential.secrets.accessToken, token)
  assert.equal(done.credential.secrets.refreshToken, 'refresh-private')
  assert.equal(done.credential.secrets.maskedPhone, '138****8000')
  assert.match(openedUrl, /state=[a-f0-9]{64}/)
})

test('browser adapter prepares the callback before constructing the vendor authorization URL', async t => {
  const calls = [], navigateUri = 'http://127.0.0.1:28432/auth/callback'
  const token = jwt({ sub: 'account-subject', exp: Math.floor(now / 1000) + 3600 })
  const fixture = host({ authPorts: {
    async prepareLoopback(input) {
      calls.push('prepare')
      assert.equal(input.flowId, 'raccoon-browser-login')
      assert.equal(input.transactionId, 'prepared-auth')
      assert.equal(input.callbackPath, '/auth/callback')
      assert.deepEqual(input.callbackPorts, [0])
      return { navigateUri }
    },
    async authorizeLoopback(input) {
      calls.push('authorize')
      assert.equal(input.navigateUri, navigateUri)
      const url = new URL(input.authorizationUrl)
      assert.equal(url.searchParams.get('redirect'), navigateUri)
      assert.equal(url.searchParams.get('desktop_callback'), 'loopback')
      assert.equal(url.searchParams.get('state'), input.state)
      return { state: input.state, code: 'authorization-code' }
    },
    async bootstrapJson(plan) { return plan.endpointId === 'raccoon.auth.exchange' ? { code: 0, data: { access_token: token, refresh_token: 'refresh-private' } } : { code: 0, data: {} } },
  } })
  t.after(() => fixture.services.close())
  const done = await fixture.services.adapter.begin({ transactionId: 'prepared-auth', nonce: 'host-correlation-nonce-123456789', method: authMethods[0], input: null })
  assert.equal(done.state, 'completed')
  assert.deepEqual(calls, ['prepare', 'authorize'])
})

test('browser adapter rejects invalid prepared callback before opening the browser', async t => {
  for (const navigateUri of ['https://127.0.0.1:28432/auth/callback', 'http://attacker.invalid:28432/auth/callback', 'http://127.0.0.1:28432/wrong', 'http://127.0.0.1:28432/auth/callback?next=attacker']) {
    const fixture = host({ authPorts: { async prepareLoopback() { return { navigateUri } }, async authorizeLoopback() { assert.fail('must not authorize') } } })
    t.after(() => fixture.services.close())
    await assert.rejects(fixture.services.adapter.begin({ transactionId: 'invalid-prepare', nonce: 'host-correlation-nonce-123456789', method: authMethods[0], input: null }), { code: 'RACCOON_LOOPBACK_URI_INVALID' })
  }
})

test('browser adapter rejects a callback state from another flow', async t => {
  const token = jwt({ sub: 'account-subject' })
  const fixture = host({ authPorts: {
    async authorizeLoopback(input) { return { state: `${input.state}-foreign`, code: 'authorization-code' } },
    async bootstrapJson() { return { code: 0, data: { access_token: token, refresh_token: 'refresh-private' } } },
  } })
  t.after(() => fixture.services.close())
  await assert.rejects(fixture.services.adapter.begin({ transactionId: 'auth-foreign', nonce: 'host-correlation-nonce-123456789', method: authMethods[0], input: null, signal: undefined }), error => error.code === 'RACCOON_CALLBACK_MISMATCH')
})

test('desktop auth imports only the explicit selection and discards desktop refresh material', async t => {
  const token = jwt({ sub: 'account-subject' })
  const selections = []
  const fixture = host({ authPorts: {
    desktopImport: {
      async readSelected(input) { selections.push(input.selection); return { accessToken: token, refreshToken: 'must-not-be-consumed' } },
    },
    async bootstrapJson(plan) {
      assert.equal(plan.endpointId, 'raccoon.auth.user_info')
      return { code: 0, data: { phone: '13800138000' } }
    },
  } })
  t.after(() => fixture.services.close())
  const done = await fixture.services.adapter.begin({
    transactionId: 'auth-desktop-1', nonce: 'host-correlation-nonce-123456789',
    method: authMethods[2], input: { selection: 'selected-file-1' }, signal: undefined,
  })
  assert.deepEqual(selections, ['selected-file-1'])
  assert.equal(done.state, 'completed')
  assert.equal(done.credential.secrets.raccoonSource, 'desktop')
  assert.equal(done.credential.secrets.desktopSelection, 'selected-file-1')
  assert.equal(Object.hasOwn(done.credential.secrets, 'refreshToken'), false)
})
