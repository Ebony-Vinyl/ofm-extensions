import test, { after } from 'node:test'
import strictAssert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { assertContract } from '../../../../dsh-our-free-model/packages/plugin-sdk/src/index.mjs'
import { createPlugin } from '../main.mjs'
import { createWarpHostServices } from '../host.mjs'
import { ID, VERSION, FIREBASE_KEY, prepareRequest, usageOf } from '../protocol.mjs'
import { PB, structPB, fields, byNum } from '../wire.mjs'

let assertionCalls = 0
const assert = new Proxy(strictAssert, { get(target, key) {
  const value = target[key]
  return typeof value === 'function' ? (...args) => { assertionCalls++; return value(...args) } : value
} })
after(() => console.log(`contractAssertions ${assertionCalls}`))
const contract = (name, value) => assert.doesNotThrow(() => assertContract(name, value))
const manifest = JSON.parse(readFileSync(new URL('../ofm-plugin.json', import.meta.url), 'utf8'))
const factoryContext = { contract: 'ofm-native-mechanism/1', packageId: ID, version: VERSION }
const accountRef = { packageId: ID, providerId: ID, accountId: 'fixture' }
const credentialRef = { id: 'fixture-credential', revision: 1 }, signal = new AbortController().signal
const callContext = { accountRef, credentialRef, expectedRevision: 1, signal }
const metadata = { data: { user: { user: { workspaces: [{ featureModelChoice: { agentMode: { choices: [
  { id: 'auto', displayName: 'Fixture', visionSupported: true, contextWindow: { default: 1000000 }, usageMetadata: { requestMultiplier: 1 } },
  { id: 'family-high', reasoningLevel: 'high', contextWindow: { default: 200000 } },
] } } }] } } } }
const usage = { data: { user: { user: { requestLimitInfo: { requestLimit: 150, requestsUsedSinceLastRefresh: 50, nextRefreshTime: '2026-12-01T00:00:00Z' }, bonusGrants: [{ requestCreditsGranted: 20, requestCreditsRemaining: 5 }] } } } }
const request = (input = {}, modelId = 'auto') => ({ requestId: 'fixture-request', accountRef, kind: 'chat', modelId, input: { messages: [{ role: 'user', content: 'hello' }], ...input }, extensions: { ofmCredentialRef: credentialRef } })
// Keep the native.test.mjs protobuf fixture construction; no pre-parsed execute events.
const event = (n, p) => `data: ${Buffer.from(new PB().m(n, p).out()).toString('base64url')}\n\n`
const message = (id, n, p) => new PB().s(1, id).m(n, p)
const action = (n, p) => event(2, new PB().m(1, new PB().m(n, p)))
const add = (...messages) => { const p = new PB().s(1, 'task'); for (const m of messages) p.m(2, m); return action(3, p) }
const finish = (n = 2, p = new PB(), extra = new PB()) => event(3, extra.m(n, p))
async function* chunks(text) {
  const bytes = Buffer.from(text)
  for (let i = 0; i < bytes.length; i += 17) yield bytes.subarray(i, i + 17)
}
const jwt = () => 'fixture.' + Buffer.from(JSON.stringify({ sub: 'uid', email: 'fixture@example.invalid' })).toString('base64url') + '.signature'
function harness(t) {
  const calls = [], plans = [], signedBodies = []
  let credential = { secrets: { accessToken: jwt(), refreshToken: 'fixture-refresh', uid: 'uid' }, expiresAt: 3601000 }, cancelled = 0
  let responseBody = finish(), status = 200
  const host = createWarpHostServices({ clock: () => 1000, authPorts: {
    async withCredential(ref, operation, options) {
      assert.deepEqual(ref, accountRef); assert.equal(options.expectedRevision, 1)
      return operation({ credential, signal: options.signal })
    },
    async bootstrapJson(plan, options) {
      calls.push({ plan, options })
      if (plan.endpointId === 'warp.refresh') return { status: 200, body: { id_token: jwt(), refresh_token: 'rotated-refresh', expires_in: '3600' } }
      if (plan.endpointId === 'warp.models') return structuredClone(metadata)
      if (plan.endpointId === 'warp.usage') return structuredClone(usage)
      throw new Error('Unexpected fixture endpoint: ' + plan.endpointId)
    },
  } })
  t.after(() => host.close())
  const context = () => ({ ...callContext, transport: { async requestStream(plan, options) {
    plans.push(plan); assert.equal(options.retry.maxAttempts, 1)
    const signed = host.signers['warp-agent']({ url: plan.url, method: plan.method, body: Buffer.from(JSON.stringify(plan.body)) }, { credential, signal: options.signal })
    assert.equal(signed.headers['content-type'], 'application/x-protobuf'); assert.ok(fields(signed.body).length > 0); signedBodies.push(signed.body)
    return { status, body: chunks(responseBody), async cancel() { cancelled++ } }
  } } })
  return { host, calls, plans, signedBodies, context, get credential() { return credential }, get cancelled() { return cancelled },
    set body(value) { responseBody = value }, set status(value) { status = value },
    async login() { const result = await host.adapter.begin({ method: { id: 'refresh-token' }, input: { refreshToken: 'fixture-refresh' }, transactionId: 'fixture-transaction', nonce: 'fixture-nonce-123456', signal }); credential = result.credential; return result },
    async collect(input = request(), extra = {}) { const events = []; for await (const value of host.services.execute(input, { ...context(), ...extra })) { contract('ExecuteEvent', value); events.push(value) }; return events },
  }
}

