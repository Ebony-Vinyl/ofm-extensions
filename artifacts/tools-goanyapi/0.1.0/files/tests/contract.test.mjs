import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { spawnSync } from 'node:child_process'
import { assertContract } from '../../../sdk/index.mjs'
const root = new URL('../', import.meta.url)
const identity = { contract: 'ofm-native-mechanism/1', packageId: 'tools-goanyapi', version: '0.1.0' }
const modules = async () => ({ entry: await import('../main.mjs'), protocol: await import('../protocol.mjs'), host: await import('../host.mjs') })
const reply = (data, status = 200, headers = {}) => ({ status, text: JSON.stringify(data), headers })
const definition = { id: 'fresh', mcpName: 'goanyapi_fresh', path: '/api/v1/fresh', method: 'GET', readOnly: true, description: 'Fresh public read', inputSchema: { type: 'object', properties: { q: { type: 'string', minLength: 1 }, count: { type: 'integer', minimum: 1, maximum: 3 } }, required: ['q'], additionalProperties: false } }
const catalog = definitions => reply({ code: 'ok', data: { schemaVersion: 1, apis: definitions } })
async function harness(send = async () => reply({ ok: true }), options = {}) {
  const { host } = await modules(), seen = []
  const api = host.createGoAnyAPIHostServices({ configuration: { apiKey: 'fixture-secret' }, request: async (request, context) => { seen.push({ request, context }); return send(request, context) }, ...options })
  return { api, seen, call: (toolId, input = {}, context = {}) => api.services.tools.call({ toolId, input }, context) }
}
test('manifest preserves 35 named public APIs plus discovery and dynamic call', async () => {
  const { protocol } = await modules(), manifest = JSON.parse(fs.readFileSync(new URL('ofm-plugin.json', root)))
  assertContract('ManifestV3', manifest); assert.deepEqual(manifest.contributes.tools, protocol.TOOLS); assert.equal(protocol.TOOLS.length, 37)
  for (const tool of protocol.TOOLS) { assertContract('ToolDescriptor', tool); assert.equal(tool.idempotent, true) }
  assert.equal(JSON.parse(fs.readFileSync(new URL('ofm-build.json', root))).files.length, 9)
  const source = JSON.parse(fs.readFileSync(new URL('source.json', root))); assert.equal(source.taskId, 'X062'); assert.equal(source.upstream.version, '0.1.2'); assert.equal(source.acceptance.realUpstream, 'NOT_RUN')
})
test('factory rejects identity mismatch and remains fail-closed without host binding', async () => {
  const { entry } = await modules(), plugin = await entry.createPlugin(identity)
  assert.equal(Object.keys(plugin.tools).length, 37)
  for (const key of ['contract', 'packageId', 'version']) await assert.rejects(entry.createPlugin({ ...identity, [key]: 'wrong' }), /GOANYAPI_FACTORY_SCOPE/)
  assert.throws(() => plugin.tools.traffic.call({}), /GOANYAPI_TRUSTED_HOST_REQUIRED/)
})
test('named API uses its locked GET path, bearer key and encoded query', async () => {
  const { call, seen } = await harness()
  assert.deepEqual(await call('traffic', { domain: 'example.test &?', month: 6 }), { ok: true })
  const request = seen[0].request
  assert.equal(request.method, 'GET'); assert.equal(new URL(request.url).pathname, '/api/v1/traffic'); assert.equal(new URL(request.url).searchParams.get('domain'), 'example.test &?'); assert.equal(request.headers.authorization, 'Bearer fixture-secret')
  assert.equal(seen[0].context.maxRedirects, 0); assert.equal(seen[0].context.retry.maxAttempts, 1)
})
test('catalog is public, filters unsafe entries, and exposes new tools immediately', async () => {
  const { call, seen } = await harness(async request => request.url.endsWith('/catalog') ? catalog([definition, { ...definition, mcpName: 'goanyapi_write', method: 'POST', readOnly: false }]) : reply({ fresh: true }), { configuration: {} })
  const result = await call('catalog'); assert.deepEqual(result.map(row => row.name), ['goanyapi_fresh']); assert.equal(seen[0].request.headers.authorization, undefined)
  await assert.rejects(call('call_dynamic', { name: 'goanyapi_fresh', arguments: { q: 'x' } }), /GOANYAPI_CREDENTIAL_REQUIRED/)
})
test('dynamic calls validate live catalog schema and never accept arbitrary endpoint paths', async () => {
  const { call, seen } = await harness(async request => request.url.endsWith('/catalog') ? catalog([definition]) : reply({ fresh: true }))
  assert.deepEqual(await call('call_dynamic', { name: 'goanyapi_fresh', arguments: { q: '中文', count: 3 } }), { fresh: true })
  assert.equal(new URL(seen[1].request.url).pathname, '/api/v1/fresh')
  await assert.rejects(call('call_dynamic', { name: 'goanyapi_fresh', arguments: { q: 'x', count: 4 } }), /GOANYAPI_INPUT_INVALID/)
  await assert.rejects(call('call_dynamic', { name: 'goanyapi_missing', arguments: {} }), /GOANYAPI_TOOL_UNPUBLISHED/)
})
test('unavailable or malformed catalog falls back to the pinned public snapshot', async () => {
  for (const send of [async () => { throw new Error('offline') }, async () => reply({ invalid: true })]) {
    const h = await harness(send), result = await h.call('catalog'); assert.equal(result.length, 35); assert.ok(result.some(row => row.name === 'goanyapi_traffic'))
  }
})
test('types, required fields, patterns, ranges, oneOf and extra keys are enforced', async () => {
  const { call, seen } = await harness()
  for (const [toolId, input] of [['traffic', {}], ['traffic', { domain: 'x', month: 4 }], ['traffic', { domain: 'x', apiKey: 'inject' }], ['capcut_most_used_times', { day: 'not-date' }], ['capcut_most_used_history', { day: '20261029', time: 24 }], ['adsense', { domain: 'a.test', pubId: 'pub-123' }], ['google_trends', { q: 'a,b', data_type: 'RELATED_TOPICS' }], ['taaft_tools_api', { month: 5 }]]) await assert.rejects(call(toolId, input), /GOANYAPI_INPUT_INVALID/)
  assert.equal(seen.length, 0)
})
test('OAuth sends JSON-RPC to MCP and refreshes once on HTTP 401', async () => {
  let renewed = 0, calls = 0
  const h = await harness(async () => ++calls === 1 ? reply({}, 401) : reply({ jsonrpc: '2.0', id: 1, result: { content: [{ type: 'text', text: 'ok' }] } }), { configuration: {}, credentialPort: { token: async () => ({ token: 'old', oauth: true }), renew: async () => { renewed++; return { token: 'new', oauth: true } } } })
  assert.equal((await h.call('traffic', { domain: 'example.test' })).content[0].text, 'ok'); assert.equal(renewed, 1); assert.equal(h.seen.length, 2)
  assert.equal(h.seen[0].request.url, 'https://mcp.goanyapi.com/mcp'); assert.equal(h.seen[1].request.headers.authorization, 'Bearer new')
  const body = JSON.parse(h.seen[1].request.body); assert.equal(body.method, 'tools/call'); assert.equal(body.params.name, 'goanyapi_traffic')
})
test('MCP event stream handles multiline data and rejects tool/RPC errors without echoing secrets', async () => {
  const credentialPort = { token: async () => ({ token: 'oauth-fixture', oauth: true }) }
  const h = await harness(async () => ({ status: 200, headers: { 'content-type': 'text/event-stream' }, text: 'event: message\ndata: {"jsonrpc":"2.0","id":1,\ndata: "result":{"content":[]}}\n\n' }), { configuration: {}, credentialPort })
  assert.deepEqual(await h.call('credits_balance'), { content: [] })
  for (const message of [{ jsonrpc: '2.0', id: 1, error: { code: -1, message: 'fixture-secret' } }, { jsonrpc: '2.0', id: 1, result: { isError: true, content: [{ type: 'text', text: 'fixture-secret' }] } }, { jsonrpc: '2.0', id: 99, result: {} }]) await assert.rejects((await harness(async () => reply(message), { configuration: {}, credentialPort })).call('credits_balance'), e => /^GOANYAPI_/.test(e.code) && !e.message.includes('fixture-secret'))
})
test('transport failures, HTTP errors, redirect and invalid JSON cannot become successes', async () => {
  for (const send of [async () => { throw new Error('fixture-secret') }, async () => reply({}, 403), async () => reply({}, 302), async () => ({ status: 200, text: 'not-json' })]) await assert.rejects((await harness(send)).call('credits_balance'), e => /^GOANYAPI_/.test(e.code) && !e.message.includes('fixture-secret'))
})
test('schema and catalog cannot inject credentials, paths or prototype-polluting keys', async () => {
  const { protocol } = await modules()
  for (const row of [{ ...definition, path: '//evil.test' }, { ...definition, path: '/api/v1/../secret' }, { ...definition, mcpName: 'catalog' }, { ...definition, readOnly: false }, { ...definition, inputSchema: JSON.parse('{"type":"object","properties":{"__proto__":{"type":"string"}}}') }]) assert.equal(protocol.parseCatalog({ code: 'ok', data: { schemaVersion: 1, apis: [definition, row] } }).length, 1)
})
test('abort interrupts an uncooperative request and does not silently use catalog fallback', async () => {
  const controller = new AbortController(), h = await harness(async () => { controller.abort(); return new Promise(() => {}) })
  await assert.rejects(h.call('catalog', {}, { signal: controller.signal }), /CANCELLED/)
  await h.api.close(); await assert.rejects(h.call('credits_balance'), /GOANYAPI_CLOSED/)
})
test('missing transport and absent credentials fail closed', async () => {
  const { host } = await modules(); await assert.rejects(host.createGoAnyAPIHostServices().services.tools.call({ toolId: 'credits_balance', input: {} }), /GOANYAPI_CREDENTIAL_REQUIRED|GOANYAPI_TRANSPORT_REQUIRED/)
})
test('restricted VM can enumerate and call a named tool without ambient globals', () => {
  const script = `import fs from 'node:fs';import assert from 'node:assert/strict';import {SourceTextModule,createContext} from 'node:vm';
const root=new URL(${JSON.stringify(root.href)}),cache=new Map(),context=createContext({URL,URLSearchParams,TextEncoder,TextDecoder,AbortController,structuredClone,setTimeout,clearTimeout},{codeGeneration:{strings:false,wasm:false}});
async function load(url){if(cache.has(url.href))return cache.get(url.href);const m=new SourceTextModule(fs.readFileSync(url,'utf8'),{context,identifier:url.href,importModuleDynamically(){throw new Error('DYNAMIC_IMPORT_DENIED')}});cache.set(url.href,m);await m.link(s=>{assert.ok(s.startsWith('./')||s.startsWith('../'),'HOST_IMPORT_DENIED');const u=new URL(s,url);assert.ok(u.href.startsWith(root.href));return load(u)});return m}
const m=await load(new URL('main.mjs',root));await m.evaluate();assert.equal(Object.keys((await m.namespace.createPlugin(${JSON.stringify(identity)})).tools).length,37);const api=m.namespace.createGoAnyAPIHostServices({configuration:{apiKey:'fixture'},request:async()=>({status:200,text:'{"vm":true}'})});assert.equal((await api.services.tools.call({toolId:'traffic',input:{domain:'example.test'}})).vm,true);await api.close();`
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'goanyapi-vm-')), p = path.join(dir, 'vm-check.mjs'); fs.writeFileSync(p, script)
  try { const r = spawnSync(process.execPath, ['--experimental-vm-modules', p], { encoding: 'utf8', timeout: 15000, windowsHide: true }); assert.ifError(r.error); assert.equal(r.status, 0, r.stderr || r.stdout) } finally { fs.rmSync(dir, { recursive: true, force: true }) }
})
