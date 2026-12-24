import rawAssert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import test, { after } from 'node:test'
import { fileURLToPath } from 'node:url'
import { spawnSync } from 'node:child_process'
import { assertContract, validateExecuteSequence } from '../../../sdk/index.mjs'

const ID = 'muse', TITLE = 'Muse', PREFIX = 'MUSE', URL_EXPECTED = 'https://api.meta.ai/v1/responses', MODEL = 'muse-spark-1.1'
let assertions = 0
const assert = new Proxy(rawAssert, { get(target, key) { const value = target[key]; return typeof value === 'function' ? (...args) => { assertions++; return value(...args) } : value } })
after(() => console.log(`${ID} actualAssertions ${assertions}`))
const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)))
const read = name => JSON.parse(fs.readFileSync(path.join(root, name), 'utf8'))
const p = () => import('../protocol.mjs')
const h = () => import('../host.mjs')
const m = () => import('../main.mjs')
const accountRef = { packageId: ID, providerId: ID, accountId: 'fixture-account' }
const credentialRef = { id: 'vault-reference', revision: 2 }
const call = extra => ({ accountRef: structuredClone(accountRef), credentialRef, signal: new AbortController().signal, ...extra })
const request = (extra = {}) => ({ requestId: 'request-1', accountRef: structuredClone(accountRef), kind: 'chat', modelId: `${ID}/${MODEL}`, input: { messages: [{ role: 'system', content: 'Be precise' }, { role: 'user', content: 'Hello' }] }, ...extra })
const collect = async source => { const rows = []; for await (const row of source) rows.push(row); return rows }
const frame = value => `data: ${typeof value === 'string' ? value : JSON.stringify(value)}\r\n\r\n`
async function* chunks(text, width = 3) { const bytes = new TextEncoder().encode(text); for (let i = 0; i < bytes.length; i += width) yield bytes.slice(i, i + width) }
const terminal = () => ID === 'lobsterai' ? { choices: [{ delta: {}, finish_reason: 'stop' }] } : { type: 'response.completed', response: { status: 'completed', usage: { input_tokens: 5, output_tokens: 2 } } }
const textEvent = () => ID === 'lobsterai' ? { choices: [{ delta: { content: '你好' } }] } : { type: 'response.output_text.delta', delta: '你好' }
const success = () => frame(textEvent()) + frame(terminal()) + (ID === 'lobsterai' ? frame('[DONE]') : '')
const ports = extra => ({ authPorts: { bootstrapJson: async () => ({}) }, clock: () => 1000000, ...extra })
const auth = (method, extra = {}) => ({ packageId: ID, providerId: ID, method: { id: method }, transactionId: 'transaction-1', nonce: 'host-nonce-12345678901234567890', input: {}, ...extra })

 test('API3 package has an exact file closure and valid manifest', () => {
  assert.ok(fs.existsSync(path.join(root, 'main.mjs')), 'provider implementation must exist')
  const manifest = read('ofm-plugin.json'), build = read('ofm-build.json')
  assert.doesNotThrow(() => assertContract('ManifestV3', manifest))
  assert.equal(manifest.id, ID); assert.equal(manifest.version, '0.1.1'); assert.equal(manifest.kind, 'provider')
  const actual = fs.readdirSync(root, { recursive: true }).filter(name => fs.statSync(path.join(root, name)).isFile()).map(name => name.replaceAll('\\', '/')).sort()
  assert.deepEqual([...build.files].sort(), actual); assert.deepEqual(manifest.files, build.files)
  assert.ok(build.files.includes('tests/contract.test.mjs')); assert.deepEqual(build.licenseFiles, ['LICENSE']); assert.deepEqual(build.noticeFiles, ['NOTICE.md'])
})

