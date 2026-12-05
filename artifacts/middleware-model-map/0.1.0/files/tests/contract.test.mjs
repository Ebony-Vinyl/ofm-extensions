import test from 'node:test'
import strictAssert from 'node:assert/strict'
import fs from 'node:fs'
import { assertContract } from '../../../sdk/index.mjs'
import { createPlugin } from '../main.mjs'
import { createModelMapHostServices } from '../host.mjs'
import { ID, VERSION, optionsOf } from '../protocol.mjs'

let assertions = 0
const assert = new Proxy(strictAssert, { get(target, key) {
  const value = target[key]
  return typeof value === 'function' ? (...args) => { assertions++; return value(...args) } : value
} })
test.after(() => console.log(`contract assert calls: ${assertions}`))
const json = file => JSON.parse(fs.readFileSync(new URL('../' + file, import.meta.url), 'utf8'))
const manifest = json('ofm-plugin.json'), cases = json('tests/source-cases.json')
const scope = { contract: 'ofm-native-mechanism/1', packageId: ID, version: VERSION }
const context = (requestId = 'request', extra = {}) => ({ hostDerived: true, origin: 'local', sessionId: 'session', requestId, protocol: 'chat', phase: 'request', ...extra })

test('ManifestV3 declares the expected enhancement identity', () => {
  assert.doesNotThrow(() => assertContract('ManifestV3', manifest))
  assert.deepEqual([manifest.id, manifest.version, manifest.kind], ['middleware-model-map', '0.1.0', 'enhancement'])
  assert.equal(manifest.id, ID)
  assert.equal(manifest.version, VERSION)
})

test('factory rejects a foreign package and incompatible contract with the scope error', async () => {
  await assert.rejects(createPlugin({ ...scope, packageId: 'foreign-package' }), { message: 'MODEL_MAP_FACTORY_SCOPE' })
  await assert.rejects(createPlugin({ ...scope, contract: 'unsupported/1' }), { message: 'MODEL_MAP_FACTORY_SCOPE' })
})

test('factory rejects a mismatched version with the scope error', async () => {
  await assert.rejects(createPlugin({ ...scope, version: '9.9.9' }), { message: 'MODEL_MAP_FACTORY_SCOPE' })
})

test('declared hook ids/events and page methods exactly match factory registrations', async () => {
  const plugin = await createPlugin(scope)
  assert.deepEqual(Object.fromEntries(manifest.contributes.hooks.map(row => [row.id, row.event])), { redirect: 'messages', restore: 'response' })
  assert.deepEqual(Object.keys(plugin.hooks).sort(), manifest.contributes.hooks.map(row => row.id).sort())
  for (const hook of manifest.contributes.hooks) assert.throws(() => plugin.hooks[hook.id].handle({ type: hook.event, payload: {} }), { message: 'MODEL_MAP_TRUSTED_HOST_SERVICE_REQUIRED' })
  assert.deepEqual(Object.keys(plugin.pages), manifest.contributes.pages.map(row => row.id))
  for (const page of manifest.contributes.pages) assert.deepEqual(Object.keys(plugin.pages[page.id]).sort(), [...page.rpcMethods].sort())
})

test('every build entry is a real file and the contract test is packaged', () => {
  const build = json('ofm-build.json')
  assert.equal(build.schemaVersion, 1)
  assert.ok(build.files.includes('tests/contract.test.mjs'))
  assert.equal(new Set(build.files).size, build.files.length)
  for (const file of build.files) assert.ok(fs.statSync(new URL('../' + file, import.meta.url)).isFile(), file)
})

