import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { assertContract } from '../../../sdk/index.mjs'
import { createPlugin } from '../main.mjs'
import { createMiddlewareThinkTagsHostServices } from '../host.mjs'
import {
  PACKAGE_ID, VERSION, hookDescriptors, normalizeOptions, validatePayload,
  transformWholeResponse, createStreamState, reduceStreamEvent,
} from '../protocol.mjs'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const manifest = JSON.parse(fs.readFileSync(path.join(root, 'ofm-plugin.json'), 'utf8'))
const build = JSON.parse(fs.readFileSync(path.join(root, 'ofm-build.json'), 'utf8'))
const identity = { contract: 'ofm-native-mechanism/1', packageId: PACKAGE_ID, version: VERSION }
const accountRef = { packageId: 'fixture-provider', providerId: 'fixture', accountId: 'one' }
const context = extra => ({ hostDerived: true, phase: 'stream', protocol: 'chat', sessionId: 's1', requestId: 'r1', accountRef, ...extra })
const chat = (content, index = 0, finish_reason = null) => ({ choices: [{ index, delta: content === undefined ? {} : { content }, finish_reason }] })
const anth = (text, index = 0) => ({ type: 'content_block_delta', index, delta: { type: 'text_delta', text } })
const resp = (delta, item_id = 'i', content_index = 0) => ({ type: 'response.output_text.delta', item_id, content_index, delta })
const responseEvent = payload => ({ type: 'response', payload })
const handler = async (config = {}) => (await createPlugin({ ...identity, config })).enhancements['think-tags']
const raw = (hook, events, extra) => hook.handle(responseEvent({ events }), context(extra))
const wholeChat = content => ({ choices: [{ message: { role: 'assistant', content } }] })
const run = (events, configuration = {}) => {
  let state = createStreamState()
  const output = []
  for (const event of events) {
    const result = reduceStreamEvent(event, state, configuration)
    state = result.state
    output.push(...result.events)
  }
  return { output, state }
}
const chatText = output => output.flatMap(event => event.choices ?? []).map(choice => choice.delta?.content ?? '').join('')
const deepFreeze = value => {
  if (value && typeof value === 'object') { Object.values(value).forEach(deepFreeze); Object.freeze(value) }
  return value
}

test('manifest satisfies ManifestV3 and locks the enhancement identity', () => {
  assert.doesNotThrow(() => assertContract('ManifestV3', manifest))
  assert.equal(manifest.id, PACKAGE_ID)
  assert.equal(manifest.version, VERSION)
  assert.equal(manifest.schemaVersion, 3)
  assert.equal(manifest.providerApi, 3)
  assert.equal(manifest.kind, 'enhancement')
})

test('build and manifest inventories exactly cover the nine real package files', () => {
  const files = fs.readdirSync(root, { recursive: true, withFileTypes: true }).filter(row => row.isFile())
    .map(row => path.relative(root, path.join(row.parentPath, row.name)).replaceAll('\\', '/')).sort()
  assert.deepEqual([...build.files].sort(), files)
  assert.deepEqual([...manifest.files].sort(), files)
  assert.ok(files.includes('tests/contract.test.mjs'))
  assert.deepEqual(build.licenseFiles, ['LICENSE'])
  assert.deepEqual(build.noticeFiles, ['NOTICE.md'])
})

test('manifest hook descriptors and factory handler sets agree exactly', async () => {
  const plugin = await createPlugin(identity)
  assert.deepEqual(manifest.contributes.enhancements, hookDescriptors)
  assert.deepEqual(Object.keys(plugin.enhancements), hookDescriptors.map(row => row.id))
  for (const descriptor of hookDescriptors) {
    assert.equal(plugin.enhancements[descriptor.id].event, descriptor.event)
    assert.equal(typeof plugin.enhancements[descriptor.id].handle, 'function')
  }
  assert.equal(plugin.providers, undefined)
})

test('factory rejects incorrect id, version and contract', async () => {
  for (const patch of [{ packageId: 'other' }, { version: '9.9.9' }, { contract: 'foreign' }]) {
    await assert.rejects(createPlugin({ ...identity, ...patch }), /THINK_TAGS_FACTORY_IDENTITY/)
  }
})

