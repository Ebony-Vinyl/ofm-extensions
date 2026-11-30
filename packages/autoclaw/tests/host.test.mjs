import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mapAdapterError } from '../../../../dsh-our-free-model/src/plugin-platform/adapters/errors.mjs'
import { createAutoClawHostServices as createAutoClawHostServicesFromModule, HOST_CONTRACT, REQUEST_PROFILES } from '../host.mjs'

const now = Date.parse('2026-11-28T12:00:00.000Z')
const accountRef = { packageId: 'autoclaw', providerId: 'autoclaw-cn', accountId: 'account-1' }
const intlRef = { packageId: 'autoclaw', providerId: 'autoclaw', accountId: 'account-intl' }
const jwt = claims => `e30.${Buffer.from(JSON.stringify(claims)).toString('base64url')}.signature`

function createAutoClawHostServices(ports = {}) {
  const errors = ports.adapters?.errors ?? {}
  return createAutoClawHostServicesFromModule({
    ...ports,
    adapters: { ...ports.adapters, errors: { ...errors, map: errors.map ?? mapAdapterError } },
  })
}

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

test('AutoClaw host factory requires the shared error mapper', () => {
  assert.throws(() => createAutoClawHostServicesFromModule({ clock: () => now }), { code: 'AUTOCLAW_ERROR_ADAPTER_REQUIRED' })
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

test('generic cancellation and HTTP failures use the shared mapper and keep AutoClaw error codes', async t => {
  const mappedCalls = []
  let failure = Object.assign(new Error('cancelled'), { code: 'CANCELLED' })
  const services = createAutoClawHostServices({
    clock: () => now,
    authPorts: { async bootstrapJson() { throw failure } },
    adapters: { errors: { map(error, context) {
      mappedCalls.push({ sourceCode: error?.code, context })
      return mapAdapterError(error, context)
    } } },
  })
  t.after(() => services.close())
  const refresh = () => services.adapter.refresh({
    providerId: 'autoclaw-cn', requestId: 'refresh-mapped-error', signal: undefined,
    credential: { secrets: { refreshToken: 'refresh-1' } },
  })
  const expectPublicError = (code, status) => assert.rejects(refresh(), error => {
    assert.equal(error.code, code)
    assert.equal(error.message, code, 'upstream error text must stay redacted')
    if (status === undefined) assert.equal(error.status, undefined)
    else assert.equal(error.status, status)
    return true
  })

  await expectPublicError('AUTOCLAW_CANCELLED')
  assert.deepEqual(mappedCalls[0], { sourceCode: 'CANCELLED', context: { code: 'cancelled' } })

  failure = Object.assign(new Error('private upstream body'), { code: 'AUTH_CANCELLED' })
  await expectPublicError('AUTOCLAW_CANCELLED')
  assert.deepEqual(mappedCalls[1], { sourceCode: 'AUTH_CANCELLED', context: { code: 'cancelled' } })

  failure = Object.assign(new Error('private upstream body'), { status: 401 })
  await expectPublicError('AUTOCLAW_AUTH_EXPIRED')
  assert.deepEqual(mappedCalls[2], { sourceCode: undefined, context: { status: 401 } })

  failure = Object.assign(new Error('private upstream body'), { status: 503 })
  await expectPublicError('AUTOCLAW_HOST_REQUEST_FAILED', 503)
  assert.deepEqual(mappedCalls[3], { sourceCode: undefined, context: { status: 503 } })

  const mappedCount = mappedCalls.length
  for (const code of ['AUTOCLAW_CANCELLED', 'AUTOCLAW_AUTH_EXPIRED']) {
    failure = Object.assign(new Error(code), { code })
    await expectPublicError(code)
  }
  assert.equal(mappedCalls.length, mappedCount, 'already mapped AutoClaw errors must bypass the shared mapper')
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