test('factory rejects wrong package, version and contract', async () => {
  const { createPlugin } = await m(), identity = { contract: 'ofm-provider-api/3', packageId: ID, version: '0.1.1' }
  for (const extra of [{ packageId: 'other' }, { version: '0.0.0' }, { contract: 'other' }]) await assert.rejects(createPlugin({ ...identity, ...extra }), { code: `${PREFIX}_FACTORY_IDENTITY` })
  for (const contract of ['ofm-provider-api/3', 'ofm-native-mechanism/1']) {
    const plugin = await createPlugin({ ...identity, contract }); assert.equal(typeof plugin.providers[ID]['request.prepare'], 'function')
    assert.equal(plugin.providers[ID]['models.list']({ accountRef }, call()).length, (await p()).models.length)
    await assert.rejects(Promise.resolve().then(() => plugin.providers[ID]['models.list']({ accountRef: { ...accountRef, accountId: 'other' } }, call())), { code: `${PREFIX}_ACCOUNT_MISMATCH` })
  }
})

test('descriptor and seed models agree exactly with manifest', async () => {
  const { descriptor, models } = await p()
  assert.deepEqual(descriptor, read('ofm-plugin.json').contributes.providers[0]); assert.deepEqual(descriptor.models, models)
  assert.ok(models.length > 0)
  for (const row of models) { assert.doesNotThrow(() => assertContract('ModelDescriptor', row)); assert.equal(row.providerId, ID); assert.equal(row.contextWindow, null); assert.equal(row.maxOutput, null) }
})

test('pure preparation binds account and credential but never a raw secret', async () => {
  const { prepareRequest } = await p(), input = request(), before = structuredClone(input), plan = prepareRequest(input, call())
  assert.equal(plan.url, URL_EXPECTED); assert.equal(plan.method, 'POST'); assert.equal(plan.transport, 'sse'); assert.equal(plan.body.stream, true)
  assert.equal(plan.body.model, ID === 'junie' ? 'gpt-6-luna' : MODEL)
  assert.deepEqual(plan.credentialRef, credentialRef); assert.deepEqual(input, before)
  assert.doesNotThrow(() => assertContract('PreparedRequest', plan)); assert.equal(plan.headers?.authorization, undefined)
  if (ID !== 'lobsterai') { assert.equal(plan.body.instructions, 'Be precise'); assert.equal(plan.body.input[0].content, 'Hello') }
})

test('invalid inputs, credential confusion and destination injection are rejected', async () => {
  const { prepareRequest } = await p()
  for (const key of ['url', 'headers', 'apiKey', 'baseURL', 'authorization']) {
    assert.throws(() => prepareRequest({ ...request(), [key]: 'injected' }, call()), { code: `${PREFIX}_PARAMETER_DENIED` })
    assert.throws(() => prepareRequest(request({ input: { ...request().input, [key]: 'injected' } }), call()), { code: `${PREFIX}_PARAMETER_DENIED` })
  }
  assert.throws(() => prepareRequest(request({ input: { messages: [] } }), call()), { code: `${PREFIX}_INPUT_INVALID` })
  assert.throws(() => prepareRequest(request({ modelId: `${ID}/unknown-model` }), call()), { code: `${PREFIX}_MODEL_UNSUPPORTED` })
  assert.throws(() => prepareRequest(request(), call({ credentialRef: undefined })), { code: `${PREFIX}_CREDENTIAL_REF_REQUIRED` })
  assert.throws(() => prepareRequest(request({ extensions: { ofmCredentialRef: { id: 'wrong', revision: 2 } } }), call()), { code: `${PREFIX}_CREDENTIAL_REF_MISMATCH` })
  assert.throws(() => prepareRequest(request(), call({ accountRef: { ...accountRef, accountId: 'other' } })), { code: `${PREFIX}_ACCOUNT_MISMATCH` })
  assert.throws(() => prepareRequest(request({ accountRef: { ...accountRef, providerId: 'other' } }), call()), { code: `${PREFIX}_ACCOUNT_SCOPE` })
  assert.throws(() => prepareRequest(request({ input: { ...request().input, max_tokens: -1 } }), call()), { code: `${PREFIX}_INPUT_INVALID` })
})

