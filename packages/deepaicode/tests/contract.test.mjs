import rawAssert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import test, { after } from 'node:test'
import { fileURLToPath } from 'node:url'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { assertContract, validateExecuteSequence } from '../../../sdk/index.mjs'

let assertions = 0
const assert = new Proxy(rawAssert, { get(target, key) { return typeof target[key] === 'function' ? (...args) => { assertions++; return target[key](...args) } : target[key] } })
after(() => console.log(`deepaicode actualAssertions ${assertions}`))
const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)))
const json = file => JSON.parse(fs.readFileSync(path.join(root, file), 'utf8'))
const p = () => import('../protocol.mjs'), h = () => import('../host.mjs'), m = () => import('../main.mjs')
const accountRef = { packageId: 'deepaicode', providerId: 'deepaicode', accountId: 'account-1' }, credentialRef = { id: 'vault-ref', revision: 2 }
const call = extra => ({ accountRef, credentialRef, ...extra })
const request = (kind = 'chat', input = {}) => ({ requestId: 'request-1', accountRef, kind, modelId: kind === 'responses' ? 'deepaicode/gpt-6-astra' : 'deepaicode/glm-5.3-flash', input: { ...(kind === 'responses' ? { input: 'hello' } : { messages: [{ role: 'user', content: 'hello' }] }), ...input } })
const collect = async source => { const rows = []; for await (const row of source) rows.push(row); return rows }
const frame = obj => `data: ${typeof obj === 'string' ? obj : JSON.stringify(obj)}\r\n\r\n`
async function* chunks(text, size = 3) { const bytes = new TextEncoder().encode(text); for (let i = 0; i < bytes.length; i += size) yield bytes.slice(i, i + size) }
const finish = () => frame({ choices: [{ delta: { content: '你好' }, finish_reason: 'stop' }], usage: { prompt_tokens: 4, completion_tokens: 2 } }) + frame('[DONE]')
const rawDevice = '00112233-4455-6677-8899-aabbccddeeff'
const ports = extra => ({ deviceIdentity: () => rawDevice, randomId: () => '1234567890abcdef1234567890abcdef', clock: () => 1000000, ...extra })
const auth = extra => ({ packageId: 'deepaicode', providerId: 'deepaicode', transactionId: 'transaction-1', nonce: 'fixture-nonce-123456789', method: { id: 'api-key' }, input: { key: 'fixture-api-key' }, ...extra })

test('manifest and build close over exactly the API3 files', () => {
  assert.ok(fs.existsSync(path.join(root, 'ofm-plugin.json')))
  const manifest = json('ofm-plugin.json'), build = json('ofm-build.json')
  assert.doesNotThrow(() => assertContract('ManifestV3', manifest)); assert.equal(manifest.id, 'deepaicode'); assert.equal(manifest.version, '0.1.1'); assert.equal(manifest.kind, 'provider'); assert.equal(manifest.providerApi, 3)
  assert.equal(manifest.contributes.providers[0].id, 'deepaicode')
  const actual = fs.readdirSync(root, { recursive: true }).filter(file => fs.statSync(path.join(root, file)).isFile()).map(file => file.replaceAll('\\', '/')).sort()
  assert.deepEqual([...build.files].sort(), actual); assert.deepEqual(manifest.files, build.files); assert.ok(build.files.includes('tests/contract.test.mjs'))
  assert.deepEqual(build.licenseFiles, ['LICENSE']); assert.deepEqual(build.noticeFiles, ['NOTICE.md'])
})

test('factory rejects package/version/contract confusion and exposes concrete methods', async () => {
  const { createPlugin } = await m(), context = { contract: 'ofm-provider-api/3', packageId: 'deepaicode', version: '0.1.1' }
  for (const bad of [{ packageId: 'deepai-code' }, { version: '0.2.7' }, { contract: 'wrong' }]) await assert.rejects(createPlugin({ ...context, ...bad }), { code: 'DEEPAICODE_FACTORY_IDENTITY' })
  for (const contract of ['ofm-provider-api/3', 'ofm-native-mechanism/1']) assert.equal(typeof (await createPlugin({ ...context, contract })).providers.deepaicode['request.prepare'], 'function')
})

