import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { spawnSync } from 'node:child_process'
import { assertContract } from '../../../sdk/index.mjs'
const root = new URL('../', import.meta.url)
const identity = { contract: 'ofm-native-mechanism/1', packageId: 'tools-specstream', version: '0.1.0' }
const modules = async () => ({ entry: await import('../main.mjs'), protocol: await import('../protocol.mjs'), host: await import('../host.mjs') })
const response = data => ({ status: 200, text: JSON.stringify({ data }) })
async function harness(send = async () => response({}), options = {}) {
  const { host } = await modules(), seen = []
  const api = host.createSpecStreamHostServices({ configuration: { apiKey: 'fixture-secret' }, request: async (request, context) => { seen.push({ request, context }); return send(request, context) }, ...options })
  return { api, seen, call: (toolId, input, context) => api.services.tools.call({ toolId, input }, context) }
}
test('schema, descriptor set, nine files and source facts agree', async () => {
  const { protocol } = await modules(), manifest = JSON.parse(fs.readFileSync(new URL('ofm-plugin.json', root)))
  assertContract('ManifestV3', manifest); assert.deepEqual(manifest.contributes.tools, protocol.TOOLS)
  assert.equal(manifest.contributes.tools.length, 2)
  for (const tool of protocol.TOOLS) { assertContract('ToolDescriptor', tool); assert.equal(tool.idempotent, true) }
  const files = fs.readdirSync(root, { recursive: true }).filter(n => fs.statSync(new URL(n.replace(/\\/g, '/'), root)).isFile()).map(n => n.replace(/\\/g, '/')).sort()
  assert.equal(files.length, 9); assert.deepEqual(JSON.parse(fs.readFileSync(new URL('ofm-build.json', root))).files.sort(), files)
  const source = JSON.parse(fs.readFileSync(new URL('source.json', root)))
  assert.equal(source.taskId, 'X039'); assert.equal(source.upstream.sourceRevision, 'd065859462647722214164d5112279815d70d0c5'); assert.equal(source.acceptance.realUpstream, 'NOT_RUN')
})
test('factory identity is strict and worker calls fail closed', async () => {
  const { entry } = await modules(), api = await entry.createPlugin(identity)
  assert.deepEqual(Object.keys(api.tools), ['web_search', 'extract'])
  for (const key of ['contract', 'packageId', 'version']) await assert.rejects(entry.createPlugin({ ...identity, [key]: 'wrong' }), /SPECSTREAM_FACTORY_SCOPE/)
  assert.throws(() => api.tools.web_search.call({}), /SPECSTREAM_TRUSTED_HOST_REQUIRED/)
})
test('search encodes query and count, unwraps evidence and does not expose key', async () => {
  const { call, seen } = await harness(async () => response({ answer: 'yes', rows: [{ value: 1 }], sources: [{ url: 'https://example.test' }] }))
  assert.deepEqual(await call('web_search', { query: '中文 &?', count: 100 }), { answer: 'yes', rows: [{ value: 1 }], sources: [{ url: 'https://example.test' }] })
  const url = new URL(seen[0].request.url)
  assert.equal(url.pathname, '/v1/web-search'); assert.equal(url.searchParams.get('q'), '中文 &?'); assert.equal(url.searchParams.get('num'), '100')
  assert.equal(seen[0].request.headers.authorization, 'Bearer fixture-secret'); assert.equal(seen[0].context.maxRedirects, 0); assert.equal(seen[0].context.retry.maxAttempts, 1)
})
test('search defaults missing answer and arrays but rejects bad data shape', async () => {
  assert.deepEqual(await (await harness()).call('web_search', { query: 'x' }), { answer: null, rows: [], sources: [] })
  for (const data of [[], null, { rows: {} }, { sources: 'x' }]) await assert.rejects((await harness(async () => response(data))).call('web_search', { query: 'x' }), /SPECSTREAM_RESPONSE_INVALID/)
})
test('extract sends bounded HTTP URLs and a default markdown format', async () => {
  const { call, seen } = await harness(async () => response({ results: [{ title: 'A', text: 'body' }] }))
  assert.deepEqual(await call('extract', { urls: ['https://example.test/a'] }), { results: [{ title: 'A', text: 'body' }] })
  assert.equal(seen[0].request.method, 'POST'); assert.deepEqual(JSON.parse(seen[0].request.body), { urls: ['https://example.test/a'], format: 'markdown' })
  await call('extract', { urls: ['http://example.test'], format: 'text' }); assert.equal(JSON.parse(seen[1].request.body).format, 'text')
})
test('invalid fields, input types, bounds and credential overrides never dispatch', async () => {
  const { call, seen } = await harness()
  for (const input of [{}, { query: ' ' }, { query: 'x'.repeat(2001) }, { query: 'x', count: 0 }, { query: 'x', count: 1.5 }, { query: 'x', apiKey: 'evil' }, { query: 'x', accountRef: {} }]) await assert.rejects(call('web_search', input), /SPECSTREAM_INPUT_INVALID/)
  for (const input of [{ urls: [] }, { urls: Array(21).fill('https://a.test') }, { urls: ['file:///a'] }, { urls: ['https://u:p@a.test'] }, { urls: ['https://a.test'], format: 'html' }]) await assert.rejects(call('extract', input), /SPECSTREAM_INPUT_INVALID/)
  await assert.rejects(call('unknown', {}), /SPECSTREAM_TOOL_UNKNOWN/); assert.equal(seen.length, 0)
})
test('missing ports and credentials fail clearly', async () => {
  const { host } = await modules()
  await assert.rejects(host.createSpecStreamHostServices().services.tools.call({ toolId: 'web_search', input: { query: 'x' } }), /SPECSTREAM_CREDENTIAL_REQUIRED|SPECSTREAM_TRANSPORT_REQUIRED/)
  await assert.rejects((await harness(undefined, { configuration: {} })).call('web_search', { query: 'x' }), /SPECSTREAM_CREDENTIAL_REQUIRED/)
})
test('HTTP failures, redirects, invalid JSON and transport secrets are not successes', async () => {
  for (const send of [async () => ({ status: 401, text: '{"error":{"message":"fixture-secret"}}' }), async () => ({ status: 302, text: '{}' }), async () => ({ status: 200, text: 'bad' }), async () => { throw new Error('fixture-secret') }]) {
    await assert.rejects((await harness(send)).call('web_search', { query: 'x' }), e => /^SPECSTREAM_/.test(e.code) && !e.message.includes('fixture-secret'))
  }
})
test('cancellation interrupts uncooperative port; close rejects further calls', async () => {
  const controller = new AbortController()
  const { call, api } = await harness(async () => { controller.abort(); return new Promise(() => {}) })
  await assert.rejects(call('web_search', { query: 'x' }, { abort: controller.signal }), /CANCELLED/)
  await api.close(); await assert.rejects(call('web_search', { query: 'x' }), /SPECSTREAM_CLOSED/)
})
test('entry and host execute in a restricted VM through a temporary child script', () => {
  const script = `import fs from 'node:fs'; import assert from 'node:assert/strict'; import {SourceTextModule,createContext} from 'node:vm';
const root=new URL(${JSON.stringify(root.href)}), cache=new Map(), context=createContext({URL,URLSearchParams,TextEncoder,TextDecoder,AbortController,structuredClone,setTimeout,clearTimeout},{codeGeneration:{strings:false,wasm:false}});
async function load(url){if(cache.has(url.href))return cache.get(url.href); const m=new SourceTextModule(fs.readFileSync(url,'utf8'),{context,identifier:url.href,importModuleDynamically(){throw new Error('DYNAMIC_IMPORT_DENIED')}});cache.set(url.href,m);await m.link(s=>{assert.ok(s.startsWith('./')||s.startsWith('../'),'HOST_IMPORT_DENIED');const u=new URL(s,url);assert.ok(u.href.startsWith(root.href));return load(u)});return m}
const main=await load(new URL('main.mjs',root));await main.evaluate();const plugin=await main.namespace.createPlugin(${JSON.stringify(identity)});assert.ok(plugin.tools.extract);
const host=await load(new URL('host.mjs',root));if(host.status!=='evaluated')await host.evaluate();const api=host.namespace.createSpecStreamHostServices({configuration:{apiKey:'fixture'},request:async()=>({status:200,text:'{"data":{"answer":"vm"}}'})});const result=await api.services.tools.call({toolId:'web_search',input:{query:'x'}});assert.equal(result.answer,'vm');await api.close();`
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'specstream-vm-')), p = path.join(dir, 'vm-check.mjs')
  fs.writeFileSync(p, script)
  try { const r = spawnSync(process.execPath, ['--experimental-vm-modules', p], { encoding: 'utf8', timeout: 15000, windowsHide: true }); assert.ifError(r.error); assert.equal(r.status, 0, r.stderr || r.stdout) } finally { fs.rmSync(dir, { recursive: true, force: true }) }
})
