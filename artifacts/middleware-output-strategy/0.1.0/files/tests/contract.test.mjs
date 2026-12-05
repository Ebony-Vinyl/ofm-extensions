import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { fileURLToPath } from 'node:url'
import { spawnSync } from 'node:child_process'
import { assertContract, assessManifestAdmission } from '../../../sdk/index.mjs'
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const identity = { contract: 'ofm-native-mechanism/1', packageId: 'middleware-output-strategy', version: '0.1.0' }
const accountRef = { packageId: 'fixture', providerId: 'fixture', accountId: 'a1' }
const context = extra => ({ hostDerived: true, phase: 'request', sessionId: 's1', requestId: 'r1', protocol: 'chat', accountRef, ...extra })
const event = (type, payload = {}, extra = {}) => ({ type, sessionId: 's1', turnId: 'r1', accountRef, payload, ...extra })
const readJson = name => { assert.ok(fs.existsSync(path.join(root, name)), `required: ${name}`); return JSON.parse(fs.readFileSync(path.join(root, name), 'utf8')) }
const api = async () => { assert.ok(fs.existsSync(path.join(root, 'protocol.mjs')), 'protocol implementation required'); return import('../protocol.mjs') }
const plugin = async (config = {}) => { await api(); return (await import('../main.mjs')).createPlugin({ ...identity, config }) }
const runtime = async (config = {}, ports = {}) => (await api()).createRuntime(config, ports)
const invoke = (r, id, payload = {}, extra = {}, eventExtra = {}) => r.enhancements[id].handle(event(r.enhancements[id].event, payload, eventExtra), context(extra))
const freeze = value => { if (value && typeof value === 'object') { Object.values(value).forEach(freeze); Object.freeze(value) }; return value }
test('API3 manifest identity admission and task mapping', () => {
 const m = readJson('ofm-plugin.json')
 assert.doesNotThrow(() => assertContract('ManifestV3', m)); assert.equal(assessManifestAdmission(m, 'install').decision, 'ALLOW')
 assert.equal(m.id, identity.packageId); assert.equal(m.version, identity.version); assert.equal(m.kind, 'enhancement')
 assert.equal(m.schemaVersion, 3); assert.equal(m.providerApi, 3); assert.equal(m.extensions.taskId, 'X011')
})
test('build and manifest cover exactly nine real files', () => {
 const b = readJson('ofm-build.json'), m = readJson('ofm-plugin.json')
 const files = fs.readdirSync(root, { recursive: true, withFileTypes: true }).filter(f => f.isFile()).map(f => path.relative(root, path.join(f.parentPath ?? f.path, f.name)).split(String.fromCharCode(92)).join('/')).sort()
 assert.equal(files.length, 9); assert.deepEqual([...b.files].sort(), files); assert.deepEqual([...m.files].sort(), files)
 assert.equal(b.schemaVersion, 1); assert.deepEqual(b.licenseFiles, ['LICENSE']); assert.deepEqual(b.noticeFiles, ['NOTICE.md'])
})
test('declared hook set equals factory handler set with legal events', async () => {
 const p = await api(), m = readJson('ofm-plugin.json'), result = await plugin()
 assert.deepEqual(p.hookDescriptors, m.contributes.enhancements)
 assert.deepEqual(Object.keys(result.enhancements).sort(), p.hookDescriptors.map(d => d.id).sort())
 for (const d of p.hookDescriptors) {
  assert.equal(result.enhancements[d.id].event, d.event); assert.equal(typeof result.enhancements[d.id].handle, 'function')
  assert.ok(['messages','parameters','headers','system','response','tool-before','tool-after','session-start','session-end','turn-start','turn-end'].includes(d.event))
  assert.ok(m.extensions.hookPhases[d.id].length)
 }
})
test('factory refuses foreign id version contract and null', async () => {
 await api(); const { createPlugin } = await import('../main.mjs')
 for (const patch of [{ contract: 'foreign' }, { packageId: 'other' }, { version: '9.0.0' }]) await assert.rejects(() => createPlugin({ ...identity, ...patch }), /OUTPUT_STRATEGY_FACTORY_IDENTITY/)
 await assert.rejects(() => createPlugin(null), /OUTPUT_STRATEGY_FACTORY_IDENTITY/)
})
test('unknown and non-record configuration are refused', async () => {
 const p = await api()
 for (const bad of [null, [], { unexpected: true }]) assert.throws(() => p.normalizeOptions(bad), /OUTPUT_STRATEGY_(OPTIONS_INVALID|PAYLOAD_INVALID)/)
 await assert.rejects(() => plugin({ unexpected: true }), /OUTPUT_STRATEGY_OPTIONS_INVALID/)
})
test('pollution keys and inherited objects cannot enter payloads or configuration', async () => {
 const p = await api()
 for (const key of ['__proto__','constructor','prototype']) {
  const bad = Object.defineProperty({}, key, { value: {}, enumerable: true })
  assert.throws(() => p.validatePayload({ nested: [bad] }), /OUTPUT_STRATEGY_PAYLOAD_INVALID/)
  await assert.rejects(() => plugin(bad), /OUTPUT_STRATEGY_(PAYLOAD_INVALID|OPTIONS_INVALID)/)
 }
 assert.throws(() => p.validatePayload(Object.create({ inherited: true })), /OUTPUT_STRATEGY_PAYLOAD_INVALID/); assert.equal({}.polluted, undefined)
})
test('JSON validation bounds graphs and rejects accessors cycles and non-JSON values', async () => {
 const { validatePayload } = await api(), cycle = {}; cycle.self = cycle
 let touched = false, deep = {}; for (let i = 0; i < 66; i++) deep = { x: deep }
 const accessor = Object.defineProperty({}, 'x', { enumerable: true, get() { touched = true; return 1 } })
 for (const v of [cycle, deep, accessor, new Date(), { x: NaN }, { x: undefined }, { [Symbol('x')]: 1 }, { x: Array(100001).fill(0) }]) assert.throws(() => validatePayload(v), /OUTPUT_STRATEGY_PAYLOAD_INVALID/)
 assert.equal(touched, false); assert.throws(() => validatePayload({ text: 'x'.repeat(4194304) }), /OUTPUT_STRATEGY_PAYLOAD_TOO_LARGE/)
})
test('host trust phase and account scope are checked', async () => {
 const p = await plugin(), h = Object.values(p.enhancements)[0], payload = { untouched: 1 }
 assert.equal((await h.handle(event(h.event, payload), context({ hostDerived: false }))).payload, payload)
 assert.equal((await h.handle(event(h.event, payload), context({ phase: 'unrelated' }))).payload, payload)
 await assert.rejects(() => h.handle(event('unknown', payload), context()), /OUTPUT_STRATEGY_EVENT_INVALID/)
 await assert.rejects(() => h.handle(event(h.event, payload, { accountRef: { ...accountRef, accountId: 'a2' } }), context()), /OUTPUT_STRATEGY_ACCOUNT_SCOPE_MISMATCH/)
})
test('cancellation refuses work but cleanup is always possible', async () => {
 const p = await plugin(), controller = new AbortController(); controller.abort()
 for (const h of Object.values(p.enhancements)) {
  await assert.rejects(() => h.handle(event(h.event), context({ signal: controller.signal })), /CANCELLED/)
  assert.deepEqual(await h.handle(event(h.event), context({ phase: 'cleanup', signal: controller.signal })), { payload: {} })
 }
})
test('host factory requires configuration exposes hooks only and closes', async () => {
 await api(); const { createMiddlewareOutputStrategyHostServices: factory } = await import('../host.mjs')
 assert.throws(() => factory({}), /OUTPUT_STRATEGY_CONFIGURATION_REQUIRED/)
 const host = factory({ configuration: {} })
 assert.equal(host.adapter, null); assert.equal(host.providerDescriptor, null); assert.deepEqual(host.requestProfiles, {}); assert.deepEqual(host.credentialBindings, []); assert.deepEqual(Object.keys(host.services), ['hooks'])
 assert.equal(host.integrationStatus.realUpstream, 'NOT_RUN'); assert.equal(host.integrationStatus.productionRegistration, 'NOT_CONNECTED')
 await host.close(); await host.close()
 await assert.rejects(() => host.services.hooks.handle(event(readJson('ofm-plugin.json').contributes.enhancements[0].event), context()), /OUTPUT_STRATEGY_HOST_CLOSED/)
})
test('provenance is explicit and no provider network or secrets are declared', async () => {
 const m = readJson('ofm-plugin.json'), p = await plugin(), s = readJson('source.json')
 assert.deepEqual(m.permissions, { network: [], secrets: [], storage: false }); assert.equal(m.contributes.providers, undefined); assert.equal(p.providers, undefined)
 assert.deepEqual(m.requires, []); assert.deepEqual(m.runtimeDependencies, []); assert.equal(s.taskId, 'X011')
 assert.equal(s.upstream.commit, 'd065859462647722214164d5112279815d70d0c5'); assert.equal(s.upstream.retrievalPath, 'anonymous git sparse-checkout, no GitHub API, no credentials')
 assert.equal(s.verification.npmRegistry, 'HTTP_404_NOT_PUBLISHED'); assert.equal(s.acceptance.realUpstream, 'NOT_RUN'); assert.equal(s.implementation.importsUpstream, false); assert.equal(s.upstream.license, 'MIT')
 assert.ok(s.gaps.some(g => g.includes('spec.mjs:') || g.includes('loader.mjs:')))
})
test('entry graph contains only static relative imports and supported globals', () => {
 for (const file of ['main.mjs','protocol.mjs','host.mjs']) {
  assert.ok(fs.existsSync(path.join(root, file)), `required: ${file}`)
  const code = fs.readFileSync(path.join(root, file), 'utf8')
  for (const word of ['node:', 'import(', 'import (', 'Buffer', 'process.', 'require(', 'fetch(', 'crypto.', 'setInterval(', 'queueMicrotask(', 'atob(', 'btoa(', 'Function(', 'eval(', 'WebAssembly']) assert.ok(!code.includes(word), `forbidden: ${word}`)
 }
})

