import test from 'node:test'
import strictAssert from 'node:assert/strict'
import fs from 'node:fs'
import { assertContract } from '../../../sdk/index.mjs'
import { createPlugin } from '../main.mjs'
import { createParamOverrideHostServices } from '../host.mjs'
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

test('ManifestV3 declares the expected enhancement identity', () => {
  assert.doesNotThrow(() => assertContract('ManifestV3', manifest))
  assert.deepEqual([manifest.id, manifest.version, manifest.kind], ['middleware-param-override', '0.1.0', 'enhancement'])
  assert.equal(manifest.id, ID)
  assert.equal(manifest.version, VERSION)
})

test('factory rejects a foreign package and incompatible contract with the scope error', async () => {
  await assert.rejects(createPlugin({ ...scope, packageId: 'foreign-package' }), { message: 'PARAM_FACTORY_SCOPE' })
  await assert.rejects(createPlugin({ ...scope, contract: 'unsupported/1' }), { message: 'PARAM_FACTORY_SCOPE' })
})

test('factory rejects a mismatched version with the scope error', async () => {
  await assert.rejects(createPlugin({ ...scope, version: '9.9.9' }), { message: 'PARAM_FACTORY_SCOPE' })
})

test('declared hook ids/events and page methods exactly match factory registrations', async () => {
  const plugin = await createPlugin(scope)
  assert.deepEqual(Object.fromEntries(manifest.contributes.hooks.map(row => [row.id, row.event])), { rewrite: 'messages' })
  assert.deepEqual(Object.keys(plugin.hooks).sort(), manifest.contributes.hooks.map(row => row.id).sort())
  assert.throws(() => plugin.hooks.rewrite.handle({ type: 'messages', payload: { model: 'fixture' } }), { message: 'PARAM_TRUSTED_HOST_SERVICE_REQUIRED' })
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

for (const row of cases) test('source contract: ' + row.name, async t => {
  const host = createParamOverrideHostServices({ configuration: row.options, workerTimeoutMs: 2000 }); t.after(() => host.close())
  if (!row.request) {
    assert.deepEqual(await host.services.hooks.handle({ type: 'response', payload: row.response }, { hostDerived: true }), { payload: row.response })
    for (const frame of row.events) assert.deepEqual(await host.services.hooks.handle({ type: 'response', payload: frame }, { hostDerived: true, phase: 'stream' }), { payload: frame })
    return
  }
  const body = structuredClone(row.request), original = structuredClone(body)
  let rejected
  const result = await host.services.hooks.handle({ type: 'messages', payload: body }, { ...row.ctx, hostDerived: true, reject(value) { rejected = value } })
  assert.deepEqual(body, original, 'caller body is immutable')
  if (row.reject) {
    assert.equal(result.cancel, true)
    assert.deepEqual(result.payload, original)
    assert.equal(rejected.status, row.reject.status)
    assert.ok(rejected.message.includes(row.reject.message))
  } else {
    assert.deepEqual(result, { payload: row.expect_request ?? original })
    assert.equal(rejected, undefined)
  }
})

test('nested request transformation preserves its envelope and refuses untrusted provenance', async t => {
  const host = createParamOverrideHostServices({ configuration: { temperature: 0.2 }, workerTimeoutMs: 2000 }); t.after(() => host.close())
  const payload = { request: { model: 'fixture', temperature: 1 }, marker: 'preserve' }
  assert.deepEqual(await host.services.hooks.handle({ type: 'messages', payload }, {}), { payload })
  assert.deepEqual(await host.services.hooks.handle({ type: 'messages', payload }, { hostDerived: true }), { payload: { request: { model: 'fixture', temperature: 0.2 }, marker: 'preserve' } })
  assert.equal(payload.request.temperature, 1)
  await assert.rejects(host.services.hooks.handle({ type: 'messages', payload }, { hostDerived: true, signal: AbortSignal.abort() }), { code: 'CANCELLED' })
})

test('unsafe rules, missing settings ports and closed workers have precise errors', async t => {
  for (const path of ['__proto__.polluted', 'nested.constructor.prototype.polluted']) assert.throws(() => optionsOf({ operations: [{ mode: 'set', path, value: true }] }), { code: 'PARAM_PATH_UNSAFE' })
  assert.throws(() => optionsOf({ operations: [{ mode: 'return_error', value: { status: 200 } }] }), { code: 'PARAM_REJECTION_STATUS_INVALID' })
  assert.throws(() => createParamOverrideHostServices({ workerTimeoutMs: 0 }), { code: 'PARAM_WORKER_BUDGET_INVALID' })
  const host = createParamOverrideHostServices(); t.after(() => host.close())
  await assert.rejects(host.services.pages.rpc({ pageId: 'settings', method: 'settings.save', input: { expectedRevision: 0, options: {} } }, { owner: true }), { code: 'PARAM_SETTINGS_PORT_UNAVAILABLE' })
  await assert.rejects(host.services.pages.rpc({ pageId: 'settings', method: 'settings.load' }), { code: 'PARAM_PAGE_SCOPE_DENIED' })
  await host.close()
  await assert.rejects(host.middleware.transformRequest({ model: 'fixture' }), { code: 'PARAM_CLOSED' })
  assert.equal({}.polluted, undefined)
})
