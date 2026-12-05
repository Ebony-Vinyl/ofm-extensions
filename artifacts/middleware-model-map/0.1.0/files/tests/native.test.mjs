import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import vm from 'node:vm'
import { MessageChannel } from 'node:worker_threads'
import { createModelMapHostServices } from '../host.mjs'
import { optionsOf } from '../protocol.mjs'
const owner = { owner: true }, cases = JSON.parse(fs.readFileSync(new URL('./source-cases.json', import.meta.url)))
const context = (requestId = 'request', extra = {}) => ({ hostDerived: true, phase: 'request', requestId, sessionId: 'session', origin: 'local', protocol: 'chat', ...extra })
function harness(configuration = {}, restored = null) {
  const saved = { revision: 0, value: restored }, host = createModelMapHostServices({ configuration, settings: { async read() { return structuredClone(saved) }, async compareAndSwap(revision, value) { if (revision !== saved.revision) throw new Error('REVISION_CONFLICT'); saved.value = structuredClone(value); return { revision: ++saved.revision } } } })
  const handle = (type, payload, ctx = context()) => host.services.hooks.handle({ type, payload }, ctx)
  return { host, saved, handle, rpc: (method, input) => host.services.pages.rpc({ pageId: 'settings', method, input }, owner) }
}
test('retained model-map source cases preserve exact, flat, chain, cycle, pattern and protocol behavior', async t => {
  for (const [index, row] of cases.entries()) {
    const h = harness(row.options); t.after(() => h.host.close())
    const body = structuredClone(row.request), original = structuredClone(body), ctx = context('source-' + index, row.ctx)
    const result = await h.handle('messages', body, ctx)
    assert.deepEqual(result.payload, row.expect_request ?? body, row.name); assert.deepEqual(body, original, row.name)
    for (const [sequence, frame] of (row.events ?? []).entries()) {
      const executeEvent = { type: 'start', requestId: ctx.requestId, sequence, payload: frame.data }
      const result = await h.handle('response', { executeEvent }, { ...ctx, phase: 'stream' })
      assert.deepEqual(result.payload.executeEvent.payload, row.expect_events?.[sequence] ?? frame.data, row.name)
      assert.equal(result.payload.executeEvent.requestId, ctx.requestId); assert.equal(result.payload.executeEvent.sequence, sequence)
    }
    if (row.response) {
      const result = await h.handle('response', { response: row.response, marker: true }, { ...ctx, phase: 'response' })
      assert.deepEqual(result.payload.response, row.expect_response ?? row.response, row.name); assert.equal(result.payload.marker, true)
    }
    await h.handle('response', {}, { ...ctx, phase: 'cleanup' })
  }
})
test('private restore state is isolated and configuration snapshots last until request cleanup', async () => {
  const h = harness({ mapping: { fast: 'real', slow: 'other' } })
  await Promise.all([h.handle('messages', { model: 'fast' }, context('one')), h.handle('messages', { model: 'slow' }, context('two'))])
  await h.rpc('settings.save', { expectedRevision: 0, options: { mapping: { fast: 'changed' }, keep_upstream_name: true } })
  const reply = { model: 'real' }
  assert.equal((await h.handle('response', reply, context('one', { phase: 'response' }))).payload.model, 'fast')
  assert.equal((await h.handle('response', reply, context('two', { phase: 'response' }))).payload.model, 'slow')
  assert.equal((await h.handle('response', reply, context('one', { phase: 'response', origin: 'gateway-key' }))).payload.model, 'real')
  assert.equal((await h.handle('response', reply, context('one', { phase: 'response', status: 403 }))).payload.model, 'real')
  const finish = { type: 'finish', requestId: 'one', sequence: 9, reason: 'stop', result: { requestId: 'one', accountRef: { packageId: 'p', providerId: 'p', accountId: 'a' }, kind: 'chat', output: { model: 'real' } } }
  const output = await h.handle('response', { executeEvent: finish }, context('one', { phase: 'stream' })); assert.equal(output.payload.executeEvent.result.output.model, 'fast'); assert.deepEqual(output.payload.executeEvent.result.accountRef, finish.result.accountRef)
  await h.handle('response', {}, context('one', { phase: 'cleanup' })); assert.deepEqual((await h.handle('response', reply, context('one', { phase: 'response' }))).payload, reply)
  await h.host.close()
})
test('cleanup wins an in-flight mapping and duplicate ids cannot overwrite restoration state', async () => {
  const h = harness({ mapping: { a: 'b', c: 'd' } }), first = h.handle('messages', { model: 'a' })
  assert.equal((await h.handle('messages', { model: 'c' })).payload.model, 'c')
  await first; assert.equal((await h.handle('messages', { model: 'c' })).payload.model, 'c')
  assert.equal((await h.handle('response', { model: 'b' }, context('request', { phase: 'response' }))).payload.model, 'a')
  const pending = h.handle('messages', { model: 'a' }, context('cleanup-race'))
  await h.handle('response', {}, context('cleanup-race', { phase: 'cleanup' })); assert.equal((await pending).payload.model, 'a')
  assert.equal((await h.handle('response', { model: 'b' }, context('cleanup-race', { phase: 'response' }))).payload.model, 'b')
  assert.equal((await h.handle('messages', { model: 'a' }, { hostDerived: true })).payload.model, 'a')
  await h.host.close()
})
test('mapping validation, own-key rules, bounded regex and cancellation retain the original request', async () => {
  assert.throws(() => optionsOf({ mapping: { '/[/': 'x' } }), /REGEX/)
  assert.throws(() => optionsOf({ mapping: { a: 'bad\nmodel' } }), /INVALID/)
  assert.throws(() => optionsOf({ keep_upstream_name: 'yes' }), /INVALID/)
  const magic = harness(JSON.parse('{"mapping":{"__proto__":"safe","constructor":"also-safe"}}'))
  assert.equal((await magic.host.middleware.transformRequest({ model: '__proto__' })).body.model, 'safe'); await magic.host.close()
  const slow = createModelMapHostServices({ configuration: { mapping: { '/(a+)+$/': 'x' } }, workerTimeoutMs: 75 }), body = { model: 'a'.repeat(1000) + '!' }, start = Date.now()
  assert.deepEqual((await slow.middleware.transformRequest(body)).body, body); assert.ok(Date.now() - start < 1500)
  const abort = new AbortController(), promise = slow.middleware.transformRequest(body, { signal: abort.signal }); abort.abort(); await assert.rejects(promise, /CANCELLED/); await slow.close()
})
test('owner page CAS settings restore during initialization and preview uses saved mappings', async () => {
  const h = harness({}, { a: 'b' }); await h.host.initialize()
  await assert.rejects(h.host.services.pages.rpc({ pageId: 'settings', method: 'settings.load' }), /SCOPE/)
  assert.equal((await h.rpc('settings.preview', { model: 'a' })).target, 'b')
  await h.rpc('settings.save', { expectedRevision: 0, options: { mapping: { a: 'c' }, keep_upstream_name: true } })
  await assert.rejects(h.rpc('settings.save', { expectedRevision: 0, options: {} }), /REVISION/)
  const preview = await h.rpc('settings.preview', { model: 'a' }); assert.equal(preview.target, 'c'); assert.equal(preview.replyModel, 'c'); await h.host.close()
})
test('model-map owner MessagePort page validates and persists a real JSON form save', async () => {
  const listeners = {}, elements = Object.fromEntries(['settings', 'status', 'save', 'reload', 'preview', 'sample', 'result'].map(id => [id, { value: 'a', disabled: true, addEventListener(type, fn) { this[type] = fn } }]))
  elements.settings.elements = { options: { value: '{}' } }
  const parent = { postMessage() {} }, document = { querySelector(selector) { return elements[selector.slice(1)] } }, window = { parent, addEventListener(type, fn) { listeners[type] = fn } }, h = harness(), channel = new MessageChannel()
  channel.port1.on('message', async message => { try { channel.port1.postMessage({ id: message.id, result: await h.rpc(message.method, message.input) }) } catch { channel.port1.postMessage({ id: message.id, error: true }) } })
  vm.runInNewContext(fs.readFileSync(new URL('../page/page.mjs', import.meta.url), 'utf8'), { window, document, setTimeout, clearTimeout, Map, JSON, Promise, Error })
  listeners.message({ source: parent, data: { type: 'ofm:page:connect' }, ports: [channel.port2] }); await new Promise(resolve => setTimeout(resolve, 30)); assert.equal(elements.save.disabled, false)
  elements.settings.elements.options.value = '{"mapping":{"a":"b"}}'; await elements.settings.submit({ preventDefault() {} }); assert.equal(h.saved.value.mapping.a, 'b')
  await elements.preview.click(); assert.match(elements.result.textContent, /"target": "b"/)
  channel.port1.close(); channel.port2.close(); await h.host.close()
})
