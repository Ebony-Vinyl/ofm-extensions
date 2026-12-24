import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { createAutoClawHostServices, HOST_CONTRACT, REQUEST_PROFILES } from '../host.mjs'

const now = Date.parse('2026-11-28T12:00:00.000Z')
const accountRef = { packageId: 'autoclaw', providerId: 'autoclaw-cn', accountId: 'account-1' }
const intlRef = { packageId: 'autoclaw', providerId: 'autoclaw', accountId: 'account-intl' }
const jwt = claims => `e30.${Buffer.from(JSON.stringify(claims)).toString('base64url')}.signature`

function endpointForRequest(plan) {
  const url = new URL(plan.url)
  const matches = Object.entries(REQUEST_PROFILES).filter(([, profile]) =>
    profile.origin === url.origin && profile.path === url.pathname && profile.method === plan.method)
  assert.equal(matches.length, 1, `request must resolve to one registered profile: ${plan.method} ${url.origin}${url.pathname}`)
  return matches[0][0]
}

function memoryState() {
  let revision = 0, value = null
  const tails = new Map()
  return {
    async read(key) { return { revision, value: value === null ? null : structuredClone(value) } },
    async compareAndSwap(key, expected, next) {
      if (expected !== revision) throw Object.assign(new Error('conflict'), { code: 'HOST_STATE_REVISION_CONFLICT' })
      revision++
      value = structuredClone(next)
      return { revision, value: structuredClone(value) }
    },
    withActionLease(key, handler) {
      const prior = tails.get(key) ?? Promise.resolve()
      let release
      const gate = new Promise(resolve => { release = resolve })
      const current = prior.catch(() => {}).then(() => handler({ signal: undefined }))
      tails.set(key, gate)
      return current.finally(() => release())
    },
  }
}

function baseContext(ref, transport, state, extra = {}) {
  return {
    packageId: 'autoclaw', providerId: ref.providerId, artifactDigest: 'a'.repeat(64),
    accountRef: ref, expectedRevision: 1, credentialRef: { id: 'credential-1', revision: 1 },
    requestId: 'request-1', signal: undefined, state, transport, ...extra,
  }
}

test('fixed endpoint profiles pin origins and bindings by logical endpoint', async t => {
  assert.equal(HOST_CONTRACT, 'ofm-autoclaw-host/1')
  assert.equal(REQUEST_PROFILES['autoclaw.chat'].origin, 'https://autoglm-api.autoglm.ai')
  assert.equal(REQUEST_PROFILES['autoclaw.chat'].credentialBinding, 'chat')
  assert.equal(REQUEST_PROFILES['autoclaw.chat'].staticHeaders.accept, undefined)
  assert.deepEqual(REQUEST_PROFILES['autoclaw.chat'].headers.accept.enum, ['text/event-stream', 'application/json'])
  assert.deepEqual(REQUEST_PROFILES['autoclaw-cn.chat'].headers.accept.enum, ['text/event-stream', 'application/json'])
  assert.equal(REQUEST_PROFILES['autoclaw.catalog'].credentialBinding, 'rest')
  assert.equal(REQUEST_PROFILES['autoclaw.oauth.google.url'].method, 'POST')
  const services = createAutoClawHostServices({ clock: () => now, random: n => new Uint8Array(n).fill(1), hash: value => createHash('md5').update(value).digest('hex') })
  t.after(() => services.close())
  assert.equal(services.integrationStatus.chatDiagnostics, 'TRUSTED_CLASSIFIER_READY')
  assert.equal(REQUEST_PROFILES['autoclaw.refresh'].path, '/userapi/v1/refresh')
  assert.equal(REQUEST_PROFILES['autoclaw-cn.refresh'].origin, 'https://autoglm-api.zhipuai.cn')
  assert.equal(REQUEST_PROFILES['autoclaw-cn.refresh'].path, '/userapi/v1/agent-refresh')
  assert.deepEqual(services.onHttpFailure({ endpointId: 'autoclaw.chat', status: 401 }), {
    code: 'AUTOCLAW_AUTH_EXPIRED', status: 401, kind: 'expired', retryable: false,
  })
  assert.deepEqual(services.onHttpFailure({ endpointId: 'autoclaw.chat', status: 403, diagnostic: { code: 810000, message: 'Quota used up' } }), {
    code: 'AUTOCLAW_QUOTA_EXHAUSTED', status: 429, kind: 'quota', retryable: false,
  })
  assert.deepEqual(services.onHttpFailure({ endpointId: 'autoclaw-cn.chat', status: 403, diagnostic: { error: { code: 410004, message: 'Account banned' } } }), {
    code: 'AUTOCLAW_ACCOUNT_BANNED', status: 403, kind: 'banned', retryable: false,
  })
  const hostileDiagnostic = { code: 'token-secret-must-not-escape', message: `temporary token-secret-must-not-escape\u0000${'x'.repeat(600)}` }
  const ordinary = services.onHttpFailure({ endpointId: 'autoclaw.chat', status: 503, diagnostic: hostileDiagnostic })
  assert.deepEqual(ordinary, { code: 'AUTOCLAW_CHAT_HTTP_FAILED', status: 503, kind: 'error', retryable: false })
  assert.equal(JSON.stringify(ordinary).includes('token-secret-must-not-escape'), false)
  assert.deepEqual(Object.keys(ordinary).sort(), ['code', 'kind', 'retryable', 'status'])
  assert.throws(() => services.onHttpFailure({ endpointId: 'autoclaw.profile', status: 401 }), { code: 'AUTOCLAW_HTTP_FAILURE_ENDPOINT_INVALID' })
  assert.throws(() => services.onHttpFailure({ endpointId: 'autoclaw.chat', status: 200 }), { code: 'AUTOCLAW_HTTP_DIAGNOSTIC_INVALID' })
  assert.throws(() => services.onHttpFailure({ endpointId: 'autoclaw.chat', status: 600 }), { code: 'AUTOCLAW_HTTP_DIAGNOSTIC_INVALID' })
})

