import rawAssert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import test, { after } from 'node:test'
import { fileURLToPath } from 'node:url'
import { spawnSync } from 'node:child_process'
import { assertContract, validateExecuteSequence } from '../../../sdk/index.mjs'

let assertions = 0
const assert = new Proxy(rawAssert, { get(target, key) { return typeof target[key] === 'function' ? (...args) => { assertions++; return target[key](...args) } : target[key] } })
after(() => console.log(`plugin-codar actualAssertions ${assertions}`))
const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)))
const json = file => JSON.parse(fs.readFileSync(path.join(root, file), 'utf8'))
const p = () => import('../protocol.mjs'), h = () => import('../host.mjs'), m = () => import('../main.mjs')
const accountRef = { packageId: 'plugin-codar', providerId: 'codar', accountId: 'account-1' }
const credentialRef = { id: 'vault-ref', revision: 2 }
const call = extra => ({ accountRef, credentialRef, ...extra })
const request = (kind = 'chat', input = {}) => ({ requestId: 'request-1', accountRef, kind, modelId: kind === 'messages' ? 'codar/claude-opus-5-5' : 'codar/auto', input: { messages: [{ role: 'user', content: 'hello' }], ...(kind === 'messages' ? { max_tokens: 100 } : {}), ...input } })
const collect = async source => { const rows = []; for await (const row of source) rows.push(row); return rows }
const frame = obj => `data: ${typeof obj === 'string' ? obj : JSON.stringify(obj)}\r\n\r\n`
async function* chunks(text) { const bytes = new TextEncoder().encode(text); for (let i = 0; i < bytes.length; i += 3) yield bytes.slice(i, i + 3) }
const finish = () => frame({ choices: [{ delta: { content: '你好' }, finish_reason: 'stop' }], usage: { prompt_tokens: 4, completion_tokens: 2 } }) + frame('[DONE]')
const ports = extra => ({ authPorts: { bootstrapJson: async () => ({}), withCredential: async (_ref, fn) => fn({ credential: { secrets: { accessToken: 'fixture-key', username: 'fixture-user' } } }) }, clock: () => 1000000, ...extra })
const auth = (extra = {}) => ({ packageId: 'plugin-codar', providerId: 'codar', transactionId: 'transaction-1', nonce: 'fixture-nonce-123456789', method: { id: 'api-key' }, input: { key: 'fixture-key', username: 'fixture-user' }, ...extra })

test('API3 manifest, identity and exact build closure', () => {
  assert.ok(fs.existsSync(path.join(root, 'ofm-plugin.json')))
  const manifest = json('ofm-plugin.json'), build = json('ofm-build.json')
  assert.doesNotThrow(() => assertContract('ManifestV3', manifest))
  assert.equal(manifest.id, 'plugin-codar'); assert.equal(manifest.version, '0.1.1'); assert.equal(manifest.kind, 'provider'); assert.equal(manifest.providerApi, 3)
  assert.equal(manifest.contributes.providers[0].id, 'codar')
  const actual = fs.readdirSync(root, { recursive: true }).filter(file => fs.statSync(path.join(root, file)).isFile()).map(file => file.replaceAll('\\', '/')).sort()
  assert.deepEqual([...build.files].sort(), actual); assert.deepEqual(manifest.files, build.files)
  assert.ok(build.files.includes('tests/contract.test.mjs')); assert.deepEqual(build.licenseFiles, ['LICENSE']); assert.deepEqual(build.noticeFiles, ['NOTICE.md'])
})

test('factory rejects wrong package, version and contract without requiring describe', async () => {
  const { createPlugin } = await m(), context = { contract: 'ofm-provider-api/3', packageId: 'plugin-codar', version: '0.1.1' }
  for (const bad of [{ packageId: 'codar' }, { version: '0.3.4' }, { contract: 'wrong' }]) await assert.rejects(createPlugin({ ...context, ...bad }), { code: 'CODAR_FACTORY_IDENTITY' })
  for (const contract of ['ofm-provider-api/3', 'ofm-native-mechanism/1']) assert.equal(typeof (await createPlugin({ ...context, contract })).providers.codar['request.prepare'], 'function')
})

