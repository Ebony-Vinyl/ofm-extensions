import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { assertContract } from '../../../../dsh-our-free-model/packages/plugin-sdk/src/index.mjs'
import { createPlugin } from '../main.mjs'
import { createSearchMixHostServices } from '../host.mjs'
import { ID, VERSION, TOOL, toolPlan, parseSources } from '../protocol.mjs'

const manifest = JSON.parse(readFileSync(new URL('../ofm-plugin.json', import.meta.url), 'utf8'))
const identity = { contract: 'ofm-native-mechanism/1', packageId: ID, version: VERSION }
const signal = new AbortController().signal
function harness(requestJson = async () => ({ results: [] }), sources = 'tavily=key-one+brave=key-two') {
  return createSearchMixHostServices({ configuration: { sources }, transport: { requestJson } })
}

test('manifest is valid schema 3 and declares exactly the tool package identity', () => {
  assertContract('ManifestV3', manifest)
  assert.equal(manifest.id, ID); assert.equal(manifest.version, VERSION); assert.equal(manifest.kind, 'tool')
  assert.deepEqual(manifest.contributes.tools, [TOOL])
  assertContract('ToolDescriptor', TOOL)
})
test('createPlugin checks package, version and contract and registers the declared tool', async () => {
  const plugin = await createPlugin(identity)
  assert.deepEqual(Object.keys(plugin.tools), ['search'])
  assert.equal(typeof plugin.tools.search.call, 'function')
  await assert.rejects(createPlugin({ ...identity, packageId: 'wrong' }), { code: 'SEARCH_MIX_FACTORY_SCOPE' })
  await assert.rejects(createPlugin({ ...identity, version: '9.9.9' }), { code: 'SEARCH_MIX_FACTORY_SCOPE' })
  await assert.rejects(createPlugin({ ...identity, contract: 'wrong' }), { code: 'SEARCH_MIX_FACTORY_SCOPE' })
})
test('tool descriptor and runtime schema stay identical and search options are bounded', () => {
  assert.deepEqual(TOOL.inputSchema, manifest.contributes.tools[0].inputSchema)
  assert.deepEqual(toolPlan({ query: '  cats  ', maxResults: 4 }), { query: 'cats', count: 4 })
  for (const value of [{}, { query: '' }, { query: 'x', url: 'https://evil.test' }, { query: 'x', apiKey: 'secret' }, { query: 'x', maxResults: 21 }]) assert.throws(() => toolPlan(value), { code: 'SEARCH_MIX_INPUT_INVALID' })
})
test('source syntax requires two supported sources and keeps keys out of input', () => {
  assert.deepEqual(parseSources('tavily=one+brave=two').map(row => row.vendor), ['tavily', 'brave'])
  assert.throws(() => parseSources('tavily=one'), { code: 'SEARCH_MIX_SOURCES_INVALID' })
  assert.throws(() => parseSources('tavily=one+unknown=two'), { code: 'SEARCH_MIX_SOURCES_INVALID' })
})
test('valid search calls use host transport, merge duplicates and parse source responses', async () => {
  const seen = []
  const host = harness(async (request, options) => {
    seen.push({ request, options })
    if (request.url.includes('tavily')) return { results: [{ title: 'A', url: 'https://example.test/a', content: 'from tavily' }] }
    return { web: { results: [{ title: 'A alt', url: 'https://www.example.test/a/', description: 'richer' }, { title: 'B', url: 'https://example.test/b', description: 'second' }] } }
  })
  const result = await host.services.tools.call({ toolId: 'search', input: { query: 'cats', maxResults: 5 } }, { signal })
  assert.equal(seen.length, 2)
  assert.deepEqual(seen.map(row => row.request.method).sort(), ['GET', 'POST'])
  assert.deepEqual(result.map(row => row.url), ['https://example.test/a', 'https://example.test/b'])
  assert.equal(result[0].text, 'from tavily')
  assert.equal(seen.every(row => row.options.signal === signal), true)
})
test('host rejects missing transport and malformed or empty upstream JSON', async () => {
  const noPort = createSearchMixHostServices({ configuration: { sources: 'tavily=a+brave=b' } })
  await assert.rejects(noPort.services.tools.call({ toolId: 'search', input: { query: 'x' } }, { signal }), { code: 'SEARCH_MIX_TRANSPORT_REQUIRED' })
  const empty = harness(async () => undefined)
  await assert.rejects(empty.services.tools.call({ toolId: 'search', input: { query: 'x' } }, { signal }), { code: 'SEARCH_MIX_RESPONSE_INVALID' })
})
test('input cannot override account scope, URL, headers or credentials', async () => {
  const host = harness()
  await assert.rejects(host.services.tools.call({ toolId: 'search', input: { query: 'x', apiKey: 'injected' } }, { signal }), { code: 'SEARCH_MIX_INPUT_INVALID' })
  await assert.rejects(host.services.tools.call({ toolId: 'search', input: { query: 'x', accountRef: { packageId: 'other' } } }, { signal, accountRef: { packageId: ID } }), { code: 'SEARCH_MIX_ACCOUNT_SCOPE' })
  await assert.rejects(host.services.tools.call({ toolId: 'other', input: {} }, { signal }), { code: 'SEARCH_MIX_TOOL_UNKNOWN' })
})
test('transport errors and cancellation propagate as failures without leaking configured keys', async () => {
  const broken = harness(async () => { throw Object.assign(new Error('key-one refused'), { status: 401 }) })
  await assert.rejects(broken.services.tools.call({ toolId: 'search', input: { query: 'x' } }, { signal }), error => error.code === 'SEARCH_MIX_UPSTREAM_FAILED' && !error.message.includes('key-one'))
  const controller = new AbortController()
  const cancelled = harness(async (_request, options) => { assert.equal(options.signal, controller.signal); controller.abort(); throw new Error('aborted') })
  await assert.rejects(cancelled.services.tools.call({ toolId: 'search', input: { query: 'x' } }, { signal: controller.signal }), { code: 'CANCELLED' })
})
test('unsupported usage remains unknown rather than being reported as zero', async () => {
  const result = await harness().services.read.usage()
  assert.equal(result.state, 'unknown'); assert.equal(result.used, null)
})
