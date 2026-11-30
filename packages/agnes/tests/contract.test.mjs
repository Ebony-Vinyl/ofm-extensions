import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { assertContract } from '../../../../dsh-our-free-model/packages/plugin-sdk/src/index.mjs'
import { createPlugin } from '../main.mjs'
import { createAgnesHostServices as createAgnesHostServicesRaw } from '../host.mjs'
import { normalizeModels } from '../../../../dsh-our-free-model/src/plugin-platform/adapters/models.mjs'
import { mapAdapterError } from '../../../../dsh-our-free-model/src/plugin-platform/adapters/errors.mjs'
import { PACKAGE_ID, VERSION, prepareChat } from '../protocol.mjs'

const createAgnesHostServices = options => {
  const adapters = options?.adapters ?? {}
  return createAgnesHostServicesRaw({ ...options, adapters: { ...adapters, models: { normalize: normalizeModels, ...adapters.models } } })
}

const manifest = JSON.parse(readFileSync(new URL('../ofm-plugin.json', import.meta.url), 'utf8'))
const accountRef = { packageId: 'agnes', providerId: 'agnes', accountId: 'fixture' }
const credentialRef = { id: 'fixture-credential', revision: 1 }
const identity = { contract: 'ofm-native-mechanism/1', packageId: 'agnes', version: '0.1.0' }
const context = () => ({ packageId: 'agnes', artifactDigest: 'a'.repeat(64), accountRef, credentialRef, expectedRevision: 1, signal: new AbortController().signal })
const request = (input = {}) => ({ requestId: 'fixture-chat', kind: 'chat', modelId: 'agnes/live-model', accountRef, input: { messages: [{ role: 'user', content: 'hello' }], ...input }, extensions: { ofmCredentialRef: credentialRef } })
const auth = id => ({ method: { id }, transactionId: 'fixture-auth', nonce: 'fixture-nonce-123456', input: id === 'api-key' ? { apiKey: 'fixture-key' } : {}, signal: new AbortController().signal })
const binding = [{ target: 'header', name: 'authorization', secret: 'apiKey', prefix: 'Bearer ' }]

test('Agnes manifest satisfies ManifestV3 and the fixed package identity', () => {
  assert.doesNotThrow(() => assertContract('ManifestV3', manifest))
  assert.deepEqual([manifest.id, manifest.version, manifest.kind], ['agnes', '0.1.0', 'provider'])
  assert.deepEqual([PACKAGE_ID, VERSION], [manifest.id, manifest.version])
})

for (const [field, value] of [['packageId', 'other-package'], ['version', '0.0.0'], ['contract', 'invalid-contract']]) {
  test(`Agnes factory rejects an incorrect ${field} with an explicit code`, async () => {
    await assert.rejects(createPlugin({ ...identity, [field]: value }), { code: 'AGNES_FACTORY_IDENTITY_MISMATCH' })
  })
}

test('Agnes describe and host descriptor match the manifest including the dynamic-only catalog', async t => {
  const plugin = await createPlugin(identity)
  const host = createAgnesHostServices()
  t.after(() => host.close())
  const result = plugin.providers.agnes.describe()
  assert.doesNotThrow(() => assertContract('DescribeResult', result))
  assert.deepEqual([result.packageId, result.version], [manifest.id, manifest.version])
  assert.deepEqual(result.providers, manifest.contributes.providers)
  assert.deepEqual(result.contributes.providers, manifest.contributes.providers)
  assert.deepEqual(host.providerDescriptor, manifest.contributes.providers[0])
  assert.deepEqual(result.providers[0].models, [])
})

