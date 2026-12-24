import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { assertContract } from '../../../../dsh-our-free-model/packages/plugin-sdk/src/index.mjs'
import { createPlugin } from '../native.mjs'
import { createGeminiWebHostServices } from '../host.mjs'
import { ID, VERSION, prepareRequest, transformFrames } from '../protocol.mjs'

const manifest = JSON.parse(readFileSync(new URL('../ofm-plugin.json', import.meta.url), 'utf8'))
const accountRef = { packageId: 'gemini-web', providerId: 'gemini-web', accountId: 'fixture' }
const credentialRef = { id: 'fixture-credential', revision: 1 }
const identity = { contract: 'ofm-native-mechanism/1', packageId: 'gemini-web', version: '1.1.1' }
const context = () => ({ accountRef, credentialRef, expectedRevision: 1, signal: new AbortController().signal })
const request = (input = {}) => ({ requestId: 'fixture-request', kind: 'chat', modelId: 'gemini-web/gemini-auto', accountRef, input: { messages: [{ role: 'user', content: 'hello' }], ...input }, extensions: { ofmCredentialRef: credentialRef } })
const nl = String.fromCharCode(10)
const page = '"SNlM0e":"fixture-xsrf","cfb2h":"fixture-build","FdrFJe":"fixture-session"'
const pickerEntry = Array(18).fill(null)
pickerEntry[0] = '0123456789abcdef'; pickerEntry[1] = '3.1 Pro'; pickerEntry[17] = 3
const pickerPayload = Array(16).fill(null)
pickerPayload[15] = [pickerEntry]
const picker = JSON.stringify([['wrb.fr', 'otAQ7b', JSON.stringify(pickerPayload)]])
const wrap = payload => JSON.stringify([['wrb.fr', null, JSON.stringify(payload)]]) + nl
const frame = text => { const payload = []; payload[4] = [[null, [text]]]; return wrap(payload) }
const done = wrap([null, null, { 46: ['chat', ''] }])
const bytes = async function* (text) { const value = Buffer.from(text); for (let i = 0; i < value.length; i += 7) yield value.subarray(i, i + 7) }
const collect = async source => { const chunks = []; for await (const chunk of source) chunks.push(Buffer.from(chunk)); return Buffer.concat(chunks).toString('utf8') }

test('Gemini Web manifest satisfies ManifestV3 and retains its actual version', () => {
  assert.doesNotThrow(() => assertContract('ManifestV3', manifest))
  assert.deepEqual([manifest.id, manifest.version, manifest.kind], ['gemini-web', '1.1.1', 'provider'])
  assert.deepEqual([ID, VERSION], [manifest.id, manifest.version])
})

for (const [field, value] of [['packageId', 'other-package'], ['contract', 'invalid-contract']]) {
  test(`Gemini Web factory rejects an incorrect ${field} with its exact scope error`, async () => {
    await assert.rejects(createPlugin({ ...identity, [field]: value }), { message: 'GEMINI_WEB_FACTORY_SCOPE' })
  })
}

// Required contract checks intentionally expose source defects; never skip or bless them.
test('Gemini Web factory must reject an incorrect version', async () => {
  await assert.rejects(createPlugin({ ...identity, version: '0.0.0' }), { message: 'GEMINI_WEB_FACTORY_SCOPE' })
})

test('Gemini Web optional describe matches the manifest and DescribeResult when provided', async () => {
  const plugin = await createPlugin(identity), provider = plugin.providers['gemini-web']
  assert.equal(typeof provider['request.prepare'], 'function')
  if (provider.describe === undefined) return
  const result = await provider.describe()
  assert.doesNotThrow(() => assertContract('DescribeResult', result))
  assert.deepEqual([result.packageId, result.version], [manifest.id, manifest.version])
  assert.deepEqual(result.providers, manifest.contributes.providers)
  assert.deepEqual(result.contributes.providers, manifest.contributes.providers)
  assert.deepEqual(result.providers[0].models ?? [], manifest.contributes.providers[0].models ?? [])
})

