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
const identity = { contract: 'ofm-native-mechanism/1', packageId: 'middleware-codex-history', version: '0.1.0' }
const accountRef = { packageId: 'fixture-provider', providerId: 'demo', accountId: 'fixture-a' }
const config = { providers: { 'magpie:demo': { historyFilter: true, preserveEncryptedInclude: true } }, aliases: {} }
const event = (payload, extra = {}) => ({ eventId: 'fixture-event', sessionId: 'fixture-session', type: 'messages', occurredAt: 1, payload, ...extra })
const context = (extra = {}) => ({ hostDerived: true, phase: 'request', protocol: 'responses', path: '/v1/responses', ...extra })
const history = (model = 'demo/model') => ({ model, store: true, include: ['reasoning.encrypted_content', 'message.output_text.logprobs'], reasoning: { effort: 'high' }, input: [
  { type: 'reasoning', id: 'rs_old', encrypted_content: 'cipher', summary: [] },
  { type: 'message', id: 'msg_old', role: 'assistant', content: [{ type: 'output_text', text: 'KEEP' }] },
  { type: 'function_call', id: 'fc_old', call_id: 'pair', name: 'read', arguments: '{"id":"business"}' },
  { type: 'function_call_output', id: 'out_old', call_id: 'pair', output: { id: 'business', answer: 'KEEP_RESULT' } },
  { role: 'user', content: 'next' },
] })
async function api() {
  for (const file of ['protocol.mjs', 'main.mjs', 'host.mjs']) assert.equal(fs.existsSync(new URL(file, root)), true, `implementation required: ${file}`)
  return { ...await import('../protocol.mjs'), ...await import('../host.mjs'), ...await import('../main.mjs') }
}
async function run(body, options = config, call = context()) {
  const a = await api(), plugin = await a.createPlugin({ ...identity, config: options })
  return plugin.enhancements['portable-history'].handle(event(body), call)
}

test('factory rejects wrong package/version/contract and handlers exactly match manifest IDs and events', async () => {
  const a = await api()
  for (const patch of [{ packageId: 'foreign' }, { version: '9.0.0' }, { contract: 'foreign' }]) await assert.rejects(a.createPlugin({ ...identity, ...patch }), { code: 'CODEX_HISTORY_FACTORY_IDENTITY_MISMATCH' })
  const plugin = await a.createPlugin(identity), rows = json('ofm-plugin.json').contributes.enhancements
  assert.deepEqual(Object.keys(plugin.enhancements).sort(), rows.map(row => row.id).sort())
  assert.deepEqual(Object.values(plugin.enhancements).map(row => row.event).sort(), rows.map(row => row.event).sort())
  for (const row of rows) { assert.equal(plugin.enhancements[row.id].event, row.event); assert.equal(typeof plugin.enhancements[row.id].handle, 'function'); assert.equal(row.errorPolicy, 'fail-closed') }
})

test('direct hook strips reasoning and portable IDs, sets store false, preserves tool pairs and effort', async () => {
  const body = history(), before = structuredClone(body)
  assert.deepEqual(await run(body), { payload: { ...body, store: false, input: [
    { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'KEEP' }] },
    { type: 'function_call', call_id: 'pair', name: 'read', arguments: '{"id":"business"}' },
    { type: 'function_call_output', call_id: 'pair', output: { id: 'business', answer: 'KEEP_RESULT' } }, body.input[4],
  ] } })
  assert.deepEqual(body, before)
})

test('filter is off by default and non-Responses, untrusted, response and unknown phases are passthrough', async () => {
  const body = history()
  assert.deepEqual(await run(body, {}), { payload: body })
  assert.deepEqual(await run(body, { providers: { 'magpie:demo': { historyFilter: false } } }), { payload: body })
  for (const call of [{}, context({ protocol: 'chat' }), context({ phase: 'response' }), context({ phase: 'stream' }), context({ hostDerived: false })]) assert.deepEqual(await run(body, config, call), { payload: body })
  assert.deepEqual(await run(history('bare-model')), { payload: history('bare-model') })
})

test('group/fallback matches the actual trusted provider and preserves original group model', async () => {
  const body = history('group/model')
  assert.deepEqual(await run(body), { payload: body })
  const output = await run(body, config, context({ phase: 'provider', provider: { id: 'demo' } }))
  const direct = await run(history())
  assert.deepEqual(output, { payload: { ...direct.payload, model: 'group/model' } })
  assert.deepEqual(await run(body, config, context({ phase: 'provider', provider: { id: 'other' } })), { payload: body })
  assert.deepEqual(await run({ ...body, provider: { id: 'demo' } }, config, context({ phase: 'provider' })), { payload: { ...body, provider: { id: 'demo' } } })
})