test('only strip and to_content are accepted configuration modes', async () => {
  assert.deepEqual(normalizeOptions({}), { mode: 'strip' })
  assert.deepEqual(normalizeOptions({ mode: 'to_content' }), { mode: 'to_content' })
  for (const value of [{ unknown: true }, { mode: 'other' }, { mode: null }, [], null, { url: 'x' }]) {
    assert.throws(() => normalizeOptions(value), /THINK_TAGS_OPTIONS_INVALID/)
  }
  await assert.rejects(createPlugin({ ...identity, config: { surprise: true } }), /THINK_TAGS_OPTIONS_INVALID/)
})

test('payloads reject every pollution and transport key even when nested', () => {
  validatePayload({ choices: [] })
  for (const key of ['__proto__', 'constructor', 'prototype', 'url', 'baseURL', 'baseUrl', 'headers', 'apiKey', 'authorization', 'accessToken', 'secretKey']) {
    const bad = JSON.parse('{"nested":{"' + key + '":{}}}')
    assert.throws(() => validatePayload(bad), /THINK_TAGS_PAYLOAD_INVALID/, key)
    assert.throws(() => transformWholeResponse(bad), /THINK_TAGS_PAYLOAD_INVALID/, key)
    assert.throws(() => reduceStreamEvent(bad, createStreamState()), /THINK_TAGS_PAYLOAD_INVALID/, key)
  }
  assert.throws(() => validatePayload(Object.create({ injected: true })), /THINK_TAGS_PAYLOAD_INVALID/)
  let touched = false
  const accessor = Object.defineProperty({}, 'choices', { enumerable: true, get() { touched = true; return [] } })
  assert.throws(() => validatePayload(accessor), /THINK_TAGS_PAYLOAD_INVALID/)
  assert.equal(touched, false)
})

test('payload validation bounds depth, node count, byte size and non-JSON inputs', () => {
  const cycle = {}; cycle.self = cycle
  let deep = {}; for (let i = 0; i < 70; i++) deep = { next: deep }
  for (const value of [cycle, deep, { x: undefined }, { x: NaN }, { x: () => 1 }, { x: new Date() }, { x: Array(100001).fill(0) }]) {
    assert.throws(() => validatePayload(value), /THINK_TAGS_PAYLOAD_INVALID/)
  }
  assert.throws(() => validatePayload({ x: 'x'.repeat(4 * 1024 * 1024) }), /THINK_TAGS_PAYLOAD_TOO_LARGE/)
})

test('whole Chat strip removes only the first leading block and its surrounding whitespace', () => {
  for (const [input, expected] of [
    ['<think>secret</think>answer', 'answer'],
    [' \n\t<think>one\n二😀</think> \r\nanswer', 'answer'],
    ['prefix <think>code</think>', 'prefix <think>code</think>'],
    ['plain  ', 'plain  '], ['  plain', '  plain'], ['', ''],
    ['<think>unclosed', '<think>unclosed'], ['<Think>x</Think>y', '<Think>x</Think>y'],
    ['<think>a</think> <think>b</think>answer', '<think>b</think>answer'],
    ['<think></think> \n', ''],
  ]) {
    assert.equal(transformWholeResponse(deepFreeze(wholeChat(input))).choices[0].message.content, expected)
  }
})

test('whole Anthropic strips the first text block but preserves signed thinking and later text blocks', () => {
  const body = deepFreeze({ content: [{ type: 'thinking', thinking: 'signed', signature: 's' }, { type: 'text', text: '<think>a</think> yes' }, { type: 'text', text: '<think>keep</think>' }] })
  const result = transformWholeResponse(body)
  assert.equal(result.content[1].text, 'yes')
  assert.equal(result.content[2].text, '<think>keep</think>')
  assert.deepEqual(result.content[0], body.content[0])
  assert.equal(body.content[1].text, '<think>a</think> yes')
})