test('transport signer preserves the draft and resolves provider scope from host context', async t => {
  const services = createAutoClawHostServices({ clock: () => now, random: n => new Uint8Array(n).fill(1), hash: (value, options) => createHash(options.algorithm).update(value).digest('hex') })
  t.after(() => services.close())
  for (const ref of [accountRef, intlRef]) {
    const draft = { url: `${REQUEST_PROFILES[`${ref.providerId}.chat`].origin}/chat`, method: 'POST', headers: { accept: 'text/event-stream', 'X-Authorization': 'Bearer scoped-secret' }, body: new Uint8Array([1, 2]) }
    const signed = services.signers['autoclaw-sign-in-v1'](draft, { accountRef: ref })
    assert.equal(signed.url, draft.url)
    assert.equal(signed.method, draft.method)
    assert.equal(signed.body, draft.body)
    assert.equal(signed.headers.accept, 'text/event-stream')
    assert.equal(signed.headers['X-Authorization'], 'Bearer scoped-secret')
    assert.equal(signed.headers['x-channel'], ref.providerId === 'autoclaw-cn' ? 'AutoClaw26' : 'official')
    assert.match(signed.headers['x-auth-sign'], /^[a-f0-9]{32}$/)
    assert.deepEqual(draft.headers, { accept: 'text/event-stream', 'X-Authorization': 'Bearer scoped-secret' })
  }
  assert.match(services.signers['autoclaw-sign-in-v1']({ providerId: 'autoclaw-cn' })['x-auth-sign'], /^[a-f0-9]{32}$/)
  assert.deepEqual(REQUEST_PROFILES['autoclaw.wallets'].queryKeys, ['biz_app_id'])
  assert.deepEqual(REQUEST_PROFILES['autoclaw.ledger'].queryKeys, ['biz_app_id', 'page_size', 'wallet_scope'])
})

test('SMS begin/step and refresh use host-owned bootstrap endpoint IDs', async t => {
  const calls = []
  const token = jwt({ sub: 'subject-1', exp: Math.floor(now / 1000) + 3600, device_id: 'device-1' })
  const services = createAutoClawHostServices({
    clock: () => now, random: n => new Uint8Array(n).fill(1), hash: value => createHash('md5').update(value).digest('hex'),
    authPorts: { async bootstrapJson(plan, options) { calls.push({ plan, options }); return { code: 0, data: { access_token: token, refresh_token: 'refresh-1' } } } },
  })
  t.after(() => services.close())
  const context = { providerId: 'autoclaw-cn', transactionId: 'sms-1', nonce: 'nonce-1234567890123456', method: { id: 'sms' }, input: { phone: '13800138000' }, signal: undefined }
  const pending = await services.adapter.begin(context)
  assert.equal(pending.state, 'waiting')
  assert.equal(calls[0].plan.endpointId, 'autoclaw-cn.sms.send')
  assert.equal(calls[0].plan.body.source_id, 'autoclaw')
  assert.match(calls[0].plan.body.device_id, /^[a-f0-9]{32}$/)
  const done = await services.adapter.step({ ...context, input: { code: '123456' }, privateState: pending.privateState })
  assert.equal(done.credential.secrets.subject, 'subject-1')
  assert.equal(calls[1].plan.endpointId, 'autoclaw-cn.sms.login')
  assert.equal(calls[1].plan.body.source_id, 'autoclaw')
  assert.equal(calls[1].plan.body.device_id, calls[0].plan.body.device_id)
  assert.equal(calls[1].plan.body.phone, '13800138000')
  const refreshed = await services.adapter.refresh({ accountRef, requestId: 'refresh-1', signal: undefined, credential: done.credential })
  assert.equal(refreshed.secrets.refreshToken, 'refresh-1')
  assert.equal(calls[2].plan.endpointId, 'autoclaw-cn.refresh')
  assert.deepEqual(calls[2].plan.body, { source_id: 'autoclaw', refresh_token: 'refresh-1', device_id: 'device-1' })
  assert.equal(calls.every(call => call.plan.url === undefined && call.plan.headers === undefined), true)
})