test('manifest satisfies ManifestV3 and the exact package identity', () => {
  contract('ManifestV3', manifest)
  assert.equal(manifest.id, 'warp'); assert.equal(manifest.version, '0.1.5'); assert.equal(manifest.kind, 'provider')
  assert.equal(ID, manifest.id); assert.equal(VERSION, manifest.version)
})
test('createPlugin registers exactly the manifest providers', async () => {
  const plugin = await createPlugin(factoryContext)
  assert.deepEqual(Object.keys(plugin.providers), manifest.contributes.providers.map(row => row.id))
  assert.equal(typeof plugin.providers.warp['request.prepare'], 'function')
})
test('createPlugin rejects an incorrect packageId with WARP_FACTORY_SCOPE', async () => {
  await assert.rejects(createPlugin({ ...factoryContext, packageId: 'other' }), { message: 'WARP_FACTORY_SCOPE' })
})
test('createPlugin rejects an incorrect version with WARP_FACTORY_SCOPE', async () => {
  await assert.rejects(createPlugin({ ...factoryContext, version: '9.9.9' }), { message: 'WARP_FACTORY_SCOPE' })
})
test('createPlugin rejects an incorrect contract with WARP_FACTORY_SCOPE', async () => {
  await assert.rejects(createPlugin({ ...factoryContext, contract: 'invalid' }), { message: 'WARP_FACTORY_SCOPE' })
})
test('provider registrations match the manifest and optional describe results satisfy DescribeResult', async () => {
  const plugin = await createPlugin(factoryContext)
  assert.deepEqual(Object.keys(plugin.providers), manifest.contributes.providers.map(row => row.id))
  for (const provider of manifest.contributes.providers) {
    const registration = plugin.providers[provider.id]
    if (typeof registration.describe === 'function') {
      contract('DescribeResult', await registration.describe({}, callContext))
    }
  }
})
test('request.prepare fixes URL, method, body and credential reference without input mutation', async () => {
  const plugin = await createPlugin(factoryContext), input = request(), before = structuredClone(input)
  const plan = await plugin.providers.warp['request.prepare'](input, callContext)
  contract('PreparedRequest', plan); assert.equal(plan.url, 'https://app.warp.dev/ai/multi-agent'); assert.equal(plan.method, 'POST')
  assert.equal(plan.transport, 'sse'); assert.equal(plan.responseProtocol, 'openai-chat'); assert.deepEqual(plan.credentialRef, credentialRef)
  assert.deepEqual(plan.body, { messages: [{ role: 'user', content: 'hello' }], model: 'auto', stream: true }); assert.deepEqual(input, before)
})
test('injected transport parameters, invalid model input and foreign accounts are rejected', () => {
  for (const key of ['url', 'headers', 'accessToken', 'refreshToken', 'httpVersion']) assert.throws(() => prepareRequest(request({ [key]: 'injected' }), callContext), { code: 'WARP_PARAMETER_DENIED' })
  assert.throws(() => prepareRequest(request({}, '../bad model'), callContext), { code: 'WARP_MESSAGES_INVALID' })
  assert.throws(() => prepareRequest(request(), { ...callContext, accountRef: { ...accountRef, accountId: 'other' } }), { code: 'WARP_ACCOUNT_SCOPE_MISMATCH' })
})
test('trusted token and agent signers bind credentials only to approved profiles and HTTP2', t => {
  const { host, credential } = harness(t), plan = prepareRequest(request(), callContext)
  assert.deepEqual(host.credentialBindings, []); assert.equal(host.requestProfiles['warp.agent'].signerId, 'warp-agent'); assert.equal(host.requestProfiles['warp.agent'].httpVersion, '2')
  const signed = host.signers['warp-agent']({ url: plan.url, method: plan.method, body: Buffer.from(JSON.stringify(plan.body)) }, { credential, signal })
  assert.equal(signed.headers.authorization, 'Bearer ' + credential.secrets.accessToken); assert.equal(signed.headers['content-type'], 'application/x-protobuf')
  assert.ok(fields(signed.body).length > 0); assert.doesNotMatch(Buffer.from(signed.body).toString(), /fixture-refresh/)
  const settings = byNum(signed.body, 3)[0].data; assert.deepEqual(byNum(settings, 9).map(row => row.v), [9])
  const token = host.signers['warp-token']({ url: 'https://securetoken.googleapis.com/v1/token', method: 'POST', body: Buffer.from('{"mode":"refresh"}') }, { credential })
  assert.equal(new URL(token.url).searchParams.get('key'), FIREBASE_KEY); assert.equal(new URLSearchParams(token.body.toString()).get('refresh_token'), 'fixture-refresh')
  assert.throws(() => host.signers['warp-agent']({ url: 'https://unapproved.invalid/ai/multi-agent', method: 'POST' }, { credential }), { code: 'WARP_SIGNER_SCOPE_DENIED' })
})
test('refresh-token sign-in verifies identity using the model GraphQL endpoint', async t => {
  const h = harness(t), result = await h.login()
  assert.equal(result.state, 'completed'); assert.equal(result.credential.secrets.uid, 'uid'); assert.equal(result.credential.secrets.refreshToken, 'rotated-refresh')
  assert.deepEqual(h.calls.map(row => row.plan.endpointId), ['warp.refresh', 'warp.models'])
})
test('models.list returns contract-valid account models consistent with manifest operations', async t => {
  const { host, calls } = harness(t), rows = await host.services.read.methods['models.list']({}, callContext), provider = manifest.contributes.providers[0]
  assert.deepEqual(rows.map(row => row.upstreamId), ['auto', 'family-high'])
  for (const row of rows) { contract('ModelDescriptor', row); assert.equal(row.providerId, provider.id); assert.deepEqual(row.accountRef, accountRef); assert.deepEqual(row.operationKinds, provider.operationKinds) }
  assert.equal(rows[0].contextWindow, 1000000); assert.deepEqual(rows[0].inputModalities, ['text', 'image'])
  await host.services.read.methods['models.list']({}, callContext); assert.equal(calls.length, 1)
})
test('usage.read converts request and bonus credits without inventing an allowance', async t => {
  const { host } = harness(t), result = await host.services.read.methods['usage.read']({}, callContext)
  contract('UsageSnapshot', result); assert.equal(result.windows[0].remaining, 100); assert.equal(result.calls, 50); assert.equal(result.credits, 5)
  assert.equal(result.extensions.windowApplicability.bonus.aside, true)
})
test('fragmented protobuf streams produce text, reasoning, deduplicated tools and measured usage', async t => {
  const h = harness(t), tool = message('tool-message', 4, new PB().s(1, 'call').m(12, new PB().s(1, 'read').m(2, structPB({ ok: false }))))
  h.body = add(message('text', 3, new PB().s(1, '答案')), message('reasoning', 15, new PB().s(1, 'think')), tool) + action(4, new PB().m(1, tool)) + finish(2, new PB(), new PB().m(8, new PB().v(2, 12).v(3, 4)).m(11, new PB().v(10, 40)))
  const events = await h.collect()
  assert.equal(events.find(row => row.type === 'text').payload.text, '答案'); assert.equal(events.find(row => row.type === 'reasoning').payload.text, 'think')
  assert.equal(events.filter(row => row.type === 'tool-call').length, 1); assert.equal(events.at(-1).reason, 'tool_calls')
  assert.equal(events.find(row => row.type === 'usage').usage.windows[0].used, 40); assert.equal(events.find(row => row.type === 'usage').usage.windows[1].used, 4)
  assert.deepEqual(events.map(row => row.sequence), events.map((_, i) => i)); assert.equal(h.cancelled, 1)
})
test('quota and truncated protobuf streams emit specific errors and always release the response', async t => {
  const h = harness(t); h.body = finish(4)
  const quota = await h.collect(); assert.equal(quota.at(-1).type, 'error'); assert.equal(quota.at(-1).error.code, 'WARP_QUOTA_EXHAUSTED'); assert.equal(quota.at(-1).error.details.status, 429)
  assert.equal(quota.some(row => row.type === 'finish'), false)
  h.body = add(message('partial', 3, new PB().s(1, 'partial')))
  // wire.mjs throws a status-only truncation error; host.mjs maps it to its generic upstream code.
  const truncated = await h.collect()
  assert.equal(truncated.at(-1).error.code, 'WARP_UPSTREAM_FAILED'); assert.equal(truncated.at(-1).error.details.status, 502)
  assert.equal(truncated.some(row => row.type === 'finish'), false); assert.equal(h.cancelled, 2)
})
test('unavailable models never reach transport, while effort variants select real catalog IDs', async t => {
  const h = harness(t), unavailable = await h.collect(request({}, 'not-in-catalog'))
  assert.equal(unavailable.at(-1).error.code, 'WARP_MODEL_UNAVAILABLE'); assert.equal(h.plans.length, 0)
  const events = await h.collect(request({ reasoning_effort: 'high' }, 'family'))
  assert.equal(events[0].payload.upstreamModel, 'family-high'); assert.equal(h.plans[0].body.model, 'family-high')
})
test('AbortSignal cancels preparation and an active protobuf response with cleanup', async t => {
  const h = harness(t), controller = new AbortController()
  const iterator = h.host.services.execute(request(), { ...h.context(), signal: controller.signal })
  assert.equal((await iterator.next()).value.type, 'start'); controller.abort()
  const cancelled = (await iterator.next()).value; contract('ExecuteEvent', cancelled); assert.equal(cancelled.type, 'cancelled')
  await iterator.return(); assert.equal(h.cancelled, 1)
  assert.throws(() => prepareRequest(request(), { ...callContext, signal: controller.signal }), { code: 'CANCELLED' })
})
test('missing lazy credential, auth transport and streaming ports fail with explicit codes', async t => {
  const host = createWarpHostServices(); t.after(() => host.close())
  await assert.rejects(host.services.read.methods['models.list']({}, callContext), { code: 'WARP_PRIVATE_CREDENTIAL_PORT_REQUIRED' })
  await assert.rejects(host.adapter.begin({ method: { id: 'refresh-token' }, input: { refreshToken: 'fixture-refresh' }, transactionId: 'fixture-transaction', nonce: 'fixture-nonce-123456', signal }), { code: 'WARP_TOKEN_SERVICE_UNAVAILABLE' })
  const h = harness(t), events = await h.collect(request(), { transport: {} })
  assert.equal(events.at(-1).error.code, 'WARP_STREAM_PORT_REQUIRED')
})