for (const [index, row] of cases.entries()) test('source contract: ' + row.name, async t => {
  const host = createModelMapHostServices({ configuration: row.options, workerTimeoutMs: 2000 }); t.after(() => host.close())
  const ctx = context('source-' + index, row.ctx), body = structuredClone(row.request), original = structuredClone(body)
  const handle = (type, payload, extra = {}) => host.services.hooks.handle({ type, payload }, { ...ctx, ...extra })
  assert.deepEqual(await handle('messages', body), { payload: row.expect_request ?? original })
  assert.deepEqual(body, original)
  for (const [sequence, frame] of (row.events ?? []).entries()) {
    const executeEvent = { type: 'start', requestId: ctx.requestId, sequence, payload: frame.data }
    assert.deepEqual(await handle('response', { executeEvent }, { phase: 'stream' }), { payload: { executeEvent: { ...executeEvent, payload: row.expect_events?.[sequence] ?? frame.data } } })
  }
  if (row.response) assert.deepEqual(await handle('response', { response: row.response, marker: true }, { phase: 'response' }), { payload: { response: row.expect_response ?? row.response, marker: true } })
  assert.deepEqual(await handle('response', {}, { phase: 'cleanup' }), { payload: {} })
})

test('restoration isolates request scope, leaves error responses unchanged and cleans private state', async t => {
  const host = createModelMapHostServices({ configuration: { mapping: { fast: 'real' } }, workerTimeoutMs: 2000 }); t.after(() => host.close())
  const handle = (type, payload, extra = {}) => host.services.hooks.handle({ type, payload }, context('isolated', extra))
  const request = { request: { model: 'fast' }, marker: 'preserve' }
  assert.deepEqual(await handle('messages', request), { payload: { request: { model: 'real' }, marker: 'preserve' } })
  const response = { response: { model: 'real', error: { message: 'denied' } } }
  assert.deepEqual(await handle('response', response, { phase: 'response', status: 403 }), { payload: response })
  assert.deepEqual(await handle('response', { model: 'real' }, { origin: 'remote' }), { payload: { model: 'real' } })
  assert.deepEqual(await handle('response', { model: 'real' }, { phase: 'response' }), { payload: { model: 'fast' } })
  const finish = { type: 'finish', requestId: 'isolated', sequence: 3, result: { output: { model: 'real' }, accountRef: { packageId: 'fixture', providerId: 'fixture', accountId: 'one' } } }
  assert.deepEqual(await handle('response', { executeEvent: finish }, { phase: 'stream' }), { payload: { executeEvent: { ...finish, result: { ...finish.result, output: { model: 'fast' } } } } })
  await handle('response', {}, { phase: 'cleanup' })
  assert.deepEqual(await handle('response', { model: 'real' }, { phase: 'response' }), { payload: { model: 'real' } })
})

test('missing request ids/untrusted callers cannot map and cancellation rejects explicitly', async t => {
  const host = createModelMapHostServices({ configuration: { mapping: { fast: 'real' } } }); t.after(() => host.close())
  const event = { type: 'messages', payload: { model: 'fast' } }
  assert.deepEqual(await host.services.hooks.handle(event, { hostDerived: true }), { payload: event.payload })
  assert.deepEqual(await host.services.hooks.handle(event, context('untrusted', { hostDerived: false })), { payload: event.payload })
  await assert.rejects(host.services.hooks.handle(event, context('cancelled', { signal: AbortSignal.abort() })), { code: 'CANCELLED' })
})

test('invalid mapping rules and unavailable settings ports fail with precise codes', async t => {
  assert.throws(() => optionsOf({ mapping: { '/[/': 'target' } }), { code: 'MODEL_MAP_REGEX_INVALID' })
  assert.throws(() => optionsOf({ mapping: { fast: 'bad\nmodel' } }), { code: 'MODEL_MAP_RULE_INVALID' })
  assert.throws(() => createModelMapHostServices({ workerTimeoutMs: 0 }), { code: 'MODEL_MAP_WORKER_BUDGET_INVALID' })
  const host = createModelMapHostServices(); t.after(() => host.close())
  await assert.rejects(host.services.pages.rpc({ pageId: 'settings', method: 'settings.save', input: { expectedRevision: 0, options: {} } }, { owner: true }), { code: 'MODEL_MAP_SETTINGS_PORT_UNAVAILABLE' })
  await assert.rejects(host.services.pages.rpc({ pageId: 'settings', method: 'settings.load' }), { code: 'MODEL_MAP_PAGE_SCOPE_DENIED' })
  await host.close()
  await assert.rejects(host.middleware.transformRequest({ model: 'fast' }), { code: 'MODEL_MAP_CLOSED' })
})
