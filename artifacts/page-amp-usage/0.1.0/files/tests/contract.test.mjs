import test from 'node:test'
import strictAssert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { fileURLToPath } from 'node:url'
import { spawnSync } from 'node:child_process'
import { MessageChannel } from 'node:worker_threads'
import { assertContract } from '../../../sdk/index.mjs'
import * as fixture from './fixtures.mjs'
let assertions = 0
const assert = new Proxy(strictAssert, { get(target, key) { const value = target[key]; return typeof value === 'function' ? (...args) => { assertions++; return value(...args) } : value } })
test.after(() => console.log(`contract assert calls: ${assertions}`))
const root = new URL('../', import.meta.url), directory = fileURLToPath(root), packageId = path.basename(directory)
const json = name => JSON.parse(fs.readFileSync(new URL(name, root), 'utf8'))
const load = name => import(new URL(name, root))
const scope = { packageId, version: '0.1.0', contract: 'ofm-native-mechanism/1' }
const hostFor = async (ports = fixture.ports(), options = {}) => (await load('host.mjs')).createHostServices({ ...ports, ...options })
const rpc = (host, method = fixture.probe.method, input = structuredClone(fixture.probe.input), ctx = { owner: true }) => host.services.pages.rpc({ pageId: json('ofm-plugin.json').contributes.pages[0].id, method, input }, ctx)