test('adapter refresh preserves package cancellation and authentication-expired errors', async t => {
  for (const code of ['AUTOCLAW_CANCELLED', 'AUTOCLAW_AUTH_EXPIRED']) {
    const services = createAutoClawHostServices({
      clock: () => now,
      authPorts: { async bootstrapJson() { throw Object.assign(new Error('failure'), { code }) } },
    })
    t.after(() => services.close())
    await assert.rejects(services.adapter.refresh({
      providerId: 'autoclaw-cn', requestId: 'refresh-failure', signal: undefined,
      credential: { secrets: { refreshToken: 'refresh-1' } },
    }), { code })
  }
})

test('browser loopback stays bounded to a flow and OAuth callback result', async t => {
  const calls = []
  const token = jwt({ sub: 'intl-subject', exp: Math.floor(now / 1000) + 3600 })
  let expectedState
  let navigateUri
  const authUrl = 'https://login.example.test/authorize?client_id=autoclaw&state=state-1'
  const services = createAutoClawHostServices({
    clock: () => now, random: n => new Uint8Array(n).fill(2), hash: value => createHash('md5').update(value).digest('hex'),
    authPorts: {
      async bootstrapJson(plan) {
        calls.push(plan)
        if (plan.endpointId.endsWith('.url')) {
          assert.deepEqual(plan.body, { source_id: 'autoclaw', device_id: plan.body.device_id, navigate_uri: navigateUri, ali_captcha_verify_param: 'captcha-receipt-1' })
          assert.match(plan.body.device_id, /^[a-f0-9]{32}$/)
          return { code: 0, data: { url: authUrl, state: expectedState = 'state-1' } }
        }
        assert.equal(plan.body.source_id, 'autoclaw')
        assert.equal(plan.body.navigate_uri, navigateUri)
        assert.equal(plan.body.state, expectedState)
        assert.equal(plan.body.code, 'code-1')
        return { code: 0, data: { access_token: token, refresh_token: 'refresh-intl' } }
      },
      async prepareLoopback(input) {
        assert.deepEqual(input.callbackPorts, [18432, 19654, 19723, 53699])
        assert.equal(input.callbackPath, '/auth/callback-google')
        return { navigateUri: navigateUri = 'http://localhost:18432/auth/callback-google', captchaReceipt: 'captcha-receipt-1' }
      },
      async authorizeLoopback(input) {
        assert.equal(input.flowId, 'autoclaw-google')
        assert.equal(input.authorizationUrl, authUrl)
        assert.equal(input.expectedState, expectedState)
        assert.equal(input.navigateUri, navigateUri)
        return { code: 'code-1', state: expectedState }
      },
    },
  })
  t.after(() => services.close())
  const done = await services.adapter.begin({ providerId: 'autoclaw', transactionId: 'oauth-1', nonce: 'nonce-1234567890123456', method: { id: 'google-oauth' }, input: null, signal: undefined })
  assert.equal(done.state, 'completed')
  assert.equal(done.credential.secrets.subject, 'intl-subject')
  assert.equal(done.credential.secrets.deviceId.length, 32)
  assert.deepEqual(calls.map(row => row.endpointId), ['autoclaw.oauth.google.url', 'autoclaw.oauth.google.login'])
})

