import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { assertContract, assessManifestAdmission } from '../../../sdk/index.mjs'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const identity = { contract: 'ofm-native-mechanism/1', packageId: 'middleware-word-guard', version: '0.1.0' }
const accountRef = { packageId: 'fixture-provider', providerId: 'fixture', accountId: 'a1' }
const context = (overrides = {}) => ({ hostDerived: true, phase: 'request', protocol: 'chat', accountRef, requestId: 'r1', ...overrides })
const event = (payload, type = 'messages') => ({ type, sessionId: 's1', turnId: 'r1', accountRef, payload })
const request = content => ({ messages: [{ role: 'user', content }] })
const readJson = name => {
  assert.ok(fs.existsSync(path.join(root, name)), `X012 file required: ${name}`)
  return JSON.parse(fs.readFileSync(path.join(root, name), 'utf8'))
}
async function api() {
  assert.ok(fs.existsSync(path.join(root, 'protocol.mjs')), 'X012 protocol implementation is required')
  return import('../protocol.mjs')
}
async function plugin(config = {}) {
  await api()
  return (await import('../main.mjs')).createPlugin({ ...identity, config })
}

test('manifest satisfies API3 identity, hook contracts and admission', () => {
  const manifest = readJson('ofm-plugin.json')
  assert.doesNotThrow(() => assertContract('ManifestV3', manifest))
  assert.equal(assessManifestAdmission(manifest, 'install').decision, 'ALLOW')
  assert.equal(manifest.id, identity.packageId)
  assert.equal(manifest.version, identity.version)
  assert.equal(manifest.kind, 'enhancement')
  assert.equal(manifest.schemaVersion, 3)
  assert.equal(manifest.providerApi, 3)
  assert.equal(manifest.extensions.taskId, 'X012')
})

test('build lists exactly the nine real files, including tests and license notices', () => {
  const build = readJson('ofm-build.json')
  const actual = fs.readdirSync(root, { recursive: true, withFileTypes: true }).filter(item => item.isFile()).map(item => path.relative(root, path.join(item.parentPath ?? item.path, item.name)).replaceAll('\\', '/')).sort()
  assert.equal(build.schemaVersion, 1)
  assert.equal(actual.length, 9)
  assert.deepEqual([...build.files].sort(), actual)
  assert.deepEqual([...readJson('ofm-plugin.json').files].sort(), actual)
  assert.deepEqual(build.licenseFiles, ['LICENSE'])
  assert.deepEqual(build.noticeFiles, ['NOTICE.md'])
})

test('descriptor hook set equals factory handler set and manifest phases', async () => {
  const { hookDescriptors } = await api(), result = await plugin()
  const manifest = readJson('ofm-plugin.json')
  assert.deepEqual(hookDescriptors, manifest.contributes.enhancements)
  assert.deepEqual(Object.keys(result.enhancements).sort(), hookDescriptors.map(row => row.id).sort())
  for (const descriptor of hookDescriptors) {
    assert.equal(result.enhancements[descriptor.id].event, descriptor.event)
    assert.equal(typeof result.enhancements[descriptor.id].handle, 'function')
  }
  assert.deepEqual(manifest.extensions.hookPhases.guard, ['request'])
  assert.deepEqual(manifest.extensions.hookPhases['mask-replies'], ['response', 'stream', 'cleanup'])
})

test('factory refuses wrong package id, version and contract without requiring an error property', async () => {
  await api()
  const { createPlugin } = await import('../main.mjs')
  for (const change of [{ packageId: 'other' }, { version: '9.0.0' }, { contract: 'other' }]) {
    await assert.rejects(() => createPlugin({ ...identity, ...change }), /WORD_GUARD_FACTORY_IDENTITY/)
  }
  await assert.rejects(() => createPlugin(null), /WORD_GUARD_FACTORY_IDENTITY/)
})

