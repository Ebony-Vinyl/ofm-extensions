import test from 'node:test'
import strictAssert from 'node:assert/strict'
import fs from 'node:fs'
import { assertContract } from '../../../sdk/index.mjs'
import { createPlugin } from '../main.mjs'
import { createUsageTreeHostServices } from '../host.mjs'
import { PACKAGE_ID, PAGE_ID, DEFAULTS, snapshotOf } from '../protocol.mjs'

let assertions = 0
const assert = new Proxy(strictAssert, { get(target, key) {
  const value = target[key]
  return typeof value === 'function' ? (...args) => { assertions++; return value(...args) } : value
} })
test.after(() => console.log(`contract assert calls: ${assertions}`))
const json = file => JSON.parse(fs.readFileSync(new URL('../' + file, import.meta.url), 'utf8'))
const manifest = json('ofm-plugin.json')
const scope = { contract: 'ofm-native-mechanism/1', packageId: PACKAGE_ID, version: '0.1.0' }
const totals = () => ({ calls: 2, errors: 1, tokens: { input: null, output: 20, total: 120, cacheRead: 30, cacheWrite: 10, unknownCalls: 1 }, costs: [{ currency: 'USD', amount: 0.01 }, { currency: 'CNY', amount: 2 }], unknownCostCalls: 1 })
function snapshot() {
  const models = [{ modelId: 'model-a', name: 'Model A', totals: totals() }]
  return { asOf: 1000, timeZone: 'UTC', range: { from: 0, to: 1000 }, totals: totals(), models, providers: [{ providerId: 'fixture-provider', name: 'Fixture provider', totals: totals(), accounts: [{ accountRef: { packageId: 'fixture-package', providerId: 'fixture-provider', accountId: 'one' }, label: 'Account One', totals: totals(), models, modelsIncomplete: false }] }] }
}
const rpc = (host, method, input = {}, ctx = { owner: true }) => host.services.pages.rpc({ pageId: PAGE_ID, method, input }, ctx)

test('ManifestV3 declares the expected page identity and scoped usage requirement', () => {
  assert.doesNotThrow(() => assertContract('ManifestV3', manifest))
  assert.deepEqual([manifest.id, manifest.version, manifest.kind], ['page-usage-tree', '0.1.0', 'page'])
  assert.equal(manifest.id, PACKAGE_ID)
  assert.ok(manifest.requires.includes('usage.read'))
  assert.equal(manifest.extensions.usageReadScope, 'account-tree')
})

test('factory rejects a foreign package and incompatible contract with the scope error', async () => {
  await assert.rejects(createPlugin({ ...scope, packageId: 'foreign-package' }), { message: 'USAGE_FACTORY_SCOPE' })
  await assert.rejects(createPlugin({ ...scope, contract: 'unsupported/1' }), { message: 'USAGE_FACTORY_SCOPE' })
})

test('factory rejects a mismatched version with the scope error', async () => {
  await assert.rejects(createPlugin({ ...scope, version: '9.9.9' }), { message: 'USAGE_FACTORY_SCOPE' })
})

test('declared page ids and RPC method sets exactly match factory registrations', async () => {
  const plugin = await createPlugin(scope)
  assert.deepEqual(Object.keys(plugin.pages).sort(), manifest.contributes.pages.map(row => row.id).sort())
  assert.equal(manifest.contributes.pages[0].id, PAGE_ID)
  for (const page of manifest.contributes.pages) {
    assert.deepEqual(Object.keys(plugin.pages[page.id]).sort(), [...page.rpcMethods].sort())
    for (const method of page.rpcMethods) assert.throws(() => plugin.pages[page.id][method]({}), { message: 'USAGE_TRUSTED_HOST_SERVICE_REQUIRED' })
  }
})

