import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { assertContract } from '../../../../dsh-our-free-model/packages/plugin-sdk/src/index.mjs'
import { normalizeModels } from '../../../../dsh-our-free-model/src/plugin-platform/adapters/models.mjs'
import { createPlugin } from '../main.mjs'
import { createCopilotHostServices } from '../host.mjs'
import { PACKAGE_ID, PROVIDER_ID, VERSION, HEADERS, prepareRequest } from '../protocol.mjs'

const manifest = JSON.parse(readFileSync(new URL('../ofm-plugin.json', import.meta.url), 'utf8'))
const accountRef = { packageId: 'copilot', providerId: 'github-copilot', accountId: 'fixture' }
const credentialRef = { id: 'fixture-credential', revision: 1 }
const identity = { contract: 'ofm-native-mechanism/1', packageId: 'copilot', version: '0.1.0' }
const context = () => ({ packageId: 'copilot', artifactDigest: 'b'.repeat(64), accountRef, credentialRef, expectedRevision: 1, signal: new AbortController().signal })
const request = (kind = 'chat', input = {}) => ({ requestId: 'fixture-request', kind, modelId: 'github-copilot/live-model', accountRef, input: { ...(kind === 'responses' ? { input: 'hello' } : { messages: [{ role: 'user', content: 'hello' }] }), ...input }, extensions: { ofmCredentialRef: credentialRef } })
const binding = [{ target: 'header', name: 'authorization', secret: 'copilotToken', prefix: 'Bearer ' }]

test('Copilot manifest satisfies ManifestV3 with its distinct extension provider identity', () => {
  assert.doesNotThrow(() => assertContract('ManifestV3', manifest))
  assert.deepEqual([manifest.id, manifest.version, manifest.kind], ['copilot', '0.1.0', 'provider'])
  assert.deepEqual([PACKAGE_ID, PROVIDER_ID, VERSION], [manifest.id, manifest.contributes.providers[0].id, manifest.version])
})

for (const [field, value] of [['packageId', 'other-package'], ['version', '0.0.0'], ['contract', 'invalid-contract']]) {
  test(`Copilot factory rejects an incorrect ${field} with an explicit code`, async () => {
    await assert.rejects(createPlugin({ ...identity, [field]: value }), { code: 'COPILOT_FACTORY_IDENTITY_MISMATCH' })
  })
}

test('Copilot describe and host descriptor match manifest providers and dynamic models', async t => {
  const plugin = await createPlugin(identity), host = createCopilotHostServices()
  t.after(() => host.close())
  const result = plugin.providers['github-copilot'].describe()
  assert.doesNotThrow(() => assertContract('DescribeResult', result))
  assert.deepEqual([result.packageId, result.version], [manifest.id, manifest.version])
  assert.deepEqual(result.providers, manifest.contributes.providers)
  assert.deepEqual(result.contributes.providers, manifest.contributes.providers)
  assert.deepEqual(host.providerDescriptor, manifest.contributes.providers[0])
  assert.deepEqual(result.providers[0].models, [])
})

for (const kind of ['chat', 'responses']) {
  test(`Copilot ${kind} request.prepare fixes endpoint, body and private token bindings`, async t => {
    const plugin = await createPlugin(identity), host = createCopilotHostServices()
    t.after(() => host.close())
    const input = request(kind, { stream: true })
    const prepared = plugin.providers['github-copilot']['request.prepare'](input, context())
    assert.doesNotThrow(() => assertContract('PreparedRequest', prepared))
    assert.deepEqual(prepared, { requestId: 'fixture-request', transport: 'sse', url: `https://api.githubcopilot.com/${kind === 'responses' ? 'responses' : 'chat/completions'}`, method: 'POST', headers: { ...HEADERS, 'content-type': 'application/json', accept: 'text/event-stream', 'openai-intent': 'conversation-edits', 'x-initiator': 'user' }, body: { ...input.input, model: 'live-model' }, credentialRef, responseProtocol: kind === 'responses' ? 'openai-responses' : 'openai-chat' })
    assert.deepEqual(host.credentialBindings, binding)
    assert.deepEqual(host.requestProfiles[kind].credentialBindings, binding)
    assert.equal(host.requestProfiles[kind].origin + host.requestProfiles[kind].path, prepared.url)
    assert.equal(host.requestProfiles[kind].method, prepared.method)
    assert.equal(prepared.headers.authorization, undefined)
    assert.equal(input.input.model, undefined)
  })
}

test('Copilot non-stream chat retains the shared JSON response protocol', () => {
  const prepared = prepareRequest(request('chat', { stream: false }), context())
  assert.equal(prepared.transport, 'http')
  assert.equal(prepared.headers.accept, 'application/json')
  assert.equal(prepared.responseProtocol, 'openai-chat')
})

for (const [field, value] of [['url', 'https://evil.invalid'], ['headers', { authorization: 'forged' }], ['apiKey', 'forged']]) {
  test(`Copilot rejects ${field} parameter injection for both declared operations`, () => {
    for (const kind of ['chat', 'responses']) assert.throws(() => prepareRequest(request(kind, { [field]: value }), context()), { code: 'COPILOT_PARAMETER_UNVERIFIED' })
  })
}