test('whole Responses strips the first output_text part of each message, not tools or later parts', () => {
  const body = { output: [
    { type: 'message', content: [{ type: 'refusal', refusal: 'no' }, { type: 'output_text', text: '<think>a</think> A' }, { type: 'output_text', text: '<think>keep</think>' }] },
    { type: 'function_call', arguments: '<think>keep</think>' },
    { type: 'message', content: [{ type: 'output_text', text: 'B' }] },
  ] }
  const result = transformWholeResponse(deepFreeze(body))
  assert.equal(result.output[0].content[1].text, 'A')
  assert.equal(result.output[0].content[2].text, '<think>keep</think>')
  assert.deepEqual(result.output[1], body.output[1])
  assert.deepEqual(result.output[2], body.output[2])
})

test('error status and unsupported whole-body shapes are unchanged', () => {
  const body = deepFreeze(wholeChat('<think>x</think>answer'))
  assert.equal(transformWholeResponse(body, {}, 400), body)
  const unknown = { data: 'unchanged' }
  assert.equal(transformWholeResponse(unknown), unknown)
})

test('Chat strip handles every opening and closing tag split without mutating input or previous state', () => {
  for (let a = 1; a < '<think>'.length; a++) for (let b = 1; b < '</think>'.length; b++) {
    const pieces = [' \n' + '<think>'.slice(0, a), '<think>'.slice(a) + 'hidden', ' across chunks' + '</think>'.slice(0, b), '</think>'.slice(b) + ' \n', 'answer <think>literal</think>']
    const input = deepFreeze(pieces.map(piece => chat(piece)))
    const initial = deepFreeze(createStreamState())
    const first = reduceStreamEvent(input[0], initial)
    assert.deepEqual(initial, createStreamState())
    assert.notEqual(first.state, initial)
    assert.equal(chatText(run(input).output), 'answer <think>literal</think>')
  }
})

test('stream whitespace and partial non-tags are returned intact when text starts', () => {
  for (const pieces of [[' \n', 'plain'], ['<thi', 'mble>'], ['<thinkx>', 'more'], ['first', '<think>keep</think>']]) {
    assert.equal(chatText(run(pieces.map(piece => chat(piece))).output), pieces.join(''))
  }
})

test('Chat finish returns held opening or closing tag prefixes and accepts a finish without delta', () => {
  assert.equal(chatText(run([chat('<thi'), { choices: [{ index: 0, finish_reason: 'stop' }] }]).output), '<thi')
  assert.equal(chatText(run([chat(' \n'), chat(undefined, 0, 'stop')]).output), ' \n')
  assert.equal(chatText(run([chat('<think>hidden</thi'), chat(undefined, 0, 'stop')]).output), '</thi')
  assert.equal(chatText(run([chat('<think>hidden</think> \n'), chat(undefined, 0, 'stop')]).output), '')
})

test('Chat choices have independent strip slots and keep tool metadata', () => {
  const { output } = run([
    { choices: [{ index: 0, delta: { content: '<thi' } }, { index: 1, delta: { content: 'plain', tool_calls: [{ id: 't' }] } }] },
    { choices: [{ index: 0, delta: { content: 'nk>x</think>A' } }, { index: 1, delta: { content: '<think>B</think>' } }] },
  ])
  assert.equal(output[0].choices[0].delta.content, '')
  assert.equal(output[1].choices[0].delta.content, 'A')
  assert.equal(output[1].choices[1].delta.content, '<think>B</think>')
  assert.deepEqual(output[0].choices[1].delta.tool_calls, [{ id: 't' }])
})

test('Anthropic stream slots use index and flush held text before a block or message stops', () => {
  const result = run([anth('<thi', 0), anth('plain', 1), anth('nk>x</thi', 0), anth('nk> \nA', 0), anth('<think>keep</think>', 1)])
  assert.equal(result.output.filter(e => e.index === 0).map(e => e.delta.text).join(''), 'A')
  assert.equal(result.output.filter(e => e.index === 1).map(e => e.delta.text).join(''), 'plain<think>keep</think>')
  for (const stop of [{ type: 'content_block_stop', index: 3 }, { type: 'message_stop' }]) {
    const output = run([anth('<thi', 3), stop]).output
    assert.deepEqual(output.at(-2), anth('<thi', 3))
    assert.deepEqual(output.at(-1), stop)
  }
})