test('option defaults and JSON-array text fields preserve independent configuration snapshots', async () => {
  const { normalizeOptions } = await api()
  assert.deepEqual(normalizeOptions({}), { words: [], patterns: [], action: 'reject', check: 'last', mask: '***', replies: false, message: '' })
  assert.deepEqual(normalizeOptions({ words: '[" X " ,""]', patterns: '["[0-9]+"]' }).words, ['X'])
  const input = { words: ['bad'] }, normalized = normalizeOptions(input)
  input.words[0] = 'changed'
  assert.deepEqual(normalized.words, ['bad'])
  assert.ok(Object.isFrozen(normalized))
  assert.ok(Object.isFrozen(normalized.words))
})

test('unknown options, malformed patterns and invalid types are refused at creation', async () => {
  const { normalizeOptions } = await api()
  for (const value of [null, [], { extra: true }, { words: 'not-json' }, { words: {} }, { patterns: ['['] }, { action: 'allow' }, { check: 'system' }, { replies: 'yes' }, { mask: 5 }, { message: false }]) {
    assert.throws(() => normalizeOptions(value), /WORD_GUARD_(OPTIONS_INVALID|PATTERN_INVALID)/)
  }
  await assert.rejects(() => plugin({ unknown: true }), /WORD_GUARD_OPTIONS_INVALID/)
  assert.throws(() => normalizeOptions({ words: ['x'.repeat(65537)] }), /WORD_GUARD_OPTIONS_LIMIT/)
})

test('reject finds literal case-insensitive words and preserves the matching spelling in its 400', async () => {
  const { transformRequest } = await api()
  assert.throws(() => transformRequest(request('A PrOjEcT-X note'), { words: [' project-x '] }), error => {
    assert.equal(error.statusCode, 400)
    assert.equal(error.message, 'this request has "PrOjEcT-X", which this gateway doesn\'t send')
    return true
  })
  const safe = request('ordinary text')
  assert.equal(transformRequest(safe, { words: ['project-x'] }), safe)
  assert.equal(transformRequest(safe), safe)
})

test('reject honors a custom error message and the host reject callback', async () => {
  const result = await plugin({ words: ['bad'], message: 'not allowed' })
  const rejections = []
  await assert.rejects(() => result.enhancements.guard.handle(event(request('BAD')), context({ reject: value => rejections.push(value) })), /not allowed/)
  assert.deepEqual(rejections, [{ status: 400, message: 'not allowed' }])
  const sentinel = new Error('HOST_REJECTION')
  await assert.rejects(() => result.enhancements.guard.handle(event(request('bad')), context({ reject() { throw sentinel } })), error => error === sentinel)
})

test('mask escapes every regular-expression metacharacter in words and replaces globally', async () => {
  const { transformRequest } = await api()
  const literal = 'a.b+c?d*(e)[f]{g}^$|\\'
  const input = request(`${literal} -- ${literal.toUpperCase()}`)
  const output = transformRequest(input, { words: [literal], action: 'mask' })
  assert.equal(output.messages[0].content, '*** -- ***')
  assert.equal(input.messages[0].content, `${literal} -- ${literal.toUpperCase()}`)
  assert.notEqual(output, input)
})

test('patterns keep alternation order, captures and native replacement-string semantics', async () => {
  const { transformRequest } = await api()
  const output = transformRequest(request('BAD 123-4567 bad'), { words: ['bad'], patterns: ['(\\d{3})-\\d{4}'], action: 'mask', mask: '<$&:$1>' })
  assert.equal(output.messages[0].content, '<BAD:> <123-4567:123> <bad:>')
  assert.equal(transformRequest(request('ab'), { words: ['a', 'ab'], action: 'mask', mask: '' }).messages[0].content, 'b')
  assert.equal(transformRequest(request('ab'), { patterns: ['^'], action: 'mask', mask: '!' }).messages[0].content, '!ab')
})

test('last selects the last user message with text, not a trailing tool-result-only user message', async () => {
  const { transformRequest } = await api()
  const body = { messages: [{ role: 'user', content: 'bad history' }, { role: 'user', content: 'safe now' }, { role: 'user', content: [{ type: 'tool_result', content: 'bad file' }] }] }
  assert.equal(transformRequest(body, { words: ['bad'] }), body)
  assert.throws(() => transformRequest(body, { words: ['bad'], check: 'all' }), /bad/)
  const masked = transformRequest(body, { words: ['bad'], action: 'mask', check: 'all' })
  assert.equal(masked.messages[0].content, '*** history')
  assert.equal(masked.messages[2], body.messages[2])
  assert.throws(() => transformRequest({ messages: [body.messages[0], body.messages[2]] }, { words: ['bad'] }), /bad/)
})

