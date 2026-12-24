import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { assertContract, normalizeManifestV3, verifySdkLock } from '../../../sdk/index.mjs'
import { ID, API, WORKOS, CLIENT_ID, descriptor, modelsOf, usageOf, prepareRequest } from '../protocol.mjs'
import { createPlugin } from '../main.mjs'
import { createClineHostServices } from '../host.mjs'
import { pieces, errorOf } from '../stream.mjs'
const accountRef = { packageId: ID, providerId: ID, accountId: 'fixture-one' }, credentialRef = { id: 'opaque-credential', revision: 2 }, me = { clineUserId: 'user_123', email: 'fixture@example.invalid', plan: 'ClinePass' }
const recommended = { success: true, data: { recommended: ['anthropic/claude-test'], free: ['cline-free/test'], clinePass: [{ id: 'cline-pass/deepseek-test' }], clineCloud: ['hidden/model'] } }, catalog = [{ id: 'deepseek/deepseek-test', context_length: 100000, architecture: { input_modalities: ['text', 'image'] }, top_provider: { max_completion_tokens: 90000 } }, { id: 'anthropic/claude-test', context_length: 200000 }, { id: 'standalone' }]
const bytes = async function* (text) { const all = Buffer.from(text); for (let index = 0; index < all.length; index += 7) yield all.subarray(index, index + 7) }
const collect = async source => { const out = []; for await (const row of source) out.push(row); return out }
const frame = value => 'data: ' + (typeof value === 'string' ? value : JSON.stringify(value)) + '\n\n'
const credential = { secrets: { authType: 'oauth', accessToken: 'private-access', refreshToken: 'private-refresh', userId: me.clineUserId }, expiresAt: 10000000 }
function fixture(options = {}) {
  const calls = [], authPorts = { async withCredential(ref, operation, privateOptions) { assert.equal(ref.providerId, ID); if (privateOptions?.expectedRevision) assert.equal(privateOptions.expectedRevision, 2); return operation({ credential: structuredClone(credential) }) }, async bootstrapJson(plan) { calls.push(plan); if (plan.endpointId === 'cline.me') return { success: true, data: me }; if (plan.endpointId === 'cline.recommended') return recommended; if (plan.endpointId === 'cline.models') return catalog; throw new Error('Unexpected ' + plan.endpointId) }, ...options.authPorts }, host = createClineHostServices({ authPorts, clock: () => 1000, ...options, authPorts })
  const context = { packageId: ID, providerId: ID, accountRef, credentialRef, expectedRevision: 2, artifactDigest: 'a'.repeat(64), signal: new AbortController().signal, transport: {} }
  return { calls, host, authPorts, context }
}
const request = (input = { messages: [{ role: 'user', content: '你好' }] }) => ({ requestId: 'fixture-request', accountRef, modelId: 'cline/anthropic/claude-test', kind: 'chat', sessionId: 'named-chat', input })

test('single locked SDK validates API3 manifest, factory and provider description', async () => {
  assert.equal(verifySdkLock().artifactDigest, JSON.parse(fs.readFileSync(new URL('../../../sdk/sdk.lock.json', import.meta.url))).artifactDigest)
  normalizeManifestV3(JSON.parse(fs.readFileSync(new URL('../ofm-plugin.json', import.meta.url))))
  for (const contract of ['ofm-provider-api/3', 'ofm-native-mechanism/1']) assertContract('DescribeResult', (await createPlugin({ contract, packageId: ID, version: '0.1.21' })).providers.cline.describe())
  await assert.rejects(createPlugin({ contract: 'ofm-provider-api/3', packageId: 'other', version: '0.1.21' }), { code: 'CLINE_FACTORY_SCOPE' })
  assert.deepEqual(descriptor.operationKinds, ['chat'])
})