test('usageOf marks a successful account read renewed (#2156)', () => {
  const snapshot = usageOf(usage, accountRef, 1000)
  assert.equal(snapshot.extensions.signIn, 'renewed')
  assert.equal(snapshot.windows[0].remaining, 100)
})

test('usage host reports renewed on success, expired on GraphQL 401 and kept on other failures (#2749)', async t => {
  let mode = 'ok'
  const credential = { secrets: { accessToken: jwt(), refreshToken: 'fixture-refresh', uid: 'uid' }, expiresAt: 3601000 }
  const host = createWarpHostServices({ clock: () => 1000, authPorts: {
    async withCredential(ref, operation) { return operation({ credential: structuredClone(credential) }) },
    async bootstrapJson(plan) {
      if (plan.endpointId !== 'warp.usage') throw new Error('Unexpected ' + plan.endpointId)
      if (mode === '401') throw Object.assign(new Error('unauthorized'), { status: 401 })
      if (mode === '503') throw Object.assign(new Error('busy'), { status: 503 })
      return structuredClone(usage)
    },
  } }); t.after(() => host.close())
  const context = { ...callContext, transport: {} }
  const clean = await host.services.read.methods['usage.read']({}, context)
  contract('UsageSnapshot', clean); assert.equal(clean.extensions.signIn, 'renewed')
  mode = '401'; const expired = await host.services.read.methods['usage.read']({}, context)
  contract('UsageSnapshot', expired); assert.equal(expired.state, 'error'); assert.equal(expired.extensions.signIn, 'expired'); assert.equal(expired.error.code, 'WARP_AUTH_EXPIRED'); assert.equal(expired.error.details.status, 401); assert.equal(expired.error.details.signIn, 'expired')
  mode = '503'; const failed = await host.services.read.methods['usage.read']({}, context)
  contract('UsageSnapshot', failed); assert.equal(failed.state, 'error'); assert.equal(failed.extensions.signIn, 'kept'); assert.equal(failed.error.retryable, true)
})