test('empty string is a text-bearing last user turn and all its text blocks are selected', async () => {
  const { transformRequest } = await api()
  const body = { messages: [{ role: 'user', content: 'bad' }, { role: 'user', content: '' }] }
  assert.equal(transformRequest(body, { words: ['bad'] }), body)
  assert.equal(transformRequest(request([{ type: 'text', text: 'BAD' }, { type: 'text', text: 'bad' }]), { words: ['bad'], action: 'mask' }).messages[0].content[1].text, '***')
})

for (const protocol of ['chat', 'anthropic']) test(`${protocol} only reads user-owned text and preserves tools, system and media data`, async () => {
  const { transformRequest } = await api()
  const body = { messages: [
    { role: 'system', content: 'bad' }, { role: 'assistant', content: 'bad', tool_calls: [{ arguments: 'bad' }] }, { role: 'tool', content: 'bad' },
    { role: 'user', content: [{ type: 'tool_result', content: [{ type: 'text', text: 'bad' }] }, { type: 'image_url', image_url: { url: 'https://fixture.invalid/bad' } }, { type: 'text', text: 'good' }] },
  ] }
  assert.equal(transformRequest(body, { words: ['bad'], check: 'all' }, protocol), body)
  body.messages[3].content[2].text = 'BAD'
  const output = transformRequest(body, { words: ['bad'], action: 'mask' }, protocol)
  assert.equal(output.messages[3].content[2].text, '***')
  assert.equal(output.messages[3].content[0], body.messages[3].content[0])
  assert.equal(output.messages[0], body.messages[0])
})

test('responses supports scalar input and user input_text/text blocks without function results', async () => {
  const { transformRequest } = await api()
  assert.throws(() => transformRequest({ input: 'bad' }, { words: ['bad'] }, 'responses'), /bad/)
  assert.equal(transformRequest({ input: 'BAD' }, { words: ['bad'], action: 'mask' }, 'responses').input, '***')
  const body = { input: [{ type: 'function_call_output', output: 'bad' }, { role: 'assistant', content: [{ type: 'output_text', text: 'bad' }] }, { role: 'user', content: [{ type: 'input_text', text: 'BAD' }, { type: 'text', text: 'bad' }, { type: 'input_image', image_url: 'bad' }] }] }
  const output = transformRequest(body, { words: ['bad'], action: 'mask' }, 'responses')
  assert.deepEqual(output.input[2].content.map(row => row.text), ['***', '***', undefined])
  assert.equal(output.input[0], body.input[0])
  assert.equal(output.input[1], body.input[1])
})

test('gemini supports missing user role and ignores model/function response parts', async () => {
  const { transformRequest } = await api()
  const body = { systemInstruction: { parts: [{ text: 'bad' }] }, contents: [{ role: 'model', parts: [{ text: 'bad' }] }, { role: 'user', parts: [{ text: 'bad old' }] }, { parts: [{ text: 'BAD' }, { functionResponse: { response: { text: 'bad' } } }, { functionCall: { args: { text: 'bad' } } }] }] }
  const output = transformRequest(body, { words: ['bad'], action: 'mask' }, 'gemini')
  assert.equal(output.contents[2].parts[0].text, '***')
  assert.equal(output.contents[1], body.contents[1])
  assert.equal(output.contents[2].parts[1], body.contents[2].parts[1])
  assert.equal(output.contents[0], body.contents[0])
  assert.equal(output.systemInstruction, body.systemInstruction)
})

test('malformed non-string text slots are ignored, without hiding the last genuine user text', async () => {
  const { transformRequest } = await api()
  const body = { messages: [{ role: 'user', content: 'bad' }, { role: 'user', content: [{ type: 'text', text: 42 }] }] }
  assert.throws(() => transformRequest(body, { words: ['bad'] }), /bad/)
  assert.equal(transformRequest(request([{ type: 'text', text: null }]), { words: ['bad'], action: 'mask' }).messages[0].content[0].text, null)
})