test('descriptor, source model facts and account-bound lists match the manifest', async () => {
  const { descriptor, models } = await p(), plugin = await (await m()).createPlugin({ contract: 'ofm-provider-api/3', packageId: 'plugin-codar', version: '0.1.1' })
  assert.deepEqual(descriptor, json('ofm-plugin.json').contributes.providers[0]); assert.equal(models.length, 20)
  const listed = plugin.providers.codar['models.list']({ accountRef }, call())
  assert.deepEqual(listed.map(({ accountRef: _ref, ...row }) => row), models)
  for (const row of listed) { assert.doesNotThrow(() => assertContract('ModelDescriptor', row)); assert.deepEqual(row.accountRef, accountRef); assert.equal(row.tools, false) }
  assert.equal(models.find(row => row.upstreamId === 'auto').contextWindow, 1000000)
  assert.equal(models.find(row => row.upstreamId === 'claude-opus-5-5').wire, 'anthropic-messages')
})

test('pure request preparation selects endpoints and never contains credential bytes', async () => {
  const { prepareRequest } = await p()
  for (const [kind, suffix, wire] of [['chat', 'chat/completions', 'openai-chat'], ['messages', 'messages', 'anthropic-messages']]) {
    const input = request(kind), before = structuredClone(input), plan = prepareRequest(input, call())
    assert.equal(plan.url, 'https://api.claw.speedai.com/v1/' + suffix); assert.equal(plan.method, 'POST'); assert.equal(plan.transport, 'sse'); assert.equal(plan.responseProtocol, wire)
    assert.equal(plan.body.stream, true); assert.deepEqual(plan.credentialRef, credentialRef); assert.equal(plan.headers, undefined)
    assert.deepEqual(input, before); assert.doesNotThrow(() => assertContract('PreparedRequest', plan))
  }
  const plan = prepareRequest({ ...request(), kind: 'responses', modelId: 'codar/new-responses-model', input: { input: 'hello' } }, call())
  assert.equal(plan.url, 'https://api.claw.speedai.com/v1/responses')
  const fallback = request(); fallback.extensions = { ofmCredentialRef: credentialRef }
  assert.deepEqual(prepareRequest(fallback, call({ credentialRef: undefined })).credentialRef, credentialRef)
})

test('malformed input, unsupported operations and account escapes are rejected', async () => {
  const { prepareRequest } = await p()
  for (const [input, context, code] of [
    [request(), call({ accountRef: { ...accountRef, accountId: 'account-2' } }), 'CODAR_ACCOUNT_MISMATCH'],
    [{ ...request(), accountRef: { ...accountRef, providerId: 'plugin-codar' } }, call(), 'CODAR_ACCOUNT_SCOPE'],
    [request(), call({ accountRef: undefined }), 'CODAR_ACCOUNT_SCOPE'],
    [{ ...request(), kind: 'embedding' }, call(), 'CODAR_OPERATION_UNSUPPORTED'],
    [request('chat', { messages: [] }), call(), 'CODAR_INPUT_INVALID'],
    [{ ...request(), modelId: '../private' }, call(), 'CODAR_MODEL_INVALID'],
    [request(), call({ credentialRef: undefined }), 'CODAR_CREDENTIAL_REF_REQUIRED'],
    [request('chat', { temperature: Infinity }), call(), 'CODAR_INPUT_INVALID'],
    [request('chat', { model: 'other' }), call(), 'CODAR_MODEL_MISMATCH'],
  ]) assert.throws(() => prepareRequest(input, context), { code })
})

test('parameters cannot inject routes, headers, secrets, tools or prototypes', async () => {
  const { prepareRequest } = await p()
  for (const key of ['url', 'headers', 'apiKey', 'baseURL', 'credentialRef', 'tools', 'tool_choice', '__proto__']) {
    const input = { ...request().input }; Object.defineProperty(input, key, { enumerable: true, value: 'injected' })
    assert.throws(() => prepareRequest({ ...request(), input }, call()), { code: 'CODAR_PARAMETER_DENIED' })
  }
  assert.throws(() => prepareRequest({ ...request(), url: 'https://evil.test' }, call()), { code: 'CODAR_PARAMETER_DENIED' })
})

