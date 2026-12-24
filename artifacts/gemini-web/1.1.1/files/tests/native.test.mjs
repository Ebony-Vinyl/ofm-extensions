import test from 'node:test'
import assert from 'node:assert/strict'
import legacy from '../main.mjs'
import { createPlugin } from '../native.mjs'
import { createGeminiWebHostServices } from '../host.mjs'
import { pageTokens, pickerModels, describeModels, prepareRequest, promptOf, innerRequest, transformFrames, APP, GENERATE_PATH } from '../protocol.mjs'
import { validateContract } from '../../../../dsh-our-free-model/packages/plugin-sdk/src/index.mjs'
import { validateCredential } from '../../../../dsh-our-free-model/src/plugin-platform/auth/vault.mjs'
const ref = { packageId: 'gemini-web', providerId: 'gemini-web', accountId: 'one' }
const credentialRef = { id: 'credential', revision: 1 }, signal = new AbortController().signal
const entry = Array(18).fill(null); entry[0] = '0123456789abcdef'; entry[1] = '3.1 Pro'; entry[17] = 3
const catalogPayload = []; catalogPayload[15] = [entry]
const picker = JSON.stringify([['wrb.fr', 'otAQ7b', JSON.stringify(catalogPayload)]])
const page = '"SNlM0e":"xsrf-fixture","cfb2h":"build-fixture","FdrFJe":"session-fixture"'
const wrap = payload => JSON.stringify([['wrb.fr', null, JSON.stringify(payload)]]) + '\n'
const frame = text => { const value = []; value[4] = [[null, [text]]]; return wrap(value) }
const done = wrap([null, null, { 46: ['chat', ''] }])
const bytes = async function* (text) { const value = new TextEncoder().encode(text); for (let i = 0; i < value.length; i += 7) yield value.slice(i, i + 7) }
const textOf = async source => { let value = ''; for await (const chunk of source) value += new TextDecoder().decode(chunk); return value }

test('Gemini account picker and unknown limits use the shared API3 contract', () => {
  assert.equal(pageTokens(page).at, 'xsrf-fixture'); assert.throws(() => pageTokens('changed'), /PAGE_CHANGED/)
  const rows = pickerModels(picker); assert.equal(rows[0].id, 'gemini-3.1-pro'); assert.equal(rows[0].mode, 3)
  const models = describeModels(rows, ref); assert.equal(models[0].upstreamId, 'gemini-auto')
  for (const model of models) { assert.deepEqual(validateContract('ModelDescriptor', model).issues, []); assert.equal(model.contextWindow, null); assert.equal(model.extensions.toolMode, 'prompt-emulated') }
})

test('Gemini request uses temporary inline text, retains tool history and marks images explicitly', async () => {
  const input = { messages: [{ role: 'system', content: 'rules' }, { role: 'assistant', content: null, tool_calls: [{ id: 'c1', function: { name: 'lookup', arguments: '{"q":"x"}' } }] }, { role: 'tool', tool_call_id: 'c1', content: 'result' }], tools: [{ type: 'function', function: { name: 'lookup', parameters: {} } }], stream: true }
  const request = { requestId: 'one', kind: 'chat', modelId: 'gemini-auto', accountRef: ref, input, extensions: { ofmCredentialRef: credentialRef } }, context = { accountRef: ref, signal }
  const plan = prepareRequest(request, context); assert.deepEqual(validateContract('PreparedRequest', plan).issues, []); assert.equal(plan.body.tools[0], 'lookup'); assert.match(plan.body.prompt, /result/)
  assert.equal(plan.headers?.cookie, undefined); assert.equal(innerRequest('hello', {}, 'uuid')[45], 1)
  assert.match(promptOf({ messages: [{ role: 'user', content: [{ type: 'image_url', image_url: { url: 'x' } }] }] }).prompt, /\[image omitted: only text reaches this model\]/)
  assert.throws(() => promptOf({ messages: [{ role: 'user', content: [{ type: 'audio', data: 'x' }] }] }), /TEXT_ONLY/)
  assert.throws(() => prepareRequest({ ...request, input: { ...input, cookie: 'forged' } }, context), /PARAMETER/)
  assert.throws(() => prepareRequest({ ...request, accountRef: { ...ref, accountId: 'other' } }, context), /SCOPE/)
  assert.equal(typeof (await createPlugin({ contract: 'ofm-native-mechanism/1', packageId: 'gemini-web', version: '1.1.1' })).providers['gemini-web']['request.prepare'], 'function')
  assert.equal(typeof legacy.prepareChat, 'function')
})