test('OAuth rejects URL/state mismatch and malformed loopback code or state before token exchange', async t => {
  const token = jwt({ sub: 'intl-subject', exp: Math.floor(now / 1000) + 3600 })
  const context = { providerId: 'autoclaw', transactionId: 'oauth-invalid', nonce: 'nonce-1234567890123456', method: { id: 'google-oauth' }, input: null, signal: undefined }

  let loginCalls = 0, loopbackCalls = 0
  const mismatchedUrl = createAutoClawHostServices({
    clock: () => now, random: n => new Uint8Array(n).fill(2), hash: value => createHash('md5').update(value).digest('hex'),
    authPorts: {
      async bootstrapJson(plan) {
        if (plan.endpointId.endsWith('.url')) return { code: 0, data: { url: 'https://login.example.test/authorize?state=url-state', state: 'response-state' } }
        loginCalls++
        return { code: 0, data: { access_token: token, refresh_token: 'refresh-intl' } }
      },
      async prepareLoopback() { return { navigateUri: 'http://localhost:18432/auth/callback-google' } },
      async authorizeLoopback() { loopbackCalls++; return { code: 'code-1', state: 'response-state' } },
    },
  })
  t.after(() => mismatchedUrl.close())
  await assert.rejects(mismatchedUrl.adapter.begin(context), { code: 'AUTOCLAW_OAUTH_RESPONSE_INVALID' })
  assert.equal(loopbackCalls, 0)
  assert.equal(loginCalls, 0)

  for (const callback of [
    { code: 'code-1', state: 'wrong-state' },
    { code: '', state: 'state-1' },
    { code: '  ', state: 'state-1' },
    { code: 'code-1', state: 'state-1\n' },
  ]) {
    let exchanged = 0
    const services = createAutoClawHostServices({
      clock: () => now, random: n => new Uint8Array(n).fill(2), hash: value => createHash('md5').update(value).digest('hex'),
      authPorts: {
        async bootstrapJson(plan) {
          if (plan.endpointId.endsWith('.url')) return { code: 0, data: { url: 'https://login.example.test/authorize?state=state-1' } }
          exchanged++
          return { code: 0, data: { access_token: token, refresh_token: 'refresh-intl' } }
        },
        async prepareLoopback() { return { navigateUri: 'http://localhost:18432/auth/callback-google' } },
        async authorizeLoopback() { return callback },
      },
    })
    t.after(() => services.close())
    await assert.rejects(services.adapter.begin(context), { code: 'AUTOCLAW_CALLBACK_MISMATCH' })
    assert.equal(exchanged, 0)
  }
})

test('OAuth refuses unregistered callback origins, ports, paths and query injection before bootstrap', async t => {
  for (const navigateUri of [
    'https://localhost:18432/auth/callback-google',
    'http://127.0.0.1:18432/auth/callback-google',
    'http://localhost:12345/auth/callback-google',
    'http://localhost:18432/auth/callback-zai',
    'http://localhost:18432/auth/callback-google?return=https://attacker.invalid',
  ]) {
    let bootstrapCalls = 0
    const services = createAutoClawHostServices({
      clock: () => now, random: n => new Uint8Array(n).fill(3), hash: value => createHash('md5').update(value).digest('hex'),
      authPorts: {
        async prepareLoopback() { return { navigateUri } },
        async bootstrapJson() { bootstrapCalls++; return { code: 0, data: {} } },
      },
    })
    t.after(() => services.close())
    await assert.rejects(services.adapter.begin({
      providerId: 'autoclaw', transactionId: `invalid-${bootstrapCalls}-${navigateUri.length}`, nonce: 'nonce-1234567890123456',
      method: { id: 'google-oauth' }, input: null, signal: undefined,
    }), { code: 'AUTOCLAW_LOOPBACK_URI_INVALID' })
    assert.equal(bootstrapCalls, 0)
  }
})

