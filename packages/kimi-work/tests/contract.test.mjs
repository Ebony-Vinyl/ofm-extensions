import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { assertContract } from '../../../../dsh-our-free-model/packages/plugin-sdk/src/index.mjs'
import { normalizeModels } from '../../../../dsh-our-free-model/src/plugin-platform/adapters/models.mjs'
import { createPlugin } from '../main.mjs'
import { createKimiWorkHostServices } from '../host.mjs'
import { ID, VERSION, prepareRequest } from '../protocol.mjs'

const manifest = JSON.parse(readFileSync(new URL('../ofm-plugin.json', import.meta.url), 'utf8'))
const accountRef = { packageId: 'kimi-work', providerId: 'kimi-work', accountId: 'fixture' }
const credentialRef = { id: 'fixture-credential', revision: 1 }
const identity = { contract: 'ofm-native-mechanism/1', packageId: 'kimi-work', version: '0.1.0' }
const context = () => ({ accountRef, credentialRef, expectedRevision: 1, signal: new AbortController().signal })
const request = (input = {}) => ({ requestId: 'fixture-request', kind: 'chat', modelId: 'kimi-work/work-live', accountRef, input: { messages: [{ role: 'user', content: 'hello' }], ...input }, extensions: { ofmCredentialRef: credentialRef } })
const gateway = { data: [{ id: 'work-live', context_length: 32000, max_output_tokens: 4000 }] }
const menu = { models: [{ requestParams: { modelId: 'work-live' }, display: { displayName: 'Work Live' }, speedOptions: [{ speedValue: 'fast', available: true }] }] }
const credential = { secrets: { workKey: 'fixture-work-key', webAccess: 'fixture-membership', userId: 'fixture-user', membershipMode: 'paired' } }
const selectedSource = { credentials: { kimiCode: { baseUrl: 'https://agent-gw.kimi.com/coding/v1', apiKey: 'fixture-work-key' }, kimiWeb: { userId: 'fixture-user' } } }

test('Kimi Work manifest satisfies ManifestV3 and the fixed package identity', () => {
  assert.doesNotThrow(() => assertContract('ManifestV3', manifest))
  assert.deepEqual([manifest.id, manifest.version, manifest.kind], ['kimi-work', '0.1.0', 'provider'])
  assert.deepEqual([ID, VERSION], [manifest.id, manifest.version])
})

for (const [field, value] of [['packageId', 'other-package'], ['contract', 'invalid-contract']]) {
  test(`Kimi Work factory rejects an incorrect ${field} with its exact scope error`, async () => {
    await assert.rejects(createPlugin({ ...identity, [field]: value }), { message: 'KIMI_WORK_FACTORY_SCOPE' })
  })
}

// Required contract checks intentionally expose source defects; never skip or bless them.
test('Kimi Work factory must reject an incorrect version', async () => {
  await assert.rejects(createPlugin({ ...identity, version: '0.0.0' }), { message: 'KIMI_WORK_FACTORY_SCOPE' })
})

test('Kimi Work optional describe matches the manifest and DescribeResult when provided', async () => {
  const plugin = await createPlugin(identity), provider = plugin.providers['kimi-work']
  assert.equal(typeof provider['request.prepare'], 'function')
  if (provider.describe === undefined) return
  const result = await provider.describe()
  assert.doesNotThrow(() => assertContract('DescribeResult', result))
  assert.deepEqual([result.packageId, result.version], [manifest.id, manifest.version])
  assert.deepEqual(result.providers, manifest.contributes.providers)
  assert.deepEqual(result.contributes.providers, manifest.contributes.providers)
  assert.deepEqual(result.providers[0].models ?? [], manifest.contributes.providers[0].models ?? [])
})