const wholeReply = () => ({
  content: [{ type: 'text', text: 'BAD' }, { type: 'thinking', thinking: 'bad' }, { type: 'tool_use', input: { text: 'bad' } }],
  choices: [{ message: { content: 'bad', tool_calls: [{ arguments: 'bad' }] } }],
  output: [{ content: [{ type: 'output_text', text: 'bad' }] }],
  candidates: [{ content: { parts: [{ text: 'bad' }, { functionCall: { args: { text: 'bad' } } }] } }],
})

test('whole replies mask all four wire shapes but not reasoning or tool arguments', async () => {
  const { transformResponse } = await api(), input = wholeReply()
  const output = transformResponse(input, { words: ['bad'], action: 'mask', replies: true })
  assert.equal(output.content[0].text, '***')
  assert.equal(output.choices[0].message.content, '***')
  assert.equal(output.output[0].content[0].text, '***')
  assert.equal(output.candidates[0].content.parts[0].text, '***')
  assert.equal(output.content[1], input.content[1])
  assert.equal(output.content[2], input.content[2])
  assert.equal(output.choices[0].message.tool_calls, input.choices[0].message.tool_calls)
  assert.equal(input.content[0].text, 'BAD')
})

test('replies default off and reject mode or error statuses never rewrite a reply', async () => {
  const { transformResponse, transformEvent } = await api(), body = wholeReply(), frame = { choices: [{ delta: { content: 'bad' } }] }
  for (const options of [{ words: ['bad'] }, { words: ['bad'], replies: true }, { words: ['bad'], action: 'mask' }]) {
    assert.equal(transformResponse(body, options), body)
    assert.equal(transformEvent(frame, options), frame)
  }
  const options = { words: ['bad'], action: 'mask', replies: true }
  for (const status of [400, 401, 500]) {
    assert.equal(transformResponse(body, options, status), body)
    assert.equal(transformEvent(frame, options, status), frame)
  }
  assert.notEqual(transformResponse(body, options, 399), body)
})

const streamCases = [
  [{ type: 'content_block_delta', delta: { type: 'text_delta', text: 'BAD' } }, row => row.delta.text],
  [{ type: 'response.output_text.delta', delta: 'bad' }, row => row.delta],
  [{ type: 'response.output_text.done', text: 'bad' }, row => row.text],
  [{ choices: [{ delta: { content: 'bad', tool_calls: [{ arguments: 'bad' }] } }] }, row => row.choices[0].delta.content],
  [{ candidates: [{ content: { parts: [{ text: 'bad' }] } }] }, row => row.candidates[0].content.parts[0].text],
]
for (const [index, [frame, text]] of streamCases.entries()) test(`stream wire shape ${index + 1} masks immutably`, async () => {
  const { transformEvent } = await api(), before = structuredClone(frame)
  const output = transformEvent(frame, { words: ['bad'], action: 'mask', replies: true })
  assert.equal(text(output), '***')
  assert.deepEqual(frame, before)
  assert.equal(transformEvent(output, { words: ['bad'], action: 'mask', replies: true }), output)
})

test('stream chunks remain independent; no cross-event or cross-instance buffering is invented', async () => {
  const { transformEvent } = await api(), options = { words: ['secret'], action: 'mask', replies: true }
  for (const text of ['sec', 'ret']) {
    const frame = { type: 'response.output_text.delta', delta: text }
    assert.equal(transformEvent(frame, options), frame)
  }
  assert.equal(transformEvent({ type: 'response.output_text.delta', delta: 'secret' }, options).delta, '***')
})

test('native ExecuteEvent text payload is masked while identity and non-answer events stay intact', async () => {
  const result = await plugin({ words: ['bad'], action: 'mask', replies: true }), handler = result.enhancements['mask-replies']
  const executeEvent = { requestId: 'r1', sequence: 3, type: 'text', payload: { text: 'BAD', index: 2 } }
  assert.doesNotThrow(() => assertContract('ExecuteEvent', executeEvent))
  const output = await handler.handle(event({ executeEvent }, 'response'), context({ phase: 'stream' }))
  assert.doesNotThrow(() => assertContract('ExecuteEvent', output.payload.executeEvent))
  assert.deepEqual(output.payload.executeEvent, { ...executeEvent, payload: { text: '***', index: 2 } })
  assert.equal(executeEvent.payload.text, 'BAD')
  for (const type of ['reasoning', 'tool-call', 'usage', 'error', 'cancelled', 'finish']) {
    const payload = { executeEvent: { ...executeEvent, type } }
    assert.equal((await handler.handle(event(payload, 'response'), context({ phase: 'stream' }))).payload, payload)
  }
})

