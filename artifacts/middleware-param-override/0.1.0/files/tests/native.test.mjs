import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import vm from 'node:vm'
import { MessageChannel } from 'node:worker_threads'
import { createParamOverrideHostServices } from '../host.mjs'
import { optionsOf } from '../protocol.mjs'
const owner = { owner: true }, cases = JSON.parse(fs.readFileSync(new URL('./source-cases.json', import.meta.url)))
function harness(configuration = {}, restored = null) {
  const saved = { revision: 0, value: restored }, host = createParamOverrideHostServices({ configuration, settings: { async read() { return structuredClone(saved) }, async compareAndSwap(revision, value) { if (revision !== saved.revision) throw new Error('REVISION_CONFLICT'); saved.value = structuredClone(value); return { revision: ++saved.revision } } } })
  return { host, saved, rpc: (method, input) => host.services.pages.rpc({ pageId: 'settings', method, input }, owner) }
}
test('retained source cases run through the API3 host worker with ordered body rules and rejections', async t => {
  for (const row of cases) {
    if (!row.request) continue
    const h = harness(row.options); t.after(() => h.host.close())
    let rejection
    const body = structuredClone(row.request), original = structuredClone(body), ctx = { ...row.ctx, hostDerived: true, reject(value) { rejection = value } }
    const output = await h.host.services.hooks.handle({ type: 'messages', payload: body }, ctx)
    assert.deepEqual(body, original, row.name + ': caller remains unchanged')
    if (row.reject) { assert.equal(rejection?.status, row.reject.status, row.name); assert.ok(rejection?.message.includes(row.reject.message), row.name); assert.equal(output.cancel, true) }
    else assert.deepEqual(output.payload, row.expect_request ?? original, row.name)
  }
})
test('unsafe paths and invalid rules are rejected before save; engine only reads own properties', async () => {
  for (const path of ['__proto__.polluted', 'x.constructor.prototype.polluted', 'prototype.x']) assert.throws(() => optionsOf({ operations: [{ mode: 'set', path, value: true }] }), /UNSAFE/)
  assert.throws(() => optionsOf({ operations: [{ mode: 'regex_replace', from: '[' }] }), /REGEX/)
  assert.throws(() => optionsOf({ operations: [{ mode: 'return_error', value: { status: 200 } }] }), /STATUS/)
  const h = harness({ operations: [{ mode: 'copy', from: 'toString', to: 'leak' }] })
  assert.deepEqual(await h.host.middleware.transformRequest({ model: 'm' }), { body: { model: 'm' } }); await h.host.close()
  assert.equal({}.polluted, undefined)
})
test('settings restore and owner CAS persistence change only later requests; preview is local', async () => {
  const h = harness({}, { temperature: 0.2 }); await h.host.initialize()
  assert.equal((await h.rpc('settings.load')).options.temperature, 0.2)
  await assert.rejects(h.host.services.pages.rpc({ pageId: 'settings', method: 'settings.load' }), /SCOPE/)
  await h.rpc('settings.save', { expectedRevision: 0, options: { max_tokens: 9 } })
  await assert.rejects(h.rpc('settings.save', { expectedRevision: 0, options: { max_tokens: 1 } }), /REVISION/)
  assert.equal((await h.rpc('settings.preview', { body: { model: 'm' } })).body.max_tokens, 9)
  assert.deepEqual(h.saved.value, { max_tokens: 9 }); await h.host.close()
})
test('trusted provenance, protocol fallback, timeout and cancellation preserve routing inputs', async () => {
  const h = harness({ operations: [{ path: 'x', mode: 'set', value: 1, conditions: [{ path: 'protocol', value: 'anthropic' }] }] })
  const event = { type: 'messages', payload: { request: { model: 'm' }, marker: 'preserve' } }
  assert.deepEqual(await h.host.services.hooks.handle(event, {}), { payload: event.payload })
  const result = await h.host.services.hooks.handle(event, { hostDerived: true, protocol: 'messages' }); assert.equal(result.payload.request.x, 1); assert.equal(result.payload.marker, 'preserve')
  const abort = new AbortController(), promise = h.host.middleware.transformRequest({ model: 'm' }, { signal: abort.signal }); abort.abort(); await assert.rejects(promise, /CANCELLED/); await h.host.close()
  const slow = createParamOverrideHostServices({ configuration: { operations: [{ mode: 'regex_replace', path: 'text', from: '(a+)+$', to: '' }] }, workerTimeoutMs: 75 })
  const request = { model: 'm', text: 'a'.repeat(10000) + '!' }, start = Date.now(); assert.deepEqual((await slow.middleware.transformRequest(request)).body, request); assert.ok(Date.now() - start < 1500); await slow.close()
})
test('settings page connects via owner MessagePort and saves JSON without ambient network', async () => {
  const listeners = {}, elements = Object.fromEntries(['settings', 'status', 'save', 'reload', 'preview', 'sample', 'result'].map(id => [id, { value: '{}', disabled: true, addEventListener(type, fn) { this[type] = fn } }]))
  elements.settings.elements = { options: { value: '{}' } }
  const parent = { postMessage() {} }, document = { querySelector(selector) { return elements[selector.slice(1)] } }, window = { parent, addEventListener(type, fn) { listeners[type] = fn } }, h = harness(), channel = new MessageChannel()
  channel.port1.on('message', async message => { try { channel.port1.postMessage({ id: message.id, result: await h.rpc(message.method, message.input) }) } catch { channel.port1.postMessage({ id: message.id, error: true }) } })
  vm.runInNewContext(fs.readFileSync(new URL('../page/page.mjs', import.meta.url), 'utf8'), { window, document, setTimeout, clearTimeout, Map, JSON, Promise, Error })
  listeners.message({ source: parent, data: { type: 'ofm:page:connect' }, ports: [channel.port2] })
  await new Promise(resolve => setTimeout(resolve, 30)); assert.equal(elements.save.disabled, false)
  elements.settings.elements.options.value = '{"temperature":0.1}'; await elements.settings.submit({ preventDefault() {} }); assert.equal(h.saved.value.temperature, 0.1)
  channel.port1.close(); channel.port2.close(); await h.host.close()
})