test('live feeds merge free and pass gates, skip opt-in cloud, retain modalities and leave reply limits unknown', () => {
  const values = modelsOf(recommended, catalog, accountRef, 1000); for (const model of values) assertContract('ModelDescriptor', model)
  assert.equal(values.some(model => model.upstreamId === 'hidden/model'), false); assert.equal(values.length, 5)
  const model = values.find(row => row.upstreamId === 'cline-pass/deepseek-test'); assert.deepEqual(model.inputModalities, ['text', 'image']); assert.equal(model.contextWindow, null)
  assert.equal(values.find(row => row.upstreamId === 'deepseek/deepseek-test').maxOutput, null)
  assert.throws(() => modelsOf({}, [], accountRef, 1000), { code: 'CLINE_EMPTY_MODEL_CATALOG' })
})

test('device sign-in resumes privately across restart and respects slow_down without exposing device code', async t => {
  let now = 1000, polls = 0
  const authPorts = { async bootstrapJson(plan) {
    if (plan.endpointId === 'cline.device') { assert.equal(plan.body.client_id, CLIENT_ID); return { device_code: 'private-device', user_code: 'ABCD', verification_uri: 'https://authkit.cline.bot/device', interval: 1, expires_in: 600 } }
    if (plan.endpointId === 'cline.poll') { polls++; assert.equal(plan.body.device_code, 'private-device'); return polls === 1 ? { status: 400, body: { error: 'slow_down' } } : { status: 200, body: { access_token: 'workos-access', refresh_token: 'workos-refresh' } } }
    if (plan.endpointId === 'cline.register') { assert.deepEqual(plan.body, { accessToken: 'workos-access', refreshToken: 'workos-refresh' }); return { success: true, data: { accessToken: 'cline-access', refreshToken: 'cline-refresh', expiresAt: 1000000, userInfo: me } } }
    if (plan.endpointId === 'cline.me') return { success: true, data: me }
    throw new Error('Unexpected')
  } }
  const first = createClineHostServices({ authPorts, clock: () => now }), context = { method: { id: 'device' }, transactionId: 'transaction-1', nonce: 'nonce', input: {} }
  const begin = await first.adapter.begin(context); assert.equal(JSON.stringify(begin.presentation).includes('private-device'), false); await first.close()
  assert.equal(JSON.parse(fs.readFileSync(new URL('../ofm-plugin.json', import.meta.url))).permissions.network.includes(new URL(begin.presentation.url).origin), true)
  const restored = createClineHostServices({ authPorts, clock: () => now }); t.after(() => restored.close())
  const pending = await restored.adapter.step({ ...context, privateState: structuredClone(begin.privateState) }); assert.equal(pending.presentation.pollIntervalMs, 2000)
  await restored.adapter.step({ ...context, privateState: pending.privateState }); assert.equal(polls, 1)
  now = 4000; const completed = await restored.adapter.step({ ...context, privateState: pending.privateState }); assert.equal(completed.state, 'completed'); assert.equal(completed.credential.secrets.accessToken, 'cline-access'); assert.equal(completed.credential.secrets.userId, 'user_123')
  await assert.rejects(restored.adapter.step({ ...context, nonce: 'wrong', privateState: pending.privateState }), { code: 'CLINE_AUTH_TRANSACTION_MISMATCH' })
})

test('WorkOS profile uses form encoding of exact bytes and Cline signer adds complete frozen client identity', async t => {
  const { host } = fixture(); t.after(() => host.close())
  const form = host.signers['cline-form']({ url: WORKOS + '/user_management/authenticate', method: 'POST', body: Buffer.from(JSON.stringify({ client_id: CLIENT_ID, device_code: 'private+/=?' })) }, {})
  assert.equal(form.headers['content-type'], 'application/x-www-form-urlencoded'); assert.equal(new URLSearchParams(form.body.toString()).get('device_code'), 'private+/=?')
  const signed = host.signers['cline-account']({ url: API + '/api/v1/chat/completions', method: 'POST', body: Buffer.from('{}'), headers: { 'x-task-id': 'fixture-task' } }, { credential })
  assert.equal(signed.headers.authorization, 'Bearer workos:private-access'); assert.equal(signed.headers['X-CLIENT-VERSION'], '3.0.68'); assert.equal(signed.headers['X-CORE-VERSION'], '0.0.90'); assert.equal(signed.headers['x-task-id'], 'fixture-task')
  assert.deepEqual(host.requestProfiles['cline.chat'].headers, { 'x-task-id': {} })
  const api = host.signers['cline-account']({ url: API + '/api/v1/users/me', method: 'GET' }, { credential: { secrets: { authType: 'api-key', apiKey: 'private-key' } } }); assert.equal(api.headers.authorization, 'Bearer private-key')
  assert.throws(() => host.signers['cline-account']({ url: 'https://evil.invalid/api/v1/users/me', method: 'GET' }, { credential }), { code: 'CLINE_ENDPOINT_DENIED' })
})