test('the filter never parses EOF, fabricates finish or changes terminal/error semantics', async () => {
  const result = await plugin({ words: ['bad'], action: 'mask', replies: true }), handler = result.enhancements['mask-replies']
  for (const payload of [{}, { type: 'error', error: { message: 'bad' } }, { type: 'finish' }, { type: 'finish' }]) {
    assert.equal((await handler.handle(event(payload, 'response'), context({ phase: 'stream' }))).payload, payload)
  }
})

test('host-derived handlers preserve request/body/response/event wrapper metadata', async () => {
  const result = await plugin({ words: ['bad'], action: 'mask', replies: true })
  for (const wrapper of ['request', 'body']) {
    const payload = { [wrapper]: request('bad'), marker: 'kept' }
    const output = await result.enhancements.guard.handle(event(payload), context())
    assert.equal(output.payload[wrapper].messages[0].content, '***')
    assert.equal(output.payload.marker, 'kept')
    assert.equal(payload[wrapper].messages[0].content, 'bad')
  }
  const reply = await result.enhancements['mask-replies'].handle(event({ request: request('bad'), response: wholeReply() }, 'response'), context({ phase: 'response' }))
  assert.equal(reply.payload.response.content[0].text, '***')
  assert.equal(reply.payload.request.messages[0].content, 'bad')
  const streamed = await result.enhancements['mask-replies'].handle(event({ event: streamCases[0][0] }, 'response'), context({ phase: 'stream' }))
  assert.equal(streamed.payload.event.delta.text, '***')
})

test('untrusted contexts and wrong phases pass through, foreign event types are refused', async () => {
  const result = await plugin({ words: ['bad'] }), payload = request('bad')
  for (const overrides of [{ hostDerived: false }, { phase: 'response' }]) {
    assert.equal((await result.enhancements.guard.handle(event(payload), context(overrides))).payload, payload)
  }
  await assert.rejects(() => result.enhancements.guard.handle(event(payload, 'response'), context()), /WORD_GUARD_EVENT_INVALID/)
  await assert.rejects(() => result.enhancements['mask-replies'].handle(event(payload), context()), /WORD_GUARD_EVENT_INVALID/)
})

test('scope checking is key-order independent and refuses a different account', async () => {
  const result = await plugin(), payload = request('safe')
  const reordered = { accountId: 'a1', providerId: 'fixture', packageId: 'fixture-provider' }
  assert.equal((await result.enhancements.guard.handle({ ...event(payload), accountRef: reordered }, context())).payload, payload)
  await assert.rejects(() => result.enhancements.guard.handle({ ...event(payload), accountRef: { ...accountRef, accountId: 'a2' } }, context()), /WORD_GUARD_ACCOUNT_SCOPE_MISMATCH/)
})

test('cancellation prevents transformations except cleanup which must still release cached state', async () => {
  const result = await plugin({ words: ['bad'], action: 'mask', replies: true }), controller = new AbortController()
  controller.abort()
  await assert.rejects(() => result.enhancements.guard.handle(event(request('bad')), context({ signal: controller.signal })), /CANCELLED/)
  const handler = result.enhancements['mask-replies'], payload = { type: 'response.output_text.delta', delta: 'bad' }
  await assert.rejects(() => handler.handle(event(payload, 'response'), context({ phase: 'stream', signal: controller.signal })), /CANCELLED/)
  assert.equal((await handler.handle(event({}, 'response'), context({ phase: 'cleanup', signal: controller.signal }))).payload !== undefined, true)
  assert.equal((await handler.handle(event(payload, 'response'), context({ phase: 'stream' }))).payload.delta, '***')
})