test('stream decodes split UTF8, reasoning and actual usage with one finish', async () => {
  const { responseEvents } = await p()
  const events = await collect(responseEvents(chunks(frame({ choices: [{ delta: { reasoning_content: 'reason' } }] }) + finish()), { request: request() }))
  assert.deepEqual(events.map(row => row.type), ['start', 'reasoning', 'text', 'usage', 'finish']); assert.equal(events[2].payload.text, '你好')
  assert.equal(events[3].usage.windows[0].used, 4); assert.doesNotThrow(() => validateExecuteSequence(events))
  for (const event of events) assert.doesNotThrow(() => assertContract('ExecuteEvent', event))
})

test('native Messages and Responses streams have explicit terminal markers', async () => {
  const { responseEvents } = await p()
  const messages = frame({ type: 'message_start', message: { usage: { input_tokens: 3 } } }) + frame({ type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'answer' } }) + frame({ type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 2 } }) + frame({ type: 'message_stop' })
  const events = await collect(responseEvents(chunks(messages), { request: request('messages') }))
  assert.equal(events.at(-1).type, 'finish'); assert.equal(events.at(-1).reason, 'end_turn'); assert.equal(events.find(row => row.type === 'usage').usage.windows[0].used, 3)
  const responses = frame({ type: 'response.output_text.delta', delta: 'answer' }) + frame({ type: 'response.completed', response: { status: 'completed', usage: { input_tokens: 1, output_tokens: 2 } } })
  const other = await collect(responseEvents(chunks(responses), { request: { ...request(), kind: 'responses' } }))
  assert.equal(other.at(-1).type, 'finish'); assert.doesNotThrow(() => validateExecuteSequence(other))
})

test('native Responses incomplete is a length terminal rather than a stream error', async () => {
  const { responseEvents } = await p()
  const wire = frame({ type: 'response.output_text.delta', delta: 'partial' }) + frame({ type: 'response.incomplete', response: { status: 'incomplete', incomplete_details: { reason: 'max_output_tokens' }, usage: { input_tokens: 1, output_tokens: 2 } } })
  const events = await collect(responseEvents(chunks(wire), { request: { ...request(), kind: 'responses' } }))
  assert.equal(events.at(-1).type, 'finish'); assert.equal(events.at(-1).reason, 'length'); assert.equal(events.some(row => row.type === 'error'), false)
})

test('errors are sanitized, error then finish is impossible and duplicate finish fails', async () => {
  const { responseEvents } = await p()
  for (const [wire, code] of [
    [frame({ error: { code: 'client_not_supported', message: 'private-token' } }) + finish(), 'CODAR_CLIENT_NOT_SUPPORTED'],
    [frame({ error: { status: 401, message: 'private-token' } }) + finish(), 'CODAR_AUTH_REJECTED'],
    [frame({ choices: [{ delta: {}, finish_reason: 'stop' }] }) + frame({ choices: [{ delta: {}, finish_reason: 'stop' }] }), 'CODAR_DUPLICATE_FINISH'],
    [frame('[DONE]') + frame('[DONE]'), 'CODAR_DUPLICATE_FINISH'],
    ['', 'CODAR_UNEXPECTED_EOF'], [frame({ choices: [{ delta: { content: 'partial' } }] }), 'CODAR_UNEXPECTED_EOF'],
    ['data: {broken}\n\n', 'CODAR_STREAM_INVALID'], ['data: ' + 'x'.repeat(1048577), 'CODAR_STREAM_TOO_LARGE'],
  ]) {
    const events = await collect(responseEvents(chunks(wire), { request: request() }))
    assert.equal(events.at(-1).type, 'error'); assert.equal(events.at(-1).error.code, code); assert.equal(events.some(row => row.type === 'finish'), false)
    assert.equal(JSON.stringify(events).includes('private-token'), false); assert.doesNotThrow(() => validateExecuteSequence(events))
  }
})

test('pre-aborted and pending-stream cancellation emits cancelled and closes source', { timeout: 3000 }, async () => {
  const { responseEvents, prepareRequest } = await p(), ctl = new AbortController(); ctl.abort()
  assert.throws(() => prepareRequest(request(), call({ signal: ctl.signal })), { code: 'CODAR_CANCELLED' })
  assert.deepEqual((await collect(responseEvents(chunks(''), { request: request(), signal: ctl.signal }))).map(row => row.type), ['start', 'cancelled'])
  const mid = new AbortController(); let returned = false
  const source = { [Symbol.asyncIterator]() { return this }, next: () => new Promise(() => {}), return: async () => { returned = true; return { done: true } } }
  const iterator = responseEvents(source, { request: request(), signal: mid.signal }); await iterator.next()
  const pending = iterator.next(); mid.abort(); assert.equal((await pending).value.type, 'cancelled'); await iterator.return(); assert.equal(returned, true)
})