test('Responses stream keys combine item_id and content_index and flush before done', () => {
  const { output } = run([resp('<thi', 'a', 0), resp('plain', 'a', 1), resp('nk>x</think>A', 'a', 0), resp('<think>x</think>B', 'b', 0), resp('<think>keep</think>', 'a', 1)])
  assert.equal(output[2].delta, 'A')
  assert.equal(output[3].delta, 'B')
  assert.equal(output[4].delta, '<think>keep</think>')
  const end = { type: 'response.output_text.done', item_id: 'a', content_index: 0, text: '<thi' }
  const flushed = run([resp('<thi', 'a'), end]).output
  assert.deepEqual(flushed.at(-2), resp('<thi', 'a'))
  assert.deepEqual(flushed.at(-1), end)
  const completed = run([resp('<thi'), { type: 'response.completed', response: { output: [] } }]).output
  assert.deepEqual(completed.at(-2), resp('<thi'))
})

test('Responses done snapshots are stripped independently without altering other fields', () => {
  const item = { type: 'message', content: [{ type: 'output_text', text: '<think>x</think> A' }] }
  const inputs = [
    { type: 'response.output_text.done', item_id: 'i', content_index: 0, text: '<think>x</think> A' },
    { type: 'response.content_part.done', item_id: 'i', content_index: 0, part: { type: 'output_text', text: '<think>x</think> A' } },
    { type: 'response.output_item.done', item_id: 'i', item },
    { type: 'response.completed', response: { output: [item] } },
  ]
  const output = run(deepFreeze(inputs)).output
  assert.equal(output[0].text, 'A')
  assert.equal(output[1].part.text, 'A')
  assert.equal(output[2].item.content[0].text, 'A')
  assert.equal(output[3].response.output[0].content[0].text, 'A')
})

test('to_content whole Chat prefers reasoning_content and removes both reasoning aliases', () => {
  const body = deepFreeze({ choices: [
    { message: { content: 'answer', reasoning_content: 'one', reasoning: 'two' } },
    { message: { content: null, reasoning: 'alias' } },
    { message: { content: 'unchanged', reasoning_content: '', reasoning: 'ignored' } },
  ] })
  const result = transformWholeResponse(body, { mode: 'to_content' })
  assert.equal(result.choices[0].message.content, '<think>\none\n</think>\n\nanswer')
  assert.equal(result.choices[1].message.content, '<think>\nalias\n</think>\n\n')
  assert.equal(Object.hasOwn(result.choices[0].message, 'reasoning_content'), false)
  assert.equal(Object.hasOwn(result.choices[0].message, 'reasoning'), false)
  assert.deepEqual(result.choices[2], body.choices[2])
})

test('to_content never converts signed Anthropic thinking or Responses reasoning', () => {
  const anthBody = deepFreeze({ content: [{ type: 'thinking', thinking: 'secret', signature: 'signed' }, { type: 'text', text: '<think>text</think>' }] })
  const respBody = deepFreeze({ output: [{ type: 'reasoning', summary: [{ text: 'secret' }] }] })
  assert.equal(transformWholeResponse(anthBody, { mode: 'to_content' }), anthBody)
  assert.equal(transformWholeResponse(respBody, { mode: 'to_content' }), respBody)
  const event = { type: 'content_block_delta', index: 0, delta: { type: 'thinking_delta', thinking: 'signed' } }
  assert.equal(run([event], { mode: 'to_content' }).output[0], event)
})

test('to_content streams open on first nonempty reasoning and close before content, retaining other delta fields', () => {
  const input = deepFreeze([
    { choices: [{ index: 0, delta: { role: 'assistant', reasoning_content: '' } }] },
    { choices: [{ index: 0, delta: { reasoning_content: 'one' } }] },
    { choices: [{ index: 0, delta: { reasoning: 'two' } }] },
    { choices: [{ index: 0, delta: { reasoning: 'three', content: 'answer', tool_calls: [{ id: 'x' }] } }] },
    chat('tail'), chat(undefined, 0, 'stop'),
  ])
  const { output } = run(input, { mode: 'to_content' })
  assert.equal(chatText(output), '<think>\nonetwothree\n</think>\n\nanswertail')
  assert.equal(output[0].choices[0].delta.role, 'assistant')
  assert.deepEqual(output[3].choices[0].delta.tool_calls, [{ id: 'x' }])
  for (const event of output) for (const choice of event.choices) {
    assert.equal(Object.hasOwn(choice.delta, 'reasoning'), false)
    assert.equal(Object.hasOwn(choice.delta, 'reasoning_content'), false)
  }
})