test('cleanup drops the lazy matcher, is repeatable and allows a fresh turn with the same identity', async () => {
  const result = await plugin({ words: ['bad'], action: 'mask', replies: true }), handler = result.enhancements['mask-replies']
  const payload = { type: 'response.output_text.delta', delta: 'bad bad' }
  assert.equal((await handler.handle(event(payload, 'response'), context({ phase: 'stream' }))).payload.delta, '*** ***')
  for (let n = 0; n < 2; n++) assert.deepEqual(await handler.handle(event({}, 'response'), context({ phase: 'cleanup' })), { payload: {} })
  assert.equal((await handler.handle(event(payload, 'response'), context({ phase: 'stream' }))).payload.delta, '*** ***')
  const independent = await plugin({ words: ['other'], action: 'mask', replies: true })
  assert.equal((await independent.enhancements['mask-replies'].handle(event(payload, 'response'), context({ phase: 'stream' }))).payload, payload)
})

test('payloads reject all prototype-pollution keys recursively and transport keys at envelope boundaries', async () => {
  const { validatePayload, transformRequest } = await api()
  for (const key of ['__proto__', 'constructor', 'prototype']) {
    assert.throws(() => validatePayload(JSON.parse(`{"messages":[{"${key}":{}}]}`)), /WORD_GUARD_PAYLOAD_INVALID/)
    await assert.rejects(() => plugin(JSON.parse(`{"${key}":{}}`)), /WORD_GUARD_(OPTIONS_INVALID|PAYLOAD_INVALID)/)
  }
  for (const key of ['url', 'baseURL', 'baseUrl', 'headers', 'apiKey', 'authorization', 'accessToken', 'secretKey']) {
    assert.throws(() => validatePayload({ [key]: 'not-transport' }), /WORD_GUARD_PAYLOAD_INVALID/)
    const result = await plugin()
    await assert.rejects(() => result.enhancements.guard.handle(event({ body: { ...request('x'), [key]: 'x' } }), context()), /WORD_GUARD_PAYLOAD_INVALID/)
  }
  assert.throws(() => transformRequest(Object.create({ inherited: true })), /WORD_GUARD_PAYLOAD_INVALID/)
  assert.equal({}.polluted, undefined)
})

test('payload limits refuse cycles, oversized strings, deep graphs and non-JSON accessors without evaluating them', async () => {
  const { validatePayload } = await api()
  const cycle = {}; cycle.self = cycle
  assert.throws(() => validatePayload(cycle), /WORD_GUARD_PAYLOAD_INVALID/)
  let deep = {}; for (let n = 0; n < 66; n++) deep = { child: deep }
  assert.throws(() => validatePayload(deep), /WORD_GUARD_PAYLOAD_INVALID/)
  assert.throws(() => validatePayload({ values: Array(100001).fill(0) }), /WORD_GUARD_PAYLOAD_INVALID/)
  assert.throws(() => validatePayload(request('x'.repeat(4 * 1024 * 1024))), /WORD_GUARD_PAYLOAD_TOO_LARGE/)
  let evaluated = false
  const getter = Object.defineProperty({}, 'text', { enumerable: true, get() { evaluated = true; return 'bad' } })
  assert.throws(() => validatePayload(getter), /WORD_GUARD_PAYLOAD_INVALID/)
  assert.equal(evaluated, false)
  for (const value of [new Date(), { value: NaN }, { value: undefined }, { value() {} }]) assert.throws(() => validatePayload(value), /WORD_GUARD_PAYLOAD_INVALID/)
})

test('host factory requires configuration, exposes hooks only and closes idempotently', async () => {
  await api()
  const { createMiddlewareWordGuardHostServices } = await import('../host.mjs')
  assert.throws(() => createMiddlewareWordGuardHostServices({}), /WORD_GUARD_CONFIGURATION_REQUIRED/)
  const host = createMiddlewareWordGuardHostServices({ configuration: { words: ['bad'], action: 'mask' } })
  assert.equal(host.adapter, null)
  assert.equal(host.providerDescriptor, null)
  assert.deepEqual(host.requestProfiles, {})
  assert.deepEqual(host.credentialBindings, [])
  assert.deepEqual(Object.keys(host.services), ['hooks'])
  assert.equal((await host.services.hooks.handle(event(request('bad')), context())).payload.messages[0].content, '***')
  assert.equal(host.integrationStatus.realUpstream, 'NOT_RUN')
  assert.equal(host.integrationStatus.productionRegistration, 'NOT_CONNECTED')
  await host.close(); await host.close()
  await assert.rejects(() => host.services.hooks.handle(event(request('bad')), context()), /WORD_GUARD_HOST_CLOSED/)
})

