import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createHmac } from 'node:crypto'
import { assertContract } from '../../../../dsh-our-free-model/packages/plugin-sdk/src/index.mjs'
import { createPlugin } from '../main.mjs'
import { createJoyCodeHostServices } from '../host.mjs'
import { PACKAGE, VERSION, FUNCTION_IDS, prepareRequest, normalizeFraming } from '../protocol.mjs'

const manifest = JSON.parse(readFileSync(new URL('../ofm-plugin.json', import.meta.url), 'utf8'))
const accountRef = { packageId: 'joycode', providerId: 'joycode', accountId: 'fixture' }
const credentialRef = { id: 'fixture-credential', revision: 1 }
const identity = { contract: 'ofm-native-mechanism/1', packageId: 'joycode', version: '0.1.0' }
const context = () => ({ accountRef, credentialRef, expectedRevision: 1, signal: new AbortController().signal })
const request = (kind = 'chat', input = {}) => ({ requestId: 'fixture-request', kind, modelId: 'joycode/live-model', accountRef, input: { ...(kind === 'responses' ? { input: 'hello' } : { messages: [{ role: 'user', content: 'hello' }] }), ...input }, extensions: { ofmCredentialRef: credentialRef } })
const bytes = async function* (text) { const value = Buffer.from(text); for (let i = 0; i < value.length; i += 3) yield value.subarray(i, i + 3) }
const collect = async source => { const chunks = []; for await (const chunk of source) chunks.push(Buffer.from(chunk)); return Buffer.concat(chunks).toString('utf8') }

test('JoyCode manifest satisfies ManifestV3 and the fixed package identity', () => {
  assert.doesNotThrow(() => assertContract('ManifestV3', manifest))
  assert.deepEqual([manifest.id, manifest.version, manifest.kind], ['joycode', '0.1.0', 'provider'])
  assert.deepEqual([PACKAGE, VERSION], [manifest.id, manifest.version])
})

for (const [field, value] of [['packageId', 'other-package'], ['contract', 'invalid-contract']]) {
  test(`JoyCode factory rejects an incorrect ${field} with its exact scope error`, async () => {
    await assert.rejects(createPlugin({ ...identity, [field]: value }), { message: 'JOYCODE_FACTORY_SCOPE' })
  })
}

// Required contract checks intentionally expose source defects; never skip or bless them.
test('JoyCode factory must reject an incorrect version', async () => {
  await assert.rejects(createPlugin({ ...identity, version: '0.0.0' }), { message: 'JOYCODE_FACTORY_SCOPE' })
})

test('JoyCode optional describe matches the manifest and DescribeResult when provided', async () => {
  const plugin = await createPlugin(identity), provider = plugin.providers.joycode
  assert.equal(typeof provider['request.prepare'], 'function')
  if (provider.describe === undefined) return
  const result = await provider.describe()
  assert.doesNotThrow(() => assertContract('DescribeResult', result))
  assert.deepEqual([result.packageId, result.version], [manifest.id, manifest.version])
  assert.deepEqual(result.providers, manifest.contributes.providers)
  assert.deepEqual(result.contributes.providers, manifest.contributes.providers)
  assert.deepEqual(result.providers[0].models ?? [], manifest.contributes.providers[0].models ?? [])
})