test('models, usage and check-in use account-scoped transport/state', async t => {
  const state = memoryState(); let task = 0; let checkin = 0; const calls = []
  const services = createAutoClawHostServices({ clock: () => now, random: n => new Uint8Array(n).fill(1), hash: value => createHash('md5').update(value).digest('hex'), state })
  t.after(() => services.close())
  const transport = { async requestJson(plan) {
    calls.push(plan)
    assert.equal(Object.hasOwn(plan, 'extensions'), false)
    const endpointId = endpointForRequest(plan)
    if (endpointId.endsWith('.catalog')) return { code: 0, data: { models: [{ id: 'live-model', name: 'Live model', input: ['text'] }] } }
    if (endpointId.endsWith('.wallets')) return { code: 0, data: { total_balance: 42, wallets: [] } }
    if (endpointId.endsWith('.ledger')) return { code: 0, data: { items: [{ wallet_scope: 'campaign', mutation_type: 'credit', wallet_id: 'campaign-1', amount: 10 }] } }
    if (endpointId.endsWith('.profile')) return { code: 0, data: { user_id: 'u-1' } }
    if (endpointId.endsWith('.checkin-card')) return { code: 0, data: { biz_date: '2026-11-28', card_visible: false, claim_status: 'unclaimed' } }
    if (endpointId.endsWith('.tasks')) { task++; return { code: 0, data: { tasks: [{ task_code: 'daily_signin', task_id: 'task-1' }] } } }
    if (endpointId.endsWith('.checkin')) { checkin++; assert.deepEqual(plan.body, { task_id: 'task-1', source_id: 'autoclaw' }); return { code: 0, data: { success: true, reward_points: 20, continuous_days: 2 } } }
    throw new Error(`unexpected endpoint ${endpointId}`)
  } }
  const context = baseContext(accountRef, transport, state)
  const models = await services.services.read.methods['models.list']({ accountRef }, context)
  assert.equal(models[0].id, 'autoclaw-cn/live-model')
  const usage = await services.services.read.methods['usage.read']({ accountRef }, context)
  assert.equal(usage.credits, 42)
  assert.equal(usage.extensions.autoclaw.campaigns.remaining, 10)
  const action = await services.services.actions.invoke({ requestId: 'action-1', actionId: 'checkin', accountRef, input: {}, idempotencyKey: 'once-1' }, context)
  assert.equal(action.result.outcome, 'claimed')
  assert.equal(task, 1)
  assert.equal(checkin, 1)
})

test('an unconfirmed check-in stays failed and consistent across first response and replay', async t => {
  const state = memoryState(); let checkin = 0; let tasks = 0
  const services = createAutoClawHostServices({ clock: () => now, random: n => new Uint8Array(n).fill(1), hash: value => createHash('md5').update(value).digest('hex'), state })
  t.after(() => services.close())
  const context = baseContext(accountRef, { async requestJson(plan) {
    assert.equal(Object.hasOwn(plan, 'extensions'), false)
    const endpointId = endpointForRequest(plan)
    if (endpointId.endsWith('.checkin-card')) return { code: 0, data: { biz_date: '2026-11-28', card_visible: false, claim_status: 'unclaimed' } }
    if (endpointId.endsWith('.tasks')) { tasks++; return { code: 0, data: { tasks: [{ task_code: 'daily_signin', task_id: 'task-1' }] } } }
    if (endpointId.endsWith('.checkin')) { checkin++; assert.deepEqual(plan.body, { task_id: 'task-1', source_id: 'autoclaw' }); return { code: 0, data: { success: false, message: 'not confirmed' } } }
    throw new Error(`unexpected endpoint ${endpointId}`)
  } }, state)
  const invoke = (requestId, idempotencyKey) => services.services.actions.invoke({ requestId, actionId: 'checkin', accountRef, input: {}, idempotencyKey }, context)
  const first = await invoke('action-unconfirmed-1', 'unconfirmed-once')
  const replay = await invoke('action-unconfirmed-2', 'unconfirmed-once')
  assert.equal(first.state, 'failed')
  assert.equal(first.error.code, 'AUTOCLAW_ACTION_UNCONFIRMED')
  assert.equal(first.result.outcome, 'unconfirmed')
  assert.equal(first.result.reconciliationRequired, true)
  assert.equal(replay.state, first.state)
  assert.equal(replay.error.code, first.error.code)
  assert.equal(replay.result.outcome, first.result.outcome)
  assert.equal(replay.result.reconciliationRequired, true)
  assert.equal(replay.requestId, 'action-unconfirmed-2')
  const differentKey = await invoke('action-unconfirmed-3', 'unconfirmed-retry')
  assert.equal(differentKey.state, 'failed')
  assert.equal(differentKey.error.code, 'AUTOCLAW_ACTION_UNCONFIRMED')
  assert.equal(differentKey.result.outcome, 'unconfirmed')
  assert.equal(checkin, 1)
  assert.equal(tasks, 1)
})

test('check-in preserves numeric upstream task IDs', async t => {
  const state = memoryState(); let submittedTaskId
  const services = createAutoClawHostServices({ clock: () => now, random: n => new Uint8Array(n).fill(1), hash: value => createHash('md5').update(value).digest('hex'), state })
  t.after(() => services.close())
  const context = baseContext(accountRef, { async requestJson(plan) {
    const endpointId = endpointForRequest(plan)
    if (endpointId.endsWith('.checkin-card')) return { code: 0, data: { biz_date: '2026-11-28', card_visible: false, claim_status: 'unclaimed' } }
    if (endpointId.endsWith('.tasks')) return { code: 0, data: { tasks: [{ task_code: 'daily_signin', task_id: 42 }] } }
    if (endpointId.endsWith('.checkin')) { submittedTaskId = plan.body.task_id; return { code: 0, data: { success: true } } }
    throw new Error(`unexpected endpoint ${endpointId}`)
  } }, state)
  const action = await services.services.actions.invoke({ requestId: 'action-numeric-task-id', actionId: 'checkin', accountRef, input: {}, idempotencyKey: 'numeric-task-id' }, context)
  assert.equal(action.result.outcome, 'claimed')
  assert.equal(submittedTaskId, 42)
})