test('refresh serializes a rotating token and retains rotated pair for a failed persistence retry', async t => {
  let count = 0
  const { host } = fixture({ authPorts: { async bootstrapJson(plan) { assert.equal(plan.endpointId, 'cline.refresh'); count++; await Promise.resolve(); return { status: 200, body: { success: true, data: { accessToken: 'next-access', refreshToken: 'next-refresh', expiresAt: 20000000 } } } } } }); t.after(() => host.close())
  const answers = await Promise.all([host.adapter.refresh({ credential }), host.adapter.refresh({ credential })]); assert.equal(count, 1); assert.equal(answers[0].secrets.refreshToken, 'next-refresh'); assert.deepEqual(answers[0], answers[1])
  assert.equal((await host.adapter.refresh({ credential })).secrets.accessToken, 'next-access'); assert.equal(count, 1)
})

test('transient renewal preserves a good token; refused refresh is authentication failure', async t => {
  const one = fixture({ authPorts: { async bootstrapJson() { throw Object.assign(new Error('temporary'), { status: 503 }) } } }); t.after(() => one.host.close()); assert.deepEqual(await one.host.adapter.refresh({ credential }), credential)
  const two = fixture({ authPorts: { async bootstrapJson() { return { status: 400, body: { error: 'invalid_grant' } } } } }); t.after(() => two.host.close()); await assert.rejects(two.host.adapter.refresh({ credential }), { code: 'CLINE_REFRESH_REJECTED', status: 401 })
})

test('API-key sign-in verifies identity without reading local credential files', async t => {
  const { host } = fixture(); t.after(() => host.close()); const result = await host.adapter.begin({ method: { id: 'api-key' }, input: { apiKey: 'private-key' } }); assert.equal(result.credential.secrets.authType, 'api-key'); assert.equal(result.label, me.email)
})

test('request preserves tools and images, pins only on explicit option and never silently downgrades', () => {
  const raw = request({ messages: [{ role: 'user', content: [{ type: 'image_url', image_url: { url: 'data:image/png;base64,eA==' } }] }], tools: [{ type: 'function', function: { name: 'lookup', parameters: { type: 'object' } } }] }); raw.modelId = 'cline/cline-pass/deepseek-test'; const plan = prepareRequest(raw, { accountRef }); assertContract('PreparedRequest', plan); assert.equal(plan.body.providerOptions, undefined); assert.deepEqual(plan.body.tools, raw.input.tools)
  raw.extensions = { ofmModelMetadata: { pinUpstream: true, inputModalities: ['text', 'image'] } }; const pinned = prepareRequest(raw, { accountRef }); assert.deepEqual(pinned.body.providerOptions.gateway.has, ['vision', 'implicit-caching'])
  assert.equal(errorOf(403, { error: { message: 'client-supplied "providerOptions" model routing is not supported' } }).code, 'CLINE_ROUTING_UNSUPPORTED')
  assert.throws(() => prepareRequest({ ...request(), input: { ...request().input, headers: {} } }, { accountRef }), { code: 'CLINE_PARAMETER_DENIED' })
})

test('usage keeps zero dollars, unknown percentages and partial ClinePass errors without inventing balances', () => {
  const result = usageOf(me, { balance: 0 }, { limits: [{ type: 'five_hour', percentUsed: 25, resetsAt: '2026-11-29T00:00:00Z' }, { type: 'weekly' }] }, accountRef, 1000, ['identity']); assertContract('UsageSnapshot', result); assert.equal(result.state, 'error'); assert.equal(result.extensions.balanceUSD, 0); assert.equal(result.windows[1].used, null); assert.equal(result.windows[2].remaining, 0)
  const unknown = usageOf({}, {}, null, accountRef, 1000); assert.equal(unknown.state, 'unknown'); assert.equal(unknown.credits, null)
})