test('Copilot rejects invalid model identifiers', () => {
  assert.throws(() => prepareRequest({ ...request(), modelId: 'bad model' }, context()), { code: 'COPILOT_MODEL_REQUIRED' })
})

test('Copilot models.list exposes service-supplied models compatible with manifest operations', async t => {
  const host = createCopilotHostServices({ adapters: { models: { normalize: normalizeModels } } })
  t.after(() => host.close())
  const ctx = context(), calls = []
  ctx.transport = { async requestJson(plan, options) { calls.push({ plan, options }); return { status: 200, data: { data: [{ id: 'live-model', supported_endpoints: ['/chat/completions', '/responses'], capabilities: { supports: { tool_calls: true }, limits: { max_context_window_tokens: 32000, max_output_tokens: 4000 } } }, { id: 'hidden', model_picker_enabled: false }] } } } }
  const rows = await host.services.read.methods['models.list']({ accountRef }, ctx)
  assert.equal(calls.length, 1)
  assert.deepEqual([calls[0].plan.url, calls[0].plan.method], ['https://api.githubcopilot.com/models', 'GET'])
  assert.deepEqual(calls[0].plan.credentialRef, credentialRef)
  assert.equal(calls[0].options.signal, ctx.signal)
  assert.deepEqual(rows.map(row => row.id), ['github-copilot/live-model'])
  assert.doesNotThrow(() => assertContract('ModelDescriptor', rows[0]))
  assert.equal(rows[0].providerId, manifest.contributes.providers[0].id)
  assert.deepEqual(rows[0].operationKinds, manifest.contributes.providers[0].operationKinds)
  assert.deepEqual(rows[0].accountRef, accountRef)
  assert.deepEqual([rows[0].contextWindow, rows[0].maxOutput], [32000, 4000])
})

test('Copilot usage.read retains fractional credit quotas and uses the GitHub OAuth binding', async t => {
  const host = createCopilotHostServices({ clock: () => 100 })
  t.after(() => host.close())
  const ctx = context()
  ctx.transport = { async requestJson(plan, options) {
    assert.deepEqual([plan.url, plan.method], ['https://api.github.com/copilot_internal/user', 'GET'])
    assert.deepEqual(plan.credentialRef, credentialRef)
    assert.equal(options.signal, ctx.signal)
    return { copilot_plan: 'business', quota_snapshots: { premium_interactions: { entitlement: '300', quota_remaining: '12.75', token_based_billing: true } } }
  } }
  const usage = await host.services.read.methods['usage.read']({ accountRef }, ctx)
  assert.doesNotThrow(() => assertContract('UsageSnapshot', usage))
  assert.deepEqual([usage.state, usage.fetchedAt, usage.plan], ['known', 100, 'business'])
  assert.deepEqual(usage.accountRef, accountRef)
  assert.deepEqual([usage.windows[0].used, usage.windows[0].remaining, usage.credits], [287.25, 12.75, 12.75])
  assert.deepEqual(host.requestProfiles.usage.credentialBindings, [{ target: 'header', name: 'authorization', secret: 'githubToken', prefix: 'token ' }])
})

test('Copilot upstream 401 becomes a non-retryable typed usage error', async t => {
  const host = createCopilotHostServices({ clock: () => 100 })
  t.after(() => host.close())
  const usage = await host.services.read.methods['usage.read']({ accountRef }, { ...context(), transport: { requestJson: async () => ({ status: 401 }) } })
  assert.equal(usage.state, 'error')
  assert.equal(usage.error.code, 'COPILOT_GITHUB_OAUTH_EXPIRED')
  assert.equal(usage.error.retryable, false)
})

test('Copilot missing host ports fail explicitly at the corresponding operation', async t => {
  const host = createCopilotHostServices()
  t.after(() => host.close())
  await assert.rejects(host.adapter.begin({ method: { id: 'device-code' }, transactionId: 'fixture-auth', nonce: 'fixture-nonce-123456', input: {}, signal: context().signal }), { code: 'COPILOT_BOOTSTRAP_PORT_REQUIRED' })
  await assert.rejects(host.services.read.methods['models.list']({ accountRef }, context()), { code: 'COPILOT_TRANSPORT_REQUIRED' })
  await assert.rejects(host.services.read.methods['usage.read']({ accountRef }, context()), { code: 'COPILOT_TRANSPORT_REQUIRED' })
  await assert.rejects(host.services.beforeRequest({ accountRef }, context()), { code: 'COPILOT_REFRESH_PORT_REQUIRED' })
})

test('Copilot AbortSignal cancels prepare and usage reads before transport', async t => {
  const controller = new AbortController()
  controller.abort()
  const host = createCopilotHostServices()
  t.after(() => host.close())
  let calls = 0
  const ctx = { ...context(), signal: controller.signal, transport: { async requestJson() { calls++; return {} } } }
  assert.throws(() => prepareRequest(request(), ctx), { code: 'COPILOT_CANCELLED' })
  await assert.rejects(host.services.read.methods['usage.read']({ accountRef }, ctx), { code: 'COPILOT_CANCELLED' })
  assert.equal(calls, 0)
})