test('normal byte-split UTF8 stream emits valid events and one success', async () => {
  const rows = await collect((await p()).responseEvents(chunks(success()), { request: request() }))
  assert.equal(rows[0].type, 'start'); assert.equal(rows.find(row => row.type === 'text').payload.text, '你好')
  assert.equal(rows.at(-1).type, 'finish'); assert.equal(rows.filter(row => row.type === 'finish').length, 1)
  assert.doesNotThrow(() => validateExecuteSequence(rows)); for (const row of rows) assert.doesNotThrow(() => assertContract('ExecuteEvent', row))
})

test('upstream errors never leak diagnostics or emit finish, even after pending success', async () => {
  const { responseEvents } = await p()
  for (const pre of ['', frame(terminal())]) {
    const rows = await collect(responseEvents(chunks(pre + frame({ type: 'error', error: { status: 401, message: 'private-token-should-not-escape' } }) + frame(terminal())), { request: request() }))
    assert.equal(rows.at(-1).type, 'error'); assert.equal(rows.at(-1).error.code, `${PREFIX}_AUTH_REJECTED`)
    assert.equal(rows.some(row => row.type === 'finish'), false); assert.equal(JSON.stringify(rows).includes('private-token'), false)
  }
})

test('duplicate finish, silent EOF, malformed data and truncated streams are not success', async () => {
  const { responseEvents } = await p()
  for (const text of ['', frame(textEvent()), frame(terminal()) + frame(terminal()), 'data: {bad}\n\n', 'data: ' + 'x'.repeat(1048577)]) {
    const rows = await collect(responseEvents(chunks(text, 10000), { request: request() }))
    assert.equal(rows.at(-1).type, 'error'); assert.equal(rows.some(row => row.type === 'finish'), false)
  }
})

test('pre-cancel and cancellation during a hanging read promptly terminate and close input', { timeout: 3000 }, async () => {
  const { responseEvents, prepareRequest } = await p(), aborted = new AbortController(); aborted.abort()
  assert.throws(() => prepareRequest(request(), call({ signal: aborted.signal })), { code: `${PREFIX}_CANCELLED` })
  assert.equal((await collect(responseEvents(chunks(''), { request: request(), signal: aborted.signal }))).at(-1).type, 'cancelled')
  let returned = false
  const controller = new AbortController(), source = { [Symbol.asyncIterator]() { return this }, next: () => new Promise(() => {}), return() { returned = true; return Promise.resolve({ done: true }) } }
  const iterator = responseEvents(source, { request: request(), signal: controller.signal }); await iterator.next()
  const pending = iterator.next(); controller.abort(); assert.equal((await pending).value.type, 'cancelled'); await iterator.return(); assert.equal(returned, true)
})

test('unknown usage has null used and never fabricates zero', async () => {
  const snapshot = (await p()).usageFromPayload({}, accountRef, 1000000)
  assert.equal(snapshot.state, 'unknown'); assert.equal(snapshot.credits, null); assert.equal(snapshot.calls, null)
  assert.ok(snapshot.windows.length > 0); assert.equal(snapshot.windows[0].used, null)
  assert.doesNotThrow(() => assertContract('UsageSnapshot', snapshot))
})

test('host requires controlled ports and artifact-bound registration', async () => {
  const factory = (await h())[`create${TITLE}HostServices`], registration = (await m())[`create${TITLE}ProviderRegistration`]
  assert.throws(() => factory(), { code: `${PREFIX}_BOOTSTRAP_PORT_REQUIRED` })
  assert.throws(() => registration({ artifactDigest: 'bad' }), { code: `${PREFIX}_ARTIFACT_BINDING_REQUIRED` })
  const host = registration({ artifactDigest: 'a'.repeat(64), ...ports() })
  assert.equal(host.providerId, ID); assert.equal(host.artifactDigest, 'a'.repeat(64)); assert.equal(host.integrationStatus.realUpstream, 'NOT_RUN')
  assert.deepEqual(host.credentialBindings, [{ target: 'header', name: 'authorization', secret: 'accessToken', prefix: 'Bearer ' }])
  assert.ok(Object.values(host.requestProfiles).some(row => row.origin + row.path === URL_EXPECTED)); await host.close()
  await assert.rejects(host.adapter.begin(auth('invalid')), { code: `${PREFIX}_HOST_CLOSED` })
})