for (const [kind, wire] of [['chat', 'openai-chat'], ['responses', 'openai-responses'], ['messages', 'anthropic-messages']]) {
  test(`JoyCode ${kind} request.prepare uses the fixed gateway and signer credentials`, async () => {
    const plugin = await createPlugin(identity), host = createJoyCodeHostServices()
    const input = request(kind, { stream: true, ...(kind === 'messages' ? { max_tokens: 128 } : {}) })
    const plan = plugin.providers.joycode['request.prepare'](input, context())
    const body = kind === 'messages' ? { messages: [{ role: 'user', content: [{ type: 'text', text: 'hello' }] }], stream: true, max_tokens: 128, model: 'live-model' } : { ...input.input, model: 'live-model' }
    assert.doesNotThrow(() => assertContract('PreparedRequest', plan))
    assert.deepEqual(plan, { requestId: 'fixture-request', transport: 'sse', url: `https://api-ai.jd.com/api?functionId=${FUNCTION_IDS[kind]}`, method: 'POST', headers: { 'content-type': 'application/json' }, body, credentialRef, responseProtocol: wire })
    const profile = host.requestProfiles[`joycode.${FUNCTION_IDS[kind]}`]
    assert.deepEqual([profile.origin, profile.path, profile.method], ['https://api-ai.jd.com', '/api', 'POST'])
    assert.deepEqual(profile.queryValues, { functionId: FUNCTION_IDS[kind] })
    assert.equal(profile.signerId, 'joycode-gateway')
    assert.equal(profile.responseTransformId, 'joycode-framing')
    assert.deepEqual(host.credentialBindings, [])
    assert.equal(plan.headers.ptkey, undefined)
    assert.equal(input.input.model, undefined)
  })
}

test('JoyCode private signer binds the verified identity and signs the gateway query', () => {
  const host = createJoyCodeHostServices({ clock: () => 42, configuration: { signKey: 'fixture-sign-key' } })
  const plan = prepareRequest(request(), context())
  const signed = host.signers['joycode-gateway']({ ...plan, body: Buffer.from(JSON.stringify(plan.body)) }, { credential: { secrets: { ptKey: 'fixture-ticket', userId: 'verified-user', tenant: 'verified-team', orgFullName: 'Fixture Org', loginType: 'PIN_JD_CLOUD' } } })
  const url = new URL(signed.url), body = JSON.parse(signed.body)
  assert.deepEqual([signed.headers.ptkey, signed.headers.logintype, signed.headers.tenant], ['fixture-ticket', 'PIN_JD_CLOUD', 'verified-team'])
  assert.deepEqual([body.userId, body.tenant, body.orgFullName, body.language], ['verified-user', 'verified-team', 'Fixture Org', 'UNKNOWN'])
  assert.equal(url.searchParams.get('t'), '42')
  assert.equal(url.searchParams.get('sign'), createHmac('sha256', 'fixture-sign-key').update('joycode_ide&chat_completions&42').digest('hex'))
  assert.equal(plan.body.userId, undefined)
})

test('JoyCode rejects routing, header and account parameter injection', () => {
  for (const [key, value] of [['url', 'https://evil.invalid'], ['headers', { ptkey: 'forged' }], ['tenant', 'forged']]) {
    assert.throws(() => prepareRequest(request('chat', { [key]: value }), context()), { code: 'JOYCODE_PARAMETER_DENIED' })
  }
  assert.throws(() => prepareRequest({ ...request(), modelId: 'joycode/' }, context()), { code: 'JOYCODE_MODEL_REQUIRED' })
})

test('JoyCode models.list derives every declared wire from the account catalog', async () => {
  const host = createJoyCodeHostServices(), ctx = context(), calls = []
  const catalog = [{ chatApiModel: 'live-chat', features: ['function_call'] }, { chatApiModel: 'live-response', adapterType: 'openai-responses' }, { chatApiModel: 'live-messages', adapterType: 'anthropic' }, { chatApiModel: 'hidden', hidden: true }]
  ctx.transport = { async requestJson(plan, options) { calls.push({ plan, options }); return { code: 0, data: new URL(plan.url).searchParams.get('functionId') === 'joycode_modelList' ? catalog : {} } } }
  const rows = await host.services.read.methods['models.list']({}, ctx)
  assert.deepEqual(calls.map(call => new URL(call.plan.url).searchParams.get('functionId')), ['joycode_modelList', 'plugin_config'])
  assert.deepEqual(calls[0].plan.credentialRef, credentialRef)
  assert.equal(calls[0].options.signal, ctx.signal)
  assert.deepEqual(rows.map(row => row.operationKinds[0]), manifest.contributes.providers[0].operationKinds)
  assert.deepEqual(rows.map(row => row.id), ['joycode/live-chat', 'joycode/live-response', 'joycode/live-messages'])
  for (const row of rows) {
    assert.doesNotThrow(() => assertContract('ModelDescriptor', row))
    assert.equal(row.providerId, manifest.contributes.providers[0].id)
    assert.deepEqual(row.accountRef, accountRef)
  }
})