test('descriptor and 27 seed model facts match manifest without invented tools', async () => {
  const { descriptor, models } = await p(), plugin = await (await m()).createPlugin({ contract: 'ofm-provider-api/3', packageId: 'deepaicode', version: '0.1.1' })
  assert.deepEqual(descriptor, json('ofm-plugin.json').contributes.providers[0]); assert.equal(models.length, 27)
  const rows = plugin.providers.deepaicode['models.list']({ accountRef }, call())
  assert.deepEqual(rows.map(({ accountRef: _ref, ...row }) => row), models)
  for (const row of rows) { assert.doesNotThrow(() => assertContract('ModelDescriptor', row)); assert.deepEqual(row.accountRef, accountRef); assert.equal(row.tools, false) }
  assert.equal(models.find(row => row.upstreamId === 'gpt-6-astra').wire, 'openai-responses')
  assert.equal(models.find(row => row.upstreamId === 'glm-5.3-flash').contextWindow, 320000)
})

test('request shaping adds system/instructions but does not mutate provided messages', async () => {
  const { prepareRequest } = await p()
  for (const [kind, suffix] of [['chat', 'chat/completions'], ['responses', 'responses']]) {
    const input = request(kind), before = structuredClone(input), plan = prepareRequest(input, call())
    assert.equal(plan.url, 'https://api.deepai.org/deepai_code/' + suffix); assert.equal(plan.method, 'POST'); assert.equal(plan.transport, 'sse'); assert.equal(plan.headers, undefined)
    assert.equal(plan.body.stream, true); assert.deepEqual(plan.credentialRef, credentialRef); assert.deepEqual(input, before); assert.doesNotThrow(() => assertContract('PreparedRequest', plan))
    assert.ok(kind === 'chat' ? plan.body.messages[0].role === 'system' : Boolean(plan.body.instructions.trim()))
  }
  const existing = [{ role: 'developer', content: 'keep me' }, { role: 'user', content: 'hello' }]
  assert.deepEqual(prepareRequest(request('chat', { messages: existing }), call()).body.messages, existing)
  assert.equal(prepareRequest(request('responses', { instructions: 'keep me' }), call()).body.instructions, 'keep me')
  const fallback = { ...request(), extensions: { ofmCredentialRef: credentialRef } }
  assert.deepEqual(prepareRequest(fallback, call({ credentialRef: undefined })).credentialRef, credentialRef)
})

test('input/account/credential/model boundaries reject rather than reroute silently', async () => {
  const { prepareRequest } = await p()
  for (const [input, context, code] of [
    [request(), call({ accountRef: { ...accountRef, accountId: 'account-2' } }), 'DEEPAICODE_ACCOUNT_MISMATCH'],
    [{ ...request(), accountRef: { ...accountRef, packageId: 'deepai-code' } }, call(), 'DEEPAICODE_ACCOUNT_SCOPE'],
    [request(), call({ accountRef: undefined }), 'DEEPAICODE_ACCOUNT_SCOPE'],
    [{ ...request(), kind: 'messages' }, call(), 'DEEPAICODE_OPERATION_UNSUPPORTED'],
    [request('chat', { messages: [] }), call(), 'DEEPAICODE_INPUT_INVALID'],
    [{ ...request(), modelId: '../private' }, call(), 'DEEPAICODE_MODEL_INVALID'],
    [request(), call({ credentialRef: undefined }), 'DEEPAICODE_CREDENTIAL_REF_REQUIRED'],
    [request('chat', { temperature: Infinity }), call(), 'DEEPAICODE_INPUT_INVALID'],
    [request('chat', { model: 'other' }), call(), 'DEEPAICODE_MODEL_MISMATCH'],
    [{ ...request(), modelId: 'deepaicode/gpt-6-astra' }, call(), 'DEEPAICODE_MODEL_PROTOCOL_MISMATCH'],
  ]) assert.throws(() => prepareRequest(input, context), { code })
})