test('aliases select rules without modifying model and filtering is idempotent', async () => {
  const options = { ...config, aliases: '{"old":"demo"}' }
  const first = await run(history('old/model'), options)
  assert.equal(first.payload.store, false); assert.equal(first.payload.model, 'old/model')
  assert.deepEqual(await run(first.payload, options), first)
  assert.deepEqual(await run(history('group/model'), options, context({ phase: 'provider', provider: { id: 'old' } })), { payload: { ...first.payload, model: 'group/model' } })
})

test('include controls NEW ciphertext only and configuration JSON strings are normalized', async () => {
  const body = history(), output = await run(body, { providers: '{"magpie:demo":{"historyFilter":true}}' })
  assert.deepEqual(output.payload.include, ['message.output_text.logprobs'])
  assert.deepEqual((await run(body)).payload.include, body.include)
  assert.equal(output.payload.input.some(row => row.type === 'reasoning'), false)
})

test('known portable item IDs are removed but resource IDs and ordinary tool payload IDs are retained', async () => {
  const types = ['message', 'agent_message', 'function_call', 'function_call_output', 'custom_tool_call', 'custom_tool_call_output', 'tool_search_call', 'tool_search_output', 'additional_tools']
  const itemData = type => ({ type, call_id: 'pair', payload: { id: 'ordinary' }, ...(type === 'message' ? { role: 'assistant', content: 'KEEP' } : {}) })
  const input = types.map(type => ({ ...itemData(type), id: 'old' }))
  input.push({ role: 'user', id: 'optional', content: [{ type: 'input_file', file_id: 'file-kept', id: 'nested-kept' }] }, { type: 'resource_handle', id: 'resource-kept' })
  const output = (await run({ model: 'demo/model', input })).payload
  assert.deepEqual(output.input.slice(0, types.length), types.map(itemData))
  assert.deepEqual(output.input.at(-2), { role: 'user', content: input.at(-2).content }); assert.deepEqual(output.input.at(-1), input.at(-1))
})

test('explicit nested encrypted_content items are removed without deleting opaque business data', async () => {
  const body = { model: 'demo/model', input: [{ type: 'agent_message', id: 'old', content: [{ type: 'text', text: 'KEEP' }, { type: 'encrypted_content', data: 'cipher' }], payload: { id: 'business', encrypted_content: 'ordinary-field', rows: [{ type: 'encrypted_content', data: 'cipher' }, { id: 'KEEP' }] } }] }
  assert.deepEqual((await run(body)).payload.input, [{ type: 'agent_message', content: [{ type: 'text', text: 'KEEP' }], payload: { id: 'business', encrypted_content: 'ordinary-field', rows: [{ id: 'KEEP' }] } }])
})

test('historical web search becomes labeled assistant data, without rerunning search or inventing results', async () => {
  const record = { status: 'completed', action: { type: 'search', query: 'fixture', sources: [{ url: 'https://example.invalid', title: 'recorded' }] } }
  const search = { type: 'web_search_call', id: 'ws_old', internal_chat_message_metadata_passthrough: { private: true }, ...record }
  const body = { model: 'demo/model', input: [{ type: 'reasoning' }, search, { type: 'message', role: 'assistant', content: 'recorded answer' }] }
  assert.deepEqual((await run(body)).payload.input, [{ type: 'message', role: 'assistant', content: '[Historical web search activity; recorded data only, not a new tool call. Search results are not reconstructed.]\n' + JSON.stringify(record) }, body.input[2]])
  assert.equal(search.id, 'ws_old')
})

test('server-only references and encrypted compaction are rejected, never silently discarded', async () => {
  const cases = [
    [{ previous_response_id: 'resp_old' }, 'CODEX_HISTORY_REFERENCE_NOT_PORTABLE'],
    [{ conversation: { id: 'conv_old' } }, 'CODEX_HISTORY_REFERENCE_NOT_PORTABLE'],
    [{ context_management: [{ type: 'compaction' }] }, 'CODEX_HISTORY_COMPACTION_DISABLED'],
    [{ input: [{ type: 'item_reference', id: 'old' }] }, 'CODEX_HISTORY_CONTEXT_NOT_PORTABLE'],
    [{ input: [{ type: 'compaction', encrypted_content: 'old' }] }, 'CODEX_HISTORY_CONTEXT_NOT_PORTABLE'],
    [{ input: [{ type: 'message', encrypted_content: 'old' }] }, 'CODEX_HISTORY_CONTEXT_NOT_PORTABLE'],
  ]
  for (const [patch, code] of cases) {
    const body = { model: 'demo/model', ...patch }, before = structuredClone(body)
    await assert.rejects(run(body), { code }); assert.deepEqual(body, before)
  }
})