test('SSE keeps fragmented Unicode, reasoning, tool calls and usage; closed-without-finish fails', async () => {
  const values = await collect(pieces(bytes(frame({ choices: [{ delta: { content: '你好', reasoning_content: 'think', tool_calls: [{ index: 0, id: 'call-1', function: { name: 'lookup', arguments: '{"q":' } }] } }] }) + frame({ choices: [{ delta: { tool_calls: [{ index: 0, function: { arguments: '"x"}' } }] }, finish_reason: 'tool_calls' }], usage: { prompt_tokens: 2, completion_tokens: 4 } }) + frame('[DONE]'))))
  assert.equal(values.find(row => row.type === 'text').payload.text, '你好'); assert.equal(values.filter(row => row.type === 'tool-call').map(row => row.payload.fragment).join(''), '{"q":"x"}'); assert.equal(values.at(-1).reason, 'tool_calls')
  await assert.rejects(collect(pieces(bytes(frame({ choices: [{ delta: { content: 'partial' } }] })))), { code: 'CLINE_STREAM_TRUNCATED' })
  const json = await collect(pieces(bytes(JSON.stringify({ data: { choices: [{ message: { content: 'done' }, finish_reason: 'stop' }] } })))); assert.equal(json[0].payload.text, 'done')
  assert.equal(errorOf(403, { error: { code: 'ENTITLEMENT_ERROR', message: 'token budget' } }).code, 'CLINE_PLAN_REQUIRED'); assert.equal(errorOf(402, {}).code, 'CLINE_CREDITS_EXHAUSTED')
})

test('host execution uses scoped model catalog, yields SDK events and stable task identity and cancels stream', async t => {
  const { host, context } = fixture(); t.after(() => host.close()); const sent = []; let cancelled = 0
  context.transport.requestStream = async plan => { sent.push(plan); return { body: bytes(frame({ choices: [{ delta: { content: 'answer' }, finish_reason: 'stop' }], usage: { prompt_tokens: 3 } }) + frame('[DONE]')), completion: Promise.resolve(), async cancel() { cancelled++ } } }
  for (let i = 0; i < 2; i++) { const events = await collect(host.services.execute(request(), context)); for (const event of events) assertContract('ExecuteEvent', event); assert.equal(events.at(-1).type, 'finish'); assert.equal(events.find(row => row.type === 'usage').usage.windows.find(row => row.id === 'input_tokens').used, 3); assert.equal(events.find(row => row.type === 'usage').usage.windows.find(row => row.id === 'output_tokens').state, 'unknown'); assert.equal(JSON.stringify(events).includes('private-access'), false) }
  assert.equal(sent[0].headers['x-task-id'], sent[1].headers['x-task-id']); assert.match(sent[0].headers['x-task-id'], /^[a-f\d-]{36}$/); assert.equal(cancelled, 2)
  const stop = new AbortController(); stop.abort(); const output = await collect(host.services.execute(request(), { ...context, signal: stop.signal })); assert.equal(output.at(-1).type, 'cancelled')
  await assert.rejects(collect(host.services.execute({ ...request(), accountRef: { ...accountRef, accountId: 'other' } }, context)), { code: 'CLINE_ACCOUNT_SCOPE_MISMATCH' })
})

test('usage host keeps limits on balance failure and treats limits 404 as no subscription', async t => {
  const { host, context } = fixture(); t.after(() => host.close()); context.transport.requestJson = async plan => { if (plan.url.endsWith('/users/me')) return { success: true, data: me }; if (plan.url.endsWith('/usage-limits')) return { success: true, data: { limits: [{ type: 'weekly', percentUsed: 12 }] } }; throw Object.assign(new Error('balance unavailable'), { status: 503 }) }
  const result = await host.services.read.methods['usage.read']({ accountRef }, context); assertContract('UsageSnapshot', result); assert.equal(result.state, 'error'); assert.equal(result.windows[0].used, 12)
})