for (const stream of [false, true]) {
  test(`Kimi Work request.prepare fixes URL, body and signer credentials for stream=${stream}`, async t => {
    const plugin = await createPlugin(identity), host = createKimiWorkHostServices()
    t.after(() => host.close())
    const input = request({ stream, temperature: 0.25 })
    const plan = plugin.providers['kimi-work']['request.prepare'](input, context())
    assert.doesNotThrow(() => assertContract('PreparedRequest', plan))
    assert.deepEqual(plan, { requestId: 'fixture-request', transport: stream ? 'sse' : 'http', url: 'https://agent-gw.kimi.com/coding/v1/chat/completions', method: 'POST', headers: { 'content-type': 'application/json' }, body: { messages: input.input.messages, stream, temperature: 0.25, model: 'work-live' }, credentialRef, responseProtocol: 'openai-chat' })
    assert.deepEqual(host.credentialBindings, [])
    const profile = host.requestProfiles['kimi.chat']
    assert.equal(profile.origin + profile.path, plan.url)
    assert.equal(profile.method, plan.method)
    assert.equal(profile.signerId, 'kimi-work-auth')
    assert.equal(plan.headers.authorization, undefined)
    assert.equal(input.input.model, undefined)
  })
}

for (const [field, value] of [['url', 'https://evil.invalid'], ['headers', { authorization: 'forged' }], ['apiKey', 'forged']]) {
  test(`Kimi Work rejects ${field} parameter injection`, () => {
    assert.throws(() => prepareRequest(request({ [field]: value }), context()), { code: 'KIMI_WORK_PARAMETER_DENIED' })
  })
}

test('Kimi Work rejects invalid models and adapts tool schemas without mutating input', () => {
  assert.throws(() => prepareRequest({ ...request(), modelId: 'bad/model' }, context()), { code: 'KIMI_WORK_MODEL_INVALID' })
  const input = request({ tools: [{ type: 'function', function: { name: 'lookup', parameters: { type: 'object', properties: { mode: { enum: ['fast', 'normal'] } } } } }] })
  const plan = prepareRequest(input, context())
  assert.equal(plan.body.tools[0].function.parameters.properties.mode.type, 'string')
  assert.equal(input.input.tools[0].function.parameters.properties.mode.type, undefined)
})

test('Kimi Work models.list derives account Fast eligibility and manifest-compatible models', async t => {
  let normalizeCalls = 0
  const adapters = { models: { normalize(...args) { normalizeCalls++; return normalizeModels(...args) } } }
  const calls = [], host = createKimiWorkHostServices({ adapters, authPorts: {
    async withCredential(ref, operation, options) {
      assert.deepEqual(ref, accountRef)
      assert.equal(options.expectedRevision, 1)
      return operation({ credential, signal: options.signal })
    },
    async bootstrapJson(plan) { calls.push(plan); return plan.endpointId === 'kimi.models' ? gateway : menu },
  } })
  t.after(() => host.close())
  const rows = await host.services.read.methods['models.list']({}, context())
  assert.equal(normalizeCalls, 1)
  assert.deepEqual(calls.map(plan => plan.endpointId).sort(), ['kimi.menu', 'kimi.models'])
  assert.deepEqual(rows.map(row => row.id), ['kimi-work/work-live', 'kimi-work/work-live-fast'])
  for (const row of rows) {
    assert.doesNotThrow(() => assertContract('ModelDescriptor', row))
    assert.equal(row.providerId, manifest.contributes.providers[0].id)
    assert.deepEqual(row.operationKinds, manifest.contributes.providers[0].operationKinds)
    assert.deepEqual(row.accountRef, accountRef)
  }
  assert.deepEqual([rows[0].contextWindow, rows[0].maxOutput], [32000, 4000])
  assert.equal(rows[1].extensions.fastOf, 'work-live')
})