test('caller cannot inject endpoint, authentication, lane, device headers or tools', async () => {
  const { prepareRequest } = await p()
  for (const key of ['url', 'headers', 'apiKey', 'baseOrigin', 'machineFp', 'laneVersion', 'credentialRef', 'tools', 'tool_choice', '__proto__']) {
    const input = { ...request().input }; Object.defineProperty(input, key, { enumerable: true, value: 'injected' })
    assert.throws(() => prepareRequest({ ...request(), input }, call()), { code: 'DEEPAICODE_PARAMETER_DENIED' })
  }
  assert.throws(() => prepareRequest({ ...request(), headers: { 'Api-Key': 'injected' } }, call()), { code: 'DEEPAICODE_PARAMETER_DENIED' })
  assert.throws(() => prepareRequest(request('chat', { messages: [{ role: 'user', content: [{ type: 'image_url', image_url: { url: 'https://evil.test' } }] }] }), call()), { code: 'DEEPAICODE_INPUT_INVALID' })
})

test('chat SSE supports multiline data, byte-split text and upstream reasoning field', async () => {
  const { responseEvents } = await p()
  const multiline = 'data: {"choices":\n' + 'data: [{"delta":{"reasoning":"thought"}}]}\n\n'
  const events = await collect(responseEvents(chunks(multiline + finish()), { request: request() }))
  assert.deepEqual(events.map(row => row.type), ['start', 'reasoning', 'text', 'usage', 'finish']); assert.equal(events[1].payload.text, 'thought'); assert.equal(events[2].payload.text, '你好')
  assert.equal(events[3].usage.windows[0].used, 4); assert.doesNotThrow(() => validateExecuteSequence(events))
  for (const event of events) assert.doesNotThrow(() => assertContract('ExecuteEvent', event))
})

test('Responses stream completes only on a native completed event', async () => {
  const { responseEvents } = await p()
  const stream = frame({ type: 'response.reasoning_summary_text.delta', delta: 'think' }) + frame({ type: 'response.output_text.delta', delta: 'answer' }) + frame({ type: 'response.completed', response: { status: 'completed', usage: { input_tokens: 5, output_tokens: 7 } } })
  const events = await collect(responseEvents(chunks(stream), { request: request('responses') }))
  assert.deepEqual(events.map(row => row.type), ['start', 'reasoning', 'text', 'usage', 'finish']); assert.equal(events[3].usage.windows[1].used, 7)
  assert.doesNotThrow(() => validateExecuteSequence(events))
})

test('Responses incomplete is a length terminal rather than a stream error', async () => {
  const { responseEvents } = await p()
  const stream = frame({ type: 'response.output_text.delta', delta: 'partial' }) + frame({ type: 'response.incomplete', response: { status: 'incomplete', incomplete_details: { reason: 'max_output_tokens' }, usage: { input_tokens: 1, output_tokens: 2 } } })
  const events = await collect(responseEvents(chunks(stream), { request: request('responses') }))
  assert.equal(events.at(-1).type, 'finish'); assert.equal(events.at(-1).reason, 'length'); assert.equal(events.some(row => row.type === 'error'), false)
})

test('error then finish, repeated finish, malformed data and silent EOF cannot succeed', async () => {
  const { responseEvents } = await p()
  for (const [text, code] of [
    [frame({ error: { code: 'email_unverified', message: 'never-echo-private' } }) + finish(), 'DEEPAICODE_EMAIL_UNVERIFIED'],
    [frame({ choices: [{ delta: {}, finish_reason: 'stop' }] }) + frame({ choices: [{ delta: {}, finish_reason: 'stop' }] }), 'DEEPAICODE_DUPLICATE_FINISH'],
    [frame('[DONE]') + frame('[DONE]'), 'DEEPAICODE_DUPLICATE_FINISH'],
    ['', 'DEEPAICODE_UNEXPECTED_EOF'], [frame({ choices: [{ delta: { content: 'partial' } }] }), 'DEEPAICODE_UNEXPECTED_EOF'],
    ['data: {bad}\n\n', 'DEEPAICODE_STREAM_INVALID'], ['data: ' + 'x'.repeat(1048577), 'DEEPAICODE_STREAM_TOO_LARGE'],
  ]) {
    const events = await collect(responseEvents(chunks(text, 19), { request: request() }))
    assert.equal(events.at(-1).type, 'error'); assert.equal(events.at(-1).error.code, code); assert.equal(events.some(row => row.type === 'finish'), false)
    assert.equal(JSON.stringify(events).includes('never-echo-private'), false); assert.doesNotThrow(() => validateExecuteSequence(events))
  }
})

