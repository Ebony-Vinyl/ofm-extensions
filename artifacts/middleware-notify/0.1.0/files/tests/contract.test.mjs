import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { fileURLToPath } from 'node:url'
import { spawnSync } from 'node:child_process'
import { assertContract, assessManifestAdmission } from '../../../sdk/index.mjs'
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const identity = { contract: 'ofm-native-mechanism/1', packageId: 'middleware-notify', version: '0.1.0' }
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
 assert.equal(m.schemaVersion, 3); assert.equal(m.providerApi, 3); assert.equal(m.extensions.taskId, 'X052')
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
 for (const patch of [{ contract: 'foreign' }, { packageId: 'other' }, { version: '9.0.0' }]) await assert.rejects(() => createPlugin({ ...identity, ...patch }), /NOTIFY_FACTORY_IDENTITY/)
 await assert.rejects(() => createPlugin(null), /NOTIFY_FACTORY_IDENTITY/)
})
test('unknown and non-record configuration are refused', async () => {
 const p = await api()
 for (const bad of [null, [], { unexpected: true }]) assert.throws(() => p.normalizeOptions(bad), /NOTIFY_(OPTIONS_INVALID|PAYLOAD_INVALID)/)
 await assert.rejects(() => plugin({ unexpected: true }), /NOTIFY_OPTIONS_INVALID/)
})
test('pollution keys and inherited objects cannot enter payloads or configuration', async () => {
 const p = await api()
 for (const key of ['__proto__','constructor','prototype']) {
  const bad = Object.defineProperty({}, key, { value: {}, enumerable: true })
  assert.throws(() => p.validatePayload({ nested: [bad] }), /NOTIFY_PAYLOAD_INVALID/)
  await assert.rejects(() => plugin(bad), /NOTIFY_(PAYLOAD_INVALID|OPTIONS_INVALID)/)
 }
 assert.throws(() => p.validatePayload(Object.create({ inherited: true })), /NOTIFY_PAYLOAD_INVALID/); assert.equal({}.polluted, undefined)
})
test('JSON validation bounds graphs and rejects accessors cycles and non-JSON values', async () => {
 const { validatePayload } = await api(), cycle = {}; cycle.self = cycle
 let touched = false, deep = {}; for (let i = 0; i < 66; i++) deep = { x: deep }
 const accessor = Object.defineProperty({}, 'x', { enumerable: true, get() { touched = true; return 1 } })
 for (const v of [cycle, deep, accessor, new Date(), { x: NaN }, { x: undefined }, { [Symbol('x')]: 1 }, { x: Array(100001).fill(0) }]) assert.throws(() => validatePayload(v), /NOTIFY_PAYLOAD_INVALID/)
 assert.equal(touched, false); assert.throws(() => validatePayload({ text: 'x'.repeat(4194304) }), /NOTIFY_PAYLOAD_TOO_LARGE/)
})
test('host trust phase and account scope are checked', async () => {
 const p = await plugin(), h = Object.values(p.enhancements)[0], payload = { untouched: 1 }
 assert.equal((await h.handle(event(h.event, payload), context({ hostDerived: false }))).payload, payload)
 assert.equal((await h.handle(event(h.event, payload), context({ phase: 'unrelated' }))).payload, payload)
 await assert.rejects(() => h.handle(event('unknown', payload), context()), /NOTIFY_EVENT_INVALID/)
 await assert.rejects(() => h.handle(event(h.event, payload, { accountRef: { ...accountRef, accountId: 'a2' } }), context()), /NOTIFY_ACCOUNT_SCOPE_MISMATCH/)
})
test('cancellation refuses work but cleanup is always possible', async () => {
 const p = await plugin(), controller = new AbortController(); controller.abort()
 for (const h of Object.values(p.enhancements)) {
  await assert.rejects(() => h.handle(event(h.event), context({ signal: controller.signal })), /CANCELLED/)
  assert.deepEqual(await h.handle(event(h.event), context({ phase: 'cleanup', signal: controller.signal })), { payload: {} })
 }
})
test('host factory requires configuration exposes hooks only and closes', async () => {
 await api(); const { createMiddlewareNotifyHostServices: factory } = await import('../host.mjs')
 assert.throws(() => factory({}), /NOTIFY_CONFIGURATION_REQUIRED/)
 const host = factory({ configuration: {} })
 assert.equal(host.adapter, null); assert.equal(host.providerDescriptor, null); assert.deepEqual(host.requestProfiles, {}); assert.deepEqual(host.credentialBindings, []); assert.deepEqual(Object.keys(host.services), ['hooks'])
 assert.equal(host.integrationStatus.realUpstream, 'NOT_RUN'); assert.equal(host.integrationStatus.productionRegistration, 'NOT_CONNECTED')
 await host.close(); await host.close()
 await assert.rejects(() => host.services.hooks.handle(event(readJson('ofm-plugin.json').contributes.enhancements[0].event), context()), /NOTIFY_HOST_CLOSED/)
})
test('provenance is explicit and no provider network or secrets are declared', async () => {
 const m = readJson('ofm-plugin.json'), p = await plugin(), s = readJson('source.json')
 assert.deepEqual(m.permissions, { network: [], secrets: [], storage: false }); assert.equal(m.contributes.providers, undefined); assert.equal(p.providers, undefined)
 assert.deepEqual(m.requires, []); assert.deepEqual(m.runtimeDependencies, []); assert.equal(s.taskId, 'X052')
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

const opts = { minMinutes: 0, cooldownSeconds: 30 }
test('defaults preserve metadata-only privacy and malformed options fail early', async () => {
 const p = await api(), o = p.normalizeOptions({}); assert.equal(o.minMinutes, 3); assert.equal(o.includeText, false); assert.equal(o.errors, true)
 for (const bad of [{ minMinutes: -1 }, { includeText: 'yes' }, { agents: [1] }, { maxTextLength: 2001 }, { channels: [{ url: 'https://evil.invalid' }] }]) assert.throws(() => p.normalizeOptions(bad), /OPTIONS_INVALID/)
 const note = p.notificationMessage({ agent: 'agent', model: 'm', project: 'project', startedAt: 0 }, 180000, true, 'SECRET', o)
 assert.equal(JSON.stringify(note).includes('SECRET'), false); assert.equal(note.event.seconds, 180)
})
test('text is explicitly opt-in bounded and whitespace folded', async () => {
 const p = await api(), note = p.notificationMessage({ agent: 'ofm', model: 'm', project: 'p', startedAt: 0 }, 1000, true, 'a   b   c   d', p.normalizeOptions({ includeText: true, maxTextLength: 5 }))
 assert.ok(note.body.includes('a b c')); assert.equal(note.body.includes('   '), false)
})
test('turn lifecycle applies duration threshold and preserves hook payloads', async () => {
 let now = 0; const sent = [], r = await runtime({}, { clock: () => now, notificationPort: { async send(v) { sent.push(v) } } })
 const start = { marker: 1 }; assert.equal((await invoke(r, 'start', start, { phase: 'event', agent: 'ofm', model: 'm' })).payload, start)
 now = 179999; await invoke(r, 'end', { success: true }, { phase: 'event' }); assert.equal(sent.length, 0)
 await invoke(r, 'start', {}, { phase: 'event' }); now += 180000; await invoke(r, 'end', { success: true, text: 'secret' }, { phase: 'event' }); assert.equal(sent.length, 1); assert.equal(JSON.stringify(sent[0]).includes('secret'), false)
})
test('cooldown errors agent and local-origin filters cannot be bypassed by request fields', async () => {
 let now = 100000; const sent = [], r = await runtime({ ...opts, agents: ['ofm'], errors: false }, { clock: () => now, notificationPort: { async send(v) { sent.push(v) } } })
 for (const extra of [{ agent: 'other' }, { origin: 'remote', agent: 'ofm' }, { nested: true, agent: 'ofm' }]) { await invoke(r, 'start', { agent: 'ofm' }, { phase: 'event', ...extra }); await invoke(r, 'end', { success: true }, { phase: 'event', ...extra }) }
 assert.equal(sent.length, 0)
 await invoke(r, 'start', {}, { phase: 'event', agent: 'ofm' }); await invoke(r, 'end', { success: false }, { phase: 'event', agent: 'ofm' }); assert.equal(sent.length, 0)
 for (let n=0; n<2; n++) { await invoke(r, 'start', {}, { phase: 'event', agent: 'ofm' }); await invoke(r, 'end', { success: true }, { phase: 'event', agent: 'ofm' }) }; assert.equal(sent.length, 1)
 now += 30000; await invoke(r, 'start', {}, { phase: 'event', agent: 'ofm' }); await invoke(r, 'end', { success: true }, { phase: 'event', agent: 'ofm' }); assert.equal(sent.length, 2)
})
test('no port means explicit NOT_READY rather than pretending a push was sent', async () => {
 const r = await runtime(opts); await invoke(r, 'start', {}, { phase: 'event' }); await assert.rejects(() => invoke(r, 'end', { success: true }, { phase: 'event' }), /NOTIFICATION_PORT_REQUIRED/)
 const disabled = await runtime({ ...opts, enabled: false }); await invoke(disabled, 'start', {}, { phase: 'event' }); await assert.doesNotReject(() => invoke(disabled, 'end', { success: true }, { phase: 'event' }))
})
test('whole and native streamed responses complete only final answers not tool requests', async () => {
 const sent = [], r = await runtime(opts, { notificationPort: { async send(v) { sent.push(v) } } })
 await invoke(r, 'start', {}, { phase: 'event' })
 const tool = { executeEvent: { type: 'finish', requestId: 'r1', sequence: 1, reason: 'tool_calls' } }; assert.equal((await invoke(r, 'observe', tool, { phase: 'stream' })).payload, tool); assert.equal(sent.length, 0)
 await invoke(r, 'observe', { response: { choices: [{ message: { content: 'done' }, finish_reason: 'stop' }] } }, { phase: 'response' }); assert.equal(sent.length, 1)
 await invoke(r, 'start', {}, { phase: 'event', sessionId: 's2' }, { sessionId: 's2' }); await invoke(r, 'observe', { executeEvent: { type: 'finish', requestId: 'r1', sequence: 2, reason: 'stop' } }, { phase: 'stream', sessionId: 's2' }, { sessionId: 's2' }); assert.equal(sent.length, 2)
})
test('cleanup and close release pending turns and stale state', async () => {
 const sent = [], r = await runtime(opts, { notificationPort: { async send(v) { sent.push(v) } } })
 await invoke(r, 'start', {}, { phase: 'event' }); await invoke(r, 'observe', {}, { phase: 'cleanup' }); await invoke(r, 'end', { success: true }, { phase: 'event' }); assert.equal(sent.length, 0)
 await invoke(r, 'start', {}, { phase: 'event' }); await invoke(r, 'release', {}, { phase: 'event' }); await invoke(r, 'end', { success: true }, { phase: 'event' }); assert.equal(sent.length, 0)
 r.close(); await assert.rejects(() => invoke(r, 'start', {}, { phase: 'event' }), /HOST_CLOSED/)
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
 const sent = [], r = p.createRuntime({ minMinutes: 0 }, { notificationPort: { async send(v) { sent.push(v) } } }); await r.enhancements.start.handle({ type: 'turn-start', payload: {} }, { ...c, phase: 'event' }); await r.enhancements.end.handle({ type: 'turn-end', payload: { success: true } }, { ...c, phase: 'event' }); assert.equal(sent.length, 1); const absent = p.createRuntime({ minMinutes: 0 }); await absent.enhancements.start.handle({ type: 'turn-start', payload: {} }, { ...c, phase: 'event' }); await assert.rejects(() => absent.enhancements.end.handle({ type: 'turn-end', payload: { success: true } }, { ...c, phase: 'event' }), /NOTIFICATION_PORT_REQUIRED/);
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

test('delivery failures are explicit and do not spend successful-send cooldown', async () => {
 let attempts = 0; const r = await runtime(opts, { notificationPort: { async send() { return { ok: ++attempts > 1 } } } })
 await invoke(r, 'start', {}, { phase: 'event' }); await assert.rejects(() => invoke(r, 'end', { success: true }, { phase: 'event' }), /DELIVERY_FAILED/)
 await invoke(r, 'end', { success: true }, { phase: 'event' }); assert.equal(attempts, 2)
})
test('concurrent terminal events single-flight delivery and close aborts its cooperative port', async () => {
 let release, attempts = 0, signal; const gate = new Promise(resolve => { release = resolve })
 const r = await runtime(opts, { notificationPort: { async send(_v, context) { attempts++; signal = context.signal; await gate } } })
 await invoke(r, 'start', {}, { phase: 'event' }); const a = invoke(r, 'end', { success: true }, { phase: 'event' }); const b = invoke(r, 'end', { success: true }, { phase: 'event' })
 await new Promise(resolve => setTimeout(resolve, 0)); r.close(); release(); await Promise.allSettled([a,b]); assert.equal(attempts, 1); assert.equal(signal.aborted, true)
})
test('close aborts every in-flight turn while duplicate terminals remain single-flight', { timeout: 2000 }, async () => {
 const signals = [], started = []
 let ready
 const bothStarted = new Promise(resolve => { ready = resolve })
 const r = await runtime({ ...opts, cooldownSeconds: 0 }, { clock: () => 0, notificationPort: { send(_message, { signal }) {
  signals.push(signal); if (signals.length === 2) ready()
  return new Promise((_resolve, reject) => { signal.addEventListener('abort', () => { started.push('aborted'); reject(new Error('CANCELLED')) }, { once: true }) })
 } } })
 for (const requestId of ['r1', 'r2']) await invoke(r, 'start', {}, { phase: 'event', requestId }, { turnId: requestId })
 const a = invoke(r, 'end', { success: true }, { phase: 'event' })
 const duplicate = invoke(r, 'observe', { executeEvent: { type: 'finish', reason: 'stop' } }, { phase: 'stream' })
 const b = invoke(r, 'end', { success: true }, { phase: 'event', requestId: 'r2' }, { turnId: 'r2' })
 const settling = Promise.allSettled([a, duplicate, b])
 await bothStarted; r.close(); r.close()
 const result = await settling
 assert.equal(signals.length, 2); assert.ok(signals.every(signal => signal.aborted)); assert.equal(started.length, 2)
 assert.deepEqual(result.map(row => row.status), ['rejected', 'fulfilled', 'rejected'])
 for (const row of [result[0], result[2]]) assert.match(row.reason.message, /CANCELLED/)
})

test('session end works without a turn id and cancels all pending turn state', async () => {
 const sent = [], r = await runtime(opts, { notificationPort: { async send(v) { sent.push(v) } } }); await invoke(r, 'start', {}, { phase: 'event' })
 await r.enhancements.release.handle({ type: 'session-end', sessionId: 's1', accountRef, payload: {} }, { hostDerived: true, phase: 'event', sessionId: 's1', accountRef })
 await invoke(r, 'end', { success: true }, { phase: 'event' }); assert.equal(sent.length, 0)
})

test('array subclasses and replaced array prototypes are not plain JSON payloads', async () => {
 const p=await api(); class Foreign extends Array {}
 assert.throws(() => p.validatePayload({ items: new Foreign(1,2) }), /PAYLOAD_INVALID/)
 const changed=[]; Object.setPrototypeOf(changed, { hostile: true }); assert.throws(() => p.validatePayload({ items: changed }), /PAYLOAD_INVALID/)
})