test('to_content closes at finish without content and tracks each choice independently', () => {
  const { output } = run([
    { choices: [{ index: 0, delta: { reasoning: 'A' } }, { index: 1, delta: { reasoning: 'B' } }] },
    { choices: [{ index: 0, finish_reason: 'stop' }, { index: 1, delta: { content: 'answer' } }] },
  ], { mode: 'to_content' })
  assert.equal(output[1].choices[0].delta.content, '\n</think>\n\n')
  assert.equal(output[1].choices[1].delta.content, '\n</think>\n\nanswer')
  const late = run([{ choices: [{ index: 0, delta: { reasoning: 'a', content: 'b' } }] }, { choices: [{ index: 0, delta: { reasoning: 'late' } }] }], { mode: 'to_content' })
  assert.equal(late.output[1].choices[0].delta.content, 'late')
})

test('error events terminate state without inventing finish and empty batches remain empty', async () => {
  const result = run([chat('<thi'), { type: 'error', error: { message: 'failed' } }])
  assert.equal(result.output.at(-1).type, 'error')
  assert.equal(result.output.some(e => e.type === 'finish'), false)
  assert.throws(() => reduceStreamEvent(chat('late'), result.state), /THINK_TAGS_STREAM_TERMINATED/)
  const hook = await handler()
  assert.deepEqual((await raw(hook, [])).payload.events, [])
})

test('whole response handler keeps wrapper metadata and honors error status', async () => {
  const hook = await handler()
  const payload = deepFreeze({ response: wholeChat('<think>x</think> A'), marker: 7 })
  const result = await hook.handle(responseEvent(payload), context({ phase: 'response' }))
  assert.equal(result.payload.marker, 7)
  assert.equal(result.payload.response.choices[0].message.content, 'A')
  const ignored = await hook.handle(responseEvent(payload), context({ phase: 'response', status: 500 }))
  assert.equal(ignored.payload, payload)
})

test('host stream state isolates requests and accounts and cleanup releases a reused key', async () => {
  const hook = await handler()
  await raw(hook, [chat('<thi')])
  assert.equal(chatText((await raw(hook, [chat('plain')], { requestId: 'r2' })).payload.events), 'plain')
  assert.equal(chatText((await raw(hook, [chat('plain')], { accountRef: { ...accountRef, accountId: 'two' } })).payload.events), 'plain')
  assert.equal(chatText((await raw(hook, [chat('nk>x</think>A')])).payload.events), 'A')
  await hook.handle(responseEvent({}), context({ phase: 'cleanup' }))
  assert.equal(chatText((await raw(hook, [chat('<think>x</think>B')])).payload.events), 'B')
})

test('handlers enforce trusted phase, account scope, stream identity, validation and cancellation', async () => {
  const hook = await handler()
  const payload = { events: [chat('<think>x</think>A')] }
  assert.equal((await hook.handle(responseEvent(payload), context({ hostDerived: false }))).payload, payload)
  assert.equal((await hook.handle(responseEvent(payload), context({ phase: 'request' }))).payload, payload)
  await assert.rejects(hook.handle({ type: 'messages', payload }, context()), /THINK_TAGS_EVENT_INVALID/)
  await assert.rejects(hook.handle({ ...responseEvent(payload), accountRef: { ...accountRef, accountId: 'other' } }, context()), /THINK_TAGS_ACCOUNT_SCOPE_MISMATCH/)
  await assert.rejects(raw(hook, [chat('x')], { requestId: undefined }), /THINK_TAGS_STREAM_IDENTITY_REQUIRED/)
  await assert.rejects(raw(hook, [JSON.parse('{"constructor":{}}')]), /THINK_TAGS_PAYLOAD_INVALID/)
  const abort = new AbortController(); abort.abort()
  await assert.rejects(raw(hook, [chat('x')], { signal: abort.signal }), /CANCELLED/)
  await assert.doesNotReject(hook.handle(responseEvent({}), context({ phase: 'cleanup', signal: abort.signal })))
})