test('a refresh token spent by another process adopts the newer saved pair instead of signing out (#1909)', async t => {
  let stored = { secrets: { accessToken: 'old-access', refreshToken: 'spent-refresh', uid: 'uid' }, expiresAt: 2000 }
  let exchanges = 0
  const host = createWarpHostServices({ clock: () => 1000, settleMs: [1, 1, 1], authPorts: {
    async withCredential(ref, operation) { return operation({ credential: structuredClone(stored) }) },
    async bootstrapJson(plan) {
      if (plan.endpointId === 'warp.refresh' || plan.endpointId === 'warp.proxy') {
        exchanges++
        if (exchanges === 1) {
          setTimeout(() => { stored = { secrets: { accessToken: jwt(), refreshToken: 'theirs-refresh', uid: 'uid' }, expiresAt: 90000000 } }, 1)
          return { status: 400, body: { error: { message: 'INVALID_REFRESH_TOKEN' } } }
        }
        return { status: 200, body: { id_token: jwt(), refresh_token: 'next-refresh', expires_in: '3600' } }
      }
      if (plan.endpointId === 'warp.models') return structuredClone(metadata)
      throw new Error('Unexpected ' + plan.endpointId)
    },
  } }); t.after(() => host.close())
  const next = await host.adapter.refresh({ credential: { secrets: { accessToken: 'old-access', refreshToken: 'spent-refresh', uid: 'uid' }, expiresAt: 2000 }, accountRef, signal })
  assert.equal(next.credential.secrets.refreshToken, 'theirs-refresh'); assert.equal(exchanges, 1)
})

