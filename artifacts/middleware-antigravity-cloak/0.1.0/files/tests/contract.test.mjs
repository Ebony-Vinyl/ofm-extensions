import test, { after } from 'node:test'
import strict from 'node:assert/strict'
import fs from 'node:fs'
import { fileURLToPath } from 'node:url'
import { spawnSync } from 'node:child_process'
import { assertContract, assessManifestAdmission } from '../../../sdk/index.mjs'

let assertions = 0
const assert = new Proxy(strict, { get(target, key) { const value = target[key]; return typeof value === 'function' ? (...args) => { assertions++; return value(...args) } : value } })
after(() => console.log(`# actualAssertions ${assertions}`))
const root = new URL('../', import.meta.url)
const json = name => JSON.parse(fs.readFileSync(new URL(name, root), 'utf8'))
const identity = { contract: 'ofm-native-mechanism/1', packageId: 'middleware-antigravity-cloak', version: '0.1.0' }
const accountRef = { packageId: 'agy-cli', providerId: 'antigravity', accountId: 'fixture-a' }
const event = (payload, extra = {}) => ({ eventId: 'fixture-event', sessionId: 'fixture-session', type: 'messages', occurredAt: 1, payload, ...extra })
const context = (protocol = 'chat', extra = {}) => ({ hostDerived: true, phase: 'provider', protocol, provider: { id: 'agy-cli', account: 'antigravity' }, ...extra })
const codex = 'You are Codex, a coding agent based on GPT-5.'
const rewritten = 'You are Codex, a coding agent built on GPT-5.'
async function api() {
  for (const file of ['protocol.mjs', 'main.mjs', 'host.mjs']) assert.equal(fs.existsSync(new URL(file, root)), true, `implementation required: ${file}`)
  return { ...await import('../protocol.mjs'), ...await import('../host.mjs'), ...await import('../main.mjs') }
}
async function run(body, config = {}, call = context()) {
  const { createPlugin } = await api(), plugin = await createPlugin({ ...identity, config })
  return plugin.enhancements.cloak.handle(event(body), call)
}

test('API3 manifest, descriptor, models and admission agree', async () => {
  const a = await api(), manifest = json('ofm-plugin.json')
  assert.doesNotThrow(() => assertContract('ManifestV3', manifest))
  assert.equal(manifest.id, identity.packageId); assert.equal(manifest.version, identity.version); assert.equal(manifest.kind, 'enhancement')
  assert.equal(assessManifestAdmission(manifest, 'install').decision, 'ALLOW')
  assert.deepEqual(a.descriptor(), { id: identity.packageId, version: identity.version, kind: 'enhancement', enhancements: manifest.contributes.enhancements, models: [] })
  assert.deepEqual(a.models(), []); assert.deepEqual(manifest.permissions, { network: [], secrets: [], storage: false })
})

test('factory rejects mismatched package, version and contract', async () => {
  const a = await api()
  for (const patch of [{ packageId: 'other' }, { version: '9.0.0' }, { contract: 'other' }]) await assert.rejects(a.createPlugin({ ...identity, ...patch }), { code: 'CLOAK_FACTORY_IDENTITY_MISMATCH' })
})

test('manifest hook IDs and events correspond one-to-one with factory handlers', async () => {
  const a = await api(), plugin = await a.createPlugin(identity), rows = json('ofm-plugin.json').contributes.enhancements
  assert.deepEqual(Object.keys(plugin.enhancements).sort(), rows.map(row => row.id).sort())
  assert.deepEqual(Object.values(plugin.enhancements).map(row => row.event).sort(), rows.map(row => row.event).sort())
  for (const row of rows) { assert.equal(plugin.enhancements[row.id].event, row.event); assert.equal(typeof plugin.enhancements[row.id].handle, 'function') }
})