test('Gemini Web request.prepare fixes the text-only endpoint and private session signer binding', async t => {
  const plugin = await createPlugin(identity), host = createGeminiWebHostServices()
  t.after(() => host.close())
  const input = request({ stream: true }), plan = plugin.providers['gemini-web']['request.prepare'](input, context())
  assert.doesNotThrow(() => assertContract('PreparedRequest', plan))
  assert.deepEqual(plan, { requestId: 'fixture-request', transport: 'sse', url: 'https://gemini.google.com/_/BardChatUi/data/assistant.lamda.BardFrontendService/StreamGenerate', method: 'POST', body: { prompt: ['You are answering for a client. Write only the next assistant turn. You cannot execute the client tools yourself.', '[user]' + nl + 'hello'].join(nl + nl), tools: [], model: 'gemini-auto', ofmRequestId: 'fixture-request' }, credentialRef, responseProtocol: 'openai-chat' })
  assert.deepEqual(host.credentialBindings, [])
  const profile = host.requestProfiles['gemini.generate']
  assert.equal(profile.origin + profile.path, plan.url)
  assert.equal(profile.method, plan.method)
  assert.equal(profile.signerId, 'gemini-web-session')
  assert.equal(profile.responseTransformId, 'gemini-web-frames')
  assert.equal(plan.headers?.cookie, undefined)
  assert.equal(input.input.model, undefined)
})

for (const [field, value] of [['url', 'https://evil.invalid'], ['headers', { cookie: 'forged' }], ['cookie', 'forged']]) {
  test(`Gemini Web rejects ${field} parameter injection`, () => {
    assert.throws(() => prepareRequest(request({ [field]: value }), context()), { code: 'GEMINI_WEB_PARAMETER_DENIED' })
  })
}

test('Gemini Web marks image and file parts where they stood and rejects invalid models', () => {
  assert.throws(() => prepareRequest({ ...request(), modelId: 'invalid-model' }, context()), { code: 'GEMINI_WEB_MODEL_INVALID' })
  const plan = prepareRequest(request({ messages: [{ role: 'user', content: [{ type: 'text', text: 'look ' }, { type: 'image_url', image_url: { url: 'https://example.invalid/image' } }, { type: 'input_file', filename: 'a.pdf', file_data: 'data:application/pdf;base64,YQ==' }] }] }), context())
  assert.match(plan.body.prompt, /look \[image omitted: only text reaches this model\]\[file omitted: only text reaches this model\]/)
  assert.throws(() => prepareRequest(request({ messages: [{ role: 'user', content: [{ type: 'audio', data: 'x' }] }] }), context()), { code: 'GEMINI_WEB_TEXT_ONLY' })
})

test('Gemini Web models.list derives manifest-compatible models from the selected account picker', async t => {
  const calls = [], credential = { secrets: { mode: 'signed-in', psid: 'fixture-cookie' } }
  const host = createGeminiWebHostServices({ clock: () => 100, authPorts: {
    async bootstrapText(plan) { calls.push(plan); return { status: 200, text: plan.endpointId === 'gemini.models' ? picker : page } },
    async withCredential(ref, operation, options) {
      assert.deepEqual(ref, accountRef)
      assert.equal(options.expectedRevision, 1)
      return operation({ credential, signal: options.signal })
    },
  } })
  t.after(() => host.close())
  const rows = await host.services.read.methods['models.list']({}, context())
  assert.deepEqual(calls.map(plan => plan.endpointId), ['gemini.app', 'gemini.models'])
  assert.deepEqual(rows.map(row => row.id), ['gemini-web/gemini-auto', 'gemini-web/gemini-3.1-pro'])
  for (const row of rows) {
    assert.doesNotThrow(() => assertContract('ModelDescriptor', row))
    assert.equal(row.providerId, manifest.contributes.providers[0].id)
    assert.deepEqual(row.operationKinds, manifest.contributes.providers[0].operationKinds)
    assert.deepEqual(row.accountRef, accountRef)
    assert.deepEqual([row.contextWindow, row.maxOutput], [null, null])
  }
  const plan = prepareRequest(request(), context())
  const signed = await host.signers['gemini-web-session']({ ...plan, headers: {}, body: Buffer.from(JSON.stringify(plan.body)) }, { credential, signal: context().signal })
  assert.equal(signed.headers.cookie, '__Secure-1PSID=fixture-cookie')
  assert.equal(new URL(signed.url).searchParams.get('bl'), 'fixture-build')
  assert.equal(new URLSearchParams(signed.body.toString()).get('at'), 'fixture-xsrf')
})