test('a refresh token turned away while the store still holds it is a sign-out (#1909)', async t => {
  const stored = { secrets: { accessToken: 'old-access', refreshToken: 'spent-refresh', uid: 'uid' }, expiresAt: 2000 }
  const host = createWarpHostServices({ clock: () => 1000, settleMs: [1, 1], authPorts: {
    async withCredential(ref, operation) { return operation({ credential: structuredClone(stored) }) },
    async bootstrapJson() { return { status: 400, body: { error: { message: 'INVALID_REFRESH_TOKEN' } } } },
  } }); t.after(() => host.close())
  await assert.rejects(host.adapter.refresh({ credential: structuredClone(stored), accountRef, signal }), { code: 'WARP_REAUTH_REQUIRED', status: 401 })
})

test('concurrent beforeRequest calls share one account renewal (#2156)', async t => {
  let renewals = 0
  const host = createWarpHostServices({ clock: () => 1000, authPorts: {
    async withCredential(ref, operation) { return operation({ credential: { secrets: { accessToken: 'expired-access', refreshToken: 'r', uid: 'uid' }, expiresAt: 1000 } }) },
    async refreshAccount() { renewals++; await new Promise(resolve => setTimeout(resolve, 5)); return { revision: 2 } },
  } }); t.after(() => host.close())
  await Promise.all([host.beforeRequest({}, callContext), host.beforeRequest({}, callContext)])
  assert.equal(renewals, 1)
})

test('a 401 model read keeps the sign-in expired and never serves the stale catalog (#2749)', async t => {
  let fail = false
  const credential = { secrets: { accessToken: jwt(), refreshToken: 'fixture-refresh', uid: 'uid' }, expiresAt: 3601000 }
  const host = createWarpHostServices({ clock: () => 1000, authPorts: {
    async withCredential(ref, operation) { return operation({ credential: structuredClone(credential) }) },
    async bootstrapJson(plan) {
      if (plan.endpointId === 'warp.models') { if (fail) throw Object.assign(new Error('unauthorized'), { status: 401 }); return structuredClone(metadata) }
      throw new Error('Unexpected ' + plan.endpointId)
    },
  } }); t.after(() => host.close())
  const context = { ...callContext, transport: {} }
  const rows = await host.services.read.methods['models.list']({}, context); assert.equal(rows.length, 2)
  fail = true
  await assert.rejects(host.services.read.methods['models.refresh']({}, context), error => error.status === 401 && error.signIn === 'expired')
})