test('invalid check-in task IDs do not dispatch and can retry with the same idempotency key', async t => {
  const state = memoryState(); let taskCalls = 0; let checkinCalls = 0; let submittedTaskId
  const services = createAutoClawHostServices({ clock: () => now, random: n => new Uint8Array(n).fill(1), hash: value => createHash('md5').update(value).digest('hex'), state })
  t.after(() => services.close())
  const context = baseContext(accountRef, { async requestJson(plan) {
    const endpointId = endpointForRequest(plan)
    if (endpointId.endsWith('.checkin-card')) return { code: 0, data: { biz_date: '2026-11-28', card_visible: false, claim_status: 'unclaimed' } }
    if (endpointId.endsWith('.tasks')) {
      taskCalls++
      if (taskCalls === 1) return { code: 0, data: { tasks: [{ task_code: 'daily_signin' }] } }
      if (taskCalls === 2) return { code: 0, data: { tasks: [{ task_code: 'daily_signin', task_id: Number.MAX_SAFE_INTEGER + 1 }] } }
      return { code: 0, data: { tasks: [{ task_code: 'daily_signin', taskId: '  retry-task  ' }] } }
    }
    if (endpointId.endsWith('.checkin')) { checkinCalls++; submittedTaskId = plan.body.task_id; return { code: 0, data: { success: true } } }
    throw new Error(`unexpected endpoint ${endpointId}`)
  } }, state)
  const invoke = requestId => services.services.actions.invoke({ requestId, actionId: 'checkin', accountRef, input: {}, idempotencyKey: 'retry-same-key' }, context)

  await assert.rejects(invoke('action-missing-task-id'), { code: 'AUTOCLAW_CHECKIN_TASK_UNAVAILABLE' })
  assert.equal(checkinCalls, 0)
  assert.deepEqual(await state.read('autoclaw-v1/autoclaw-cn/account-1/checkin-days'), { revision: 0, value: null })

  await assert.rejects(invoke('action-invalid-task-id'), { code: 'AUTOCLAW_CHECKIN_TASK_UNAVAILABLE' })
  assert.equal(checkinCalls, 0)
  assert.deepEqual(await state.read('autoclaw-v1/autoclaw-cn/account-1/checkin-days'), { revision: 0, value: null })

  const action = await invoke('action-valid-task-id')
  assert.equal(action.result.outcome, 'claimed')
  assert.equal(taskCalls, 3)
  assert.equal(checkinCalls, 1)
  assert.equal(submittedTaskId, 'retry-task')
})

test('card, expiring and wallet fallback routes are pinned and signed with 2.6 headers', async t => {
  assert.equal(REQUEST_PROFILES['autoclaw-cn.checkin-card'].origin, 'https://autoglm-acceleration-api.zhipuai.cn')
  assert.equal(REQUEST_PROFILES['autoclaw-cn.checkin-card-fallback'].origin, 'https://autoglm-api.zhipuai.cn')
  assert.equal(REQUEST_PROFILES['autoclaw.expiring'].credentialBinding, 'rest')
  assert.equal(REQUEST_PROFILES['autoclaw-cn.wallets-fallback'].origin, 'https://autoglm-api.zhipuai.cn')
  const services = createAutoClawHostServices({ clock: () => now, random: n => new Uint8Array(n).fill(2), hash: value => createHash('md5').update(value).digest('hex') })
  t.after(() => services.close())
  const cn = services.signers['autoclaw-checkin-v1']({ url: 'https://autoglm-acceleration-api.zhipuai.cn/asset-operation/api/v1/checkin/card', method: 'GET', headers: {} }, { providerId: 'autoclaw-cn' })
  const intl = services.signers['autoclaw-checkin-v1']({ url: 'https://autoglm-api.autoglm.ai/asset-operation/api/v1/checkin/card', method: 'GET', headers: {} }, { providerId: 'autoclaw' })
  assert.equal(cn.headers['x-version'], '2.6.0'); assert.equal(intl.headers['x-version'], '2.6.1'); assert.equal(cn.headers['x-channel'], 'official')
  assert.match(cn.headers['x-request-id'], /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/); assert.match(cn.headers['x-auth-sign'], /^[a-f0-9]{32}$/)
})

