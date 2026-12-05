import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import vm from 'node:vm'
import { MessageChannel } from 'node:worker_threads'
import { createUsageTreeHostServices } from '../host.mjs'
import { createPlugin } from '../main.mjs'
import { snapshotOf, DEFAULTS } from '../protocol.mjs'
import * as view from '../page/view.mjs'

const at = Date.UTC(2026, 10, 28, 10)
function totals(extra = {}) { return { calls: 2, errors: 1, tokens: { input: 100, output: 20, total: 120, cacheRead: 30, cacheWrite: 10, unknownCalls: 0 }, costs: [{ currency: 'USD', amount: 0.01 }], unknownCostCalls: 1, ...extra } }
function snapshot() {
  const models = [{ modelId: 'model-a', name: 'Model A', ...totals() }]
  return { asOf: at, timeZone: 'Asia/Hong_Kong', range: { from: at - 3600000, to: at }, totals: totals(), models, providers: [{ providerId: 'fixture-provider', name: 'Fixture provider', totals: totals(), accounts: [{ accountRef: { packageId: 'fixture-package', providerId: 'fixture-provider', accountId: 'account-a' }, label: 'Account A', totals: totals(), models }] }] }
}
function harness(read = async () => snapshot(), settings) {
  const calls = [], host = createUsageTreeHostServices({ usageReadModel: { async query(input, options) { calls.push({ input, options }); return read(input, options) } }, settings })
  return { host, calls, rpc(method = 'usage.query', input = { period: 'today' }, ctx = { owner: true }) { return host.services.pages.rpc({ pageId: 'usage-tree', method, input }, ctx) } }
}
test('API3 sandbox requires trusted host and owner-only RPC refuses forged input and undeclared methods', async () => {
  await assert.rejects(createPlugin({}), /FACTORY_SCOPE/)
  const plugin = await createPlugin({ contract: 'ofm-native-mechanism/1', packageId: 'page-usage-tree' })
  assert.throws(() => plugin.pages['usage-tree']['usage.query'](), /TRUSTED_HOST/)
  const h = harness()
  for (const ctx of [{}, { owner: 'true' }, { owner: false }]) await assert.rejects(h.rpc('usage.query', { period: 'today', owner: true }, ctx), /SCOPE/)
  await assert.rejects(h.host.services.pages.rpc({ pageId: 'other', method: 'usage.query' }, { owner: true }), /SCOPE/)
  await assert.rejects(h.rpc('arbitrary.read', {}), /METHOD/)
  for (const input of [{}, { period: 'all' }, { period: 'today', accountId: 'private' }, null]) await assert.rejects(h.rpc('usage.query', input), /QUERY_INVALID/)
  assert.equal(h.calls.length, 0)
})
test('today, 7d, 30d reach read model and tree projection never exposes credential or request fields', async () => {
  const raw = { ...snapshot(), apiKey: 'fixture-secret', request: 'private prompt' }
  raw.models[0].request = 'private prompt'; raw.models[0].apiKey = 'fixture-secret'
  raw.providers[0].accounts[0].accountRef.apiKey = 'fixture-secret'
  raw.providers[0].accounts[0].credential = 'private-credential'
  const h = harness(async () => raw)
  for (const period of ['today', '7d', '30d']) {
    const result = await h.rpc('usage.query', { period })
    assert.equal(result.period, period); assert.equal(h.calls.at(-1).input.period, period)
    assert.equal(h.calls.at(-1).options.signal instanceof AbortSignal, true)
    assert.equal(result.providers[0].accounts[0].accountRef.accountId, 'account-a')
    assert.doesNotMatch(JSON.stringify(result), /private-credential|fixture-secret|private prompt|apiKey|request/)
  }
  const failed = harness(async () => { throw new Error('private prompt and token=fixture-secret') })
  await assert.rejects(failed.rpc(), { message: 'USAGE_READ_FAILED' })
})
test('duplicate models merge by identity without summing currencies or converting unknown fields to zero', () => {
  const raw = snapshot()
  raw.models.push({ modelId: 'model-a', ...totals({ costs: [{ currency: 'CNY', amount: 2 }], tokens: { ...totals().tokens, input: null } }) })
  const result = snapshotOf(raw, 'today'), model = result.models[0]
  assert.equal(result.models.length, 1); assert.equal(model.totals.calls, 4); assert.equal(model.totals.tokens.input, null)
  assert.deepEqual(model.totals.costs, [{ currency: 'USD', amount: .01 }, { currency: 'CNY', amount: 2 }])
  const words = view.text('en'), formatted = view.costText(model.totals, words)
  assert.match(formatted, /USD 0.01/); assert.match(formatted, /CNY 2/); assert.match(formatted, /2 calls with unknown cost/)
  assert.match(view.costText(totals({ costs: [], unknownCostCalls: null }), words), /Cost unknown/)
  assert.equal(view.tokenCount(model.totals, true), 320); assert.equal(view.tokenCount(model.totals, false), 240)
})
test('projection rejects invalid accounting, duplicate currency, time range and oversized collections', () => {
  for (const change of [raw => { raw.totals.calls = -1 }, raw => { raw.totals.costs[0].amount = Infinity }, raw => { raw.totals.costs.push({ currency: 'USD', amount: 1 }) }, raw => { raw.range.to++ }, raw => { raw.timeZone = 'unknown' }, raw => { raw.models = Array(10001).fill(raw.models[0]) }]) {
    const raw = snapshot(); change(raw); assert.throws(() => snapshotOf(raw, 'today'), /RESULT_INVALID/)
  }
})
test('cost sorting never compares mixed currencies and null fields sort last deterministically', () => {
  const a = { modelId: 'a', totals: totals({ costs: [{ currency: 'USD', amount: 10 }] }) }, b = { modelId: 'b', totals: totals({ costs: [{ currency: 'CNY', amount: 100 }] }) }
  assert.deepEqual(view.sortRows([b, a], { ...DEFAULTS, sort: 'cost' }, ['USD', 'CNY']).map(row => row.modelId), ['a', 'b'])
  assert.deepEqual(view.sortRows([b, a], { ...DEFAULTS, sort: 'cost', currency: 'USD' }, ['USD', 'CNY']).map(row => row.modelId), ['a', 'b'])
  assert.match(view.text('zh-CN').waiting, /宿主/)
})
test('legacy unknown accounts retain provider totals, incomplete models remain explicit, account identities cannot cross providers', () => {
  const raw = snapshot(), provider = raw.providers[0]
  provider.accounts = [{ accountRef: null, label: 'Unknown account', totals: totals(), models: [], modelsIncomplete: true }]
  const result = snapshotOf(raw, 'today')
  assert.equal(result.providers[0].accounts[0].accountRef, null)
  assert.deepEqual(result.providers[0].totals, totals())
  assert.equal(result.providers[0].accounts[0].modelsIncomplete, true)
  const bad = snapshot(); bad.providers[0].accounts[0].accountRef.providerId = 'another-provider'
  assert.throws(() => snapshotOf(bad, 'today'), /RESULT_INVALID/)
  const duplicate = snapshot(); duplicate.providers[0].accounts.push(duplicate.providers[0].accounts[0])
  assert.throws(() => snapshotOf(duplicate, 'today'), /RESULT_INVALID/)
})
test('cancellation, close and timeout terminate pending reads even if the underlying port ignores abort', async () => {
  const h = harness(async () => new Promise(() => {})), controller = new AbortController()
  const promise = h.rpc('usage.query', { period: 'today' }, { owner: true, signal: controller.signal })
  await new Promise(resolve => setImmediate(resolve)); controller.abort()
  await assert.rejects(promise, /CANCELLED/); assert.equal(h.calls[0].options.signal.aborted, true)
  const pending = h.rpc(); await new Promise(resolve => setImmediate(resolve)); await h.host.close()
  await assert.rejects(pending, /USAGE_CLOSED/); await assert.rejects(h.rpc(), /USAGE_CLOSED/)
  const timed = createUsageTreeHostServices({ timeoutMs: 5, usageReadModel: { query: async () => new Promise(() => {}) } })
  const keepAlive = setTimeout(() => {}, 1000)
  try { await assert.rejects(timed.services.pages.rpc({ pageId: 'usage-tree', method: 'usage.query', input: { period: 'today' } }, { owner: true }), /USAGE_TIMEOUT/) }
  finally { clearTimeout(keepAlive); await timed.close() }
})
test('package preferences restore across host reconstruction, reject revision conflicts and disclose unavailable persistence', async () => {
  const saved = { revision: 0, value: null }, settings = { async read() { return structuredClone(saved) }, async compareAndSwap(revision, value) { if (revision !== saved.revision) throw new Error('private-error'); saved.value = value; return { revision: ++saved.revision } } }
  const h = harness(undefined, settings), preferences = { ...DEFAULTS, period: '30d', sort: 'cost', currency: 'CNY', includeCache: false }
  assert.equal((await h.rpc('preferences.load', {})).persistent, true)
  await h.rpc('preferences.save', { expectedRevision: 0, preferences })
  await assert.rejects(h.rpc('preferences.save', { expectedRevision: 0, preferences }), /PREFERENCES_CONFLICT/)
  const restarted = harness(undefined, settings)
  assert.deepEqual((await restarted.rpc('preferences.load', {})).preferences, preferences)
  const absent = harness(); assert.equal((await absent.rpc('preferences.load', {})).persistent, false)
  await assert.rejects(absent.rpc('preferences.save', { expectedRevision: 0, preferences }), /PREFERENCES_UNAVAILABLE/)
})

