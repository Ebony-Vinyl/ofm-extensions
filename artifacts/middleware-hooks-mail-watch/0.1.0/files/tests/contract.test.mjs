import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { fileURLToPath } from 'node:url'
import { spawnSync } from 'node:child_process'
import { assertContract, assessManifestAdmission } from '../../../sdk/index.mjs'
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const identity = { contract: 'ofm-native-mechanism/1', packageId: 'middleware-hooks-mail-watch', version: '0.1.0' }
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
 assert.equal(m.schemaVersion, 3); assert.equal(m.providerApi, 3); assert.equal(m.extensions.taskId, 'X053')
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
 for (const patch of [{ contract: 'foreign' }, { packageId: 'other' }, { version: '9.0.0' }]) await assert.rejects(() => createPlugin({ ...identity, ...patch }), /MAIL_WATCH_FACTORY_IDENTITY/)
 await assert.rejects(() => createPlugin(null), /MAIL_WATCH_FACTORY_IDENTITY/)
})
test('unknown and non-record configuration are refused', async () => {
 const p = await api()
 for (const bad of [null, [], { unexpected: true }]) assert.throws(() => p.normalizeOptions(bad), /MAIL_WATCH_(OPTIONS_INVALID|PAYLOAD_INVALID)/)
 await assert.rejects(() => plugin({ unexpected: true }), /MAIL_WATCH_OPTIONS_INVALID/)
})
test('pollution keys and inherited objects cannot enter payloads or configuration', async () => {
 const p = await api()
 for (const key of ['__proto__','constructor','prototype']) {
  const bad = Object.defineProperty({}, key, { value: {}, enumerable: true })
  assert.throws(() => p.validatePayload({ nested: [bad] }), /MAIL_WATCH_PAYLOAD_INVALID/)
  await assert.rejects(() => plugin(bad), /MAIL_WATCH_(PAYLOAD_INVALID|OPTIONS_INVALID)/)
 }
 assert.throws(() => p.validatePayload(Object.create({ inherited: true })), /MAIL_WATCH_PAYLOAD_INVALID/); assert.equal({}.polluted, undefined)
})
test('JSON validation bounds graphs and rejects accessors cycles and non-JSON values', async () => {
 const { validatePayload } = await api(), cycle = {}; cycle.self = cycle
 let touched = false, deep = {}; for (let i = 0; i < 66; i++) deep = { x: deep }
 const accessor = Object.defineProperty({}, 'x', { enumerable: true, get() { touched = true; return 1 } })
 for (const v of [cycle, deep, accessor, new Date(), { x: NaN }, { x: undefined }, { [Symbol('x')]: 1 }, { x: Array(100001).fill(0) }]) assert.throws(() => validatePayload(v), /MAIL_WATCH_PAYLOAD_INVALID/)
 assert.equal(touched, false); assert.throws(() => validatePayload({ text: 'x'.repeat(4194304) }), /MAIL_WATCH_PAYLOAD_TOO_LARGE/)
})
test('host trust phase and account scope are checked', async () => {
 const p = await plugin(), h = Object.values(p.enhancements)[0], payload = { untouched: 1 }
 assert.equal((await h.handle(event(h.event, payload), context({ hostDerived: false }))).payload, payload)
 assert.equal((await h.handle(event(h.event, payload), context({ phase: 'unrelated' }))).payload, payload)
 await assert.rejects(() => h.handle(event('unknown', payload), context()), /MAIL_WATCH_EVENT_INVALID/)
 await assert.rejects(() => h.handle(event(h.event, payload, { accountRef: { ...accountRef, accountId: 'a2' } }), context()), /MAIL_WATCH_ACCOUNT_SCOPE_MISMATCH/)
})
test('cancellation refuses work but cleanup is always possible', async () => {
 const p = await plugin(), controller = new AbortController(); controller.abort()
 for (const h of Object.values(p.enhancements)) {
  await assert.rejects(() => h.handle(event(h.event), context({ signal: controller.signal })), /CANCELLED/)
  assert.deepEqual(await h.handle(event(h.event), context({ phase: 'cleanup', signal: controller.signal })), { payload: {} })
 }
})
test('host factory requires configuration exposes hooks only and closes', async () => {
 await api(); const { createMiddlewareHooksMailWatchHostServices: factory } = await import('../host.mjs')
 assert.throws(() => factory({}), /MAIL_WATCH_CONFIGURATION_REQUIRED/)
 const host = factory({ configuration: {} })
 assert.equal(host.adapter, null); assert.equal(host.providerDescriptor, null); assert.deepEqual(host.requestProfiles, {}); assert.deepEqual(host.credentialBindings, []); assert.deepEqual(Object.keys(host.services), ['hooks'])
 assert.equal(host.integrationStatus.realUpstream, 'NOT_RUN'); assert.equal(host.integrationStatus.productionRegistration, 'NOT_CONNECTED')
 await host.close(); await host.close()
 await assert.rejects(() => host.services.hooks.handle(event(readJson('ofm-plugin.json').contributes.enhancements[0].event), context()), /MAIL_WATCH_HOST_CLOSED/)
})
test('provenance is explicit and no provider network or secrets are declared', async () => {
 const m = readJson('ofm-plugin.json'), p = await plugin(), s = readJson('source.json')
 assert.deepEqual(m.permissions, { network: [], secrets: [], storage: false }); assert.equal(m.contributes.providers, undefined); assert.equal(p.providers, undefined)
 assert.deepEqual(m.requires, []); assert.deepEqual(m.runtimeDependencies, []); assert.equal(s.taskId, 'X053')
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

const options = { to: ['owner@example.invalid'], watch: { errors: true, quotaExhausted: true, quotaLow: true, quotaLowPct: 90, providers: [] }, cooldownMinutes: { error: 10, quota: 240 }, maxMailsPerHour: 2 }
const failure = { provider: 'p', account: 'a', status: 500, errType: 'SERVER', err: 'failed' }
const usage = { accountRef: { packageId: 'p', providerId: 'p', accountId: 'a' }, state: 'known', windows: [{ id: 'w', state: 'known', used: 9, limit: 10, remaining: 1, resetsAt: null }] }
test('options defaults reject SMTP secrets and malformed cap watch or recipients', async () => {
 const p = await api(), o = p.normalizeOptions({}); assert.equal(o.watch.quotaExhausted, true); assert.equal(o.watch.quotaLow, false); assert.equal(o.maxMailsPerHour, 20); assert.equal(o.reportHours, 0)
 for (const bad of [{ smtp: { host: 'x' } }, { maxMailsPerHour: 0 }, { to: ['x'+String.fromCharCode(10)+'Bcc:evil'] }, { watch: { extra: true } }, { cooldownMinutes: { error: -1 } }, { reportHours: -1 }]) assert.throws(() => p.normalizeOptions(bad), /OPTIONS_INVALID/)
})
test('final provider errors only with allowlists and per-error cooldown', async () => {
 const p = await api(), initial = p.createWatchState()
 const first = p.selectAlerts({ errors: [failure, { ...failure, handedOn: true }, { ...failure, provider: 'other' }] }, { ...options, watch: { ...options.watch, providers: ['p'] } }, initial, 1000)
 assert.equal(first.alerts.length, 1); assert.equal(first.alerts[0].kind, 'error'); assert.equal(initial.sent.length, 0)
 assert.equal(p.selectAlerts({ errors: [failure] }, options, first.state, 1001).alerts.length, 0)
 assert.equal(p.selectAlerts({ errors: [failure] }, options, first.state, 601000).alerts.length, 1)
})
test('quota thresholds normalize actual units and skip unknown stale and zero-limit windows', async () => {
 const p = await api(), low = p.selectAlerts({ usage }, options, undefined, 1000); assert.equal(low.alerts[0].kind, 'quotaLow'); assert.equal(low.alerts[0].used, 90)
 const exhausted = structuredClone(usage); exhausted.windows[0].used = 10; assert.equal(p.selectAlerts({ usage: exhausted }, options, low.state, 1001).alerts[0].kind, 'quotaExhausted')
 for (const change of [{ state: 'unknown', used: null, limit: null }, { used: null }, { limit: 0 }, { resetsAt: '1970-01-01T00:00:00.000Z' }]) { const u = structuredClone(usage); Object.assign(u.windows[0], change); assert.equal(p.selectAlerts({ usage: u }, options, undefined, 1000).alerts.length, 0) }
})
test('hourly cap has an exact sliding boundary independent from per-kind cooldown', async () => {
 const p = await api(), errors = [0,1,2].map(n => ({ ...failure, provider: 'p'+n }))
 const first = p.selectAlerts({ errors }, options, undefined, 1000); assert.equal(first.alerts.length, 2)
 assert.equal(p.selectAlerts({ errors: [{ ...failure, provider: 'p3' }] }, options, first.state, 3599999).alerts.length, 0)
 assert.equal(p.selectAlerts({ errors: [{ ...failure, provider: 'p3' }] }, options, first.state, 3601000).alerts.length, 1)
})
test('templates replace known variables only and block header injection', async () => {
 const p = await api(), msg = p.renderMail({ ...failure, kind: 'error' }, p.normalizeOptions({ ...options, subject: '[OFM] {{kind}} {{provider}}', body: '{{detail}} {{missing}}' }), 0)
 assert.equal(msg.subject, '[OFM] error p'); assert.ok(msg.body.includes('failed')); assert.equal(msg.body.includes('{{missing}}'), false)
 assert.throws(() => p.renderMail({ ...failure, kind: 'error', provider: 'p'+String.fromCharCode(13,10)+'Bcc:x' }, p.normalizeOptions(options), 0), /HEADER_INVALID/)
})
test('digest never invents zero usage from unknown row values', async () => {
 const p = await api(), d = p.summarizeRows([{ provider: 'p', model: 'm', status: 200, tokensIn: 0, tokensOut: 2, credits: null }, { provider: 'p', status: 500, tokensIn: null, tokensOut: 3, credits: null }])
 assert.equal(d.rows, 2); assert.equal(d.failed, 1); assert.equal(d.tokensIn, null); assert.equal(d.tokensOut, 5); assert.equal(d.credits, null); assert.equal(d.providers.p, 2)
})
test('missing mail port is explicit while injected sends leave payload unmodified', async () => {
 const missing = await runtime(options); await assert.rejects(() => invoke(missing, 'watch', { errors: [failure] }, { phase: 'response' }), /MAIL_PORT_REQUIRED/)
 const sent = [], r = await runtime(options, { clock: () => 1000, mailPort: { async send(v) { sent.push(v) } } }), payload = freeze({ errors: [failure], marker: 1 })
 assert.equal((await invoke(r, 'watch', payload, { phase: 'response' })).payload, payload); assert.equal(sent.length, 1); assert.equal(sent[0].to[0], 'owner@example.invalid')
 await invoke(r, 'watch', payload, { phase: 'response' }); assert.equal(sent.length, 1)
})
test('native error and usage ExecuteEvents cover streamed path without fabricating terminal events', async () => {
 const sent = [], r = await runtime(options, { mailPort: { async send(v) { sent.push(v) } } })
 const payload = { executeEvent: { type: 'usage', requestId: 'r1', sequence: 0, usage } }
 assert.equal((await invoke(r, 'watch', payload, { phase: 'stream' })).payload, payload); assert.equal(sent.length, 1)
 const err = { executeEvent: { type: 'error', requestId: 'r1', sequence: 1, error: { code: 'SERVER', message: 'failed' } } }
 assert.equal((await invoke(r, 'watch', err, { phase: 'stream', providerId: 'p', status: 500 })).payload, err); assert.equal(sent.length, 2)
})
test('request cleanup preserves anti-flood budgets while close releases instance state', async () => {
 const sent = [], r = await runtime(options, { mailPort: { async send(v) { sent.push(v) } } })
 await invoke(r, 'watch', { errors: [failure] }, { phase: 'response' }); await invoke(r, 'watch', {}, { phase: 'cleanup' }); await invoke(r, 'watch', { errors: [failure] }, { phase: 'response' }); assert.equal(sent.length, 1)
 await invoke(r, 'release', {}, { phase: 'event' }); r.close(); await assert.rejects(() => invoke(r, 'watch', {}, { phase: 'response' }), /HOST_CLOSED/)
 const fresh = await runtime(options, { mailPort: { async send(v) { sent.push(v) } } }); await invoke(fresh, 'watch', { errors: [failure] }, { phase: 'response' }); assert.equal(sent.length, 2); fresh.close()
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
 const sent = [], r = p.createRuntime({ to: ['owner@example.invalid'] }, { mailPort: { async send(v) { sent.push(v) } } }); const body = { errors: [{ provider: 'p', status: 500, err: 'failed' }] }; await r.enhancements.watch.handle({ type: 'response', payload: body }, { ...c, phase: 'response' }); assert.equal(sent.length, 1); assert.equal(sent[0].to[0], 'owner@example.invalid');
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

test('event-driven digest holds its due time under traffic and preserves unknown totals', async () => {
 let now=0; const sent=[], r=await runtime({ ...options, reportHours: 1 }, { clock: () => now, mailPort: { async send(v) { sent.push(v) } } })
 const row={ provider: 'p', status: 200, tokensIn: null, tokensOut: 1, credits: null }
 await invoke(r, 'watch', { rows: [row] }, { phase: 'response' }); now=1800000; await invoke(r, 'watch', { rows: [row] }, { phase: 'response', requestId: 'r2' }, { turnId: 'r2' })
 now=3600000; await invoke(r, 'watch', {}, { phase: 'response' }); assert.equal(sent.length, 1); const digest=JSON.parse(sent[0].body); assert.equal(digest.rows, 2); assert.equal(digest.tokensIn, null)
 await invoke(r, 'watch', {}, { phase: 'response' }); assert.equal(sent.length, 1); r.close()
})
test('missing delivery cannot consume a due digest and request cleanup releases row-dedup state', async () => {
 let now=0; const ports={ clock: () => now }, r=await runtime({ ...options, reportHours: 1 }, ports), row={ provider: 'p', status: 200 }
 await invoke(r, 'watch', { rows: [row] }, { phase: 'response' }); await invoke(r, 'watch', { rows: [row] }, { phase: 'response' }); await invoke(r, 'watch', {}, { phase: 'cleanup' }); await invoke(r, 'watch', { rows: [row] }, { phase: 'response' })
 now=3600000; await assert.rejects(() => invoke(r, 'watch', {}, { phase: 'response' }), /MAIL_PORT_REQUIRED/)
 const sent=[]; ports.mailPort={ async send(v) { sent.push(v) } }; await invoke(r, 'watch', {}, { phase: 'response' }); assert.equal(sent.length, 1); assert.equal(JSON.parse(sent[0].body).rows, 2)
})
test('mail dispatch is serialized and close aborts the active cooperative send', async () => {
 let release, active=0, maximum=0, lastSignal; const gate=new Promise(resolve => { release=resolve })
 const r=await runtime({ ...options, cooldownMinutes: { error: 0, quota: 0 } }, { mailPort: { async send(_v,c) { active++; maximum=Math.max(maximum,active); lastSignal=c.signal; await gate; active-- } } })
 const a=invoke(r, 'watch', { errors: [failure] }, { phase: 'response' }), b=invoke(r, 'watch', { errors: [{ ...failure, provider: 'p2' }] }, { phase: 'response' })
 await new Promise(resolve => setTimeout(resolve,0)); r.close(); release(); await Promise.allSettled([a,b]); assert.equal(maximum, 1); assert.equal(lastSignal.aborted, true)
})
test('close cancels the active mail and queued jobs without starting another send', { timeout: 2000 }, async () => {
 let ready, attempts = 0, signal
 const started = new Promise(resolve => { ready = resolve })
 const r = await runtime({ ...options, cooldownMinutes: { error: 0, quota: 0 } }, { clock: () => 0, mailPort: { send(_message, context) {
  attempts++; signal = context.signal; ready()
  return new Promise((_resolve, reject) => { signal.addEventListener('abort', () => reject(new Error('CANCELLED')), { once: true }) })
 } } })
 const a = invoke(r, 'watch', { errors: [failure] }, { phase: 'response' })
 const b = invoke(r, 'watch', { errors: [{ ...failure, provider: 'p2' }] }, { phase: 'response', requestId: 'r2' }, { turnId: 'r2' })
 const settling = Promise.allSettled([a, b])
 await started; r.close(); r.close()
 const result = await settling
 assert.equal(attempts, 1); assert.equal(signal.aborted, true)
 assert.ok(result.every(row => row.status === 'rejected' && /CANCELLED/.test(row.reason.message)))
})

test('cleanup and session release retain both cooldown and hourly budgets', async () => {
 let attempts = 0
 const r = await runtime(options, { clock: () => 1000, mailPort: { async send() { attempts++ } } })
 await invoke(r, 'watch', { errors: [failure] }, { phase: 'response' })
 await invoke(r, 'watch', {}, { phase: 'cleanup' })
 await invoke(r, 'release', {}, { phase: 'event' })
 await invoke(r, 'watch', { errors: [failure] }, { phase: 'response' })
 assert.equal(attempts, 1)
 await invoke(r, 'watch', { errors: [{ ...failure, provider: 'p2' }] }, { phase: 'response' })
 await invoke(r, 'watch', {}, { phase: 'cleanup' })
 await invoke(r, 'watch', { errors: [{ ...failure, provider: 'p3' }] }, { phase: 'response' })
 assert.equal(attempts, 2); r.close()
})

test('malformed quota windows and non-object digest rows never escape as TypeErrors', async () => {
 const p=await api(), u={ ...usage, windows: [null, 5, ...usage.windows] }; assert.equal(p.selectAlerts({ usage: u }, options).alerts.length, 1)
 assert.throws(() => p.summarizeRows([null]), /PAYLOAD_INVALID/)
 const d=p.summarizeRows([{ tokensIn: 1e308, tokensOut: 0, credits: 0 }, { tokensIn: 1e308, tokensOut: 0, credits: 0 }]); assert.equal(d.tokensIn, null)
})

test('array subclasses and replaced array prototypes are not plain JSON payloads', async () => {
 const p=await api(); class Foreign extends Array {}
 assert.throws(() => p.validatePayload({ items: new Foreign(1,2) }), /PAYLOAD_INVALID/)
 const changed=[]; Object.setPrototypeOf(changed, { hostile: true }); assert.throws(() => p.validatePayload({ items: changed }), /PAYLOAD_INVALID/)
})