test('usage falls back to v1 wallet instances and applies server expiring batches', async t => {
  const sec = Math.floor(now / 1000)
  const services = createAutoClawHostServices({ clock: () => now, random: n => new Uint8Array(n).fill(3), hash: value => createHash('md5').update(value).digest('hex') })
  t.after(() => services.close())
  const transport = { async requestJson(plan) {
    const endpointId = endpointForRequest(plan)
    if (endpointId.endsWith('.wallets')) return { code: 0, data: { total_balance: null, wallets: [{ public_wallet_type: 'campaign', balance: 5 }] } }
    if (endpointId.endsWith('.wallet-instances')) return { code: 0, data: { total_balance: '640' } }
    if (endpointId.endsWith('.ledger')) return { code: 0, data: { items: [{ wallet_scope: 'campaign', mutation_type: 'credit', wallet_id: 'c1', amount: 10 }] } }
    if (endpointId.endsWith('.profile')) return { code: 0, data: { user_id: 'u-1' } }
    if (endpointId.endsWith('.expiring')) return { code: 0, data: { summary: { nearest_expires_at: sec + 100 }, instances: [
      { wallet_id: 'a', balance: 23, effective_at: sec - 100, expires_at: sec + 100 },
      { wallet_id: 'b', balance: 47, effective_at: sec - 100, expires_at: sec + 200 },
    ] } }
    throw new Error(`unexpected endpoint ${endpointId}`)
  } }
  const usage = await services.services.read.methods['usage.read']({ accountRef }, baseContext(accountRef, transport, memoryState()))
  assert.equal(usage.credits, 640); assert.equal(usage.windows.find(w => w.id === 'credits').endsAt, (sec + 100) * 1000)
  assert.equal(usage.extensions.autoclaw.expiringCredits, 23); assert.equal(usage.extensions.autoclaw.expiringAt, (sec + 100) * 1000)
})

test('usage reports a refused wallet sign-in as unknown without throwing or inventing zero', async t => {
  const services = createAutoClawHostServices({ clock: () => now, random: n => new Uint8Array(n).fill(4), hash: value => createHash('md5').update(value).digest('hex') })
  t.after(() => services.close())
  const transport = { async requestJson(plan) {
    const endpointId = endpointForRequest(plan)
    if (endpointId.includes('.wallets') || endpointId.includes('.wallet-instances') || endpointId.includes('.expiring')) return { code: 410000, msg: 'Please log in to continue.' }
    if (endpointId.endsWith('.ledger')) return { code: 0, data: { items: [] } }
    if (endpointId.endsWith('.profile')) return { code: 0, data: { user_id: 'u-1' } }
    throw new Error(`unexpected endpoint ${endpointId}`)
  } }
  const usage = await services.services.read.methods['usage.read']({ accountRef }, baseContext(accountRef, transport, memoryState()))
  assert.equal(usage.state, 'unknown'); assert.equal(usage.credits, null); assert.equal(usage.extensions.autoclaw.walletError, 'AUTOCLAW_AUTH_EXPIRED')
})

test('check-in claims the streak card, sums both rewards and sends a UUID client_request_id', async t => {
  const state = memoryState(), seen = []
  const services = createAutoClawHostServices({ clock: () => now, random: n => new Uint8Array(n).fill(5), hash: value => createHash('md5').update(value).digest('hex'), state })
  t.after(() => services.close())
  const transport = { async requestJson(plan) {
    seen.push(plan); const endpointId = endpointForRequest(plan)
    if (endpointId.endsWith('.tasks')) return { code: 0, data: { tasks: [{ task_code: 'daily_signin', task_id: 'task-1' }] } }
    if (endpointId.endsWith('.checkin-card')) return { code: 0, data: { biz_date: '2026-11-28', card_visible: true, claim_status: 'unclaimed', daily: { streak: { current_streak_days: 1, projected_current_streak_days: 2 } } } }
    if (endpointId.endsWith('.checkin-claim')) { assert.match(plan.body.client_request_id, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/); return { code: 0, data: { result: 'success', claimed_amount: 300, streak: { current_streak_days: 2 }, items: [{ replayed: false }] } } }
    if (endpointId.endsWith('.checkin')) return { code: 0, data: { success: true, reward_points: 400, continuous_days: 2 } }
    throw new Error(`unexpected endpoint ${endpointId}`)
  } }
  const action = await services.services.actions.invoke({ requestId: 'action-both', actionId: 'checkin', accountRef, input: {}, idempotencyKey: 'both-1' }, baseContext(accountRef, transport, state))
  assert.equal(action.state, 'succeeded'); assert.equal(action.result.outcome, 'claimed'); assert.equal(action.result.credit, 700); assert.equal(action.result.streak, 2); assert.match(action.result.message, /\+300/)
  assert.ok(seen.some(plan => plan.url.endsWith('/asset-operation/api/v1/checkin/claim') && plan.method === 'POST'))
})