test('catalog discovery reads documented envelopes and does not guess absent capacity', async () => {
  const { modelsFromCatalog } = await p()
  const rows = modelsFromCatalog({ catalog: { data: [{ id: 'new-chat', protocol: 'openai_chat_completions' }, { id: 'new-message', protocol: 'anthropic_messages', context_window: 4096, request_schema: { properties: { max_tokens: { maximum: 512 } } } }] } }, accountRef)
  assert.equal(rows[0].contextWindow, null); assert.equal(rows[0].maxOutput, null); assert.equal(rows[0].tools, false); assert.equal(rows[1].maxOutput, 512)
  assert.equal(rows[1].operationKinds[0], 'messages')
  assert.throws(() => modelsFromCatalog({ code: 401, data: [{ id: 'stale' }] }, accountRef), { code: 'CODAR_AUTH_REJECTED' })
  assert.throws(() => modelsFromCatalog({ data: [] }, accountRef), { code: 'CODAR_CATALOG_EMPTY' })
})

test('unknown usage is null, balances are remaining only and refusal cannot become zero', async () => {
  const { usageFromPoints } = await p()
  const unknown = usageFromPoints({}, accountRef)
  assert.equal(unknown.state, 'unknown'); assert.equal(unknown.windows[0].used, null); assert.equal(unknown.windows[0].remaining, null); assert.equal(unknown.credits, null)
  const usage = usageFromPoints({ code: 200, data: { token: '100', agent_token: 0 } }, accountRef)
  assert.equal(usage.state, 'known'); assert.equal(usage.windows[0].remaining, 100); assert.equal(usage.windows[0].used, null); assert.equal(usage.windows[1].remaining, 0)
  assert.doesNotThrow(() => assertContract('UsageSnapshot', usage))
  assert.throws(() => usageFromPoints({ code: 200, data: { code: 401, token: 0 } }, accountRef), { code: 'CODAR_AUTH_REJECTED' })
})

test('host factory checks missing ports and artifact binding', async () => {
  const { createCodarHostServices } = await h(), { createCodarProviderRegistration } = await m()
  assert.throws(() => createCodarHostServices(), { code: 'CODAR_BOOTSTRAP_PORT_REQUIRED' })
  assert.throws(() => createCodarHostServices({ authPorts: { bootstrapJson() {} } }), { code: 'CODAR_PRIVATE_CREDENTIAL_PORT_REQUIRED' })
  assert.throws(() => createCodarProviderRegistration({ artifactDigest: 'bad' }), { code: 'CODAR_ARTIFACT_BINDING_REQUIRED' })
  const host = createCodarProviderRegistration({ artifactDigest: 'a'.repeat(64), ...ports() })
  assert.equal(host.packageId, 'plugin-codar'); assert.equal(host.providerId, 'codar'); assert.equal(host.integrationStatus.realUpstream, 'NOT_RUN')
  assert.deepEqual(host.requestProfiles['codar.chat'].credentialBindings, [{ target: 'header', name: 'authorization', secret: 'accessToken', prefix: 'Bearer ' }])
  assert.equal(host.requestProfiles['codar.points'].credentialBindings[1].target, 'body')
  await host.close()
})