test('host execution waits for transport completion and always cleans up', async () => {
  const factory = (await h())[`create${TITLE}HostServices`], host = factory(ports()); let cancelled = 0, sent
  const context = call({ transport: { requestStream: async plan => { sent = plan; return { body: chunks(success()), completion: Promise.resolve(), cancel: async () => { cancelled++ } } } } })
  const rows = await collect(host.services.execute(request(), context))
  assert.equal(sent.url, URL_EXPECTED); assert.equal(rows.at(-1).type, 'finish'); assert.equal(cancelled, 1); assert.doesNotThrow(() => validateExecuteSequence(rows))
  context.transport.requestStream = async () => ({ body: chunks(success()), completion: Promise.reject(Object.assign(new Error('private'), { status: 503 })), cancel: async () => { cancelled++ } })
  const failed = await collect(host.services.execute(request(), context)); assert.equal(failed.at(-1).type, 'error'); assert.equal(failed.some(row => row.type === 'finish'), false)
  assert.equal(cancelled, 2); await host.close()
})

test('source provenance keeps real upstream acceptance explicitly NOT_RUN', () => {
  const source = read('source.json'); assert.equal(source.upstream.package, `magpie-${ID}-auth`); assert.equal(source.upstream.license, 'MIT')
  assert.equal(source.upstream.sha512Verified, true); assert.equal(source.upstream.shasumVerified, true); assert.equal(source.acceptance.realUpstream, 'NOT_RUN'); assert.ok(source.gaps.length > 0)
})

test('executes actual prepare, stream decoding and cancellation in the minimal host VM', () => {
  const child = spawnSync(process.execPath, ['--experimental-vm-modules', path.join(root, 'tests/sandbox-runner.mjs')], { encoding: 'utf8', timeout: 10000 })
  assert.equal(child.status, 0, child.stdout + child.stderr); assert.match(child.stdout, /VM_EXECUTION_OK/)
})

test('Meta device-code flow obeys interval, slow_down, state binding and mints an API key', async () => {
  let now = 1000000, polls = 0
  const sent = [], host = (await h()).createMuseHostServices(ports({ clock: () => now, authPorts: { bootstrapJson: async (raw, options) => {
    sent.push({ raw, options })
    if (raw.endpointId === 'muse.device') return { device_code: 'device-secret', user_code: 'ABC-123', verification_uri: 'https://auth.meta.com/device', expires_in: 600, interval: 2 }
    if (raw.endpointId === 'muse.poll') return ++polls === 1 ? { error: 'slow_down' } : { access_token: 'dca:issued', expires_in: 7200 }
    return { api_key: 'LLM|issued-key', user_email: 'fixture@example.test' }
  } } }))
  const initial = await host.adapter.begin(auth('device')); assert.equal(initial.state, 'waiting'); assert.equal(initial.presentation.userCode, 'ABC-123')
  assert.equal(JSON.stringify(initial.presentation).includes('device-secret'), false); assert.equal(sent[0].raw.body.client_id, '1031625952748946')
  const next = extra => auth('device', { privateState: initial.privateState, ...extra })
  await host.adapter.step(next()); assert.equal(polls, 0); now += 2000
  const waiting = await host.adapter.step(next()); assert.equal(waiting.presentation.pollIntervalMs, 7000); now += 7000
  const done = await host.adapter.step(auth('device', { privateState: waiting.privateState }))
  assert.equal(done.credential.secrets.accessToken, 'LLM|issued-key'); assert.equal(done.credential.secrets.dcaToken, 'dca:issued')
  assert.equal(sent.at(-1).raw.body.dca_token, undefined); assert.equal(sent.at(-1).options.credential.secrets.dcaToken, 'dca:issued')
  await assert.rejects(host.adapter.step(next({ nonce: 'other-valid-nonce-123456789' })), { code: 'MUSE_AUTH_TRANSACTION_MISMATCH' })
  const profile = host.requestProfiles['muse.poll']; assert.equal(profile.signerId, 'muse-form')
  const signed = host.signers['muse-form']({ body: new TextEncoder().encode(JSON.stringify({ client_id: 'client', device_code: 'a+b' })) })
  assert.equal(new TextDecoder().decode(signed.body), 'client_id=client&device_code=a%2Bb'); await host.close()
})