test('page HTML and all referenced CSS/modules exist, are packaged and obey the declared CSP', () => {
  const build = json('ofm-build.json'), page = manifest.contributes.pages[0]
  assert.equal(page.entry, 'page/index.html')
  assert.deepEqual(page.csp.connectSrc, ["'none'"])
  assert.deepEqual(page.csp.scriptSrc, ["'self'"])
  assert.deepEqual(manifest.permissions.network, [])
  const entry = new URL('../' + page.entry, import.meta.url), pageRoot = new URL('./', entry)
  assert.ok(fs.statSync(entry).isFile())
  const html = fs.readFileSync(entry, 'utf8')
  const assets = [...html.matchAll(/(?:href|src)\s*=\s*["']([^"']+\.(?:css|m?js)(?:[?#][^"']*)?)["']/g)].map(match => new URL(match[1], entry))
  assert.ok(assets.some(url => url.pathname.endsWith('.css')))
  assert.ok(assets.some(url => /\.m?js$/.test(url.pathname)))
  const seen = new Set()
  function visit(url) {
    if (seen.has(url.href)) return
    seen.add(url.href)
    assert.ok(url.href.startsWith(pageRoot.href), 'page asset stays inside page/')
    assert.ok(fs.statSync(url).isFile(), url.href)
    const relative = 'page/' + decodeURIComponent(url.pathname.slice(pageRoot.pathname.length))
    assert.ok(build.files.includes(relative), relative)
    assert.ok(manifest.files.includes(relative), relative)
    if (/\.m?js$/.test(url.pathname)) for (const match of fs.readFileSync(url, 'utf8').matchAll(/\b(?:from\s*|import\s*)["'](\.[^"']+\.(?:m?js|css))["']/g)) visit(new URL(match[1], url))
  }
  for (const asset of assets) visit(asset)
})

test('every build entry is a real file and the contract test is packaged', () => {
  const build = json('ofm-build.json')
  assert.equal(build.schemaVersion, 1)
  assert.ok(build.files.includes('tests/contract.test.mjs'))
  assert.equal(new Set(build.files).size, build.files.length)
  for (const file of build.files) assert.ok(fs.statSync(new URL('../' + file, import.meta.url)).isFile(), file)
})

test('usage.query projects each supported period with exact scoped identities but no secrets', async t => {
  const calls = [], raw = { ...snapshot(), apiKey: 'fixture-secret', request: 'private prompt' }
  raw.providers[0].accounts[0].accountRef.apiKey = 'fixture-secret'
  raw.providers[0].accounts[0].credential = 'private-credential'
  raw.models[0].request = 'private prompt'
  const host = createUsageTreeHostServices({ usageReadModel: { async query(input, options) { calls.push({ input, options }); return raw } } }); t.after(() => host.close())
  for (const period of ['today', '7d', '30d']) {
    const result = await rpc(host, 'usage.query', { period })
    assert.deepEqual(result, { period, ...snapshot() })
    assert.deepEqual(calls.at(-1).input, { period })
    assert.ok(calls.at(-1).options.signal instanceof AbortSignal)
    assert.doesNotMatch(JSON.stringify(result), /fixture-secret|private-credential|private prompt|apiKey|credential|request/)
  }
})

test('unknown accounts and incomplete models remain explicit; cross-provider identities are rejected', () => {
  const raw = snapshot()
  raw.providers[0].accounts = [{ accountRef: null, label: 'Unknown account', totals: totals(), models: [] }]
  const result = snapshotOf(raw, 'today')
  assert.deepEqual(result.providers[0].accounts, [{ accountRef: null, label: 'Unknown account', totals: totals(), models: [], modelsIncomplete: true }])
  assert.deepEqual(result.providers[0].totals, totals())
  assert.equal(result.totals.tokens.input, null)
  const invalid = snapshot(); invalid.providers[0].accounts[0].accountRef.providerId = 'another-provider'
  assert.throws(() => snapshotOf(invalid, 'today'), { message: 'USAGE_RESULT_INVALID' })
})

test('preferences methods persist normalized settings and reject stale revisions', async t => {
  const saved = { revision: 0, value: null }
  const settings = { async read() { return structuredClone(saved) }, async compareAndSwap(expected, value) { if (expected !== saved.revision) throw new Error('fixture conflict'); saved.value = structuredClone(value); return { revision: ++saved.revision } } }
  const host = createUsageTreeHostServices({ settings }); t.after(() => host.close())
  assert.deepEqual(await rpc(host, 'preferences.load'), { revision: 0, preferences: DEFAULTS, persistent: true })
  const preferences = { period: '30d', sort: 'cost', currency: 'CNY', includeCache: false }
  assert.deepEqual(await rpc(host, 'preferences.save', { expectedRevision: 0, preferences }), { revision: 1, preferences, persistent: true })
  await assert.rejects(rpc(host, 'preferences.save', { expectedRevision: 0, preferences }), { message: 'USAGE_PREFERENCES_CONFLICT' })
  const restarted = createUsageTreeHostServices({ settings }); t.after(() => restarted.close())
  assert.deepEqual(await rpc(restarted, 'preferences.load'), { revision: 1, preferences, persistent: true })
})

test('owner scope, undeclared methods and parameter injection are rejected before reading data', async t => {
  let calls = 0
  const host = createUsageTreeHostServices({ usageReadModel: { async query() { calls++; return snapshot() } } }); t.after(() => host.close())
  await assert.rejects(rpc(host, 'usage.query', { period: 'today' }, {}), { message: 'USAGE_PAGE_SCOPE_DENIED' })
  await assert.rejects(host.services.pages.rpc({ pageId: 'foreign', method: 'usage.query', input: { period: 'today' } }, { owner: true }), { message: 'USAGE_PAGE_SCOPE_DENIED' })
  await assert.rejects(rpc(host, 'arbitrary.read'), { message: 'USAGE_PAGE_METHOD_DENIED' })
  for (const input of [{ period: 'all' }, { period: 'today', apiKey: 'injected' }, { period: 'today', accountId: 'private' }]) await assert.rejects(rpc(host, 'usage.query', input), { message: 'USAGE_QUERY_INVALID' })
  assert.equal(calls, 0)
})

test('missing read/persistence ports and malformed or failed upstream data report sanitized errors', async t => {
  const absent = createUsageTreeHostServices(); t.after(() => absent.close())
  await assert.rejects(rpc(absent, 'usage.query', { period: 'today' }), { message: 'USAGE_READ_MODEL_UNAVAILABLE' })
  assert.deepEqual(await rpc(absent, 'preferences.load'), { revision: 0, preferences: DEFAULTS, persistent: false })
  await assert.rejects(rpc(absent, 'preferences.save', { expectedRevision: 0, preferences: DEFAULTS }), { message: 'USAGE_PREFERENCES_UNAVAILABLE' })
  const invalid = createUsageTreeHostServices({ usageReadModel: { async query() { const raw = snapshot(); raw.totals.calls = -1; return raw } } }); t.after(() => invalid.close())
  await assert.rejects(rpc(invalid, 'usage.query', { period: 'today' }), { message: 'USAGE_RESULT_INVALID' })
  const broken = createUsageTreeHostServices({ usageReadModel: { async query() { throw new Error('private credential and request') } } }); t.after(() => broken.close())
  await assert.rejects(rpc(broken, 'usage.query', { period: 'today' }), { message: 'USAGE_READ_FAILED' })
})

test('AbortSignal cancels an in-flight query and close rejects later RPC calls', async t => {
  let signal, started
  const begun = new Promise(resolve => { started = resolve })
  const host = createUsageTreeHostServices({ usageReadModel: { query(_input, options) { signal = options.signal; started(); return new Promise(() => {}) } } }); t.after(() => host.close())
  const controller = new AbortController()
  const pending = rpc(host, 'usage.query', { period: 'today' }, { owner: true, signal: controller.signal })
  const rejected = assert.rejects(pending, { message: 'CANCELLED' })
  await begun; controller.abort(); await rejected
  assert.equal(signal.aborted, true)
  await host.close()
  await assert.rejects(rpc(host, 'preferences.load'), { message: 'USAGE_CLOSED' })
})