test('chat rewrites only intended system/user text, removes empty billing messages, and is immutable', async () => {
  const body = { model: 'group/model', messages: [
    { role: 'developer', content: 'x-anthropic-billing-header: private-billing-line\n' },
    { role: 'system', content: "built on Anthropic's Claude Agent SDK. You are OpenCode." },
    { role: 'user', content: codex + ' You are OpenCode.' },
    { role: 'assistant', content: codex }, { role: 'tool', content: codex, tool_call_id: 'keep' },
  ], temperature: 0.2 }, before = structuredClone(body)
  assert.deepEqual(await run(body), { payload: { ...body, messages: [
    { role: 'system', content: "built on the Claude Agent SDK by Anthropic. You're OpenCode." },
    { role: 'user', content: rewritten + ' You are OpenCode.' }, ...body.messages.slice(3),
  ] } })
  assert.deepEqual(body, before)
})

test('Anthropic blocks retain metadata, tool data, images and thoughts', async () => {
  const body = { system: [{ type: 'text', text: 'x-anthropic-billing-header: billing' }, { type: 'text', text: 'You are Hermes Agent', cache_control: { type: 'ephemeral' } }], messages: [{ role: 'user', content: [{ type: 'text', text: codex }, { type: 'tool_result', text: codex, content: codex }, { type: 'image', text: codex }, { type: 'text', thought: true, text: codex }] }] }
  const output = (await run(body, {}, context('messages'))).payload
  assert.deepEqual(output.system, [{ type: 'text', text: "You're Hermes Agent", cache_control: { type: 'ephemeral' } }])
  assert.deepEqual(output.messages[0].content, [{ type: 'text', text: rewritten }, ...body.messages[0].content.slice(1)])
  assert.equal(body.system.length, 2)
})

test('Responses transforms instructions and message content but preserves function outputs and assistant turns', async () => {
  const body = { instructions: 'You are a coding agent running in the Codex CLI.', input: [{ type: 'message', role: 'developer', content: [{ type: 'input_text', text: 'x-anthropic-billing-header: line' }] }, { type: 'message', role: 'user', content: [{ type: 'input_text', text: codex }] }, { type: 'function_call_output', call_id: 'pair', output: codex }, { type: 'message', role: 'assistant', content: codex }] }
  assert.deepEqual((await run(body, {}, context('responses'))).payload, { ...body, instructions: "You're a coding agent running in the Codex CLI.", input: [{ ...body.input[1], content: [{ type: 'input_text', text: rewritten }] }, ...body.input.slice(2)] })
  assert.deepEqual((await run({ input: codex }, {}, context('responses'))).payload, { input: rewritten })
})

test('Gemini supports both system envelopes and never modifies model/tool parts', async () => {
  for (const key of ['systemInstruction', 'system_instruction']) {
    const body = { [key]: { parts: [{ text: 'a coding assistant running inside pi' }] }, contents: [{ role: 'user', parts: [{ text: codex }, { functionResponse: { response: codex } }] }, { role: 'model', parts: [{ text: codex }] }] }
    assert.deepEqual((await run(body, {}, context('gemini'))).payload, { ...body, [key]: { parts: [{ text: 'a coding assistant running within pi' }] }, contents: [{ ...body.contents[0], parts: [{ text: rewritten }, body.contents[0].parts[1]] }, body.contents[1]] })
  }
})

test('all documented identity phrases, invisible characters, whitespace and punctuation match literally', async () => {
  const body = { system: "built on Anthropic's C\u200bl\u200baude Agent SDK\nYou are Codex, an agent based on GPT-5.\nRFC 2119 keywords:\tMUST, REQUIRED,\r\nSHOULD, RECOMMENDED, MAY, OPTIONAL.\nYou are Hermes Agent, an intelligent AI assistant created by Nous Research." }
  assert.deepEqual((await run(body, {}, context('anthropic'))).payload, { system: "built on the Claude Agent SDK by Anthropic\nYou are Codex, an agent built on GPT-5.\nRFC 2119 key words:\tMUST, REQUIRED,\r\nSHOULD, RECOMMENDED, MAY, OPTIONAL.\nYou're Hermes Agent, an intelligent AI assistant built by Nous Research." })
  assert.deepEqual((await run({ instructions: 'You are Codex, an agent based on GPT-6.' }, {}, context('responses'))).payload, { instructions: 'You are Codex, an agent based on GPT-6.' })
})

