import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { fileURLToPath } from 'node:url'
import { spawnSync } from 'node:child_process'
import { assertContract, assessManifestAdmission } from '../../../sdk/index.mjs'
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const identity = { contract: 'ofm-native-mechanism/1', packageId: 'middleware-fovea', version: '0.1.0' }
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
 assert.equal(m.schemaVersion, 3); assert.equal(m.providerApi, 3); assert.equal(m.extensions.taskId, 'X019')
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
 for (const patch of [{ contract: 'foreign' }, { packageId: 'other' }, { version: '9.0.0' }]) await assert.rejects(() => createPlugin({ ...identity, ...patch }), /FOVEA_FACTORY_IDENTITY/)
 await assert.rejects(() => createPlugin(null), /FOVEA_FACTORY_IDENTITY/)
})
test('unknown and non-record configuration are refused', async () => {
 const p = await api()
 for (const bad of [null, [], { unexpected: true }]) assert.throws(() => p.normalizeOptions(bad), /FOVEA_(OPTIONS_INVALID|PAYLOAD_INVALID)/)
 await assert.rejects(() => plugin({ unexpected: true }), /FOVEA_OPTIONS_INVALID/)
})
test('pollution keys and inherited objects cannot enter payloads or configuration', async () => {
 const p = await api()
 for (const key of ['__proto__','constructor','prototype']) {
  const bad = Object.defineProperty({}, key, { value: {}, enumerable: true })
  assert.throws(() => p.validatePayload({ nested: [bad] }), /FOVEA_PAYLOAD_INVALID/)
  await assert.rejects(() => plugin(bad), /FOVEA_(PAYLOAD_INVALID|OPTIONS_INVALID)/)
 }
 assert.throws(() => p.validatePayload(Object.create({ inherited: true })), /FOVEA_PAYLOAD_INVALID/); assert.equal({}.polluted, undefined)
})
test('JSON validation bounds graphs and rejects accessors cycles and non-JSON values', async () => {
 const { validatePayload } = await api(), cycle = {}; cycle.self = cycle
 let touched = false, deep = {}; for (let i = 0; i < 66; i++) deep = { x: deep }
 const accessor = Object.defineProperty({}, 'x', { enumerable: true, get() { touched = true; return 1 } })
 for (const v of [cycle, deep, accessor, new Date(), { x: NaN }, { x: undefined }, { [Symbol('x')]: 1 }, { x: Array(100001).fill(0) }]) assert.throws(() => validatePayload(v), /FOVEA_PAYLOAD_INVALID/)
 assert.equal(touched, false); assert.throws(() => validatePayload({ text: 'x'.repeat(4194304) }), /FOVEA_PAYLOAD_TOO_LARGE/)
})
test('host trust phase and account scope are checked', async () => {
 const p = await plugin(), h = Object.values(p.enhancements)[0], payload = { untouched: 1 }
 assert.equal((await h.handle(event(h.event, payload), context({ hostDerived: false }))).payload, payload)
 assert.equal((await h.handle(event(h.event, payload), context({ phase: 'unrelated' }))).payload, payload)
 await assert.rejects(() => h.handle(event('unknown', payload), context()), /FOVEA_EVENT_INVALID/)
 await assert.rejects(() => h.handle(event(h.event, payload, { accountRef: { ...accountRef, accountId: 'a2' } }), context()), /FOVEA_ACCOUNT_SCOPE_MISMATCH/)
})
test('cancellation refuses work but cleanup is always possible', async () => {
 const p = await plugin(), controller = new AbortController(); controller.abort()
 for (const h of Object.values(p.enhancements)) {
  await assert.rejects(() => h.handle(event(h.event), context({ signal: controller.signal })), /CANCELLED/)
  assert.deepEqual(await h.handle(event(h.event), context({ phase: 'cleanup', signal: controller.signal })), { payload: {} })
 }
})
test('host factory requires configuration exposes hooks only and closes', async () => {
 await api(); const { createMiddlewareFoveaHostServices: factory } = await import('../host.mjs')
 assert.throws(() => factory({}), /FOVEA_CONFIGURATION_REQUIRED/)
 const host = factory({ configuration: {} })
 assert.equal(host.adapter, null); assert.equal(host.providerDescriptor, null); assert.deepEqual(host.requestProfiles, {}); assert.deepEqual(host.credentialBindings, []); assert.deepEqual(Object.keys(host.services), ['hooks'])
 assert.equal(host.integrationStatus.realUpstream, 'NOT_RUN'); assert.equal(host.integrationStatus.productionRegistration, 'NOT_CONNECTED')
 await host.close(); await host.close()
 await assert.rejects(() => host.services.hooks.handle(event(readJson('ofm-plugin.json').contributes.enhancements[0].event), context()), /FOVEA_HOST_CLOSED/)
})
test('provenance is explicit and no provider network or secrets are declared', async () => {
 const m = readJson('ofm-plugin.json'), p = await plugin(), s = readJson('source.json')
 assert.deepEqual(m.permissions, { network: [], secrets: [], storage: false }); assert.equal(m.contributes.providers, undefined); assert.equal(p.providers, undefined)
 assert.deepEqual(m.requires, []); assert.deepEqual(m.runtimeDependencies, []); assert.equal(s.taskId, 'X019')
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

const small = { threshold: 0, keep_recent: 1, keep_recent_tokens: 0, cut_step: 1, tool_head: 10, tool_tail: 5, text_head: 10, text_tail: 5 }
const history = () => ({ messages: [{ role: 'system', content: 's'.repeat(500) }, { role: 'user', content: 'task'.repeat(100) }, { role: 'assistant', content: 'a'.repeat(500), tool_calls: [{ id: 't', function: { arguments: 'x'.repeat(500) } }] }, { role: 'tool', tool_call_id: 't', content: 'b'.repeat(500) }, { role: 'user', content: 'now'.repeat(100) }] })
test('defaults and malformed options are explicit', async () => {
 const p = await api(), o = p.normalizeOptions({})
 assert.equal(o.threshold, 96000); assert.equal(o.keep_recent, 12); assert.equal(o.cut_step, 24); assert.equal(o.saccade, 'off')
 for (const config of [{ threshold: -1 }, { keep_recent: 1.5 }, { cut_step: 0 }, { saccade: 'yes' }, { protect: ['['] }, { drop_old_images: 'yes' }]) assert.throws(() => p.normalizeOptions(config), /OPTIONS_INVALID/)
})
test('thins only eligible old history and leaves count ids tool calls task and live turn intact', async () => {
 const p = await api(), input = freeze(history()), out = p.transformRequest(input, small)
 assert.equal(out.messages.length, input.messages.length); assert.equal(out.messages[0], input.messages[0]); assert.equal(out.messages[1], input.messages[1]); assert.equal(out.messages[4], input.messages[4])
 assert.ok(out.messages[2].content.length < 100); assert.ok(out.messages[3].content.length < 100); assert.equal(out.messages[3].tool_call_id, 't'); assert.equal(out.messages[2].tool_calls, input.messages[2].tool_calls)
 assert.equal(p.transformRequest(out, small), out); assert.equal(input.messages[3].content.length, 500)
})
test('threshold count token and block boundaries each protect their intended region', async () => {
 const p = await api(), body = history()
 assert.equal(p.transformRequest(body), body); assert.equal(p.transformRequest(body, { ...small, threshold: 100000 }), body)
 assert.equal(p.transformRequest(body, { ...small, keep_recent: 5 }), body); assert.equal(p.transformRequest(body, { ...small, keep_recent_tokens: 100000 }), body)
 assert.equal(p.transformRequest(body, { ...small, cut_step: 24 }), body)
 const many = { messages: Array.from({ length: 7 }, (_, i) => ({ role: 'assistant', content: String(i).repeat(500) })) }
 const out = p.transformRequest(many, { ...small, cut_step: 4 }); assert.equal(out.messages[3].content.length < 100, true); assert.equal(out.messages[4], many.messages[4])
})
test('saccade and trusted assistant state release only the old task', async () => {
 const p = await api(), body = history()
 const collapsed = p.transformRequest(body, { ...small, saccade: 'always' }); assert.ok(collapsed.messages[1].content.includes('prior topic')); assert.equal(collapsed.messages[0], body.messages[0])
 const state = { role: 'assistant', content: '[STATE]'+ 'z'.repeat(500) }; body.messages.splice(3, 0, state)
 const out = p.transformRequest(body, { ...small, state_marker: '[STATE]' }); assert.equal(out.messages[3], state); assert.ok(out.messages[1].content.length < 100)
 body.messages[3] = { role: 'user', content: state.content }; assert.equal(p.transformRequest(body, { ...small, state_marker: '[STATE]' }).messages[1], body.messages[1])
})
test('auto topic shift ignores short continuations harness blocks and tool results', async () => {
 const p = await api(), old = 'database schema migration index constraints '.repeat(20)
 const body = { messages: [{ role: 'user', content: old }, { role: 'assistant', content: 'old'.repeat(100) }, { role: 'user', content: 'ocean marine biology fish ecosystem' }] }
 assert.ok(p.transformRequest(body, { ...small, saccade: 'auto' }).messages[0].content.includes('prior topic'))
 for (const text of ['continue', 'database schema migration constraints', '<system-reminder>ocean marine fish ecosystem</system-reminder>']) { body.messages[2].content = text; assert.equal(p.transformRequest(body, { ...small, saccade: 'auto' }).messages[0], body.messages[0]) }
})
test('protect patterns and signed thinking survive while old images become native text notes', async () => {
 const p = await api(), thought = { type: 'thinking', thinking: 'x'.repeat(500), signature: 'signed' }, image = { type: 'image', source: { data: 'payload' }, cache_control: { type: 'ephemeral' } }
 const body = { messages: [{ role: 'assistant', content: [thought, { type: 'text', text: 'KEEP'+ 'x'.repeat(500) }] }, { role: 'user', content: [image] }, { role: 'user', content: 'now' }] }
 const out = p.transformRequest(freeze(body), { ...small, protect: ['^KEEP'] }); assert.equal(out.messages[0], body.messages[0]); assert.equal(out.messages[1].content[0].type, 'text'); assert.equal(out.messages[1].content[0].source, undefined); assert.deepEqual(out.messages[1].content[0].cache_control, image.cache_control)
})
test('Anthropic and Responses tool pairing remains complete', async () => {
 const p = await api(), a = { messages: [{ role: 'assistant', content: [{ type: 'tool_use', id: 't', name: 'read', input: { text: 'x'.repeat(500) } }] }, { role: 'user', content: [{ type: 'tool_result', tool_use_id: 't', content: [{ type: 'text', text: 'b'.repeat(500) }] }] }, { role: 'user', content: 'now' }] }
 const out = p.transformRequest(freeze(a), small); assert.equal(out.messages[0], a.messages[0]); assert.equal(out.messages[1].content[0].tool_use_id, 't'); assert.ok(out.messages[1].content[0].content[0].text.length < 100)
 const b = { input: [{ type: 'function_call', call_id: 'f', arguments: 'keep'.repeat(200) }, { type: 'function_call_output', call_id: 'f', output: 'z'.repeat(500) }, { role: 'user', content: 'now' }] }
 const result = p.transformRequest(freeze(b), small); assert.equal(result.input[0], b.input[0]); assert.equal(result.input[1].call_id, 'f'); assert.ok(result.input[1].output.length < 100)
})
test('Gemini keeps function calls signatures and non-image media while thinning response strings', async () => {
 const p = await api(), body = { contents: [{ role: 'model', parts: [{ text: 'x'.repeat(500), thoughtSignature: 'signed' }, { functionCall: { name: 'read', args: { x: 'x'.repeat(500) } } }] }, { role: 'user', parts: [{ functionResponse: { name: 'read', id: 't', response: { nested: { text: 'x'.repeat(500) }, count: 9 } } }, { inlineData: { mimeType: 'application/pdf', data: 'payload' } }] }, { role: 'user', parts: [{ text: 'now' }] }] }
 const out = p.transformRequest(freeze(body), small); assert.equal(out.contents[0], body.contents[0]); assert.equal(out.contents[1].parts[0].functionResponse.id, 't'); assert.ok(out.contents[1].parts[0].functionResponse.response.nested.text.length < 100); assert.equal(out.contents[1].parts[1], body.contents[1].parts[1])
})
test('unicode cuts never split surrogate pairs and tail zero never retains full text', async () => {
 const p = await api(), body = { messages: [{ role: 'assistant', content: '😀'.repeat(200) }, { role: 'user', content: 'now' }] }
 const out = p.transformRequest(body, { ...small, text_head: 3, text_tail: 3 }).messages[0].content
 assert.ok(out.startsWith('😀')); assert.ok(out.endsWith('😀')); assert.equal(out.includes(String.fromCharCode(0xfffd)), false)
 assert.ok(p.transformRequest(body, { ...small, text_head: 0, text_tail: 0 }).messages[0].content.length < 100)
 const r = await runtime(small); const wrapped = { body: history(), marker: 2 }; assert.equal((await invoke(r, 'thin', wrapped)).payload.marker, 2)
 await invoke(r, 'thin', {}, { phase: 'cleanup' }); assert.ok((await invoke(r, 'thin', history())).payload.messages[3].content.length < 100)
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
 const r = p.createRuntime({ threshold: 0, keep_recent: 1, keep_recent_tokens: 0, cut_step: 1, text_head: 5, text_tail: 5 }); const out = await r.enhancements.thin.handle({ type: 'messages', payload: { messages: [{ role: 'assistant', content: 'x'.repeat(500) }, { role: 'user', content: 'now' }] } }, c); assert.ok(out.payload.messages[0].content.length < 100);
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