test('Gemini Web usage.read truthfully returns unknown quota rather than inventing zero usage', async t => {
  const host = createGeminiWebHostServices({ clock: () => 100 })
  t.after(() => host.close())
  const usage = await host.services.read.methods['usage.read']({}, context())
  assert.doesNotThrow(() => assertContract('UsageSnapshot', usage))
  assert.deepEqual(usage.accountRef, accountRef)
  assert.deepEqual([usage.state, usage.fetchedAt, usage.credits, usage.calls], ['unknown', 100, null, null])
  assert.deepEqual(usage.windows, [])
  assert.match(usage.extensions.reason, /does not expose a verified quota endpoint/)
})

test('Gemini Web fragmented cumulative frames emit only new text and a standard terminal SSE event', async () => {
  const output = await collect(transformFrames(bytes(frame('你') + frame('你好') + done), { requestId: 'fixture-request' }))
  const payloads = output.split(nl).filter(line => line.startsWith('data: ')).map(line => line.slice(6))
  assert.equal(payloads.at(-1), '[DONE]')
  const events = payloads.slice(0, -1).map(text => JSON.parse(text))
  assert.deepEqual(events.map(event => event.choices[0].delta.content).filter(Boolean), ['你', '好'])
  assert.equal(events.at(-1).choices[0].finish_reason, 'stop')
  assert.equal(events.every(event => event.id === 'fixture-request'), true)
})

test('Gemini Web proprietary response errors, truncation and malformed frames stay explicit', async () => {
  const refused = JSON.stringify([['wrb.fr', null, null, null, null, [401]]]) + nl
  await assert.rejects(collect(transformFrames(bytes(refused))), { code: 'GEMINI_WEB_UPSTREAM_REFUSED' })
  await assert.rejects(collect(transformFrames(bytes(frame('partial')))), { code: 'GEMINI_WEB_INCOMPLETE_RESPONSE' })
  await assert.rejects(collect(transformFrames(bytes('[invalid' + nl))), { code: 'GEMINI_WEB_FRAME_INVALID' })
})

test('Gemini Web AbortSignal cancels prepare and response transformation mid-stream', async () => {
  const controller = new AbortController(), signal = controller.signal
  const source = async function* () { yield Buffer.from(frame('partial')); controller.abort(); yield Buffer.from(done) }
  await assert.rejects(collect(transformFrames(source(), { signal })), { code: 'CANCELLED' })
  assert.throws(() => prepareRequest(request(), { ...context(), signal }), { code: 'CANCELLED' })
})

test('Gemini Web missing host ports fail explicitly at their dependent operations', async t => {
  const host = createGeminiWebHostServices()
  t.after(() => host.close())
  await assert.rejects(host.adapter.begin({ method: { id: 'visitor' }, input: {}, signal: context().signal }), { code: 'GEMINI_WEB_TEXT_PORT_UNAVAILABLE' })
  await assert.rejects(host.services.read.methods['models.list']({}, context()), { code: 'GEMINI_WEB_CREDENTIAL_PORT_UNAVAILABLE' })
})