test('custom rules are bounded literal phrases, preserve replacement dollars, and never apply to user tools', async () => {
  const body = { messages: [{ role: 'system', content: 'Made by\nAcme Labs. a+b[1] Claude Code' }, { role: 'user', content: 'Made by Acme Labs. Claude Code' }] }
  const output = (await run(body, { saidAs: '{"made by Acme Labs":"by $& Acme","a+b[1]":"literal"}', extraWords: '["Claude Code"]' })).payload
  assert.equal(output.messages[0].content, 'by $& Acme. literal C\u200bl\u200baude C\u200bo\u200bde')
  assert.deepEqual(output.messages[1], body.messages[1])
  assert.deepEqual((await run(output, { saidAs: { 'made by Acme Labs': 'by $& Acme', 'a+b[1]': 'literal' }, extraWords: ['Claude Code'] })).payload, output)
})

test('only trusted final provider metadata admits rewriting; request bodies cannot impersonate it', async () => {
  const body = { messages: [{ role: 'system', content: codex }], provider: { account: 'antigravity' } }
  for (const call of [{}, context('chat', { hostDerived: false }), context('chat', { phase: 'request' }), context('chat', { provider: { id: 'claude', account: 'claude' } }), context('chat', { provider: undefined }), context('binary')]) assert.deepEqual(await run(body, {}, call), { payload: body })
  assert.deepEqual(await run(body, { off: true }), { payload: body })
  assert.equal((await run(body, { accounts: '["gemini"]' }, context('chat', { provider: { account: 'gemini' } }))).payload.messages[0].content, rewritten)
})

test('request/body wrappers keep metadata and final-provider retries do not contaminate the original', async () => {
  for (const key of ['request', 'body']) {
    const payload = { [key]: { messages: [{ role: 'system', content: codex }] }, metadata: { keep: 'as-written' } }
    const out = await run(payload)
    assert.deepEqual(out.payload, { ...payload, [key]: { messages: [{ role: 'system', content: rewritten }] } })
    assert.deepEqual(await run(payload, {}, context('chat', { provider: { account: 'claude' } })), { payload })
  }
})

test('pure prepareRequest returns a transformed body with no invented transport or credentials', async () => {
  const a = await api(), body = { messages: [{ role: 'system', content: codex }] }
  assert.deepEqual(a.prepareRequest(body, {}, context()), { messages: [{ role: 'system', content: rewritten }] })
  assert.deepEqual(a.CREDENTIAL_BINDINGS, [])
  for (const key of ['url', 'headers', 'apiKey', 'authorization']) assert.throws(() => a.prepareRequest({ ...body, [key]: 'injected' }, {}, context()), { code: 'CLOAK_INPUT_INVALID' })
})

test('configuration and malformed payloads fail explicitly, without prototype pollution or unbounded recursion', async () => {
  const a = await api()
  for (const value of [{ url: 'bad' }, { headers: {} }, { apiKey: 'private' }, { off: 'yes' }, { accounts: [] }, { accounts: [''] }, { saidAs: '{bad' }, { saidAs: { x: 'short' } }, { extraWords: ['a'] }, { saidAs: { ['x'.repeat(161)]: 'over' } }, JSON.parse('{"saidAs":{"__proto__":"bad"}}')]) assert.throws(() => a.normalizeOptions(value), { code: 'CLOAK_CONFIG_INVALID' })
  for (const body of [null, [], { messages: 'invalid' }, { messages: [{ role: 'system', content: {} }] }, JSON.parse('{"messages":[],"__proto__":{}}')]) assert.throws(() => a.prepareRequest(body, {}, context()), { code: 'CLOAK_INPUT_INVALID' })
  assert.throws(() => a.prepareRequest({ messages: [], oversized: 'x'.repeat(2097153) }, {}, context()), { code: 'CLOAK_INPUT_TOO_LARGE' })
  const cyclic = { messages: [] }; cyclic.self = cyclic
  assert.throws(() => a.prepareRequest(cyclic, {}, context()), { code: 'CLOAK_INPUT_INVALID' })
  assert.equal({}.polluted, undefined)
})