test('retired task route plus already-claimed card is a completed check-in and 650304 re-reads the card', async t => {
  for (const mode of ['claimed', 'replay']) {
    const state = memoryState(); let cardReads = 0
    const services = createAutoClawHostServices({ clock: () => now, random: n => new Uint8Array(n).fill(6), hash: value => createHash('md5').update(value).digest('hex'), state })
    t.after(() => services.close())
    const transport = { async requestJson(plan) {
      const endpointId = endpointForRequest(plan)
      if (endpointId.endsWith('.tasks')) return { status: 404 }
      if (endpointId.endsWith('.checkin-card')) { cardReads++; return mode === 'claimed' || cardReads > 1 ? { code: 0, data: { biz_date: '2026-11-28', claim_status: 'claimed', claimed_amount: 1100 } } : { code: 0, data: { biz_date: '2026-11-28', card_visible: true, claim_status: 'unclaimed' } } }
      if (endpointId.endsWith('.checkin-claim')) return { code: 650304, msg: 'already claimed' }
      throw new Error(`unexpected endpoint ${endpointId}`)
    } }
    const action = await services.services.actions.invoke({ requestId: 'action-card-' + mode, actionId: 'checkin', accountRef, input: {}, idempotencyKey: 'card-' + mode }, baseContext(accountRef, transport, state))
    assert.equal(action.state, 'succeeded'); assert.equal(action.result.outcome, 'done'); assert.equal(action.result.credit, 1100); assert.equal(cardReads, mode === 'claimed' ? 1 : 2)
  }
})

test('partial card reward makes the combined check-in failed and retryable', async t => {
  const state = memoryState()
  const services = createAutoClawHostServices({ clock: () => now, random: n => new Uint8Array(n).fill(7), hash: value => createHash('md5').update(value).digest('hex'), state })
  t.after(() => services.close())
  const transport = { async requestJson(plan) {
    const endpointId = endpointForRequest(plan)
    if (endpointId.endsWith('.tasks')) return { code: 0, data: { tasks: [{ task_code: 'daily_signin', task_id: 'task-1' }] } }
    if (endpointId.endsWith('.checkin-card')) return { code: 0, data: { biz_date: '2026-11-28', card_visible: true, claim_status: 'unclaimed' } }
    if (endpointId.endsWith('.checkin-claim')) return { code: 0, data: { result: 'partial_success', claimed_amount: 100, items: [] } }
    if (endpointId.endsWith('.checkin')) return { code: 0, data: { success: true, reward_points: 400 } }
    throw new Error(`unexpected endpoint ${endpointId}`)
  } }
  const action = await services.services.actions.invoke({ requestId: 'action-partial', actionId: 'checkin', accountRef, input: {}, idempotencyKey: 'partial-1' }, baseContext(accountRef, transport, state))
  assert.equal(action.state, 'failed'); assert.equal(action.error.code, 'AUTOCLAW_CHECKIN_FAILED'); assert.equal(action.error.retryable, true); assert.equal(action.result.outcome, 'failed'); assert.equal(action.result.credit, 500)
})

test('chat HTTP failure classifier separates 406 refusal and 413 size without learning a cap', async t => {
  const services = createAutoClawHostServices({ clock: () => now, random: n => new Uint8Array(n).fill(8), hash: value => createHash('md5').update(value).digest('hex') })
  t.after(() => services.close())
  assert.deepEqual(services.onHttpFailure({ endpointId: 'autoclaw.chat', status: 406, diagnostic: {} }), { code: 'AUTOCLAW_CHAT_REFUSED', status: 406, kind: 'refused', retryable: false })
  assert.deepEqual(services.onHttpFailure({ endpointId: 'autoclaw.chat', status: 413, diagnostic: {} }), { code: 'AUTOCLAW_REQUEST_TOO_LARGE', status: 413, kind: 'too_large', retryable: false })
  assert.deepEqual(services.onHttpFailure({ endpointId: 'autoclaw.chat', status: 401, diagnostic: { code: 410000 } }), { code: 'AUTOCLAW_AUTH_EXPIRED', status: 401, kind: 'expired', retryable: false })
})