test('Gemini cumulative frames stream standard SSE with tool calls and explicit incomplete/empty failures', async () => {
  const output = await textOf(transformFrames(bytes(frame('你好') + frame('你好<tool_call>{"name":"lookup","arguments":{"q":"x"}}</tool_call>') + done), { requestId: 'req', tools: ['lookup'] }))
  assert.match(output, /你好/); assert.match(output, /tool_calls/); assert.match(output, /lookup/); assert.doesNotMatch(output, /<tool_call>/); assert.match(output, /\[DONE\]/)
  await assert.rejects(textOf(transformFrames(bytes(frame('partial')))), /INCOMPLETE/)
  await assert.rejects(textOf(transformFrames(bytes(done))), /EMPTY/)
  const controller = new AbortController(); controller.abort(); await assert.rejects(textOf(transformFrames(bytes(frame('x') + done), { signal: controller.signal })), /CANCELLED/)
})

test('Gemini private host validates imports, scopes form signing, refreshes cookies and keeps visitor separate', async () => {
  const calls = [], credential = { secrets: { mode: 'signed-in', psid: 'cookie-fixture' } }
  const host = createGeminiWebHostServices({ clock: () => 100, authPorts: {
    async bootstrapText(plan, options) { calls.push({ plan, options }); return { text: plan.endpointId === 'gemini.models' ? picker : page, status: 200, headers: plan.endpointId === 'gemini.rotate' ? { 'set-cookie': ['__Secure-1PSIDTS=rotated; Domain=.google.com; Secure'] } : {} } },
    async withCredential(_ref, operation) { return operation({ credential, signal }) },
  } })
  const result = await host.adapter.step({ method: { id: 'manual-cookies' }, input: { psid: 'cookie-fixture' }, signal }); assert.equal(result.credential.secrets.psid, 'cookie-fixture'); validateCredential(result.credential)
  const models = await host.services.read.methods['models.list']({}, { accountRef: ref, expectedRevision: 1, signal }); assert.equal(models.length, 2)
  const signed = await host.signers['gemini-web-session']({ url: APP + GENERATE_PATH, method: 'POST', headers: {}, body: Buffer.from(JSON.stringify({ prompt: 'hello', tools: [], model: 'gemini-3.1-pro', ofmRequestId: 'request' })) }, { credential, signal })
  assert.match(signed.headers.cookie, /cookie-fixture/); assert.equal(new URL(signed.url).searchParams.get('bl'), 'build-fixture'); const form = new URLSearchParams(signed.body.toString()); assert.equal(form.get('at'), 'xsrf-fixture'); assert.equal(JSON.parse(JSON.parse(form.get('f.req'))[1])[45], 1)
  assert.equal(JSON.parse(signed.headers['x-goog-ext-525001261-jspb'])[4], '0123456789abcdef')
  const renewed = await host.adapter.refresh({ credential, signal }); assert.equal(renewed.secrets.psidts, 'rotated'); validateCredential(renewed)
  const visitor = await host.adapter.begin({ method: { id: 'visitor' }, input: {}, signal }); assert.deepEqual(visitor.credential.secrets, { mode: 'visitor' })
  const unsigned = await host.signers['gemini-web-session']({ url: APP + '/app', method: 'GET', headers: {} }, { credential: visitor.credential, signal }); assert.equal(unsigned.headers.cookie, undefined)
  await assert.rejects(host.signers['gemini-web-session']({ url: 'https://evil.invalid/app', method: 'GET', headers: {} }, { credential, signal }), /SCOPE/)
  await host.close()
})