test('Meta rejects untrusted verification URLs, expired devices and terminal OAuth errors', async () => {
  const factory = (await h()).createMuseHostServices
  const malicious = factory(ports({ authPorts: { bootstrapJson: async () => ({ device_code: 'secret', user_code: 'ABC', verification_uri: 'https://evil.test', expires_in: 60 }) } }))
  await assert.rejects(malicious.adapter.begin(auth('device')), { code: 'MUSE_VERIFICATION_URI_DENIED' }); await malicious.close()
  let now = 1000000
  const expired = factory(ports({ clock: () => now, authPorts: { bootstrapJson: async raw => raw.endpointId === 'muse.device' ? { device_code: 'secret', user_code: 'ABC', verification_uri: 'https://auth.meta.com/device', expires_in: 1, interval: 1 } : { error: 'access_denied' } } }))
  const start = await expired.adapter.begin(auth('device')); now += 1000
  await assert.rejects(expired.adapter.step(auth('device', { privateState: start.privateState })), { code: 'MUSE_DEVICE_EXPIRED' }); await expired.close()
})

test('Meta normalizes Responses fields and reports stream-only allowance without guessing', async () => {
  const { prepareRequest, usageFromPayload } = await p()
  const plan = prepareRequest(request({ kind: 'responses', input: { input: [{ type: 'reasoning', id: 'rs-old', summary: [] }, { role: 'user', content: 'hello' }], client_metadata: { ignored: true }, store: false } }), call())
  assert.equal(plan.body.instructions, ''); assert.equal(plan.body.input.length, 1); assert.equal(plan.body.client_metadata, undefined)
  const snapshot = usageFromPayload({ tier: 'Pro', weekly: { used_percent: 12, resets_at: 1800000000 }, window: { used_percent: 0, window_duration_mins: 300 } }, accountRef, 1000000)
  assert.equal(snapshot.state, 'known'); assert.equal(snapshot.windows[0].unit, 'percent'); assert.equal(snapshot.windows.find(row => row.id === 'weekly').used, 12)
  assert.equal(snapshot.windows.find(row => row.id === 'window').used, 0); assert.doesNotThrow(() => assertContract('UsageSnapshot', snapshot))
  const host = (await h()).createMuseHostServices(ports())
  const unknown = await host.services.read.methods['usage.read']({ accountRef }, call()); assert.equal(unknown.state, 'unknown')
  await host.close()
})

test('Meta refresh remints through the DCA binding and stream allowance is account/revision isolated', async () => {
  let seen
  const host = (await h()).createMuseHostServices(ports({ authPorts: { bootstrapJson: async (raw, options) => { seen = { raw, options }; return { api_key: 'LLM|renewed' } } } }))
  const next = await host.adapter.refresh({ accountRef, credential: { secrets: { dcaToken: 'dca:refresh' } } })
  assert.equal(next.secrets.accessToken, 'LLM|renewed'); assert.equal(seen.options.credential.secrets.dcaToken, 'dca:refresh'); assert.deepEqual(seen.raw.body, {})
  const context = call({ transport: { requestStream: async () => ({ body: chunks(frame({ type: 'response.subscription_usage', subscription: { weekly: { used_percent: 15 } } }) + success()), completion: Promise.resolve(), cancel: async () => {} }) } })
  await collect(host.services.execute(request(), context))
  assert.equal(host.services.read.methods['usage.read']({ accountRef }, call()).windows[0].used, 15)
  assert.equal(host.services.read.methods['usage.read']({ accountRef }, call({ credentialRef: { ...credentialRef, revision: 3 } })).state, 'unknown')
  const other = { ...accountRef, accountId: 'other' }
  assert.equal(host.services.read.methods['usage.read']({ accountRef: other }, call({ accountRef: other })).state, 'unknown'); await host.close()
})