test('Kimi Work usage.read preserves shared membership percentage without inventing a reset', async t => {
  const host = createKimiWorkHostServices({ clock: () => 100, authPorts: {
    withCredential: async (_ref, operation, options) => operation({ credential, signal: options.signal }),
    async bootstrapJson(plan) {
      assert.equal(plan.endpointId, 'kimi.usage')
      return { subscriptionBalance: { amountUsedRatio: 0.25, kimiCodeUsedRatio: 0.1, expireTime: '2026-12-31' } }
    },
  } })
  t.after(() => host.close())
  const usage = await host.services.read.methods['usage.read']({}, context())
  assert.doesNotThrow(() => assertContract('UsageSnapshot', usage))
  assert.deepEqual([usage.state, usage.fetchedAt], ['known', 100])
  assert.deepEqual(usage.accountRef, accountRef)
  assert.equal(usage.windows.length, 1)
  assert.deepEqual([usage.windows[0].unit, usage.windows[0].used, usage.windows[0].limit, usage.windows[0].remaining], ['percent', 25, 100, 75])
  assert.equal(usage.windows[0].resetsAt, null)
  assert.equal(usage.extensions.codeShareOfTotalPercent, 10)
  assert.equal(usage.credits, null)
})

test('Kimi Work private signer uses the committed Work key and refuses unapproved origins', async t => {
  const host = createKimiWorkHostServices()
  t.after(() => host.close())
  const plan = prepareRequest(request(), context()), draft = { ...plan, headers: { authorization: 'forged', cookie: 'forged' }, body: Buffer.from(JSON.stringify(plan.body)) }
  const signed = await host.signers['kimi-work-auth'](draft, { credential, accountRef, signal: context().signal })
  assert.equal(signed.headers.authorization, 'Bearer fixture-work-key')
  assert.equal(signed.headers.cookie, undefined)
  assert.deepEqual(JSON.parse(signed.body), plan.body)
  await assert.rejects(host.signers['kimi-work-auth']({ ...draft, url: 'https://evil.invalid/chat/completions' }, { credential, accountRef }), { code: 'KIMI_WORK_SIGNER_SCOPE_DENIED' })
})

test('Kimi Work response error classification distinguishes quota exhaustion from permission denial', t => {
  const host = createKimiWorkHostServices()
  t.after(() => host.close())
  assert.deepEqual(host.onHttpFailure({ endpointId: 'kimi.chat', status: 403, diagnostic: { error: { message: 'insufficient balance' } } }), { code: 'KIMI_WORK_QUOTA_EXHAUSTED', status: 429, kind: 'quota', retryable: false })
  assert.equal(host.onHttpFailure({ endpointId: 'kimi.chat', status: 403, diagnostic: { error: { message: 'permission denied' } } }), null)
})

test('Kimi Work missing import, credential and bootstrap ports produce explicit operation errors', async t => {
  const host = createKimiWorkHostServices()
  t.after(() => host.close())
  await assert.rejects(host.adapter.step({ method: { id: 'desktop-import' }, input: { selection: 'fixture-selection' }, signal: context().signal }), { code: 'KIMI_WORK_IMPORT_SELECTION_REQUIRED' })
  assert.throws(() => host.services.read.methods['models.list']({}, context()), { code: 'KIMI_WORK_CREDENTIAL_PORT_UNAVAILABLE' })
  const withoutBootstrap = createKimiWorkHostServices({ authPorts: { desktopImport: { readSelected: async () => selectedSource } } })
  t.after(() => withoutBootstrap.close())
  await assert.rejects(withoutBootstrap.adapter.step({ method: { id: 'desktop-import' }, input: { selection: 'fixture-selection' }, signal: context().signal }), { code: 'KIMI_WORK_AUTH_PORT_UNAVAILABLE' })
})

test('Kimi Work AbortSignal cancels prepare and signing before any auth or network port', async t => {
  const controller = new AbortController()
  controller.abort()
  const signal = controller.signal, host = createKimiWorkHostServices()
  t.after(() => host.close())
  assert.throws(() => prepareRequest(request(), { ...context(), signal }), { code: 'CANCELLED' })
  await assert.rejects(host.signers['kimi-work-auth']({ url: 'https://agent-gw.kimi.com/coding/v1/chat/completions', method: 'POST' }, { credential, accountRef, signal }), { code: 'CANCELLED' })
})