for (const stream of [false, true]) {
  test(`Agnes request.prepare fixes URL, body and credentials for stream=${stream}`, async t => {
    const plugin = await createPlugin(identity)
    const host = createAgnesHostServices()
    t.after(() => host.close())
    const input = request({ stream, temperature: 0.25 })
    const prepared = plugin.providers.agnes['request.prepare'](input, context())
    assert.doesNotThrow(() => assertContract('PreparedRequest', prepared))
    assert.deepEqual(prepared, { requestId: 'fixture-chat', transport: stream ? 'sse' : 'http', url: 'https://apihub.agnes-ai.com/v1/chat/completions', method: 'POST', headers: { 'content-type': 'application/json', accept: stream ? 'text/event-stream' : 'application/json' }, body: { messages: input.input.messages, stream, temperature: 0.25, model: 'live-model' }, credentialRef, responseProtocol: 'openai-chat' })
    assert.deepEqual(host.credentialBindings, binding)
    assert.deepEqual(host.requestProfiles.chat.credentialBindings, binding)
    assert.equal(host.requestProfiles.chat.origin + host.requestProfiles.chat.path, prepared.url)
    assert.equal(host.requestProfiles.chat.method, prepared.method)
    assert.equal(prepared.headers.authorization, undefined)
    assert.equal(input.input.model, undefined)
  })
}

for (const [field, value] of [['url', 'https://evil.invalid'], ['headers', { authorization: 'forged' }], ['apiKey', 'forged']]) {
  test(`Agnes rejects ${field} parameter injection`, () => {
    assert.throws(() => prepareChat(request({ [field]: value }), context()), { code: 'AGNES_PARAMETER_UNVERIFIED' })
  })
}

test('Agnes rejects invalid model identifiers', () => {
  assert.throws(() => prepareChat({ ...request(), modelId: 'bad model' }, context()), { code: 'AGNES_MODEL_REQUIRED' })
})

test('Agnes models.list returns only account-scoped manifest-compatible chat models', async t => {
  const host = createAgnesHostServices()
  t.after(() => host.close())
  const ctx = context(), calls = []
  ctx.transport = { async requestJson(plan, options) { calls.push({ plan, options }); return { status: 200, data: { data: [{ id: 'live-model', context_window: 32000, max_output_tokens: 4000 }, { id: 'agnes-image-hidden' }, { id: 'live-model' }] } } } }
  const rows = await host.services.read.methods['models.list']({ accountRef }, ctx)
  assert.equal(calls.length, 1)
  assert.deepEqual([calls[0].plan.url, calls[0].plan.method], ['https://apihub.agnes-ai.com/v1/models', 'GET'])
  assert.deepEqual(calls[0].plan.credentialRef, credentialRef)
  assert.equal(calls[0].options.signal, ctx.signal)
  assert.deepEqual(rows.map(row => row.id), ['agnes/live-model'])
  assert.doesNotThrow(() => assertContract('ModelDescriptor', rows[0]))
  assert.deepEqual(rows[0].accountRef, accountRef)
  assert.equal(rows[0].providerId, manifest.contributes.providers[0].id)
  assert.deepEqual(rows[0].operationKinds, manifest.contributes.providers[0].operationKinds)
  assert.deepEqual([rows[0].contextWindow, rows[0].maxOutput], [32000, 4000])
})

test('Agnes usage.read maps a successful private balance response without exposing credentials', async t => {
  const host = createAgnesHostServices({ clock: () => 100, authPorts: { async withCredential(ref, operation, options) {
    assert.deepEqual(ref, accountRef)
    assert.deepEqual(options.credentialRef, credentialRef)
    assert.equal(options.expectedRevision, 1)
    return operation({ credential: { secrets: { consoleToken: 'fixture-console', keyProfile: 'default' } }, signal: options.signal })
  } } })
  t.after(() => host.close())
  const ctx = context()
  ctx.transport = { async requestJson(plan) {
    assert.deepEqual([plan.url, plan.method], ['https://platform-backend.agnes-ai.com/api/user/balance', 'GET'])
    return { code: 200, data: { available_total_minor: 1234, currency: 'usd' } }
  } }
  const usage = await host.services.read.methods['usage.read']({ accountRef }, ctx)
  assert.doesNotThrow(() => assertContract('UsageSnapshot', usage))
  assert.deepEqual([usage.state, usage.fetchedAt], ['known', 100])
  assert.deepEqual(usage.accountRef, accountRef)
  assert.deepEqual([usage.windows[0].remaining, usage.windows[0].currency], [12.34, 'USD'])
  assert.doesNotMatch(JSON.stringify(usage), /fixture-console/)
})