test('cancellation interrupts stalled iteration and calls the source return method', { timeout: 3000 }, async () => {
  const { responseEvents, prepareRequest } = await p(), ctl = new AbortController(); ctl.abort()
  assert.throws(() => prepareRequest(request(), call({ signal: ctl.signal })), { code: 'DEEPAICODE_CANCELLED' })
  assert.deepEqual((await collect(responseEvents(chunks(''), { request: request(), signal: ctl.signal }))).map(row => row.type), ['start', 'cancelled'])
  const mid = new AbortController(); let closed = false
  const source = { [Symbol.asyncIterator]() { return this }, next: () => new Promise(() => {}), return: async () => { closed = true; return { done: true } } }
  const iterator = responseEvents(source, { request: request(), signal: mid.signal }); await iterator.next()
  const pending = iterator.next(); mid.abort(); assert.equal((await pending).value.type, 'cancelled'); await iterator.return(); assert.equal(closed, true)
})

test('pure SHA-256 matches public vectors, long messages and UTF8 reference answers', async () => {
  const { sha256Hex, machineFingerprint } = await p()
  assert.equal(sha256Hex('abc'), 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad')
  assert.equal(sha256Hex(''), 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855')
  assert.equal(sha256Hex('a'.repeat(1000000)), 'cdc76e5c9914fb9281a1c7e284d73e67f1809a48a497200e046d39ccc7112cd0')
  for (const value of ['你好', rawDevice, 'x'.repeat(55), 'x'.repeat(56), 'x'.repeat(64)]) assert.equal(sha256Hex(value), createHash('sha256').update(value).digest('hex'))
  assert.equal(machineFingerprint(' ' + rawDevice.toUpperCase() + ' '), createHash('sha256').update(rawDevice).digest('hex'))
})

test('catalog honors current endpoint fields and leaves unknown capacities null', async () => {
  const { modelsFromCatalog } = await p()
  const rows = modelsFromCatalog({ models: [{ id: 'new-model' }, { id: 'new-response', api: 'openai-responses', contextWindow: 4096, maxTokens: 512, theosPerRequest: '0' }] }, accountRef)
  assert.equal(rows[0].contextWindow, null); assert.equal(rows[0].maxOutput, null); assert.equal(rows[0].tools, false)
  assert.equal(rows[1].maxOutput, 512); assert.equal(rows[1].wire, 'openai-responses'); assert.deepEqual(rows[0].accountRef, accountRef)
  assert.throws(() => modelsFromCatalog({ models: [] }, accountRef), { code: 'DEEPAICODE_CATALOG_EMPTY' })
})

test('missing quota is unknown/null; only real granted/balance values derive used', async () => {
  const { usageFromAllowance } = await p()
  const unknown = usageFromAllowance({}, {}, accountRef)
  assert.equal(unknown.state, 'unknown'); assert.equal(unknown.windows[0].used, null); assert.equal(unknown.credits, null)
  for (const value of [null, '', true, [], {}]) assert.equal(usageFromAllowance({ granted: value, balance: value }, {}, accountRef).state, 'unknown')
  const usage = usageFromAllowance({ enabled: true, granted: '200.00000', balance: '190.00000', refresh_at: '2026-12-01T04:03:00Z' }, {}, accountRef)
  assert.equal(usage.windows[0].used, 10); assert.equal(usage.windows[0].remaining, 190); assert.equal(usage.windows[0].limit, 200); assert.equal(usage.windows[0].resetsAt, Date.parse('2026-12-01T04:03:00Z'))
  assert.doesNotThrow(() => assertContract('UsageSnapshot', usage))
  const balanceOnly = usageFromAllowance({ balance: '5' }, {}, accountRef); assert.equal(balanceOnly.windows[0].used, null); assert.equal(balanceOnly.windows[0].limit, null)
})

test('error classifier distinguishes capacity, auth, lane version and validation failures', async () => {
  const { errorOf } = await p()
  for (const [error, code, retryable] of [[{ status: 409, code: 'session_busy' }, 'DEEPAICODE_SESSION_BUSY', true], [{ status: 401 }, 'DEEPAICODE_AUTH_REJECTED', false], [{ status: 302 }, 'DEEPAICODE_AUTH_REJECTED', false], [{ status: 403, code: 'email_unverified' }, 'DEEPAICODE_EMAIL_UNVERIFIED', false], [{ status: 426, code: 'lane_version_unsupported' }, 'DEEPAICODE_LANE_UNSUPPORTED', false], [{ status: 400 }, 'DEEPAICODE_REQUEST_REJECTED', false], [{ status: 503 }, 'DEEPAICODE_UPSTREAM_ERROR', true]]) {
    const result = errorOf({ ...error, message: 'private-message' }); assert.equal(result.code, code); assert.equal(result.retryable, retryable); assert.equal(result.message, code)
  }
})

test('host requires actual device and instance ports; placeholder identities are rejected', async () => {
  const { createDeepAICodeHostServices } = await h(), { createDeepAICodeProviderRegistration } = await m()
  assert.throws(() => createDeepAICodeHostServices(), { code: 'DEEPAICODE_DEVICE_PORT_REQUIRED' })
  assert.throws(() => createDeepAICodeHostServices({ deviceIdentity() { return rawDevice } }), { code: 'DEEPAICODE_RANDOM_PORT_REQUIRED' })
  assert.throws(() => createDeepAICodeHostServices(ports({ deviceIdentity: () => '' })), { code: 'DEEPAICODE_DEVICE_ID_INVALID' })
  assert.throws(() => createDeepAICodeHostServices(ports({ deviceIdentity: () => '00000000-0000-0000-0000-000000000000' })), { code: 'DEEPAICODE_DEVICE_ID_INVALID' })
  assert.throws(() => createDeepAICodeHostServices(ports({ randomId: () => 'bad\nheader' })), { code: 'DEEPAICODE_INSTANCE_INVALID' })
  assert.throws(() => createDeepAICodeProviderRegistration({ artifactDigest: 'bad' }), { code: 'DEEPAICODE_ARTIFACT_BINDING_REQUIRED' })
  const registration = createDeepAICodeProviderRegistration({ artifactDigest: 'b'.repeat(64), ...ports() }); assert.equal(registration.providerId, 'deepaicode'); assert.equal(registration.integrationStatus.realUpstream, 'NOT_RUN'); await registration.close()
})

test('request profiles carry Api-Key binding and device headers shared across accounts', async () => {
  let devices = 0, instances = 0
  const host = (await h()).createDeepAICodeHostServices(ports({ deviceIdentity: () => { devices++; return rawDevice }, randomId: () => { instances++; return '1234567890abcdef1234567890abcdef' } }))
  for (const name of ['chat', 'responses', 'models', 'theos', 'summary']) {
    const profile = host.requestProfiles['deepaicode.' + name], headers = profile.staticHeaders
    assert.deepEqual(profile.credentialBindings, [{ target: 'header', name: 'api-key', secret: 'apiKey' }])
    assert.equal(headers['x-deepai-code-theos'], '4'); assert.equal(headers['x-deepai-code-instance'], '1234567890abcdef1234567890abcdef')
    assert.equal(headers['x-deepai-code-machine'], createHash('sha256').update(rawDevice).digest('hex')); assert.equal(headers['user-agent'], 'ofm-deepaicode/0.1.0')
    assert.equal(JSON.stringify(profile).includes(rawDevice), false); assert.equal(JSON.stringify(profile).includes('authorization'), false)
  }
  assert.equal(devices, 1); assert.equal(instances, 1); await host.close()
})

test('explicit API key auth validates scope and never reads desktop files', async () => {
  const host = (await h()).createDeepAICodeHostServices(ports())
  const result = await host.adapter.begin(auth()); assert.equal(result.state, 'completed'); assert.deepEqual(result.credential.secrets, { apiKey: 'fixture-api-key' })
  for (const input of [{ key: '' }, { key: 'bad\nvalue' }, { key: 'ok', path: 'secret-dir' }, { key: 'ok', machineId: 'alternate' }]) await assert.rejects(host.adapter.begin(auth({ input })), { code: 'DEEPAICODE_AUTH_INPUT_INVALID' })
  await assert.rejects(host.adapter.begin(auth({ packageId: 'other' })), { code: 'DEEPAICODE_AUTH_SCOPE' })
  await host.close(); await assert.rejects(host.adapter.begin(auth()), { code: 'DEEPAICODE_HOST_CLOSED' })
})

test('host discovery and cached quota reads stay account/revision scoped', async () => {
  const host = (await h()).createDeepAICodeHostServices(ports()), seen = []
  const transport = { requestJson: async plan => { seen.push(plan); if (plan.url.endsWith('/models')) return { models: [{ id: 'new-model' }] }; if (plan.url.endsWith('/theos')) return { granted: '200', balance: '150' }; return {} } }
  const context = call({ transport })
  assert.equal((await host.services.read.methods['models.list']({ accountRef }, context))[0].id, 'deepaicode/new-model')
  assert.equal((await host.services.read.methods['usage.read']({ accountRef }, context)).windows[0].used, 50)
  await host.services.read.methods['usage.read']({ accountRef }, context); assert.equal(seen.filter(row => row.url.endsWith('/theos')).length, 1)
  await host.services.read.methods['usage.read']({ accountRef }, call({ transport, credentialRef: { ...credentialRef, revision: 3 } })); assert.equal(seen.filter(row => row.url.endsWith('/theos')).length, 2)
  const another = { ...accountRef, accountId: 'account-2' }; await host.services.read.methods['usage.read']({ accountRef: another }, call({ accountRef: another, transport })); assert.equal(seen.filter(row => row.url.endsWith('/theos')).length, 3)
  assert.ok(seen.some(row => row.url === 'https://api.deepai.org/get_usage_summary')); assert.deepEqual(seen[0].credentialRef, credentialRef); assert.equal(seen[0].headers, undefined)
  await assert.rejects(host.services.read.methods['usage.read']({ accountRef: another }, context), { code: 'DEEPAICODE_ACCOUNT_MISMATCH' }); await host.close()
})

test('host transport failures never become fake completion and host close aborts in-flight', { timeout: 3000 }, async () => {
  const host = (await h()).createDeepAICodeHostServices(ports()); let cancelled = 0
  const context = call({ transport: { requestStream: async () => ({ body: chunks(finish()), completion: Promise.resolve(), cancel: async () => { cancelled++ } }) } })
  const events = await collect(host.services.execute(request(), context)); assert.equal(events.at(-1).type, 'finish'); assert.equal(cancelled, 1); assert.doesNotThrow(() => validateExecuteSequence(events))
  const failed = await collect(host.services.execute(request(), call({ transport: { requestStream: async () => ({ body: chunks(finish()), completion: Promise.reject(Object.assign(new Error('private-message'), { status: 503 })), cancel: async () => {} }) } })))
  assert.equal(failed.at(-1).type, 'error'); assert.equal(failed.some(row => row.type === 'finish'), false)
  let opened; const ready = new Promise(resolve => { opened = resolve })
  const pending = collect(host.services.execute(request(), call({ transport: { requestStream: async () => { opened(); return { body: { [Symbol.asyncIterator]() { return this }, next: () => new Promise(() => {}), return: async () => ({ done: true }) }, completion: new Promise(() => {}), cancel: async () => {} } } } })))
  await ready; await host.close(); assert.equal((await pending).at(-1).type, 'cancelled')
})

test('host networking forbids login redirects and classifies private HTTP diagnostics', async () => {
  const host = (await h()).createDeepAICodeHostServices(ports()), seen = []
  const transport = {
    requestJson: async (_plan, options) => { seen.push(options); return { models: [{ id: 'glm-5.3-flash' }] } },
    requestStream: async (_plan, options) => { seen.push(options); return { body: chunks(finish()), completion: Promise.resolve(), cancel: async () => {} } },
  }
  await host.services.read.methods['models.list']({ accountRef }, call({ transport }))
  await collect(host.services.execute(request(), call({ transport })))
  for (const options of seen) {
    assert.equal(options.maxRedirects, 0)
    assert.equal(options.trustedHttpFailure.classify({ status: 403, diagnostic: { error: { code: 'email_unverified', message: 'do-not-echo' } } }).code, 'DEEPAICODE_EMAIL_UNVERIFIED')
  }
  assert.equal((await p()).errorOf({ code: 'REDIRECT_LIMIT' }).code, 'DEEPAICODE_AUTH_REJECTED')
  await host.close()
})

test('source contains locked hashes and precise live verification gaps', () => {
  const source = json('source.json')
  assert.equal(source.upstream.package, 'magpie-deepaicode'); assert.equal(source.upstream.version, '0.2.7'); assert.equal(source.upstream.license, 'MIT')
  assert.equal(source.upstream.integrity, 'sha512-zNjtazl0p5HGHMOy7DzYWPxcdriXD+wFDLmZTRppI6YwuszLWvoxOlMrM9XdaE6sr9YGJsBZefHgfSj4YDVbAw=='); assert.equal(source.upstream.shasum, 'efd3533b3e8c857ad8914ca7e49bd0848c7d69e6')
  assert.equal(source.acceptance.realUpstream, 'NOT_RUN'); assert.ok(source.gaps.length > 0)
})

test('actual VM sandbox executes factory, preparation, SHA256, stream and cancellation', () => {
  const script = `import fs from 'node:fs';import path from 'node:path';import vm from 'node:vm';import assert from 'node:assert/strict';
  const root=${JSON.stringify(root)}; const context=vm.createContext({setTimeout,clearTimeout,TextEncoder,TextDecoder,AbortController,URL,URLSearchParams,structuredClone,console:Object.freeze({log(){},warn(){},error(){}})},{codeGeneration:{strings:false,wasm:false}});
  const modules=new Map();const load=name=>{if(!modules.has(name))modules.set(name,new vm.SourceTextModule(fs.readFileSync(path.join(root,name),'utf8'),{context,identifier:name,importModuleDynamically(){throw Error('DYNAMIC_IMPORT_DENIED')}}));return modules.get(name)};
  const entry=load('main.mjs');await entry.link((spec,ref)=>{if(!spec.startsWith('./'))throw Error('HOST_IMPORT_DENIED');return load(path.posix.join(path.posix.dirname(ref.identifier),spec))});await entry.evaluate();
  const plugin=await entry.namespace.createPlugin({contract:'ofm-native-mechanism/1',packageId:'deepaicode',version:'0.1.1'});const request=${JSON.stringify(request())},call=${JSON.stringify(call())};assert.equal(plugin.providers.deepaicode['request.prepare'](request,call).url,'https://api.deepai.org/deepai_code/chat/completions');
  const protocol=load('protocol.mjs').namespace;assert.equal(protocol.sha256Hex('abc'),'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
  const host=entry.namespace.createDeepAICodeProviderRegistration({artifactDigest:'b'.repeat(64),deviceIdentity:()=>${JSON.stringify(rawDevice)},randomId:()=> '1234567890abcdef1234567890abcdef'});assert.equal(host.requestProfiles['deepaicode.chat'].staticHeaders['x-deepai-code-theos'],'4');await host.close();
  const events=[];for await(const row of protocol.responseEvents((async function*(){yield new TextEncoder().encode(${JSON.stringify(finish())})})(),{request}))events.push(row);assert.equal(events.at(-1).type,'finish');
  const ctl=new AbortController();ctl.abort();const stopped=[];for await(const row of protocol.responseEvents((async function*(){})(),{request,signal:ctl.signal}))stopped.push(row);assert.equal(stopped.at(-1).type,'cancelled');console.log('VM_EXECUTION_OK');`
  const child = spawnSync(process.execPath, ['--experimental-vm-modules', '--input-type=module', '-e', script], { encoding: 'utf8', timeout: 15000 })
  assert.equal(child.status, 0, child.stdout + child.stderr); assert.ok(child.stdout.includes('VM_EXECUTION_OK'))
})