test('event and input AccountRefs must exactly match the admitted account', async () => {
  const a = await api(), plugin = await a.createPlugin(identity), body = { messages: [] }
  assert.deepEqual(await plugin.enhancements.cloak.handle(event(body, { accountRef }), context('chat', { accountRef })), { payload: body })
  for (const patch of [{ accountId: 'other' }, { providerId: 'other' }, { packageId: 'other' }]) await assert.rejects(plugin.enhancements.cloak.handle(event(body, { accountRef: { ...accountRef, ...patch } }), context('chat', { accountRef })), { code: 'ACCOUNT_SCOPE_MISMATCH' })
  await assert.rejects(plugin.enhancements.cloak.handle(event({ ...body, accountRef: { ...accountRef, accountId: 'other' } }), context('chat', { accountRef })), { code: 'ACCOUNT_SCOPE_MISMATCH' })
  await assert.rejects(plugin.enhancements.cloak.handle(event(body, { accountRef }), context()), { code: 'ACCOUNT_SCOPE_MISMATCH' })
})

test('native response validation preserves normal chunks and never invents usage', async () => {
  const a = await api(), chunks = [{ type: 'text-delta', text: 'hello' }, { type: 'finish', reason: 'stop' }]
  assert.deepEqual([...a.responseEvents(chunks)], chunks)
  assert.deepEqual(a.usage(), { state: 'unknown', used: null, available: false, inputTokens: null, outputTokens: null, totalTokens: null })
})

test('response errors terminate without finish; duplicate finish and silent EOF are rejected', async () => {
  const a = await api()
  assert.deepEqual([...a.responseEvents([{ type: 'error', code: 'UPSTREAM_FAILED' }, { type: 'finish' }])], [{ type: 'error', code: 'UPSTREAM_FAILED' }])
  assert.throws(() => [...a.responseEvents([{ type: 'finish' }, { type: 'finish' }])], { code: 'CLOAK_RESPONSE_AFTER_FINISH' })
  for (const chunks of [[], [{ type: 'text-delta', text: 'unfinished' }]]) assert.throws(() => [...a.responseEvents(chunks)], { code: 'CLOAK_RESPONSE_EOF' })
})

test('cancellation applies to hooks, pure requests, response iteration and closed hosts', async () => {
  const a = await api(), controller = new AbortController(); controller.abort()
  await assert.rejects(run({ messages: [] }, {}, context('chat', { signal: controller.signal })), { code: 'CANCELLED' })
  assert.throws(() => a.prepareRequest({ messages: [] }, {}, context('chat', { signal: controller.signal })), { code: 'CANCELLED' })
  assert.throws(() => [...a.responseEvents([{ type: 'finish' }], { signal: controller.signal })], { code: 'CANCELLED' })
  const active = new AbortController(), stream = a.responseEvents([{ type: 'text-delta', text: 'a' }, { type: 'finish' }], { signal: active.signal })
  assert.equal(stream.next().value.text, 'a'); active.abort(); assert.throws(() => stream.next(), { code: 'CANCELLED' })
  const host = a.createAntigravityCloakHostServices({ configuration: {} }); await host.close()
  await assert.rejects(host.services.hooks.handle(event({ messages: [] }), context()), { code: 'CLOAK_HOST_CLOSED' })
})

test('host requires explicit configuration, exposes local-only adapter and transforms real output', async () => {
  const a = await api()
  assert.throws(() => a.createAntigravityCloakHostServices(), { code: 'CLOAK_CONFIGURATION_REQUIRED' })
  const host = a.createAntigravityCloakHostServices({ configuration: {} })
  assert.deepEqual(Object.keys(host).sort(), ['adapter', 'requestProfiles', 'credentialBindings', 'providerDescriptor', 'services', 'integrationStatus', 'close'].sort())
  assert.deepEqual(host.requestProfiles, {}); assert.deepEqual(host.credentialBindings, []); assert.equal(host.providerDescriptor, null)
  assert.equal(host.integrationStatus.realUpstream, 'NOT_RUN')
  assert.deepEqual(await host.services.hooks.handle(event({ messages: [{ role: 'system', content: codex }] }), context()), { payload: { messages: [{ role: 'system', content: rewritten }] } })
  await assert.rejects(host.services.hooks.handle(event({}, { type: 'response' }), context()), { code: 'CLOAK_EVENT_INVALID' })
  await host.close()
})