test('host close aborts hanging streams and pending transport completion without success', { timeout: 3000 }, async () => {
  for (const pendingCompletion of [false, true]) {
    const host = (await h())[`create${TITLE}HostServices`](ports()); let ready
    const opened = new Promise(resolve => { ready = resolve })
    const source = pendingCompletion ? (async function* () { yield new TextEncoder().encode(success()); ready() })() : { [Symbol.asyncIterator]() { return this }, next() { ready(); return new Promise(() => {}) }, return: async () => ({ done: true }) }
    const result = collect(host.services.execute(request(), call({ transport: { requestStream: async () => ({ body: source, completion: pendingCompletion ? new Promise(() => {}) : Promise.resolve(), cancel: async () => {} }) } })))
    await opened; await host.close(); const rows = await result
    assert.equal(rows.at(-1).type, 'cancelled'); assert.equal(rows.some(row => row.type === 'finish'), false)
  }
})

test('Meta device authorization keeps transient outages retryable and rejects access_denied', async () => {
  let now = 1000000, refused = false
  const host = (await h()).createMuseHostServices(ports({ clock: () => now, authPorts: { bootstrapJson: async raw => {
    if (raw.endpointId === 'muse.device') return { device_code: 'device-secret', user_code: 'ABC', verification_uri: 'https://auth.meta.com/device', expires_in: 60, interval: 1 }
    if (!refused) throw Object.assign(new Error('do-not-echo'), { status: 503 })
    return { error: 'access_denied' }
  } } }))
  assert.equal(host.requestProfiles['muse.poll'].acceptedStatuses.includes(503), false)
  const start = await host.adapter.begin(auth('device')); now += 1000
  const retry = await host.adapter.step(auth('device', { privateState: start.privateState })); assert.equal(retry.state, 'waiting')
  refused = true; now += 1000
  await assert.rejects(host.adapter.step(auth('device', { privateState: retry.privateState })), { code: 'MUSE_DEVICE_REJECTED' }); await host.close()
})

test('Meta refresh without a dcaToken fails closed as reauthentication required', async () => {
  let calls = 0
  const host = (await h()).createMuseHostServices(ports({ authPorts: { bootstrapJson: async () => { calls++; return { api_key: 'LLM|must-not-be-used' } } } }))
  for (const credential of [{ secrets: {} }, { secrets: { dcaToken: '' } }, { secrets: { dcaToken: null } }, undefined]) {
    await assert.rejects(host.adapter.refresh({ accountRef, ...(credential === undefined ? {} : { credential }) }), { code: 'MUSE_REAUTH_REQUIRED' })
  }
  assert.equal(calls, 0); await host.close()
})

test('Meta CR-only SSE frames parse across byte splits without truncation', async () => {
  const { responseEvents } = await p(), rows = await collect(responseEvents(chunks(success().replaceAll('\n', '\r'), 1), { request: request() }))
  assert.equal(rows.find(row => row.type === 'text').payload.text, '你好'); assert.equal(rows.at(-1).type, 'finish'); assert.equal(rows.at(-1).reason, 'stop')
  assert.doesNotThrow(() => validateExecuteSequence(rows))
})

export { assert, p, h, m, accountRef, credentialRef, call, request, collect, chunks, frame, ports, auth }