// Minimal DOM supplies actual page handlers; the transport below is a real
// transferable MessageChannel rather than a replacement for the page RPC.
class Element {
  constructor(tag = '') { this.tag = tag; this.children = []; this.handlers = {}; this.value = ''; this.hidden = false; this.textContent = ''; this.checked = true }
  append(...nodes) { this.children.push(...nodes) }
  replaceChildren(...nodes) { this.children = nodes }
  get firstChild() { return this.children[0] }
  get options() { return this.children }
  addEventListener(type, callback) { this.handlers[type] = callback }
}
async function until(predicate) { for (let i = 0; i < 100; i++) { if (predicate()) return; await new Promise(resolve => setTimeout(resolve, 5)) }; throw new Error('page did not finish') }
test('actual page handshake, refresh, language and period race use the parent MessagePort and dispose on unload', async () => {
  let delayed, calls = 0
  const h = harness(async input => { calls++; if (input.period === '7d') return new Promise(resolve => { delayed = resolve }); return snapshot() })
  const nodes = new Map(), handlers = {}, documentHandlers = {}, sent = []
  const node = id => { if (!nodes.has(id)) nodes.set(id, new Element()); return nodes.get(id) }
  for (const [id, values] of [['period', ['today', '7d', '30d']], ['sort', ['tokens', 'calls', 'cost']]]) { for (const value of values) { const option = new Element(); option.value = value; node(id).append(option) } }
  const parent = { postMessage(value) { sent.push(value) } }, window = { parent, addEventListener(type, callback) { handlers[type] = callback } }
  const document = { documentElement: { lang: 'en' }, hidden: false, getElementById: node, createElement: tag => new Element(tag), addEventListener(type, callback) { documentHandlers[type] = callback } }
  const code = fs.readFileSync(new URL('../page/page.mjs', import.meta.url), 'utf8').replace(/^import[^\n]+\n/, '')
  vm.runInNewContext(code, { ...view, window, document, navigator: { language: 'en' }, Map, Promise, Error, Intl, Date, setTimeout, clearTimeout, setInterval, clearInterval })
  assert.deepEqual(JSON.parse(JSON.stringify(sent)), [{ type: 'ofm:page:ready', packageId: 'page-usage-tree', pageId: 'usage-tree' }])
  const { port1, port2 } = new MessageChannel()
  port1.on('message', async message => { try { port1.postMessage({ id: message.id, result: await h.rpc(message.method, message.input) }) } catch { port1.postMessage({ id: message.id, error: true }) } })
  try {
    handlers.message({ source: {}, data: { type: 'ofm:page:connect' }, ports: [port2] }); assert.equal(calls, 0)
    handlers.message({ source: parent, data: { type: 'ofm:page:connect' }, ports: [port2] })
    await until(() => node('tree').children.length === 1)
    assert.equal(node('tree').children[0].children[0].textContent, 'Fixture provider')
    const branch = node('tree').children[0].children[2]
    assert.equal(branch.children[0].textContent, 'Account A')
    const modelRow = branch.children[2].children[0].children[1].children[0]
    assert.equal(modelRow.children[0].textContent, 'Model A')
    node('expand-all').handlers.click(); assert.equal(node('tree').children[0].open, true)
    node('collapse-all').handlers.click(); assert.equal(node('tree').children[0].open, false)
    node('period').value = '7d'; node('sort').value = 'tokens'; node('include-cache').checked = true; node('period').handlers.change()
    await until(() => typeof delayed === 'function')
    node('period').value = '30d'; node('period').handlers.change()
    await until(() => node('tree').children.length === 1)
    const stale = snapshot(); stale.providers[0].name = 'Stale provider'; delayed(stale)
    await new Promise(resolve => setImmediate(resolve))
    assert.equal(node('tree').children[0].children[0].textContent, 'Fixture provider')
    await node('refresh').handlers.click(); assert.equal(calls, 4)
    assert.match(node('preference-status').textContent, /page only/)
  } finally { handlers.pagehide(); port1.close(); port2.close(); await h.host.close() }
})

test('unknown token accounting remains visible and preference read errors cannot disclose source details', async () => {
  const value = totals(); value.tokens.unknownCalls = 3
  assert.match(view.tokenText(value, true, view.text('en')), /3 calls with unknown tokens/)
  const h = harness(undefined, { async read() { throw new Error('private preference token=fixture-secret') } })
  await assert.rejects(h.rpc('preferences.load', {}), { message: 'USAGE_PREFERENCES_READ_FAILED' })
})