test('state budgets reject excess streams or slots and cleanup makes capacity reusable', async () => {
  const hook = await handler()
  for (let i = 0; i < 256; i++) await raw(hook, [chat('<thi')], { requestId: 'r' + i })
  await assert.rejects(raw(hook, [chat('x')], { requestId: 'overflow' }), /THINK_TAGS_STREAM_LIMIT/)
  await hook.handle(responseEvent({}), context({ phase: 'cleanup', requestId: 'r0' }))
  await assert.doesNotReject(raw(hook, [chat('x')], { requestId: 'overflow' }))
  const many = { choices: Array.from({ length: 257 }, (_, index) => ({ index, delta: { content: '<thi' } })) }
  assert.throws(() => reduceStreamEvent(many, createStreamState()), /THINK_TAGS_SLOT_LIMIT/)
})

test('native strip edits text only and refuses terminal flush rather than changing ExecuteEvent identity', async () => {
  const hook = await handler()
  const executeEvent = { requestId: 'r1', sequence: 1, type: 'text', payload: { index: 0, text: '<think>x</think>A' } }
  const output = await hook.handle(responseEvent({ executeEvent }), context())
  assert.deepEqual(output.payload.executeEvent, { ...executeEvent, payload: { index: 0, text: 'A' } })
  const finish = { requestId: 'r1', sequence: 2, type: 'finish', reason: 'stop' }
  assert.deepEqual((await hook.handle(responseEvent({ executeEvent: finish }), context())).payload.executeEvent, finish)
  const other = await handler()
  await other.handle(responseEvent({ executeEvent: { ...executeEvent, payload: { text: '<thi' } } }), context())
  await assert.rejects(other.handle(responseEvent({ executeEvent: finish }), context()), /THINK_TAGS_NATIVE_FLUSH_REQUIRED/)
})

test('native to_content refuses unsupported reasoning conversion but leaves signed non-Chat events alone', async () => {
  const hook = await handler({ mode: 'to_content' })
  const executeEvent = { requestId: 'r1', sequence: 1, type: 'reasoning', payload: { text: 'secret' } }
  await assert.rejects(hook.handle(responseEvent({ executeEvent }), context()), /THINK_TAGS_NATIVE_CONVERSION_UNAVAILABLE/)
  const result = await hook.handle(responseEvent({ executeEvent }), context({ protocol: 'anthropic' }))
  assert.deepEqual(result.payload.executeEvent, executeEvent)
})

test('host factory requires configuration, exposes no provider ports and closes all state', async () => {
  assert.throws(() => createMiddlewareThinkTagsHostServices({}), /THINK_TAGS_CONFIGURATION_REQUIRED/)
  const host = createMiddlewareThinkTagsHostServices({ configuration: {} })
  assert.equal(host.adapter, null)
  assert.equal(host.providerDescriptor, null)
  assert.deepEqual(host.requestProfiles, {})
  assert.deepEqual(host.credentialBindings, [])
  assert.equal(host.integrationStatus.realUpstream, 'NOT_RUN')
  assert.equal(host.integrationStatus.productionRegistration, 'NOT_CONNECTED')
  assert.deepEqual(Object.keys(host.services), ['hooks'])
  await raw(host.services.hooks, [chat('<thi')])
  await host.close()
  await host.close()
  await assert.rejects(raw(host.services.hooks, [chat('x')]), /THINK_TAGS_HOST_CLOSED/)
})