test('transport HTTP classification keeps authentication, credits and rate-limit status through host events', async t => {
  const { host, context } = fixture(); t.after(() => host.close())
  for (const [status, diagnostic, expected] of [[401, {}, 'CLINE_AUTH_REJECTED'], [402, {}, 'CLINE_CREDITS_EXHAUSTED'], [429, {}, 'CLINE_USAGE_LIMIT']]) {
    context.transport.requestStream = async (_plan, options) => { const failure = options.trustedHttpFailure.classify({ status, diagnostic }); throw Object.assign(new Error(failure.code), { code: failure.code, status, retryable: status === 429 }) }
    const events = await collect(host.services.execute(request(), context)), error = events.at(-1); assertContract('ExecuteEvent', error); assert.equal(error.error.code, expected); assert.equal(error.error.details.status, status)
  }
})

test('catalog memoization scopes account/revision and refresh bypasses it; close prevents work', async () => {
  const { host, context, calls } = fixture(); await host.services.read.methods['models.list']({ accountRef }, context); await host.services.read.methods['models.list']({ accountRef }, context); assert.equal(calls.length, 2)
  await host.services.read.methods['models.refresh']({ accountRef }, context); assert.equal(calls.length, 4)
  await host.services.read.methods['models.list']({ accountRef }, { ...context, expectedRevision: 3 }); assert.equal(calls.length, 6)
  await host.close(); await assert.rejects(host.services.read.methods['models.list']({ accountRef }, context), { code: 'CLINE_CLOSED' })
})

test('usageOf marks a clean read renewed so a signed-out mark goes, and a partial read keeps it (#2156)', () => {
  const clean = usageOf(me, { balance: 1000000 }, { limits: [{ type: 'five_hour', percentUsed: 10 }] }, accountRef, 1000, [])
  assert.equal(clean.state, 'known'); assert.equal(clean.extensions.signIn, 'renewed')
  const partial = usageOf(me, null, { limits: [] }, accountRef, 1000, ['balance'])
  assert.equal(partial.state, 'error'); assert.equal(partial.extensions.signIn, 'kept')
})

test('usage host reports renewed only on a fully clean read, treating limits 404 as clean (#2156)', async t => {
  const { host, context } = fixture(); t.after(() => host.close())
  context.transport.requestJson = async plan => { if (plan.url.endsWith('/users/me')) return { success: true, data: me }; if (plan.url.endsWith('/usage-limits')) return { success: true, data: { limits: [{ type: 'weekly', percentUsed: 12 }] } }; return { success: true, data: { balance: 1000000 } } }
  const clean = await host.services.read.methods['usage.read']({ accountRef }, context); assert.equal(clean.extensions.signIn, 'renewed'); assert.equal(clean.state, 'known')
  context.transport.requestJson = async plan => { if (plan.url.endsWith('/users/me')) return { success: true, data: me }; if (plan.url.endsWith('/usage-limits')) throw Object.assign(new Error('no clinepass'), { status: 404 }); return { success: true, data: { balance: 1000000 } } }
  const noPass = await host.services.read.methods['usage.read']({ accountRef }, context); assert.equal(noPass.extensions.signIn, 'renewed')
  context.transport.requestJson = async plan => { if (plan.url.endsWith('/users/me')) return { success: true, data: me }; if (plan.url.endsWith('/usage-limits')) return { success: true, data: { limits: [{ type: 'weekly', percentUsed: 12 }] } }; throw Object.assign(new Error('balance down'), { status: 503 }) }
  const partial = await host.services.read.methods['usage.read']({ accountRef }, context); assert.equal(partial.extensions.signIn, 'kept'); assert.equal(partial.state, 'error')
})

test('401 auth refusal marks the sign-in expired (#1909)', () => {
  const failure = errorOf(401, { error: { message: 'unauthorized' } })
  assert.equal(failure.code, 'CLINE_AUTH_REJECTED'); assert.deepEqual(failure.details, { status: 401, signIn: 'expired' })
})