test('no provider, network, credentials or unverified usage surface is declared', async () => {
  const manifest = readJson('ofm-plugin.json'), result = await plugin()
  assert.deepEqual(manifest.permissions, { network: [], secrets: [], storage: false })
  assert.equal(manifest.contributes.providers, undefined)
  assert.equal(result.providers, undefined)
  assert.deepEqual(manifest.requires, [])
  assert.deepEqual(manifest.runtimeDependencies, [])
  assert.equal(manifest.config.length, 7)
  assert.equal(manifest.extensions.acceptance.realUpstream, 'NOT_RUN')
  const source = readJson('source.json')
  assert.equal(source.taskId, 'X012')
  assert.equal(source.acceptance.realUpstream, 'NOT_RUN')
  assert.equal(source.upstream.verification.sha512, true)
  assert.equal(source.upstream.verification.shasum, true)
  assert.ok(source.gaps.length > 0)
})

test('unrecognized protocol names use chat semantics even when they name inherited properties', async () => {
  const { transformRequest, transformEvent } = await api()
  for (const protocol of ['other', '__proto__', 'constructor', 'toString']) {
    assert.throws(() => transformRequest(request('bad'), { words: ['bad'] }, protocol), /bad/)
    const frame = { type: protocol, delta: { text: 'bad' } }
    assert.equal(transformEvent(frame, { words: ['bad'], action: 'mask', replies: true }), frame)
  }
})

test('handler status gates and last/all selection also apply to Responses and Gemini', async () => {
  const { transformRequest } = await api()
  const shapes = {
    responses: { input: [{ role: 'user', content: [{ type: 'input_text', text: 'bad old' }] }, { role: 'user', content: [{ type: 'text', text: 'safe' }] }] },
    gemini: { contents: [{ role: 'user', parts: [{ text: 'bad old' }] }, { parts: [{ text: 'safe' }] }] },
  }
  for (const [protocol, body] of Object.entries(shapes)) {
    assert.equal(transformRequest(body, { words: ['bad'] }, protocol), body)
    assert.throws(() => transformRequest(body, { words: ['bad'], check: 'all' }, protocol), /bad/)
  }
  const result = await plugin({ words: ['bad'], action: 'mask', replies: true })
  for (const phase of ['stream', 'response']) {
    const payload = phase === 'stream' ? { type: 'response.output_text.delta', delta: 'bad' } : wholeReply()
    assert.equal((await result.enhancements['mask-replies'].handle(event(payload, 'response'), context({ phase, status: 400 }))).payload, payload)
  }
})

