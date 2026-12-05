import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { assertContract, assessManifestAdmission } from '../../../sdk/index.mjs'
const root = new URL('../', import.meta.url)
const ID = 'agent-kimi-desktop', AGENT = 'kimi-desktop', FACTORY = 'createKimiDesktopHostServices'
const identity = { packageId: ID, version: '0.1.0', contract: 'ofm-native-mechanism/1' }
const owner = { packageId: 'gateway-owner', providerId: 'gateway', accountId: 'one' }
const model = { id: 'vendor/model.v1', name: 'Model', context: 64000, output: 8000, images: true, efforts: ['none', 'low', 'high', 'max', 'ultra'] }
const command = { requestId: 'r1', action: 'connect', model, models: [model] }
const scope = () => ({ accountRef: structuredClone(owner), gateway: { baseUrl: 'http://127.0.0.1:4567/v1', credentialRef: 'vault:gateway' } })
const event = (input = command, type = 'session-start') => ({ eventId: 'e1', sessionId: 's1', type, occurredAt: 1795910400000, payload: { input }, accountRef: owner })
const read = name => JSON.parse(fs.readFileSync(new URL(name, root), 'utf8'))
const load = name => import(new URL(name, root))
const collect = async source => { const out = []; for await (const item of source) out.push(item); return out }
const receipt = (action = 'connect') => ({ action, revision: 'rev-1', changed: action !== 'status' })
function native() {
  const calls = []
  return { calls, authorize: async () => true, configuration: {
    snapshot: async () => ({}), gateway: async () => scope().gateway,
    apply: async (request, options) => { calls.push({ request, options }); return receipt(request.body.action) },
  } }
}
test('manifest validates API3 AgentDescriptor and admits only an agent contribution', () => {
  const m = read('ofm-plugin.json'); assertContract('ManifestV3', m)
  assert.equal(m.id, ID); assert.equal(m.version, '0.1.0'); assert.equal(m.kind, 'agent')
  assert.deepEqual(Object.keys(m.contributes), ['agents']); m.contributes.agents.forEach(d => assertContract('AgentDescriptor', d))
  assert.equal(assessManifestAdmission(m, 'install').decision, 'ALLOW')
  assert.deepEqual(m.permissions.network, []); assert.equal(m.permissions.storage, false)
})
test('exact nine-file build inventory exists and records honest offline provenance', () => {
  const m = read('ofm-plugin.json'), b = read('ofm-build.json'), s = read('source.json')
  const base = fileURLToPath(root)
  const actual = fs.readdirSync(base, { recursive: true, withFileTypes: true }).filter(e => e.isFile()).map(e => path.relative(base, path.join(e.parentPath ?? e.path, e.name)).replaceAll('\\', '/')).sort()
  assert.equal(actual.length, 9); assert.deepEqual([...m.files].sort(), actual); assert.deepEqual([...b.files].sort(), actual)
  assert.deepEqual(b.licenseFiles, ['LICENSE']); assert.deepEqual(b.noticeFiles, ['NOTICE.md']); assert.ok(actual.includes('tests/contract.test.mjs'))
  assert.equal(s.taskId, 'X050'); assert.equal(s.upstream.commit, 'd065859462647722214164d5112279815d70d0c5')
  assert.equal(s.upstream.retrievalPath, 'anonymous git sparse-checkout, no GitHub API, no credentials')
  assert.equal(s.upstream.verification.npmRegistry, 'HTTP_404_NOT_PUBLISHED'); assert.equal(s.acceptance.realUpstream, 'NOT_RUN')
})
test('manifest agent id set equals factory agent id set and descriptors are isolated', async () => {
  const { createPlugin } = await load('main.mjs'), p = await createPlugin(identity)
  assert.deepEqual(Object.keys(p), ['agents']); assert.deepEqual(Object.keys(p.agents).sort(), read('ofm-plugin.json').contributes.agents.map(d => d.id).sort())
  assert.deepEqual(p.agents[AGENT].describe(), read('ofm-plugin.json').contributes.agents[0])
  const d = p.agents[AGENT].describe(); d.permissions.push('untrusted')
  assert.deepEqual(p.agents[AGENT].describe().permissions, [AGENT + '.configure'])
  assert.deepEqual(p.agents[AGENT].describe().tools, []); assert.deepEqual(p.agents[AGENT].describe().hooks, [])
})
test('factory rejects wrong identity and unknown configuration without imposing error properties', async () => {
  const { createPlugin } = await load('main.mjs')
  for (const bad of [null, { ...identity, packageId: 'other' }, { ...identity, version: '9.0.0' }, { ...identity, contract: 'other' }, { ...identity, config: { unknown: true } }]) await assert.rejects(createPlugin(bad))
  assert.ok((await createPlugin({ ...identity, config: {} })).agents[AGENT])
})
test('session start previews a real plan without claiming application or executing ports', async () => {
  const { createPlugin } = await load('main.mjs'), agent = (await createPlugin(identity)).agents[AGENT]
  assertContract('HostEvent', event())
  const r = await agent.onEvent(event(), scope())
  assert.equal(r.agentId, AGENT); assert.equal(r.applied, false); assert.equal(r.status, 'host-required')
  assert.equal(r.requiredPort, 'ofm-' + AGENT + '-configuration/1'); assert.equal(r.plan.action, 'connect')
  assert.equal(JSON.stringify(r).includes('vault:gateway'), false)
  assert.equal((await agent.onEvent(event(null), scope())).status, 'needs-input')
  assert.equal((await agent.onEvent(event(null, 'session-end'), scope())).disconnect, false)
  assert.equal((await agent.onEvent(event({ secret: 'not-echoed' }, 'turn-start'), scope())).status, 'ignored')
})
test('request shape is a fixed host plan with a private binding rather than a transport', async () => {
  const p = await load('protocol.mjs'), before = structuredClone(command), r = p.prepareRequest(command, scope())
  assert.equal(r.url, 'ofm-host://' + AGENT + '/configuration'); assert.equal(r.transport, 'host'); assert.equal(r.method, 'PATCH')
  assert.equal(r.requestId, 'r1'); assert.equal(r.responseProtocol, 'ofm-' + AGENT + '-configuration/1'); assert.equal(r.credentialRef, 'vault:gateway')
  assert.equal(r.body.targetId, AGENT); assert.equal(r.body.action, 'connect'); assert.ok(r.body.targets.length > 0)
  assert.ok(r.body.restorePolicy); assert.ok(r.body.activation); assert.deepEqual(command, before)
  assert.equal(JSON.stringify(r.body).includes('vault:gateway'), false)
  assert.ok(p.credentialBindings.every(b => b.secret === 'gatewayKey'))
})
test('disconnect and status never need a gateway or carry connect patches', async () => {
  const p = await load('protocol.mjs')
  for (const action of ['disconnect', 'status']) {
    const r = p.prepareRequest({ action, requestId: 'r2' }, { accountRef: owner })
    assert.equal(r.credentialRef, null); assert.deepEqual(r.body.patches, []); assert.equal(r.method, action === 'status' ? 'GET' : 'PATCH')
  }
})
test('unknown input config, executable surfaces, paths and credentials are refused', async () => {
  const p = await load('protocol.mjs')
  for (const key of ['url', 'headers', 'path', 'apiKey', 'gateway', 'config', 'permissions', 'script']) assert.throws(() => p.prepareRequest({ ...command, [key]: 'evil' }, scope()), /INPUT_INVALID/)
  for (const bad of [{ ...command, action: 'execute' }, { ...command, model: { id: 'x\ny' } }, { ...command, model: { ...model, apiKey: 'private' } }, { ...command, requestId: '' }]) assert.throws(() => p.prepareRequest(bad, scope()), /INPUT_INVALID/)
})
test('prototype pollution, inherited fields and dangerous model keys are rejected recursively', async () => {
  const p = await load('protocol.mjs')
  for (const bad of [JSON.parse('{"requestId":"r","action":"status","__proto__":{"polluted":true}}'), { ...command, model: JSON.parse('{"id":"m","constructor":{}}') }, Object.assign(Object.create({ action: 'connect' }), { requestId: 'r', model })]) assert.throws(() => p.prepareRequest(bad, scope()))
  assert.throws(() => p.prepareRequest(command, { ...scope(), snapshot: JSON.parse('{"base":{"__proto__":{}}}') }))
  assert.equal({}.polluted, undefined)
})
test('trusted gateway only accepts clean v1 HTTPS or loopback HTTP endpoints', async () => {
  const p = await load('protocol.mjs')
  for (const baseUrl of ['file:///x', 'http://outside.example/v1', 'https://u:secret@host/v1', 'https://host/v1?q=x', 'https://host/v1#x', 'https://host/else']) assert.throws(() => p.prepareRequest(command, { ...scope(), gateway: { baseUrl, credentialRef: 'vault:x' } }), /GATEWAY_INVALID/)
  assert.throws(() => p.prepareRequest(command, { ...scope(), gateway: { ...scope().gateway, apiKey: 'private' } }), /GATEWAY_INVALID/)
})
test('request and event account identities cannot manufacture or exceed trusted scope', async () => {
  const p = await load('protocol.mjs')
  assert.throws(() => p.prepareRequest(command, {}), /ACCOUNT_SCOPE/)
  for (const key of ['packageId', 'providerId', 'accountId']) {
    const foreign = { ...owner, [key]: 'foreign' }
    assert.throws(() => p.prepareRequest({ ...command, accountRef: foreign }, scope()), /ACCOUNT_SCOPE/)
    await assert.rejects(p.onSessionEvent({ ...event(), accountRef: foreign }, scope()), /ACCOUNT_SCOPE/)
  }
  await assert.rejects(p.onSessionEvent({}, scope()), /EVENT_INVALID/)
  const abort = new AbortController(); abort.abort()
  await assert.rejects(p.onSessionEvent(event(), { ...scope(), signal: abort.signal }), /CANCELLED/)
  assert.throws(() => p.prepareRequest(command, { ...scope(), signal: abort.signal }), /CANCELLED/)
})
test('host requires explicit native ports and advertises pending integration', async () => {
  const factory = (await load('host.mjs'))[FACTORY]
  assert.throws(() => factory(), /AUTHORIZATION_PORT_REQUIRED/); assert.throws(() => factory({ authorize() {} }), /CONFIGURATION_PORT_REQUIRED/)
  const h = factory(native()); assert.equal(h.providerDescriptor, null); assert.deepEqual(h.requestProfiles, {})
  assert.equal(h.integrationStatus.production, 'NOT_CONNECTED'); assert.equal(h.integrationStatus.realUpstream, 'NOT_RUN'); await h.close()
})
test('host authorizes twice, gets trusted snapshots and sends private credential bindings', async () => {
  const n = native(), trace = []; n.authorize = async () => { trace.push('authorize'); return true }
  n.configuration.snapshot = async () => { trace.push('snapshot'); return {} }; n.configuration.gateway = async () => { trace.push('gateway'); return scope().gateway }
  const factory = (await load('host.mjs'))[FACTORY], h = factory(n), r = await h.services.run(command, { accountRef: owner })
  assert.deepEqual(r, receipt()); assert.deepEqual(trace, ['authorize', 'snapshot', 'gateway', 'authorize'])
  assert.equal(n.calls.length, 1); assert.deepEqual(n.calls[0].options.accountRef, owner); assert.ok(n.calls[0].options.credentialBindings.length)
  assert.equal(n.calls[0].options.signal.aborted, false); assert.equal(JSON.stringify(r).includes('vault:'), false)
  await h.services.run({ action: 'disconnect', requestId: 'd' }, { accountRef: owner }); assert.deepEqual(n.calls[1].options.credentialBindings, []); await h.close()
})
test('denial, revocation and foreign accounts prevent native apply', async () => {
  const factory = (await load('host.mjs'))[FACTORY]
  for (const authorize of [async () => false, (() => { let count = 0; return async () => ++count === 1 })()]) {
    const n = native(); n.authorize = authorize; const h = factory(n)
    await assert.rejects(h.services.run(command, { accountRef: owner }), /PERMISSION_DENIED/); assert.equal(n.calls.length, 0); await h.close()
  }
  const n = native(), h = factory(n)
  await assert.rejects(h.services.run({ ...command, accountRef: { ...owner, accountId: 'else' } }, { accountRef: owner }), /ACCOUNT_SCOPE/); assert.equal(n.calls.length, 0); await h.close()
})
test('adapter surface rejects other packages, ids, kinds and execution methods', async () => {
  const h = (await load('host.mjs'))[FACTORY](native())
  const call = { packageId: ID, kind: 'agents', id: AGENT, method: 'onEvent', input: event(), accountRef: owner }
  assert.equal((await h.adapter.invoke(call)).applied, false)
  for (const change of [{ packageId: 'else' }, { kind: 'tools' }, { id: 'else' }, { method: 'run' }]) await assert.rejects(h.adapter.invoke({ ...call, ...change }), /INVOCATION_SCOPE/)
  await h.close()
})
test('cleanup aborts active work, serializes calls and makes close terminal', async () => {
  const n = native(); let started; const ready = new Promise(resolve => { started = resolve })
  n.configuration.apply = (_r, { signal }) => { started(signal); return new Promise(() => {}) }
  const h = (await load('host.mjs'))[FACTORY](n), pending = h.services.run(command, { accountRef: owner }), signal = await ready
  await assert.rejects(h.services.run(command, { accountRef: owner }), /BUSY/); await h.close(); await assert.rejects(pending, /CANCELLED/); assert.equal(signal.aborted, true)
  await h.close(); await assert.rejects(h.services.run(command, { accountRef: owner }), /CLOSED/)
})
test('port exceptions are sanitized and malformed or mismatched receipts cannot claim success', async () => {
  const factory = (await load('host.mjs'))[FACTORY]
  for (const apply of [async () => ({ ...receipt(), action: 'disconnect' }), async () => ({ ...receipt(), secret: 'PRIVATE' }), async () => { throw Error('PRIVATE') }]) {
    const n = native(); n.configuration.apply = apply; const h = factory(n)
    await assert.rejects(h.services.run(command, { accountRef: owner }), error => /RESPONSE_INVALID|HOST_FAILED/.test(error.message) && !error.message.includes('PRIVATE')); await h.close()
  }
})
test('bounded receipt bytes decode without upstream streaming or invented token usage', async () => {
  const p = await load('protocol.mjs'), bytes = new TextEncoder().encode(JSON.stringify({ type: 'finish', ...receipt() }) + '\n')
  const result = await collect(p.responseEvents([bytes.slice(0, 7), bytes.slice(7)]))
  assert.equal(result.at(-1).type, 'finish'); assert.equal(result.at(-1).revision, 'rev-1')
  assert.deepEqual(p.modelsOf(), []); assert.equal(p.usageOf().state, 'unknown'); assert.equal(p.usageOf().used, null)
})
test('errors, duplicate finish, empty EOF and corrupt bytes never publish finish', async () => {
  const p = await load('protocol.mjs'), frame = { type: 'finish', ...receipt() }
  for (const source of [[], [frame, frame], [frame, { type: 'error', message: 'PRIVATE' }], ['{'], [new Uint8Array([255])], [{ type: 'error', code: 'UNTRUSTED', message: 'PRIVATE' }, frame]]) {
    const out = await collect(p.responseEvents(source)); assert.equal(out.at(-1).type, 'error'); assert.equal(out.some(e => e.type === 'finish'), false); assert.equal(JSON.stringify(out).includes('PRIVATE'), false)
  }
})
test('abort releases an unresponsive response iterator with no finish', async () => {
  const p = await load('protocol.mjs'), abort = new AbortController(); let released = false
  const source = { [Symbol.asyncIterator]: () => ({ next: () => new Promise(() => {}), return: async () => { released = true; return { done: true } } }) }
  const it = p.responseEvents(source, { signal: abort.signal }); await it.next(); const waiting = it.next(); abort.abort()
  assert.equal((await waiting).value.type, 'cancelled'); assert.equal((await it.next()).done, true); assert.equal(released, true)
})
test('host execute forwards the same validated native receipt stream', async () => {
  const h = (await load('host.mjs'))[FACTORY](native()), out = await collect(h.services.execute(command, { accountRef: owner }))
  assert.equal(out.filter(e => e.type === 'finish').length, 1); assert.equal(out.at(-1).revision, 'rev-1'); await h.close()
})
test('runtime graph contains no imports or globals unavailable to the host worker', () => {
  for (const file of ['main.mjs', 'protocol.mjs', 'host.mjs']) {
    const text = fs.readFileSync(new URL(file, root), 'utf8')
    assert.doesNotMatch(text, /node:|import\s*\(|\b(?:Buffer|process|require|fetch|crypto|setInterval|queueMicrotask|atob|btoa|Function|eval|WebAssembly)\b/)
    for (const match of text.matchAll(/from\s+['"]([^'"]+)/g)) assert.match(match[1], /^\.\.?\//)
  }
})
test('factory, configuration, bytes parsing and error paths execute inside real VM globals', () => {
  const script = `
    import assert from 'node:assert/strict'
    import fs from 'node:fs'
    import { SourceTextModule, createContext } from 'node:vm'
    const root = new URL(${JSON.stringify(root.href)})
    const context = createContext({ setTimeout, clearTimeout, TextEncoder, TextDecoder, AbortController, URL, URLSearchParams, structuredClone, console: Object.freeze({log(){},warn(){},error(){}}) }, {codeGeneration:{strings:false,wasm:false}})
    const cache = new Map()
    function moduleFor(url) {
      if (!url.href.startsWith(root.href)) throw Error('HOST_IMPORT_DENIED')
      if (!cache.has(url.href)) cache.set(url.href, new SourceTextModule(fs.readFileSync(url,'utf8'), {context,identifier:url.href,importModuleDynamically(){throw Error('DYNAMIC_IMPORT_DENIED')}}))
      return cache.get(url.href)
    }
    const link = (s, ref) => { if(!s.startsWith('./')&&!s.startsWith('../')) throw Error('HOST_IMPORT_DENIED'); return moduleFor(new URL(s,ref.identifier)) }
    const entry = moduleFor(new URL('main.mjs',root)); await entry.link(link); await entry.evaluate()
    const plugin = await entry.namespace.createPlugin(${JSON.stringify(identity)})
    const p = moduleFor(new URL('protocol.mjs',root)).namespace
    const command = ${JSON.stringify(command)}, scope = ${JSON.stringify(scope())}
    const result = await plugin.agents[${JSON.stringify(AGENT)}].onEvent(${JSON.stringify(event())}, scope)
    assert.equal(result.applied,false); assert.equal(p.prepareRequest(command,scope).body.action,'connect')
    const out=[]; for await(const e of p.responseEvents([new TextEncoder().encode(JSON.stringify({type:'finish',action:'connect',revision:'r',changed:true})+'\\n')])) out.push(e)
    assert.equal(out.at(-1).type,'finish')
    const controller=new AbortController();controller.abort();assert.throws(()=>p.prepareRequest(command,{...scope,signal:controller.signal}),/CANCELLED/)
    const failed=[];for await(const e of p.responseEvents([]))failed.push(e);assert.equal(failed.at(-1).type,'error')
    const hostEntry=moduleFor(new URL('host.mjs',root));await hostEntry.link(link);await hostEntry.evaluate()
    const host=hostEntry.namespace[${JSON.stringify(FACTORY)}]({authorize:async()=>true,configuration:{snapshot:async()=>({}),gateway:async()=>scope.gateway,apply:async()=>({action:'connect',revision:'r',changed:true})}})
    assert.equal((await host.services.run(command,scope)).revision,'r');await host.close()
  `
  // Run the check from a file rather than through -e. On Windows a long -e
  // argument can fail before the child starts at all (EPERM /
  // STATUS_DLL_INIT_FAILED, status null), which would masquerade as a defect.
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), ID + '-vm-'))
  const scriptPath = path.join(dir, 'vm-check.mjs')
  fs.writeFileSync(scriptPath, script)
  let result
  try {
    result = spawnSync(process.execPath, ['--experimental-vm-modules', scriptPath], { encoding: 'utf8', timeout: 15000, windowsHide: true })
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
  assert.equal(result.status, 0, result.error ? String(result.error) : (result.stderr || result.stdout))
})
test('assigned implementation files exist before acceptance', () => {
  for (const file of ['ofm-plugin.json','ofm-build.json','main.mjs','protocol.mjs','host.mjs','source.json','LICENSE','NOTICE.md']) assert.equal(fs.existsSync(new URL(file,root)),true,'missing implementation: '+file)
})
test('every worker lifecycle result is explicitly unapplied and cannot call supplied write ports',async()=>{
 const p=await load('protocol.mjs');let calls=0
 for(const type of ['session-start','session-end','turn-start']) assert.equal((await p.onSessionEvent(event(command,type),{...scope(),configuration:{apply(){calls++}}})).applied,false)
 assert.equal(calls,0)
})
test('application metadata stays outside the SDK AgentDescriptor and grants no executable surface',async()=>{
 const p=await load('protocol.mjs');assert.equal(p.application.id,AGENT);assert.equal(p.application.format,'json')
 assert.ok(p.application.config);assert.equal(p.application.launch.execute,false);assert.equal(p.application.icon,undefined);assert.equal(p.descriptor.bin,undefined)
})
test('accessors cycles nested secrets and unsafe identifiers are refused before preparing',async()=>{
 const p=await load('protocol.mjs');let reads=0
 const accessor={...command};Object.defineProperty(accessor,'url',{enumerable:true,get(){reads++;return 'PRIVATE'}})
 assert.throws(()=>p.prepareRequest(accessor,scope()));assert.equal(reads,0)
 const cycle={};cycle.self=cycle;assert.throws(()=>p.prepareRequest(command,{...scope(),snapshot:{base:cycle}}))
 assert.throws(()=>p.prepareRequest(command,{...scope(),snapshot:{base:{token:'PRIVATE'}}}))
 for(const id of ['__proto__','constructor','prototype']) assert.throws(()=>p.prepareRequest({...command,model:{id}},scope()))
})
test('caller cancellation of an unresponsive native snapshot releases work without applying',async()=>{
 const n=native(),abort=new AbortController();let started
 const ready=new Promise(resolve=>{started=resolve});n.configuration.snapshot=()=>{started();return new Promise(()=>{})}
 const h=(await load('host.mjs'))[FACTORY](n),pending=h.services.run(command,{accountRef:owner,signal:abort.signal})
 await ready;abort.abort();await assert.rejects(pending,/CANCELLED/);assert.equal(n.calls.length,0)
 n.configuration.snapshot=async()=>({});assert.deepEqual(await h.services.run(command,{accountRef:owner}),receipt());await h.close()
})

test('Kimi plans opt-in Work connection without shipping a proxy or touching login/native TOML',async()=>{
 const p=await load('protocol.mjs'),plan=p.prepareRequest(command,scope()).body,patch=plan.patches[0]
 assert.equal(patch.target,'~/.config/magpie-kimi/connection.json');assert.equal(patch.set.enabled,true);assert.equal(patch.set.model,model.id)
 assert.equal(patch.set['gateway.url'],scope().gateway.baseUrl);assert.equal(patch.set['gateway.key'],undefined)
 assert.equal(plan.nativeIntegration.status,'NOT_READY');assert.equal(plan.nativeIntegration.surface,'Work-only');assert.equal(plan.nativeIntegration.secondaryEnabled,false)
 assert.equal(plan.nativeIntegration.writeNativeModelPools,false);assert.equal(plan.nativeIntegration.requiresIdle,true)
})
test('Kimi validates role options against actual model capabilities and recognized V2 runtime',async()=>{
 const p=await load('protocol.mjs'),input={...command,secondaryModel:model.id,modelOptions:{primary:{reasoningEffort:'high',contextTokens:1000},secondary:{reasoningEffort:'low',contextTokens:null}}}
 const context={...scope(),snapshot:{base:{runner:{kernel:{agentKernel:'kimi-code-v2'}}}}},plan=p.prepareRequest(input,context).body
 assert.equal(plan.nativeIntegration.secondaryEnabled,true);assert.equal(plan.patches[0].set.modelOptions.primary.model,model.id)
 assert.equal(plan.patches[0].set.modelOptions.secondary.reasoningEffort,'low');assert.equal(plan.nativeIntegration.countTokensRequired,true)
 for(const family of ['kimi-code','future'])assert.throws(()=>p.prepareRequest(input,{...scope(),snapshot:{base:{runner:{kernel:{agentKernel:family}}}}}),/RUNTIME_UNSUPPORTED/)
 for(const options of [{reasoningEffort:'invented'},{contextTokens:64001},{contextTokens:0}])assert.throws(()=>p.prepareRequest({...command,modelOptions:{primary:options}},scope()),/INPUT_INVALID/)
 assert.throws(()=>p.prepareRequest({...command,model:{id:'v/unknown'},models:[{id:'v/unknown'}],modelOptions:{primary:{contextTokens:1}}},scope()),/INPUT_INVALID/)
})
test('Kimi accepts only literal numeric loopback gateways and never infers a native kernel',async()=>{
 const p=await load('protocol.mjs');for(const baseUrl of ['https://outside.example/v1','http://localhost/v1'])assert.throws(()=>p.prepareRequest(command,{...scope(),gateway:{baseUrl,credentialRef:'vault:x'}}),/GATEWAY_INVALID/)
 assert.equal(p.prepareRequest(command,{...scope(),gateway:{baseUrl:'http://[::1]:4567/v1',credentialRef:'vault:x'}}).body.patches[0].set['gateway.url'],'http://[::1]:4567/v1')
 assert.equal(p.runtimeFamily({kernel:{agentKernel:'kimi-code-v2'}}),'v2');assert.equal(p.runtimeFamily({}),'unknown')
})

test('spoofed root prototypes and sparse or decorated arrays are rejected explicitly',async()=>{
 const p=await load('protocol.mjs'),proto=Object.create(null)
 Object.defineProperty(proto,'constructor',{value:Object});proto.action='connect';proto.requestId='hidden'
 const forged=Object.assign(Object.create(proto),{model,models:[model]})
 assert.throws(()=>p.prepareRequest(forged,scope()),/INPUT_INVALID/)
 const decorated=[model];decorated.extra='not-json-array-data'
 for(const models of [new Array(1),decorated]) assert.throws(()=>p.prepareRequest({...command,models},scope()),/INPUT_INVALID/)
})