test('explicit key auth is vault-only; password login and refresh use controlled endpoints', async () => {
  const { createCodarHostServices } = await h(); const seen = []
  const host = createCodarHostServices(ports({ authPorts: { ...ports().authPorts, bootstrapJson: async (raw, options) => { seen.push({ raw, options }); return { code: 200, token: 'issued-key', username: 'fixture-user' } } } }))
  const imported = await host.adapter.begin(auth()); assert.deepEqual(imported.credential.secrets, { accessToken: 'fixture-key', username: 'fixture-user' })
  for (const input of [{ key: '' }, { key: 'bad\nvalue' }, { key: 'ok', path: 'private-file' }]) await assert.rejects(host.adapter.begin(auth({ input })), { code: 'CODAR_AUTH_INPUT_INVALID' })
  await assert.rejects(host.adapter.begin(auth({ providerId: 'plugin-codar' })), { code: 'CODAR_AUTH_SCOPE' })
  const logged = await host.adapter.begin(auth({ method: { id: 'password' }, input: { username: 'fixture-user', password: 'private-password' } }))
  assert.equal(logged.credential.secrets.accessToken, 'issued-key'); assert.equal(seen[0].raw.endpointId, 'codar.login'); assert.equal(seen[0].raw.body?.password, undefined)
  assert.equal(seen[0].options.credential.secrets.password, 'private-password')
  const refreshed = await host.adapter.refresh({ ...call(), packageId: 'plugin-codar', providerId: 'codar' })
  assert.equal(refreshed.secrets.accessToken, 'issued-key'); assert.equal(seen[1].raw.endpointId, 'codar.refresh')
  await host.close(); await assert.rejects(host.adapter.begin(auth()), { code: 'CODAR_HOST_CLOSED' })
})

test('base64url decoding uses RFC4648 known answers and rejects invalid input', async () => {
  const { decodeBase64Url, tokenClaims } = await p()
  for (const [encoded, decoded] of [['Zg', 'f'], ['Zm8', 'fo'], ['Zm9v', 'foo'], ['Zm9vYmFy', 'foobar']]) assert.equal(new TextDecoder().decode(decodeBase64Url(encoded)), decoded)
  assert.throws(() => decodeBase64Url('!'), { code: 'CODAR_TOKEN_INVALID' })
  assert.equal(tokenClaims('e30.eyJ1c2VybmFtZSI6ImFsaWNlIiwiZXhwIjoyMDAwMDAwMDAwfQ.signature').username, 'alice')
})

test('host reads are account-scoped and use credential references not secret values', async () => {
  const host = (await h()).createCodarHostServices(ports()), seen = []
  const context = call({ transport: { requestJson: async plan => { seen.push(plan); return plan.method === 'GET' ? { data: [{ id: 'auto', protocol: 'openai_chat_completions' }] } : { token: 9, agent_token: 2 } } } })
  assert.equal((await host.services.read.methods['models.list']({ accountRef }, context))[0].id, 'codar/auto')
  const snapshot = await host.services.read.methods['usage.read']({ accountRef }, context)
  assert.equal(snapshot.windows[0].remaining, 9); assert.doesNotThrow(() => assertContract('UsageSnapshot', snapshot))
  assert.equal(seen[1].url, 'https://api.kuaipaper.com/v1/gettoken'); assert.deepEqual(seen[1].body, { token: 0 }); assert.deepEqual(seen[1].credentialRef, credentialRef)
  assert.equal(JSON.stringify(seen).includes('fixture-key'), false)
  await assert.rejects(host.services.read.methods['usage.read']({ accountRef: { ...accountRef, accountId: 'other' } }, context), { code: 'CODAR_ACCOUNT_MISMATCH' })
  await host.close()
})

test('host execution withholds finish until transport completion and cancels on close', { timeout: 3000 }, async () => {
  const host = (await h()).createCodarHostServices(ports()); let cancelled = 0
  const context = call({ transport: { requestStream: async () => ({ body: chunks(finish()), completion: Promise.resolve(), cancel: async () => { cancelled++ } }) } })
  const events = await collect(host.services.execute(request(), context)); assert.equal(events.at(-1).type, 'finish'); assert.equal(cancelled, 1); assert.doesNotThrow(() => validateExecuteSequence(events))
  const failure = await collect(host.services.execute(request(), call({ transport: { requestStream: async () => ({ body: chunks(finish()), completion: Promise.reject(Object.assign(new Error('secret'), { status: 503 })), cancel: async () => {} }) } })))
  assert.equal(failure.at(-1).type, 'error'); assert.equal(failure.some(row => row.type === 'finish'), false)
  let opened; const ready = new Promise(resolve => { opened = resolve })
  const pending = collect(host.services.execute(request(), call({ transport: { requestStream: async () => { opened(); return { body: { [Symbol.asyncIterator]() { return this }, next: () => new Promise(() => {}), return: async () => ({ done: true }) }, completion: Promise.resolve(), cancel: async () => {} } } } })))
  await ready; await host.close(); assert.equal((await pending).at(-1).type, 'cancelled')
})