test('JoyCode usage.read preserves the actual credit bucket and expiry semantics', async () => {
  const host = createJoyCodeHostServices({ clock: () => 100 }), ctx = context()
  ctx.transport = { async requestJson(plan) {
    assert.deepEqual([plan.url, plan.method], ['https://api-ai.jd.com/api?functionId=get_newpoint_ide', 'POST'])
    return { code: 0, data: { usageItems: [{ title: 'Plan', badge: 'Pro', used: 10, total: 100, remain: 90, unit: 'credits', expireText: '2026-12-31' }] } }
  } }
  const usage = await host.services.read.methods['usage.read']({}, ctx)
  assert.doesNotThrow(() => assertContract('UsageSnapshot', usage))
  assert.deepEqual([usage.state, usage.fetchedAt, usage.plan, usage.credits], ['known', 100, 'Pro', 90])
  assert.deepEqual(usage.accountRef, accountRef)
  assert.deepEqual([usage.windows[0].used, usage.windows[0].limit, usage.windows[0].remaining], [10, 100, 90])
  assert.equal(usage.windows[0].resetsAt, null)
  assert.equal(usage.windows[0].endsAt, Date.UTC(2026, 11, 31, 15, 59, 59))
})

test('JoyCode framing normalizes fragmented UTF-8 streams and preserves standard SSE and JSON', async () => {
  const nl = String.fromCharCode(10), crlf = String.fromCharCode(13, 10)
  const framed = ['data: event: content_block_delta', 'data: data: {"delta":{"text":"中文"}}', '', ''].join(crlf)
  const expected = ['event: content_block_delta', 'data: {"delta":{"text":"中文"}}', '', ''].join(crlf)
  assert.equal(await collect(normalizeFraming(bytes(framed))), expected)
  const standard = ['data: {"choices":[{"delta":{"content":"hello"}}]}', '', 'data: [DONE]', '', ''].join(nl)
  assert.equal(await collect(normalizeFraming(bytes(standard))), standard)
  assert.equal(await collect(normalizeFraming(bytes('{"code":0,"data":{"ok":true}}'))), '{"code":0,"data":{"ok":true}}')
})

test('JoyCode framing rejects upstream errors, malformed JSON and oversized frames', async () => {
  await assert.rejects(collect(normalizeFraming(bytes('{"code":401,"message":"refused"}'))), { code: 'JOYCODE_UPSTREAM_REJECTED' })
  await assert.rejects(collect(normalizeFraming(bytes('{invalid'))), { code: 'JOYCODE_RESPONSE_INVALID' })
  await assert.rejects(collect(normalizeFraming(bytes('data: oversized' + String.fromCharCode(10)), { maximumLineBytes: 4 })), { code: 'JOYCODE_FRAME_TOO_LARGE' })
})

test('JoyCode AbortSignal cancels prepare and incremental response normalization', async () => {
  const controller = new AbortController(), signal = controller.signal
  const nl = String.fromCharCode(10)
  const source = async function* () { yield Buffer.from('data: first' + nl); controller.abort(); yield Buffer.from('data: second' + nl) }
  await assert.rejects(collect(normalizeFraming(source(), { signal })), { code: 'CANCELLED' })
  assert.throws(() => prepareRequest(request(), { ...context(), signal }), { code: 'CANCELLED' })
})

test('JoyCode missing bootstrap port fails explicitly when ticket validation is invoked', async () => {
  const host = createJoyCodeHostServices()
  await assert.rejects(host.adapter.step({ method: { id: 'manual-ticket' }, input: { ptKey: 'fixture-ticket' }, signal: context().signal }), { code: 'JOYCODE_AUTH_PORT_UNAVAILABLE' })
})