test('entry graph actually executes whole, split stream, to_content, cleanup and rejection paths in the host VM', () => {
  const script = `
    import assert from 'node:assert/strict'
    import { readFileSync } from 'node:fs'
    import path from 'node:path'
    import { SourceTextModule, createContext } from 'node:vm'
    const root = new URL(${JSON.stringify(new URL('../', import.meta.url).href)})
    const manifest = JSON.parse(readFileSync(new URL('ofm-plugin.json', root), 'utf8'))
    const context = createContext({ TextEncoder, TextDecoder, URL, URLSearchParams, AbortController, structuredClone, setTimeout, clearTimeout }, { codeGeneration: { strings: false, wasm: false } })
    const modules = new Map()
    function moduleFor(name) {
      assert.ok(manifest.files.includes(name), 'UNDECLARED_MODULE: ' + name)
      if (!modules.has(name)) modules.set(name, new SourceTextModule(readFileSync(new URL(name, root), 'utf8'), {
        context, identifier: name,
        importModuleDynamically() { throw new Error('DYNAMIC_IMPORT_DENIED') },
      }))
      return modules.get(name)
    }
    const entry = moduleFor(manifest.main)
    await entry.link((specifier, referencing) => {
      assert.ok(specifier.startsWith('./') || specifier.startsWith('../'), 'HOST_IMPORT_DENIED: ' + specifier)
      const target = path.posix.normalize(path.posix.join(path.posix.dirname(referencing.identifier), specifier))
      assert.ok(!target.startsWith('../') && !target.startsWith('/'), 'UNSAFE_PACKAGE_PATH')
      return moduleFor(target)
    })
    await entry.evaluate()
    const identity = { contract: 'ofm-native-mechanism/1', packageId: manifest.id, version: manifest.version }
    const plugin = await entry.namespace.createPlugin(identity)
    const hook = plugin.enhancements['think-tags']
    const ctx = { hostDerived: true, phase: 'stream', sessionId: 's', requestId: 'r', protocol: 'chat' }
    const call = events => hook.handle({ type: 'response', payload: { events } }, ctx)
    const c = content => ({ choices: [{ index: 0, delta: { content } }] })
    assert.equal((await call([c('<thi')])).payload.events[0].choices[0].delta.content, '')
    assert.equal((await call([c('nk>secret</think> answer')])).payload.events[0].choices[0].delta.content, 'answer')
    await hook.handle({ type: 'response', payload: {} }, { ...ctx, phase: 'cleanup' })
    const whole = await hook.handle({ type: 'response', payload: { choices: [{ message: { content: '<think>x</think>A' } }] } }, { ...ctx, phase: 'response' })
    assert.equal(whole.payload.choices[0].message.content, 'A')
    const converted = await entry.namespace.createPlugin({ ...identity, config: { mode: 'to_content' } })
    const out = await converted.enhancements['think-tags'].handle({ type: 'response', payload: { events: [{ choices: [{ index: 0, delta: { reasoning: 'r', content: 'a' } }] }] } }, ctx)
    assert.equal(out.payload.events[0].choices[0].delta.content, '<think>\\nr\\n</think>\\n\\na')
    await assert.rejects(call([JSON.parse('{"__proto__":{}}')]), /THINK_TAGS_PAYLOAD_INVALID/)
    const controller = new AbortController(); controller.abort()
    await assert.rejects(hook.handle({ type: 'response', payload: {} }, { ...ctx, signal: controller.signal }), /CANCELLED/)
  `
  const result = spawnSync(process.execPath, ['--experimental-vm-modules', '--input-type=module', '-e', script], { encoding: 'utf8', timeout: 15000, windowsHide: true })
  assert.ifError(result.error)
  assert.equal(result.status, 0, result.stderr || result.stdout)
})

test('source records locked provenance and no network, credentials, storage or provider surface is declared', () => {
  const source = JSON.parse(fs.readFileSync(path.join(root, 'source.json'), 'utf8'))
  assert.equal(source.taskId, 'X014')
  assert.equal(source.upstream.package, '@magpie-community/middleware-think-tags')
  assert.equal(source.upstream.version, '0.1.0')
  assert.equal(source.acceptance.realUpstream, 'NOT_RUN')
  assert.equal(source.implementation.importsUpstream, false)
  assert.deepEqual(manifest.permissions, { network: [], secrets: [], storage: false })
  assert.equal(manifest.contributes.providers, undefined)
  assert.deepEqual(manifest.runtimeDependencies, [])
  assert.deepEqual(manifest.requires, [])
  for (const file of ['main.mjs', 'host.mjs', 'protocol.mjs']) {
    const code = fs.readFileSync(path.join(root, file), 'utf8')
    assert.doesNotMatch(code, /\b(?:require\s*\(|process\b|globalThis\b|global\s*\.|Function\s*\(|eval\s*\(|WebAssembly\b|importScripts\b|child_process\b|worker_threads\b|Buffer\b|fetch\s*\(|import\s*\()/)
    const imports = [...code.matchAll(/\bfrom\s*['"]([^'"]+)['"]/g)]
    for (const match of imports) assert.match(match[1], /^\.\.?\//)
  }
})