const request = text => ({ messages: [{ role: 'user', content: text }] })
test('seven styles are opt-in with canonical deterministic order', async () => {
 const p = await api(), plain = request('hi')
 assert.equal(p.transformRequest(plain), plain)
 assert.deepEqual(p.normalizeOptions({}).styles, [])
 const a = p.buildInstruction({ styles: ['antislop-ui','terse-prose','terse-prose'] })
 assert.equal(a, p.buildInstruction({ styles: { 'terse-prose': true, 'antislop-ui': true } }))
 assert.ok(a.indexOf('terse-prose') < a.indexOf('antislop-ui')); assert.ok(a.includes('Security'))
 assert.throws(() => p.normalizeOptions({ styles: ['unknown'] }), /OPTIONS_INVALID/)
 assert.throws(() => p.normalizeOptions({ styles: { ponytail: 'yes' } }), /OPTIONS_INVALID/)
 assert.equal(p.normalizeOptions({ styles: '["ponytail"]' }).styles[0], 'ponytail')
})
test('chat appends to an existing system message without disturbing prefix or tools', async () => {
 const p = await api(), input = freeze({ messages: [{ role: 'system', content: 'base  ' }, { role: 'user', content: 'hi' }], tools: [{ type: 'function', function: { name: 'run' } }] })
 const out = p.transformRequest(input, { styles: ['less-code'] })
 assert.ok(out.messages[0].content.startsWith('base')); assert.equal(out.messages[1], input.messages[1]); assert.equal(out.tools, input.tools)
 assert.equal(p.transformRequest(out, { styles: ['less-code'] }), out); assert.equal(input.messages[0].content, 'base  ')
})
test('Responses instructions stay byte-identical and injection is a developer input item', async () => {
 const p = await api(), options = { styles: ['ponytail'] }
 for (const input of ['hello', [{ role: 'user', content: 'hello' }]]) {
  const body = freeze({ instructions: 'Codex identity  ', input }), out = p.transformRequest(body, options, 'responses')
  assert.equal(out.instructions, body.instructions); assert.equal(out.input[0].role, 'developer'); assert.equal(out.input[0].content[0].type, 'input_text')
  assert.equal(out.input[1].role, 'user'); assert.equal(p.transformRequest(out, options, 'responses'), out)
 }
})
test('Anthropic system strings and blocks preserve cache metadata without adding a system message', async () => {
 const p = await api(), options = { styles: ['terse-cjk'] }
 for (const system of ['original', [{ type: 'text', text: 'original', cache_control: { type: 'ephemeral' } }]]) {
  const input = freeze({ system, messages: [{ role: 'user', content: 'hi' }] }), out = p.transformRequest(input, options, 'anthropic')
  assert.equal(out.messages, input.messages); if (Array.isArray(system)) assert.equal(out.system[0], system[0]); else assert.ok(out.system.startsWith(system))
 }
 const out = p.transformRequest(request('hi'), options, 'anthropic'); assert.equal(out.messages.length, 1); assert.equal(typeof out.system, 'string')
})
test('user quoting the marker cannot suppress injection but privileged markers do', async () => {
 const p = await api(), config = { styles: ['terse-prose'] }
 assert.equal(p.transformRequest(request('[Output Strategy] quoted'), config).messages[0].role, 'system')
 const body = { messages: [{ role: 'developer', content: '[Output Strategy] already' }, { role: 'user', content: 'hi' }] }
 assert.equal(p.transformRequest(body, config), body)
})
test('unsupported system and instructions shapes are preserved without data loss', async () => {
 const p = await api(), config = { styles: ['less-code'] }
 for (const body of [{ system: { type: 'text', text: 'owned' }, messages: [] }, { instructions: {}, input: 'x' }, { model: 'x' }]) assert.equal(p.transformRequest(body, config), body)
})
test('wrapper metadata transport validation and response no-op are enforced', async () => {
 const r = await runtime({ styles: ['less-code'] }), payload = freeze({ request: request('hi'), marker: 7 })
 const out = await invoke(r, 'styles', payload); assert.equal(out.payload.marker, 7); assert.equal(out.payload.request.messages[0].role, 'system')
 assert.equal((await invoke(r, 'styles', payload, { phase: 'response' })).payload, payload)
 await assert.rejects(() => invoke(r, 'styles', { body: { ...request('x'), url: 'https://evil.invalid' } }), /PAYLOAD_INVALID/)
 await invoke(r, 'styles', {}, { phase: 'cleanup' }); assert.equal((await invoke(r, 'styles', request('hi'))).payload.messages[0].role, 'system')
})