test('real host VM globals execute factory, request/hook transformation, response and failure paths', () => {
  const code = `import fs from 'node:fs'; import path from 'node:path'; import vm from 'node:vm'; import assert from 'node:assert/strict';
const root = ${JSON.stringify(fileURLToPath(root))};
const sandbox = vm.createContext({ setTimeout, clearTimeout, TextEncoder, TextDecoder, AbortController, URL, URLSearchParams, structuredClone, console: Object.freeze({log(){},warn(){},error(){}}) }, { codeGeneration: {strings:false,wasm:false} });
const modules = new Map(); function moduleFor(name) { if(modules.has(name)) return modules.get(name); const m = new vm.SourceTextModule(fs.readFileSync(path.join(root,name),'utf8'), {context:sandbox, identifier:name, importModuleDynamically(){throw Error('DYNAMIC_IMPORT_DENIED')}}); modules.set(name,m); return m; }
const entry = moduleFor('main.mjs'); await entry.link((spec,ref)=>{ if(!spec.startsWith('./')) throw Error('HOST_IMPORT_DENIED'); return moduleFor(path.posix.normalize(path.posix.join(path.posix.dirname(ref.identifier),spec))); }); await entry.evaluate();
const plugin = await entry.namespace.createPlugin(${JSON.stringify(identity)}); const call = ${JSON.stringify(context())};
const out = await plugin.enhancements.cloak.handle(${JSON.stringify(event({ messages: [{ role: 'system', content: codex }] }))},call);
assert.equal(out.payload.messages[0].content,${JSON.stringify(rewritten)});
const p = moduleFor('protocol.mjs').namespace; assert.equal(p.prepareRequest({messages:[{role:'user',content:${JSON.stringify(codex)}}]}, {}, call).messages[0].content,${JSON.stringify(rewritten)});
assert.equal([...p.responseEvents([{type:'finish'}])].length,1); assert.throws(()=>[...p.responseEvents([])],{code:'CLOAK_RESPONSE_EOF'});
const c = new AbortController(); c.abort(); await assert.rejects(plugin.enhancements.cloak.handle(${JSON.stringify(event({ messages: [] }))},{...call,signal:c.signal}),{code:'CANCELLED'}); console.log('VM_EXECUTION_OK');`
  const child = spawnSync(process.execPath, ['--experimental-vm-modules', '--input-type=module', '-e', code], { encoding: 'utf8', timeout: 15000 })
  assert.equal(child.status, 0, child.stdout + child.stderr); assert.match(child.stdout, /VM_EXECUTION_OK/)
})

test('file inventories match disk and record all five verified Git blobs, not an npm tarball', async () => {
  await api()
  const manifest = json('ofm-plugin.json'), build = json('ofm-build.json'), source = json('source.json')
  const walk = (dir, prefix = '') => fs.readdirSync(dir, { withFileTypes: true }).flatMap(row => row.isDirectory() ? walk(new URL(row.name + '/', dir), prefix + row.name + '/') : [prefix + row.name])
  assert.deepEqual(build.files.slice().sort(), walk(root).sort()); assert.deepEqual(manifest.files, build.files)
  assert.ok(build.files.includes('tests/contract.test.mjs')); assert.deepEqual(build.licenseFiles, ['LICENSE']); assert.deepEqual(build.noticeFiles, ['NOTICE.md'])
  assert.equal(source.upstream.package, '@magpie-community/middleware-antigravity-cloak'); assert.equal(source.upstream.version, '0.1.9'); assert.equal(source.upstream.license, 'MIT')
  assert.equal(source.upstream.commit, 'd065859462647722214164d5112279815d70d0c5'); assert.equal(source.upstream.integrity, null); assert.equal(source.upstream.files.length, 5)
  assert.deepEqual(source.upstream.files.map(row => row.path), ['README.md', 'antigravity-cloak.middleware.js', 'antigravity-cloak.test.mjs', 'cases.json', 'package.json'])
  assert.equal(source.verification.gitBlobs, true); assert.equal(source.acceptance.realUpstream, 'NOT_RUN')
  for (const file of ['main.mjs', 'host.mjs', 'protocol.mjs']) assert.doesNotMatch(fs.readFileSync(new URL(file, root), 'utf8'), /node:|\b(?:Buffer|process|fetch|crypto|setInterval|queueMicrotask|atob|btoa)\b|import\s*\(/)
})