test('a failed model re-read keeps the account last list, never another account list (#1642)', async t => {
  let fail = false
  const { host, context } = fixture({ authPorts: { async bootstrapJson(plan) {
    if (fail) throw Object.assign(new Error('workspace config down'), { status: 503 })
    if (plan.endpointId === 'cline.recommended') return recommended
    if (plan.endpointId === 'cline.models') return catalog
    throw new Error('Unexpected ' + plan.endpointId)
  } } }); t.after(() => host.close())
  const first = await host.services.read.methods['models.list']({ accountRef }, context)
  assert.ok(first.length > 0)
  fail = true
  const kept = await host.services.read.methods['models.refresh']({ accountRef }, context)
  assert.deepEqual(kept.map(row => row.upstreamId), first.map(row => row.upstreamId))
  const other = { ...context, accountRef: { ...accountRef, accountId: 'fixture-two' } }
  await assert.rejects(host.services.read.methods['models.list']({ accountRef: other.accountRef }, other))
})

test('a refresh token spent by another process adopts the newer saved pair instead of signing out (#1909)', async t => {
  let stored = structuredClone(credential), exchanges = 0
  const { host } = fixture({ settleMs: [1, 1, 1], authPorts: {
    async withCredential(ref, operation) { return operation({ credential: structuredClone(stored) }) },
    async bootstrapJson(plan) {
      assert.equal(plan.endpointId, 'cline.refresh'); exchanges++
      if (exchanges === 1) {
        setTimeout(() => { stored = { secrets: { ...stored.secrets, accessToken: 'other-access', refreshToken: 'other-refresh' }, expiresAt: 90000000 } }, 1)
        return { status: 400, body: { error: 'invalid_grant', error_description: 'refresh token already used' } }
      }
      return { status: 200, body: { success: true, data: { accessToken: 'next-access', refreshToken: 'next-refresh', expiresAt: 20000000 } } }
    },
  } }); t.after(() => host.close())
  const next = await host.adapter.refresh({ credential: structuredClone(credential), accountRef })
  assert.equal(next.secrets.refreshToken, 'other-refresh'); assert.equal(next.secrets.accessToken, 'other-access')
  assert.equal(exchanges, 1)
})

test('an adopted pair whose access token already expired is renewed from its own refresh token (#1909)', async t => {
  const stored = { secrets: { ...credential.secrets, accessToken: 'other-access', refreshToken: 'other-refresh' }, expiresAt: 2000 }
  const seen = []
  const { host } = fixture({ settleMs: [1, 1], authPorts: {
    async withCredential(ref, operation) { return operation({ credential: structuredClone(stored) }) },
    async bootstrapJson(plan) {
      seen.push(plan.body.refreshToken)
      if (plan.body.refreshToken === credential.secrets.refreshToken) return { status: 400, body: { error: 'invalid_grant' } }
      return { status: 200, body: { success: true, data: { accessToken: 'fresh-access', refreshToken: 'fresh-refresh', expiresAt: 90000000 } } }
    },
  } }); t.after(() => host.close())
  const next = await host.adapter.refresh({ credential: structuredClone(credential), accountRef })
  assert.deepEqual(seen, ['private-refresh', 'other-refresh'])
  assert.equal(next.secrets.refreshToken, 'fresh-refresh'); assert.equal(next.secrets.accessToken, 'fresh-access')
})

test('a refresh token turned away while the store still holds it is a sign-out (#1909)', async t => {
  const { host } = fixture({ settleMs: [1, 1], authPorts: {
    async withCredential(ref, operation) { return operation({ credential: structuredClone(credential) }) },
    async bootstrapJson() { return { status: 400, body: { error: 'invalid_grant', error_description: 'refresh token already used' } } },
  } }); t.after(() => host.close())
  await assert.rejects(host.adapter.refresh({ credential: structuredClone(credential), accountRef }), { code: 'CLINE_REFRESH_REJECTED', status: 401 })
})

test('concurrent beforeRequest calls share one account renewal (#2156)', async t => {
  let renewals = 0
  const { host, context } = fixture({ authPorts: {
    async withCredential(ref, operation) { return operation({ credential: { secrets: structuredClone(credential.secrets), expiresAt: 1000 } }) },
    async refreshAccount() { renewals++; await new Promise(resolve => setTimeout(resolve, 5)); return { revision: 3 } },
  } }); t.after(() => host.close())
  await Promise.all([host.beforeRequest({ accountRef }, context), host.beforeRequest({ accountRef }, context)])
  assert.equal(renewals, 1)
})
