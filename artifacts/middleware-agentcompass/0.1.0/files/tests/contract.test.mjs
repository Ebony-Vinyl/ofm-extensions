import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { fileURLToPath } from 'node:url'
import { spawnSync } from 'node:child_process'
import { assertContract, assessManifestAdmission } from '../../../sdk/index.mjs'
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const identity = { contract: 'ofm-native-mechanism/1', packageId: 'middleware-agentcompass', version: '0.1.0' }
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
 assert.equal(m.schemaVersion, 3); assert.equal(m.providerApi, 3); assert.equal(m.extensions.taskId, 'X066')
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
 for (const patch of [{ contract: 'foreign' }, { packageId: 'other' }, { version: '9.0.0' }]) await assert.rejects(() => createPlugin({ ...identity, ...patch }), /AGENTCOMPASS_FACTORY_IDENTITY/)
 await assert.rejects(() => createPlugin(null), /AGENTCOMPASS_FACTORY_IDENTITY/)
})
test('unknown and non-record configuration are refused', async () => {
 const p = await api()
 for (const bad of [null, [], { unexpected: true }]) assert.throws(() => p.normalizeOptions(bad), /AGENTCOMPASS_(OPTIONS_INVALID|PAYLOAD_INVALID)/)
 await assert.rejects(() => plugin({ unexpected: true }), /AGENTCOMPASS_OPTIONS_INVALID/)
})
test('pollution keys and inherited objects cannot enter payloads or configuration', async () => {
 const p = await api()
 for (const key of ['__proto__','constructor','prototype']) {
  const bad = Object.defineProperty({}, key, { value: {}, enumerable: true })
  assert.throws(() => p.validatePayload({ nested: [bad] }), /AGENTCOMPASS_PAYLOAD_INVALID/)
  await assert.rejects(() => plugin(bad), /AGENTCOMPASS_(PAYLOAD_INVALID|OPTIONS_INVALID)/)
 }
 assert.throws(() => p.validatePayload(Object.create({ inherited: true })), /AGENTCOMPASS_PAYLOAD_INVALID/); assert.equal({}.polluted, undefined)
})
test('JSON validation bounds graphs and rejects accessors cycles and non-JSON values', async () => {
 const { validatePayload } = await api(), cycle = {}; cycle.self = cycle
 let touched = false, deep = {}; for (let i = 0; i < 66; i++) deep = { x: deep }
 const accessor = Object.defineProperty({}, 'x', { enumerable: true, get() { touched = true; return 1 } })
 for (const v of [cycle, deep, accessor, new Date(), { x: NaN }, { x: undefined }, { [Symbol('x')]: 1 }, { x: Array(100001).fill(0) }]) assert.throws(() => validatePayload(v), /AGENTCOMPASS_PAYLOAD_INVALID/)
 assert.equal(touched, false); assert.throws(() => validatePayload({ text: 'x'.repeat(4194304) }), /AGENTCOMPASS_PAYLOAD_TOO_LARGE/)
})
test('host trust phase and account scope are checked', async () => {
 const p = await plugin(), h = Object.values(p.enhancements)[0], payload = { untouched: 1 }
 assert.equal((await h.handle(event(h.event, payload), context({ hostDerived: false }))).payload, payload)
 assert.equal((await h.handle(event(h.event, payload), context({ phase: 'unrelated' }))).payload, payload)
 await assert.rejects(() => h.handle(event('unknown', payload), context()), /AGENTCOMPASS_EVENT_INVALID/)
 await assert.rejects(() => h.handle(event(h.event, payload, { accountRef: { ...accountRef, accountId: 'a2' } }), context()), /AGENTCOMPASS_ACCOUNT_SCOPE_MISMATCH/)
})
test('cancellation refuses work but cleanup is always possible', async () => {
 const p = await plugin(), controller = new AbortController(); controller.abort()
 for (const h of Object.values(p.enhancements)) {
  await assert.rejects(() => h.handle(event(h.event), context({ signal: controller.signal })), /CANCELLED/)
  assert.deepEqual(await h.handle(event(h.event), context({ phase: 'cleanup', signal: controller.signal })), { payload: {} })
 }
})
test('host factory requires configuration exposes hooks only and closes', async () => {
 await api(); const { createMiddlewareAgentcompassHostServices: factory } = await import('../host.mjs')
 assert.throws(() => factory({}), /AGENTCOMPASS_CONFIGURATION_REQUIRED/)
 const host = factory({ configuration: {} })
 assert.equal(host.adapter, null); assert.equal(host.providerDescriptor, null); assert.deepEqual(host.requestProfiles, {}); assert.deepEqual(host.credentialBindings, []); assert.deepEqual(Object.keys(host.services), ['hooks'])
 assert.equal(host.integrationStatus.realUpstream, 'NOT_RUN'); assert.equal(host.integrationStatus.productionRegistration, 'NOT_CONNECTED')
 await host.close(); await host.close()
 await assert.rejects(() => host.services.hooks.handle(event(readJson('ofm-plugin.json').contributes.enhancements[0].event), context()), /AGENTCOMPASS_HOST_CLOSED/)
})
test('provenance is explicit and no provider network or secrets are declared', async () => {
 const m = readJson('ofm-plugin.json'), p = await plugin(), s = readJson('source.json')
 assert.deepEqual(m.permissions, { network: [], secrets: [], storage: false }); assert.equal(m.contributes.providers, undefined); assert.equal(p.providers, undefined)
 assert.deepEqual(m.requires, []); assert.deepEqual(m.runtimeDependencies, []); assert.equal(s.taskId, 'X066')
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

const demand = { axis_demand: { divergence: 1, coding: 2, aesthetics: 0, tool_operation: 1 } }
const candidates = [
 { model: 'fast', effort: 'low', scores: { divergence: 1, coding: 2, aesthetics: 1, tool_operation: 2 }, cost: 1, latency: 2, remaining: 0.8 },
 { model: 'deep', effort: 'high', scores: { divergence: 3, coding: 3, aesthetics: 3, tool_operation: 3 }, cost: 4, latency: 8, remaining: 0.6 },
]
const config = { candidateModels: candidates }
test('only administrator configured candidates with explicit four-axis scores are eligible', async () => {
 const p = await api(), out = p.chooseRoute(demand, candidates)
 assert.equal(out.model, 'fast'); assert.equal(out.effort, 'low'); assert.equal(p.chooseRoute(null, candidates), null)
 for (const bad of [{ candidateModels: ['unknown'] }, { candidateModels: [{ model: 'x' }] }, { candidateModels: [{ ...candidates[0], scores: { coding: 2 } }] }, { routeAllModels: 'yes' }]) assert.throws(() => p.normalizeOptions(bad), /OPTIONS_INVALID/)
 assert.throws(() => p.chooseRoute({ axis_demand: { ...demand.axis_demand, coding: 4 } }, candidates), /PROFILE_INVALID/)
})
test('capability fit wins over cost and unknown prices stay unknown', async () => {
 const p = await api(), hard = { axis_demand: { divergence: 3, coding: 3, aesthetics: 3, tool_operation: 3 } }
 assert.equal(p.chooseRoute(hard, candidates).model, 'deep')
 const unknown = [{ ...candidates[0], cost: null, latency: null }]; const out = p.chooseRoute(demand, unknown); assert.equal(out.cost, null); assert.equal(out.latency, null)
 assert.equal(p.chooseRoute(demand, [{ ...candidates[0], remaining: 0 }, candidates[1]]).model, 'deep')
 assert.throws(() => p.chooseRoute(demand, [{ ...candidates[0], healthy: false }]), /NO_ELIGIBLE_CANDIDATE/)
})
test('missing profiles never trigger text based classification', async () => {
 const p = await api(), body = { model: 'agentcompass', messages: [{ role: 'user', content: 'hard coding architecture' }] }
 assert.equal(p.transformRequest(body, config), body)
 assert.throws(() => p.transformRequest({ ...body, profile: demand }), /CANDIDATES_REQUIRED/)
 const ordinary = { ...body, model: 'fixed', profile: demand }; assert.equal(p.transformRequest(ordinary, config), ordinary)
})
test('chat Responses Anthropic effort injection is protocol native and does not add colon names', async () => {
 const p = await api(), body = freeze({ model: 'agentcompass', profile: demand, messages: [] })
 for (const protocol of ['chat','responses','anthropic']) {
  const out = p.transformRequest(body, config, protocol); assert.equal(out.model, 'fast'); assert.equal(out.profile, undefined)
  assert.equal(protocol === 'chat' ? out.reasoning_effort : protocol === 'responses' ? out.reasoning.effort : out.output_config.effort, 'low')
 }
 assert.equal(body.model, 'agentcompass'); assert.equal(p.transformRequest(body, { ...config, injectProtocolEffort: false }).reasoning_effort, undefined)
})
test('session continuity is scoped and released at session end', async () => {
 const r = await runtime(config), first = { model: 'agentcompass', profile: { axis_demand: { divergence: 3, coding: 3, aesthetics: 3, tool_operation: 3 } } }
 assert.equal((await invoke(r, 'route', first)).payload.model, 'deep')
 const follow = { model: 'agentcompass', profile: demand }
 assert.equal((await invoke(r, 'route', follow)).payload.model, 'deep')
 assert.equal((await invoke(r, 'route', follow, { sessionId: 's2' }, { sessionId: 's2' })).payload.model, 'fast')
 await invoke(r, 'release', {}, { phase: 'event' }); assert.equal((await invoke(r, 'route', follow)).payload.model, 'fast')
})
test('failed native and whole responses invalidate affinity without changing response events', async () => {
 for (const payload of [{ executeEvent: { type: 'error', requestId: 'r1', sequence: 1, error: { code: 'UPSTREAM' } } }, { response: { error: { message: 'failure' } } }]) {
  const r = await runtime(config), hard = { model: 'agentcompass', profile: { axis_demand: { divergence: 3, coding: 3, aesthetics: 3, tool_operation: 3 } } }
  await invoke(r, 'route', hard); assert.equal((await invoke(r, 'outcome', payload, { phase: payload.executeEvent ? 'stream' : 'response', success: false })).payload, payload)
  assert.equal((await invoke(r, 'route', { model: 'agentcompass', profile: demand })).payload.model, 'fast')
 }
})
test('cleanup releases state and transport overrides never become routing options', async () => {
 const r = await runtime(config); await invoke(r, 'route', { model: 'agentcompass', profile: { axis_demand: { divergence: 3, coding: 3, aesthetics: 3, tool_operation: 3 } } })
 await invoke(r, 'route', {}, { phase: 'cleanup' }); assert.equal((await invoke(r, 'route', { model: 'agentcompass', profile: demand })).payload.model, 'fast')
 await assert.rejects(() => invoke(r, 'route', { body: { model: 'agentcompass', profile: demand, headers: {} } }), /PAYLOAD_INVALID/)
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
 const scores = { divergence: 1, coding: 2, aesthetics: 0, tool_operation: 1 }; const r = p.createRuntime({ candidateModels: [{ model: 'local-model', effort: 'low', scores }] }); const out = await r.enhancements.route.handle({ type: 'parameters', payload: { model: 'agentcompass', profile: { axis_demand: scores } } }, c); assert.equal(out.payload.model, 'local-model'); assert.equal(out.payload.reasoning_effort, 'low');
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

test('model ids cannot smuggle effort separators whitespace or control characters', async () => {
 const p=await api(); for (const model of ['bad model','model:high','model'+String.fromCharCode(10),' model']) assert.throws(() => p.normalizeOptions({ candidateModels: [{ ...candidates[0], model }] }), /OPTIONS_INVALID/)
})
test('affinity map capacity is reclaimed by cleanup and is not shared across instances', async () => {
 const r=await runtime(config), body={ model: 'agentcompass', profile: demand }
 for (let n=0;n<256;n++) await invoke(r,'route',body,{ sessionId: 's'+n },{ sessionId: 's'+n })
 await assert.rejects(() => invoke(r,'route',body,{ sessionId: 'overflow' },{ sessionId: 'overflow' }), /SESSION_LIMIT/)
 await invoke(r,'route',{}, { phase: 'cleanup', sessionId: 's0' }, { sessionId: 's0' }); await assert.doesNotReject(() => invoke(r,'route',body,{ sessionId: 'overflow' },{ sessionId: 'overflow' })); r.close()
 const fresh=await runtime(config); assert.equal((await invoke(fresh,'route',body)).payload.model,'fast'); fresh.close()
})

test('array subclasses and replaced array prototypes are not plain JSON payloads', async () => {
 const p=await api(); class Foreign extends Array {}
 assert.throws(() => p.validatePayload({ items: new Foreign(1,2) }), /PAYLOAD_INVALID/)
 const changed=[]; Object.setPrototypeOf(changed, { hostile: true }); assert.throws(() => p.validatePayload({ items: changed }), /PAYLOAD_INVALID/)
})