test('unportable group attempts also fail closed, unlike upstream Magpie fail-open fallback', async () => {
  const body = { model: 'group/model', input: [{ type: 'item_reference', id: 'foreign' }] }
  await assert.rejects(run(body, config, context({ phase: 'provider', provider: { id: 'demo' } })), { code: 'CODEX_HISTORY_CONTEXT_NOT_PORTABLE' })
  for (const path of ['/v1/responses/compact', '/responses/compact/']) await assert.rejects(run(history(), config, context({ path })), { code: 'CODEX_HISTORY_COMPACTION_DISABLED' })
})

test('pure prepareRequest transforms bodies only and has no transport or credential bindings', async () => {
  const a = await api(), body = { model: 'demo/model', input: 'hello', store: true }
  assert.deepEqual(a.prepareRequest(body, config, context()), { ...body, store: false }); assert.deepEqual(a.CREDENTIAL_BINDINGS, [])
  assert.deepEqual(a.prepareRequest({ model: 'demo/model' }, config, context()), { model: 'demo/model', store: false })
  for (const key of ['url', 'headers', 'apiKey', 'authorization']) assert.throws(() => a.prepareRequest({ ...body, [key]: 'injected' }, config, context()), { code: 'CODEX_HISTORY_INPUT_INVALID' })
})

test('malformed active inputs fail explicitly, preserve references, and enforce JSON budgets', async () => {
  const a = await api()
  for (const patch of [{ include: 'bad' }, { include: [1] }, { input: {} }, { input: [null] }, { input: ['bad'] }, { context_management: 'bad' }, { input: [{ type: 'message', role: 'user', content: {} }] }]) assert.throws(() => a.prepareRequest({ model: 'demo/model', ...patch }, config, context()), { code: 'CODEX_HISTORY_INPUT_INVALID' })
  assert.throws(() => a.prepareRequest(JSON.parse('{"model":"demo/model","__proto__":{}}'), config, context()), { code: 'CODEX_HISTORY_INPUT_INVALID' })
  assert.throws(() => a.prepareRequest({ model: 'demo/model', input: 'x'.repeat(2097153) }, config, context()), { code: 'CODEX_HISTORY_INPUT_TOO_LARGE' })
  const cyclic = history(); cyclic.self = cyclic
  assert.throws(() => a.prepareRequest(cyclic, config, context()), { code: 'CODEX_HISTORY_INPUT_INVALID' })
})

test('strict bounded options reject injection, prototype keys and malformed provider rules', async () => {
  const a = await api()
  for (const value of [{ url: 'bad' }, { headers: {} }, { apiKey: 'private' }, { providers: '{bad' }, { aliases: [] }, { providers: { demo: { historyFilter: true } } }, { providers: { 'magpie:demo': { historyFilter: 'true' } } }, { providers: { 'magpie:demo': { historyFilter: true, unknown: true } } }, { aliases: { old: '../else' } }, JSON.parse('{"providers":{"__proto__":{}}}')]) assert.throws(() => a.normalizeOptions(value), { code: 'CODEX_HISTORY_CONFIG_INVALID' })
  assert.equal({}.polluted, undefined)
})

test('wrapped request/body keeps metadata and input account scope matches invocation context', async () => {
  const a = await api(), plugin = await a.createPlugin({ ...identity, config })
  for (const key of ['request', 'body']) {
    const payload = { [key]: history(), metadata: { keep: true } }, out = await run(payload)
    assert.deepEqual(out.payload.metadata, payload.metadata); assert.equal(out.payload[key].store, false)
  }
  assert.equal((await plugin.enhancements['portable-history'].handle(event(history(), { accountRef }), context({ accountRef }))).payload.store, false)
  for (const patch of [{ accountId: 'other' }, { providerId: 'other' }, { packageId: 'other' }]) await assert.rejects(plugin.enhancements['portable-history'].handle(event(history(), { accountRef: { ...accountRef, ...patch } }), context({ accountRef })), { code: 'ACCOUNT_SCOPE_MISMATCH' })
  await assert.rejects(plugin.enhancements['portable-history'].handle(event({ ...history(), accountRef: { ...accountRef, accountId: 'other' } }), context({ accountRef })), { code: 'ACCOUNT_SCOPE_MISMATCH' })
  await assert.rejects(plugin.enhancements['portable-history'].handle(event(history(), { accountRef }), context()), { code: 'ACCOUNT_SCOPE_MISMATCH' })
})