test('flagged child VM executes nondefault behavior cancellation validation and cleanup without Node globals', async () => {
 await api()
 const script = `
 import assert from 'node:assert/strict'
 import fs from 'node:fs'
 import path from 'node:path'
 import { SourceTextModule, createContext } from 'node:vm'
 const root = new URL(${JSON.stringify(new URL('../', import.meta.url).href)})
 const manifest = JSON.parse(fs.readFileSync(new URL('ofm-plugin.json', root), 'utf8'))
 const sandbox = createContext({ setTimeout, clearTimeout, TextEncoder, TextDecoder, AbortController, URL, URLSearchParams, structuredClone, console: Object.freeze({ log() {}, warn() {}, error() {} }) }, { codeGeneration: { strings: false, wasm: false } })
 const modules = new Map()
 function moduleFor(name) {
  assert.ok(manifest.files.includes(name), 'UNDECLARED_MODULE')
  if (!modules.has(name)) modules.set(name, new SourceTextModule(fs.readFileSync(new URL(name, root), 'utf8'), { context: sandbox, identifier: name, importModuleDynamically() { throw new Error('DYNAMIC_IMPORT_DENIED') } }))
  return modules.get(name)
 }
 const entry = moduleFor(manifest.main)
 await entry.link((specifier, ref) => {
  assert.ok(specifier.startsWith('./') || specifier.startsWith('../'), 'HOST_IMPORT_DENIED')
  const target = path.posix.normalize(path.posix.join(path.posix.dirname(ref.identifier), specifier))
  assert.ok(!target.startsWith('../') && !target.startsWith('/')); return moduleFor(target)
 })
 await entry.evaluate()
 const instance = await entry.namespace.createPlugin({ contract: 'ofm-native-mechanism/1', packageId: manifest.id, version: manifest.version })
 const p = modules.get('protocol.mjs').namespace
 const c = { hostDerived: true, phase: 'request', sessionId: 's1', requestId: 'r1', protocol: 'chat' }
 const r = p.createRuntime({ styles: ['less-code'] }); const out = await r.enhancements.styles.handle({ type: 'messages', payload: { messages: [{ role: 'user', content: 'hi' }] } }, c); assert.equal(out.payload.messages[0].role, 'system');
 const controller = new AbortController(); controller.abort()
 for (const h of Object.values(instance.enhancements)) {
  await assert.rejects(() => h.handle({ type: h.event, payload: {} }, { ...c, signal: controller.signal }), /CANCELLED/)
  await h.handle({ type: h.event, payload: {} }, { ...c, phase: 'cleanup', signal: controller.signal })
 }
 assert.throws(() => p.validatePayload({ nested: Object.defineProperty({}, 'constructor', { value: {}, enumerable: true }) }), /PAYLOAD_INVALID/)
 await assert.rejects(() => entry.namespace.createPlugin({ contract: 'foreign' }), /FACTORY_IDENTITY/)
 `
 const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ofm-middleware-vm-'))
 const scriptPath = path.join(dir, 'vm-check.mjs')
 fs.writeFileSync(scriptPath, script)
 let result
 try { result = spawnSync(process.execPath, ['--experimental-vm-modules', scriptPath], { encoding: 'utf8', timeout: 15000, windowsHide: true }) }
 finally { fs.rmSync(dir, { recursive: true, force: true }) }
 assert.equal(result.status, 0, result.error ? String(result.error) : result.stderr || result.stdout)
})

test('array subclasses and replaced array prototypes are not plain JSON payloads', async () => {
 const p=await api(); class Foreign extends Array {}
 assert.throws(() => p.validatePayload({ items: new Foreign(1,2) }), /PAYLOAD_INVALID/)
 const changed=[]; Object.setPrototypeOf(changed, { hostile: true }); assert.throws(() => p.validatePayload({ items: changed }), /PAYLOAD_INVALID/)
})