test('host networking forbids redirects and classifies private HTTP refusals', async () => {
  const host = (await h()).createCodarHostServices(ports()), seen = []
  const transport = {
    requestJson: async (_plan, options) => { seen.push(options); return { data: [{ id: 'auto', protocol: 'openai_chat_completions' }] } },
    requestStream: async (_plan, options) => { seen.push(options); return { body: chunks(finish()), completion: Promise.resolve(), cancel: async () => {} } },
  }
  await host.services.read.methods['models.list']({ accountRef }, call({ transport }))
  await collect(host.services.execute(request(), call({ transport })))
  for (const options of seen) {
    assert.equal(options.maxRedirects, 0)
    assert.equal(options.trustedHttpFailure.classify({ status: 403, diagnostic: { detail: { code: 'client_not_supported', message: 'do-not-echo' } } }).code, 'CODAR_CLIENT_NOT_SUPPORTED')
  }
  await host.close()
})

test('source locks hashes, independent provenance and live NOT_RUN', () => {
  const source = json('source.json')
  assert.equal(source.upstream.package, 'magpie-plugin-codar'); assert.equal(source.upstream.version, '0.3.4'); assert.equal(source.upstream.license, 'MIT')
  assert.equal(source.upstream.integrity, 'sha512-CSncyjcHz1KAO7qAeRYqzbuM36GB8IPRhMu0jlVvvXZ0VGibFKYYmTJAXSreOfoBahNg7YTa1swfLu2CeE+ijQ==')
  assert.equal(source.upstream.shasum, '9b772bb406f10ef794174e3d137cc511268cf601'); assert.equal(source.acceptance.realUpstream, 'NOT_RUN'); assert.ok(source.gaps.length > 0)
})

test('actual host VM globals run factory, preparation, decoding and cancellation', () => {
  const script = `import fs from 'node:fs'; import path from 'node:path'; import vm from 'node:vm'; import assert from 'node:assert/strict';
  const root = ${JSON.stringify(root)};
  const context = vm.createContext({setTimeout,clearTimeout,TextEncoder,TextDecoder,AbortController,URL,URLSearchParams,structuredClone,console:Object.freeze({log(){},warn(){},error(){}})}, {codeGeneration:{strings:false,wasm:false}});
  const modules=new Map(); const load=name=>{if(!modules.has(name)) modules.set(name,new vm.SourceTextModule(fs.readFileSync(path.join(root,name),'utf8'),{context,identifier:name,importModuleDynamically(){throw Error('DYNAMIC_IMPORT_DENIED')}}));return modules.get(name)};
  const entry=load('main.mjs'); await entry.link((spec,ref)=>{if(!spec.startsWith('./'))throw Error('HOST_IMPORT_DENIED');return load(path.posix.join(path.posix.dirname(ref.identifier),spec))});await entry.evaluate();
  const plugin=await entry.namespace.createPlugin({contract:'ofm-native-mechanism/1',packageId:'plugin-codar',version:'0.1.1'});
  const request=${JSON.stringify(request())}, call=${JSON.stringify(call())}; assert.equal(plugin.providers.codar['request.prepare'](request,call).url,'https://api.claw.speedai.com/v1/chat/completions');
  const protocol=load('protocol.mjs').namespace; assert.equal(new TextDecoder().decode(protocol.decodeBase64Url('Zm9vYmFy')),'foobar');
  const events=[];for await(const row of protocol.responseEvents((async function*(){yield new TextEncoder().encode(${JSON.stringify(finish())})})(),{request}))events.push(row);assert.equal(events.at(-1).type,'finish');
  const ctl=new AbortController();ctl.abort();const stopped=[];for await(const row of protocol.responseEvents((async function*(){})(),{request,signal:ctl.signal}))stopped.push(row);assert.equal(stopped.at(-1).type,'cancelled'); console.log('VM_EXECUTION_OK');`
  const child = spawnSync(process.execPath, ['--experimental-vm-modules', '--input-type=module', '-e', script], { encoding: 'utf8', timeout: 15000 })
  assert.equal(child.status, 0, child.stdout + child.stderr); assert.ok(child.stdout.includes('VM_EXECUTION_OK'))
})