test('response events preserve normal output, errors stop without finish, duplicate finish and EOF reject', async () => {
  const a = await api(), chunks = [{ type: 'text-delta', text: 'reply' }, { type: 'finish', reason: 'stop' }]
  assert.deepEqual([...a.responseEvents(chunks)], chunks)
  assert.deepEqual([...a.responseEvents([{ type: 'error', code: 'UPSTREAM_FAILED' }, { type: 'finish' }])], [{ type: 'error', code: 'UPSTREAM_FAILED' }])
  assert.throws(() => [...a.responseEvents([{ type: 'finish' }, { type: 'finish' }])], { code: 'CODEX_HISTORY_RESPONSE_AFTER_FINISH' })
  for (const chunks of [[], [{ type: 'text-delta', text: 'unfinished' }]]) assert.throws(() => [...a.responseEvents(chunks)], { code: 'CODEX_HISTORY_RESPONSE_EOF' })
  assert.deepEqual(a.usage(), { state: 'unknown', used: null, available: false, inputTokens: null, outputTokens: null, totalTokens: null })
})

test('cancellation reaches hooks, requests and response iteration without partial success', async () => {
  const a = await api(), controller = new AbortController(); controller.abort()
  await assert.rejects(run(history(), config, context({ signal: controller.signal })), { code: 'CANCELLED' })
  assert.throws(() => a.prepareRequest(history(), config, context({ signal: controller.signal })), { code: 'CANCELLED' })
  assert.throws(() => [...a.responseEvents([{ type: 'finish' }], { signal: controller.signal })], { code: 'CANCELLED' })
  const live = new AbortController(), stream = a.responseEvents([{ type: 'text-delta', text: 'a' }, { type: 'finish' }], { signal: live.signal })
  assert.equal(stream.next().value.text, 'a'); live.abort(); assert.throws(() => stream.next(), { code: 'CANCELLED' })
})

test('host requires explicit configuration, handles real transforms and refuses use after close', async () => {
  const a = await api()
  assert.throws(() => a.createCodexHistoryHostServices(), { code: 'CODEX_HISTORY_CONFIGURATION_REQUIRED' })
  const host = a.createCodexHistoryHostServices({ configuration: config })
  assert.deepEqual(Object.keys(host).sort(), ['adapter', 'requestProfiles', 'credentialBindings', 'providerDescriptor', 'services', 'integrationStatus', 'close'].sort())
  assert.deepEqual(host.requestProfiles, {}); assert.deepEqual(host.credentialBindings, []); assert.equal(host.providerDescriptor, null)
  assert.equal(host.integrationStatus.realUpstream, 'NOT_RUN')
  assert.deepEqual(await host.services.hooks.handle(event(history()), context()), await run(history()))
  assert.equal(host.adapter.prepareRequest(history(), context()).store, false)
  await assert.rejects(host.services.hooks.handle(event({}, { type: 'response' }), context()), { code: 'CODEX_HISTORY_EVENT_INVALID' })
  await host.close(); await assert.rejects(host.services.hooks.handle(event(history()), context()), { code: 'CODEX_HISTORY_HOST_CLOSED' })
})