test('candidate implementation exists before any feature is counted', () => {
  assert.ok(fs.existsSync(new URL('main.mjs', root)), 'missing independent page implementation')
  assert.ok(fs.existsSync(new URL('ofm-plugin.json', root)), 'missing API3 manifest')
})
test('manifest uses the authoritative API3 page descriptor', async () => {
  const manifest = json('ofm-plugin.json'), { PAGE } = await load('protocol.mjs')
  assert.doesNotThrow(() => assertContract('ManifestV3', manifest))
  assert.deepEqual([manifest.id, manifest.version, manifest.kind], [packageId, '0.1.0', 'page'])
  assert.deepEqual(manifest.contributes, { pages: [PAGE] })
  assert.deepEqual(manifest.permissions.network, []); assert.deepEqual(manifest.permissions.secrets, [])
})
test('build enumerates exactly the real files including the contract test', () => {
  const build = json('ofm-build.json')
  const files = fs.readdirSync(directory, { recursive: true }).filter(file => fs.statSync(path.join(directory, file)).isFile()).map(file => file.replaceAll('\\', '/')).sort()
  assert.equal(build.schemaVersion, 1); assert.deepEqual(build.files.toSorted(), files)
  assert.ok(build.files.includes('tests/contract.test.mjs'))
  assert.deepEqual(build.licenseFiles, ['LICENSE']); assert.deepEqual(build.noticeFiles, ['NOTICE.md'])
})
test('HTML and its relative module/resource closure exist and are packaged', () => {
  const manifest = json('ofm-plugin.json'), build = json('ofm-build.json'), page = manifest.contributes.pages[0]
  const seen = new Set(), html = fs.readFileSync(new URL(page.entry, root), 'utf8')
  assert.deepEqual(page.csp, { connectSrc: ["'none'"], scriptSrc: ["'self'"] })
  assert.doesNotMatch(html, /<script(?![^>]*src=)|\son\w+=|style=/i)
  const assets = [...html.matchAll(/(?:src|href)=["']([^"']+)["']/g)].map(match => new URL(match[1], new URL(page.entry, root)))
  assert.ok(assets.some(url => url.href.endsWith('.css'))); assert.ok(assets.some(url => url.href.endsWith('.mjs')))
  function visit(url) {
    if (seen.has(url.href)) return
    seen.add(url.href); assert.ok(url.href.startsWith(new URL('page/', root).href))
    assert.ok(fs.statSync(url).isFile())
    const relative = 'page/' + decodeURIComponent(url.pathname.slice(new URL('page/', root).pathname.length))
    assert.ok(manifest.files.includes(relative)); assert.ok(build.files.includes(relative))
    if (url.href.endsWith('.mjs')) for (const match of fs.readFileSync(url, 'utf8').matchAll(/from\s+["'](\.[^"']+)["']/g)) visit(new URL(match[1], url))
  }
  for (const asset of assets) visit(asset)
})
test('factory rejects foreign identity, version and contract', async () => {
  const { createPlugin } = await load('main.mjs')
  for (const change of [{ packageId: 'other' }, { version: '8.0.0' }, { contract: 'wrong' }]) await assert.rejects(createPlugin({ ...scope, ...change }), /PAGE_FACTORY_SCOPE/)
  await assert.rejects(createPlugin(), /PAGE_FACTORY_SCOPE/)
})
test('manifest page ids and factory page ids and methods are identical', async () => {
  const plugin = await (await load('main.mjs')).createPlugin(scope), pages = json('ofm-plugin.json').contributes.pages
  assert.deepEqual(Object.keys(plugin.pages).sort(), pages.map(page => page.id).sort())
  for (const page of pages) {
    assert.deepEqual(Object.keys(plugin.pages[page.id]).sort(), page.rpcMethods.toSorted())
    for (const method of Object.values(plugin.pages[page.id])) assert.throws(() => method({}), /PAGE_TRUSTED_HOST_REQUIRED/)
  }
})
test('unknown configuration is rejected instead of becoming host authority', async () => {
  const { createPlugin } = await load('main.mjs')
  for (const config of [{ url: 'https://invalid.test' }, { apiKey: 'secret' }, JSON.parse('{"__proto__":{}}'), Object.create({ inherited: true })]) await assert.rejects(createPlugin({ ...scope, config }), /PAGE_INPUT_INVALID/)
  await assert.rejects(hostFor(fixture.ports(), { timeoutMs: 0 }), /PAGE_INPUT_INVALID/)
})
test('owner, page, method and unknown parameter checks fail closed', async t => {
  const host = await hostFor(); t.after(() => host.close())
  await assert.rejects(rpc(host, undefined, undefined, {}), /PAGE_SCOPE_DENIED/)
  await assert.rejects(host.services.pages.rpc({ pageId: 'other', method: fixture.probe.method, input: fixture.probe.input }, { owner: true }), /PAGE_SCOPE_DENIED/)
  await assert.rejects(rpc(host, 'vault.read', {}), /PAGE_METHOD_DENIED/)
  for (const key of ['url', 'headers', 'apiKey', 'accountRef', 'path', 'command', 'owner']) await assert.rejects(rpc(host, undefined, { ...fixture.probe.input, [key]: 'injected' }), /PAGE_INPUT_INVALID/)
  await assert.rejects(host.services.pages.rpc({ pageId: json('ofm-plugin.json').contributes.pages[0].id, method: fixture.probe.method, input: fixture.probe.input, owner: true }, { owner: true }), /PAGE_INPUT_INVALID/)
})
test('prototype pollution, getters and inherited configuration cannot enter RPC', async t => {
  const host = await hostFor(); t.after(() => host.close())
  for (const key of ['__proto__', 'constructor', 'prototype']) {
    const input = JSON.parse(JSON.stringify(fixture.probe.input)); Object.defineProperty(input, key, { value: {}, enumerable: true })
    await assert.rejects(rpc(host, undefined, input), /PAGE_INPUT_INVALID/)
  }
  let invoked = false
  const input = { ...fixture.probe.input }; Object.defineProperty(input, 'extra', { get() { invoked = true; return 1 }, enumerable: true })
  await assert.rejects(rpc(host, undefined, input), /PAGE_INPUT_INVALID/); assert.equal(invoked, false)
  await assert.rejects(rpc(host, undefined, Object.assign(Object.create({ hidden: 1 }), fixture.probe.input)), /PAGE_INPUT_INVALID/)
  assert.equal({}.polluted, undefined)
})
test('real page data projection has its documented shape and no credential spill', async t => {
  const host = await hostFor(); t.after(() => host.close())
  const result = await rpc(host); fixture.verify(assert, result)
  assert.doesNotMatch(JSON.stringify(result), /fixture-secret|private credential|vaultKey|private-path/)
})
test('finite event protocol rejects silent EOF, error followed by finish and duplicate terminals', async () => {
  const { readFinite } = await load('guard.mjs')
  async function* events(values) { yield* values }
  for (const values of [[], [{ type: 'finish' }], [{ type: 'result', value: {} }], [{ type: 'error' }, { type: 'finish' }], [{ type: 'result', value: {} }, { type: 'finish' }, { type: 'finish' }]]) await assert.rejects(readFinite(events(values)), /PAGE_RESULT_INVALID/)
  await assert.rejects(readFinite(events([{ type: 'error', code: 'private credential' }])), { message: 'PAGE_READ_FAILED' })
  const bytes = new TextEncoder().encode('{"type":"result","value":{"text":"中文"}}')
  assert.deepEqual(await readFinite(events([bytes, { type: 'finish' }])), { text: '中文' })
})
test('lifecycle cancellation, timeout and close settle even when a port ignores abort', async () => {
  const { createScopedHost } = await load('host-runtime.mjs'), { PAGE } = await load('protocol.mjs')
  let received
  const make = timeoutMs => createScopedHost({ page: PAGE, prepare: (_method, input) => input, timeoutMs, dispatch: (_method, _input, ctx) => { received = ctx.signal; return new Promise(() => {}) } })
  const host = make(10000), controller = new AbortController()
  const pending = rpc(host, undefined, undefined, { owner: true, signal: controller.signal })
  const rejected = assert.rejects(pending, /CANCELLED/); await new Promise(resolve => setTimeout(resolve, 1)); controller.abort(); await rejected; assert.equal(received.aborted, true)
  const closing = assert.rejects(rpc(host), /PAGE_CLOSED/); await host.close(); await closing
  await assert.rejects(rpc(host), /PAGE_CLOSED/); await host.close()
  const timed = make(5); await assert.rejects(rpc(timed), /PAGE_TIMEOUT/); assert.equal(received.aborted, true); await timed.close()
})
test('untrusted host errors and malformed values are never returned as success', async () => {
  const { createScopedHost } = await load('host-runtime.mjs'), { PAGE } = await load('protocol.mjs')
  for (const dispatch of [() => undefined, () => { throw new Error('private credential') }, () => Object.create({ secret: 'fixture-secret' })]) {
    const host = createScopedHost({ page: PAGE, prepare: (_m, input) => input, dispatch })
    await assert.rejects(rpc(host), /^(?:Error: )?PAGE_(?:RESULT_INVALID|READ_FAILED)$/); await host.close()
  }
})
test('real MessageChannel client is one-shot, bounds requests and closes outstanding calls', async () => {
  const { createClient } = await load('page/client.mjs'), client = createClient({ timeoutMs: 50 }), pair = new MessageChannel()
  pair.port1.on('message', message => { if (message.method === 'ok') pair.port1.postMessage({ id: message.id, result: { known: true } }); else if (message.method === 'bad') pair.port1.postMessage({ id: message.id, error: { message: 'private credential' } }) })
  try {
    assert.equal(client.connect(pair.port2), true); assert.equal(client.connect(pair.port2), false)
    assert.deepEqual(await client.rpc('ok'), { known: true }); await assert.rejects(client.rpc('bad'), { message: 'PAGE_HOST_REJECTED' })
    await assert.rejects(client.rpc('wait'), /PAGE_TIMEOUT/)
    const rejected = assert.rejects(client.rpc('wait'), /PAGE_CLOSED/); client.close(); await rejected
    await assert.rejects(client.rpc('ok'), /PAGE_DISCONNECTED/)
  } finally { client.close(); pair.port1.close(); pair.port2.close() }
})
test('worker import closure and isolated page have no ambient authority', () => {
  const seen = new Set()
  function visit(file) {
    if (seen.has(file)) return
    seen.add(file); const code = fs.readFileSync(new URL(file, root), 'utf8')
    assert.doesNotMatch(code, /\b(?:Buffer|process|require|fetch|crypto|setInterval|queueMicrotask|atob|btoa|WebAssembly)\b|\b(?:eval|Function)\s*\(|\bimport\s*\(/)
    for (const match of code.matchAll(/from\s+["']([^"']+)["']/g)) { assert.match(match[1], /^\.\.?\//); visit(path.posix.normalize(path.posix.join(path.posix.dirname(file), match[1]))) }
  }
  visit('main.mjs'); visit('host.mjs')
  for (const file of fs.readdirSync(new URL('page/', root)).filter(file => file.endsWith('.mjs'))) assert.doesNotMatch(fs.readFileSync(new URL('page/' + file, root), 'utf8'), /\bfetch\s*\(|\.vault\b|\.parent\.document|\.top\.document|localStorage|innerHTML|insertAdjacentHTML|\bimport\s*\(/)
})
test('source license and offline provenance are factual and real upstream remains NOT_RUN', () => {
  const source = json('source.json')
  assert.equal(source.upstream.package, fixture.upstream.package); assert.equal(source.upstream.version, fixture.upstream.version); assert.equal(source.upstream.license, fixture.upstream.license)
  assert.equal(source.upstream.commit, 'd065859462647722214164d5112279815d70d0c5')
  assert.equal(source.upstream.retrievalPath, 'anonymous git sparse-checkout, no GitHub API, no credentials')
  assert.equal(source.verification.npmRegistry, 'HTTP_404_NOT_PUBLISHED'); assert.equal(source.acceptance.realUpstream, 'NOT_RUN')
  assert.match(fs.readFileSync(new URL('NOTICE.md', root), 'utf8'), new RegExp(fixture.upstream.license))
})
test('real VM runs factory, page request, bytes and cancellation without Node globals', () => {
  const script = `
    import fs from 'node:fs'; import vm from 'node:vm'; import assert from 'node:assert/strict';
    import * as fixture from ${JSON.stringify(new URL('./fixtures.mjs', import.meta.url).href)};
    const root = new URL(${JSON.stringify(root.href)});
    const context = vm.createContext({setTimeout,clearTimeout,TextEncoder,TextDecoder,AbortController,URL,URLSearchParams,structuredClone,console:Object.freeze({log(){},warn(){},error(){}})},{codeGeneration:{strings:false,wasm:false}});
    const modules=new Map();
    function moduleFor(url){if(modules.has(url.href))return modules.get(url.href);const m=new vm.SourceTextModule(fs.readFileSync(url,'utf8'),{context,identifier:url.href,importModuleDynamically(){throw new Error('DYNAMIC_IMPORT_DENIED')}});modules.set(url.href,m);return m}
    async function evaluate(name){const m=moduleFor(new URL(name,root));if(m.status==='unlinked')await m.link((spec,ref)=>{if(!spec.startsWith('./')&&!spec.startsWith('../'))throw new Error('HOST_IMPORT_DENIED');const next=new URL(spec,ref.identifier);assert.ok(next.href.startsWith(root.href));return moduleFor(next)});if(m.status==='linked')await m.evaluate();return m.namespace}
    const main=await evaluate('main.mjs'), h=await evaluate('host.mjs'), p=await evaluate('protocol.mjs'), g=await evaluate('guard.mjs');
    const plugin=await main.createPlugin(${JSON.stringify(scope)});assert.ok(plugin.pages[p.PAGE.id]);
    const host=h.createHostServices(fixture.ports());const result=await host.services.pages.rpc({pageId:p.PAGE.id,method:fixture.probe.method,input:fixture.probe.input},{owner:true});fixture.verify(assert,JSON.parse(JSON.stringify(result)));
    async function* events(){yield new TextEncoder().encode('{"type":"result","value":{"text":"中文"}}');yield {type:'finish'}};
    assert.equal((await g.readFinite(events())).text,'中文');
    const controller=new AbortController();controller.abort();await assert.rejects(host.services.pages.rpc({pageId:p.PAGE.id,method:fixture.probe.method,input:fixture.probe.input},{owner:true,signal:controller.signal}),/CANCELLED/);await host.close();console.log('SANDBOX_PASS');
  `
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ofm-page-vm-')), scriptPath = path.join(dir, 'vm-check.mjs')
  fs.writeFileSync(scriptPath, script)
  let result
  try { result = spawnSync(process.execPath, ['--experimental-vm-modules', scriptPath], { encoding: 'utf8', timeout: 15000, windowsHide: true }) }
  finally { fs.rmSync(dir, { recursive: true, force: true }) }
  assert.equal(result.status, 0, result.error ? String(result.error) : (result.stderr || result.stdout)); assert.match(result.stdout, /SANDBOX_PASS/)
})
test('actual page handlers handshake, render host data and dispose through a real MessageChannel', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ofm-page-ui-')), scriptPath = path.join(dir, 'page-check.mjs')
  fs.copyFileSync(new URL('./page-runner.mjs', import.meta.url), scriptPath)
  let result
  try { result = spawnSync(process.execPath, ['--experimental-vm-modules', scriptPath, root.href], { encoding: 'utf8', timeout: 15000, windowsHide: true }) }
  finally { fs.rmSync(dir, { recursive: true, force: true }) }
  assert.equal(result.status, 0, result.error ? String(result.error) : (result.stderr || result.stdout)); assert.match(result.stdout, /PAGE_UI_PASS/)
})
fixture.behaviorTests(test, assert, load, hostFor, rpc)