test('worker entry graph contains only static relative dependencies and no unavailable runtime globals', () => {
  for (const name of ['main.mjs', 'protocol.mjs', 'host.mjs']) {
    assert.ok(fs.existsSync(path.join(root, name)), `X012 runtime file required: ${name}`)
    const text = fs.readFileSync(path.join(root, name), 'utf8')
    assert.doesNotMatch(text, /\b(?:require|Function|eval|importScripts)\s*\(|\b(?:process|globalThis|WebAssembly|Buffer|fetch|crypto|setInterval|queueMicrotask|atob|btoa)\b|\bglobal\s*\.|\bimport\s*\(/)
    for (const match of text.matchAll(/(?:import|export)\s+[^'"\n]*?from\s*['"]([^'"]+)['"]/g)) assert.match(match[1], /^\.{1,2}\//)
  }
})

test('relative-only VM executes request, reply, stream, reject, cancellation and cleanup via a flagged child', () => {
  readJson('ofm-plugin.json')
  const script = `
    import assert from 'node:assert/strict'
    import { readFileSync } from 'node:fs'
    import path from 'node:path'
    import { SourceTextModule, createContext } from 'node:vm'
    const root = new URL(${JSON.stringify(new URL('../', import.meta.url).href)})
    const manifest = JSON.parse(readFileSync(new URL('ofm-plugin.json', root), 'utf8'))
    let matcherCompilations = 0
    class InstrumentedRegExp extends RegExp { constructor(...args) { super(...args); matcherCompilations++ } }
    const sandbox = createContext({ setTimeout, clearTimeout, TextEncoder, TextDecoder, AbortController, URL, URLSearchParams, structuredClone, RegExp: InstrumentedRegExp, console: Object.freeze({ log() {}, warn() {}, error() {} }) }, { codeGeneration: { strings: false, wasm: false } })
    const modules = new Map()
    function moduleFor(name) {
      assert.ok(manifest.files.includes(name), 'UNDECLARED_MODULE: ' + name)
      if (!modules.has(name)) modules.set(name, new SourceTextModule(readFileSync(new URL(name, root), 'utf8'), { context: sandbox, identifier: name, importModuleDynamically() { throw new Error('DYNAMIC_IMPORT_DENIED') } }))
      return modules.get(name)
    }
    const entry = moduleFor(manifest.main)
    await entry.link((specifier, referencing) => {
      assert.ok(specifier.startsWith('./') || specifier.startsWith('../'), 'HOST_IMPORT_DENIED: ' + specifier)
      const name = path.posix.normalize(path.posix.join(path.posix.dirname(referencing.identifier), specifier))
      assert.ok(!name.startsWith('../') && !name.startsWith('/'))
      return moduleFor(name)
    })
    await entry.evaluate()
    const identity = { contract: 'ofm-native-mechanism/1', packageId: manifest.id, version: manifest.version }
    const config = { words: ['bad'], action: 'mask', replies: true }
    const plugin = await entry.namespace.createPlugin({ ...identity, config })
    const context = { hostDerived: true, phase: 'request', protocol: 'chat', requestId: 'vm-r1' }
    const payload = { messages: [{ role: 'user', content: 'BAD' }] }
    assert.equal((await plugin.enhancements.guard.handle({ type: 'messages', payload }, context)).payload.messages[0].content, '***')
    const reply = plugin.enhancements['mask-replies']
    const afterRequest = matcherCompilations
    assert.equal((await reply.handle({ type: 'response', payload: { choices: [{ message: { content: 'bad' } }] } }, { ...context, phase: 'response' })).payload.choices[0].message.content, '***')
    const executeEvent = { type: 'text', requestId: 'vm-r1', sequence: 0, payload: { text: 'BAD' } }
    assert.equal((await reply.handle({ type: 'response', payload: { executeEvent } }, { ...context, phase: 'stream' })).payload.executeEvent.payload.text, '***')
    assert.equal(matcherCompilations, afterRequest, 'request and reply hooks reuse one instance-local matcher')
    const rejecting = await entry.namespace.createPlugin({ ...identity, config: { words: ['bad'] } })
    await assert.rejects(() => rejecting.enhancements.guard.handle({ type: 'messages', payload }, context), /BAD/)
    const controller = new AbortController(); controller.abort()
    await assert.rejects(() => plugin.enhancements.guard.handle({ type: 'messages', payload }, { ...context, signal: controller.signal }), /CANCELLED/)
    const beforeCleanup = matcherCompilations
    await reply.handle({ type: 'response', payload: {} }, { ...context, phase: 'cleanup', signal: controller.signal })
    assert.equal(matcherCompilations, beforeCleanup)
    assert.equal((await reply.handle({ type: 'response', payload: { executeEvent } }, { ...context, phase: 'stream' })).payload.executeEvent.payload.text, '***')
    assert.equal(matcherCompilations, beforeCleanup + 1, 'cleanup released the cached matcher, so the next turn must compile again')
  `
  const child = spawnSync(process.execPath, ['--experimental-vm-modules', '--input-type=module', '-e', script], { encoding: 'utf8', timeout: 15000, windowsHide: true })
  assert.ifError(child.error)
  assert.equal(child.status, 0, child.stderr || child.stdout)
})