test('real host VM globals run factory, body filtering, response parsing, rejection and cancellation', () => {
  const code = `import fs from 'node:fs'; import path from 'node:path'; import vm from 'node:vm'; import assert from 'node:assert/strict';
const root = ${JSON.stringify(fileURLToPath(root))};
const sandbox = vm.createContext({setTimeout,clearTimeout,TextEncoder,TextDecoder,AbortController,URL,URLSearchParams,structuredClone,console:Object.freeze({log(){},warn(){},error(){}})}, {codeGeneration:{strings:false,wasm:false}});
const modules = new Map(); function moduleFor(name){if(modules.has(name))return modules.get(name);const m = new vm.SourceTextModule(fs.readFileSync(path.join(root,name),'utf8'),{context:sandbox,identifier:name,importModuleDynamically(){throw Error('DYNAMIC_IMPORT_DENIED')}});modules.set(name,m);return m;}
const entry=moduleFor('main.mjs');await entry.link((spec,ref)=>{if(!spec.startsWith('./'))throw Error('HOST_IMPORT_DENIED');return moduleFor(path.posix.normalize(path.posix.join(path.posix.dirname(ref.identifier),spec)));});await entry.evaluate();
const plugin=await entry.namespace.createPlugin(${JSON.stringify({ ...identity, config })});const call=${JSON.stringify(context())};
const output=await plugin.enhancements['portable-history'].handle(${JSON.stringify(event(history()))},call);assert.equal(output.payload.store,false);assert.equal(output.payload.input.length,4);assert.equal(output.payload.input[1].call_id,'pair');
const p=moduleFor('protocol.mjs').namespace;assert.equal(p.prepareRequest(${JSON.stringify(history())},${JSON.stringify(config)},call).input.length,4);assert.equal([...p.responseEvents([{type:'finish'}])].length,1);assert.throws(()=>[...p.responseEvents([])],{code:'CODEX_HISTORY_RESPONSE_EOF'});
await assert.rejects(plugin.enhancements['portable-history'].handle(${JSON.stringify(event({ model: 'demo/model', previous_response_id: 'old' }))},call),{code:'CODEX_HISTORY_REFERENCE_NOT_PORTABLE'});
const c=new AbortController();c.abort();await assert.rejects(plugin.enhancements['portable-history'].handle(${JSON.stringify(event(history()))},{...call,signal:c.signal}),{code:'CANCELLED'});console.log('VM_EXECUTION_OK');`
  const child = spawnSync(process.execPath, ['--experimental-vm-modules', '--input-type=module', '-e', code], { encoding: 'utf8', timeout: 15000 })
  assert.equal(child.status, 0, child.stdout + child.stderr); assert.match(child.stdout, /VM_EXECUTION_OK/)
})

test('build files match disk and source records all ten verified Git blobs and provenance', async () => {
  await api()
  const manifest = json('ofm-plugin.json'), build = json('ofm-build.json'), source = json('source.json')
  const walk = (dir, prefix = '') => fs.readdirSync(dir, { withFileTypes: true }).flatMap(row => row.isDirectory() ? walk(new URL(row.name + '/', dir), prefix + row.name + '/') : [prefix + row.name])
  assert.deepEqual(build.files.slice().sort(), walk(root).sort()); assert.deepEqual(manifest.files, build.files)
  assert.ok(build.files.includes('tests/contract.test.mjs')); assert.deepEqual(build.licenseFiles, ['LICENSE']); assert.deepEqual(build.noticeFiles, ['NOTICE.md'])
  assert.equal(source.upstream.package, '@magpie-community/middleware-codex-history'); assert.equal(source.upstream.version, '0.1.2'); assert.equal(source.upstream.license, 'MIT')
  assert.equal(source.upstream.commit, 'd065859462647722214164d5112279815d70d0c5'); assert.equal(source.upstream.integrity, null)
  assert.deepEqual(source.upstream.files.map(row => row.path), ['LICENSE', 'PROVENANCE.json', 'README.md', 'cases.json', 'codex-history.middleware.js', 'codex-history.test.mjs', 'group-routing.test.mjs', 'history/portable-web-search.mjs', 'package.json', 'web-search.test.mjs'])
  assert.equal(source.verification.gitBlobs, true); assert.equal(source.acceptance.realUpstream, 'NOT_RUN')
  assert.equal(source.upstream.provenance.derivedFrom.version, 'v1.0.5')
  for (const file of ['main.mjs', 'host.mjs', 'protocol.mjs']) assert.doesNotMatch(fs.readFileSync(new URL(file, root), 'utf8'), /node:|\b(?:Buffer|process|fetch|crypto|setInterval|queueMicrotask|atob|btoa)\b|import\s*\(/)
})

test('manifest, descriptor, empty models and admission use the API3 enhancement contract', async () => {
  const a = await api(), manifest = json('ofm-plugin.json')
  assert.doesNotThrow(() => assertContract('ManifestV3', manifest))
  assert.equal(manifest.id, identity.packageId); assert.equal(manifest.version, identity.version); assert.equal(manifest.kind, 'enhancement')
  assert.equal(assessManifestAdmission(manifest, 'install').decision, 'ALLOW')
  assert.deepEqual(a.descriptor(), { id: identity.packageId, version: identity.version, kind: 'enhancement', enhancements: manifest.contributes.enhancements, models: [] })
  assert.deepEqual(a.models(), []); assert.deepEqual(manifest.permissions, { network: [], secrets: [], storage: false })
})