test('Agnes upstream console refusal produces a typed usage error', async t => {
  const host = createAgnesHostServices({ clock: () => 100, authPorts: { withCredential: async (_ref, operation, options) => operation({ credential: { secrets: { consoleToken: 'fixture-console' } }, signal: options.signal }) } })
  t.after(() => host.close())
  const usage = await host.services.read.methods['usage.read']({ accountRef }, { ...context(), transport: { requestJson: async () => ({ code: 401 }) } })
  assert.equal(usage.state, 'error')
  assert.equal(usage.error.code, 'AGNES_CONSOLE_REJECTED')
  assert.equal(usage.extensions.apiCredentialKept, true)
})

test('Agnes uses status-only HTTP categories while retaining business-code semantics', async t => {
  const mapped = []
  const host = createAgnesHostServices({
    clock: () => 100,
    authPorts: { withCredential: async (_ref, operation, options) => operation({ credential: { secrets: { consoleToken: 'fixture-console' } }, signal: options.signal }) },
    adapters: { errors: { map(error, options) { mapped.push({ status: options.status, code: error.code }); return mapAdapterError(error, options) } } },
  })
  t.after(() => host.close())
  const ctx = context()
  ctx.transport = { async requestJson() { throw Object.assign(new Error('private HTTP detail'), { status: 429, code: 'AUTH_EXPIRED' }) } }
  const limited = await host.services.read.methods['usage.read']({ accountRef }, ctx)
  assert.equal(limited.error.code, 'AGNES_USAGE_READ_FAILED')
  ctx.transport = { async requestJson() { throw Object.assign(new Error('private HTTP detail'), { status: 403 }) } }
  const denied = await host.services.read.methods['usage.read']({ accountRef }, ctx)
  assert.equal(denied.error.code, 'AGNES_CONSOLE_REJECTED')
  ctx.transport = { async requestJson() { return { code: 403 } } }
  const businessRefusal = await host.services.read.methods['usage.read']({ accountRef }, ctx)
  assert.equal(businessRefusal.error.code, 'AGNES_CONSOLE_REJECTED')
  assert.deepEqual(mapped, [{ status: 429, code: undefined }, { status: 403, code: undefined }])
})

test('Agnes missing host ports fail explicitly when their operation is invoked', async t => {
  const host = createAgnesHostServices()
  t.after(() => host.close())
  await assert.rejects(host.adapter.begin(auth('api-key')), { code: 'AGNES_BOOTSTRAP_PORT_REQUIRED' })
  await assert.rejects(host.adapter.begin(auth('browser-default')), { code: 'AGNES_BROWSER_PORT_REQUIRED' })
  await assert.rejects(host.services.read.methods['models.list']({ accountRef }, context()), { code: 'AGNES_TRANSPORT_REQUIRED' })
  await assert.rejects(host.services.read.methods['usage.read']({ accountRef }, context()), { code: 'AGNES_PRIVATE_CREDENTIAL_PORT_REQUIRED' })
})

test('Agnes AbortSignal cancels prepare and catalog reads before transport', async t => {
  const controller = new AbortController()
  controller.abort()
  const host = createAgnesHostServices()
  t.after(() => host.close())
  let calls = 0
  const ctx = { ...context(), signal: controller.signal, transport: { async requestJson() { calls++; return { data: [] } } } }
  assert.throws(() => prepareChat(request(), ctx), { code: 'AGNES_CANCELLED' })
  await assert.rejects(host.services.read.methods['models.list']({ accountRef }, ctx), { code: 'AGNES_CANCELLED' })
  assert.equal(calls, 0)
})
