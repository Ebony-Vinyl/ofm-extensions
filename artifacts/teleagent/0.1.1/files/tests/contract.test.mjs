import strict from 'node:assert/strict'
import { test, after } from 'node:test'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { spawnSync } from 'node:child_process'
import { createHash, createHmac } from 'node:crypto'
import { assertContract } from '../../../sdk/index.mjs'

let assertions = 0
const assert = new Proxy(strict, { get(target, key) { return typeof target[key] === 'function' ? (...args) => { assertions++; return target[key](...args) } : target[key] } })
after(() => console.log(`# ofmAssertions ${assertions}`))
const root = new URL('../', import.meta.url)
const packageId = 'teleagent', prefix = 'TELEAGENT', factory = 'Teleagent'
const providerIds = ['teleagent']
const origin = 'https://agent.teleai.com.cn', route = '/superCowork/sapi/api/v1/chat/completions'
const json = file => JSON.parse(fs.readFileSync(new URL(file, root), 'utf8'))
async function implementation() {
  assert.ok(fs.existsSync(new URL('protocol.mjs', root)), 'independent protocol implementation is required')
  return { ...await import('../protocol.mjs'), ...await import('../host.mjs'), ...await import('../main.mjs') }
}
const account = (providerId = providerIds[0]) => ({ packageId, providerId, accountId: 'fixture-account' })
const credentialRef = { id: 'fixture-credential', revision: 1 }
const call = (extra = {}) => ({ accountRef: account(), credentialRef, ...extra })
const request = (api, body = {}, extra = {}) => ({ requestId: 'fixture-request', kind: 'chat', accountRef: account(), modelId: api.descriptors[0].models[0].id, input: { messages: [{ role: 'user', content: 'hello' }], ...body }, extensions: { ofmCredentialRef: credentialRef }, ...extra })
const identity = { packageId, version: '0.1.1', contract: 'ofm-provider-api/3' }
const collect = async iterable => { const values = []; for await (const value of iterable) values.push(value); return values }
const now = 1795824000000
const secrets = { token: 'tenant:aaa.bbb.ccc', apiKey: 'fixture-gateway-key', deviceId: 'fixture-device', installId: 'fixture-install', appVersion: '2.7.1' }
function ports(extra = {}) { return { clock: () => now, randomId: () => 'fixture-random-nonce', ...extra } }
const authInput = () => ({ ...secrets })
const auth = input => ({ packageId, providerId: providerIds[0], method: { id: 'session-import' }, transactionId: 'fixture-auth', nonce: 'fixture-transaction-nonce', input })
const hostFor = (api, extra = {}) => api[`create${factory}HostServices`](ports(extra))
const sse = values => new TextEncoder().encode(values.map(value => `data: ${typeof value === 'string' ? value : JSON.stringify(value)}\n\n`).join(''))
const normal = () => sse([{ choices: [{ index: 0, delta: { content: '你好' }, finish_reason: null }] }, { choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] }, '[DONE]'])
const terminal = () => sse([{ choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] }])
const errorFrame = () => sse([{ error: { code: '40108', message: 'secret-never-echo' } }])
const responseOptions = extra => ({ accountRef: account(), ...extra })

test('manifest is an OFM API3 provider with the exact identity and provider IDs', async () => {
  await implementation(); const manifest = json('ofm-plugin.json')
  assert.doesNotThrow(() => assertContract('ManifestV3', manifest))
  assert.equal(manifest.id, packageId); assert.equal(manifest.version, '0.1.1'); assert.equal(manifest.kind, 'provider')
  assert.deepEqual(manifest.contributes.providers.map(row => row.id), providerIds)
})
test('factory rejects wrong package, version and contract', async () => {
  const api = await implementation()
  for (const patch of [{ packageId: 'foreign' }, { version: '9.9.9' }, { contract: 'foreign' }]) await assert.rejects(api.createPlugin({ ...identity, ...patch }), { code: `${prefix}_FACTORY_IDENTITY` })
  for (const contract of ['ofm-provider-api/3', 'ofm-native-mechanism/1']) assert.deepEqual(Object.keys((await api.createPlugin({ ...identity, contract })).providers), providerIds)
})
test('every provider exposes its own scoped model and usage method group', async () => {
  const api = await implementation(), plugin = await api.createPlugin(identity)
  assert.deepEqual(api.descriptors, json('ofm-plugin.json').contributes.providers)
  for (const descriptor of api.descriptors) {
    const ref = account(descriptor.id), provider = plugin.providers[descriptor.id]
    const models = await provider['models.list']({ accountRef: ref }, { accountRef: ref })
    assert.deepEqual(models.map(({ accountRef: ignored, ...row }) => row), descriptor.models)
    for (const row of models) { assert.doesNotThrow(() => assertContract('ModelDescriptor', row)); assert.equal(row.maxOutput, null); assert.equal(row.contextWindow, null); assert.equal(row.tools, false) }
    assert.equal(typeof provider['request.prepare'], 'function')
  }
})
test('request fixes URL, body and opaque credential reference without mutating input', async () => {
  const api = await implementation(), input = request(api), before = structuredClone(input), plan = api.prepareRequest(input, call())
  assert.doesNotThrow(() => assertContract('PreparedRequest', plan))
  assert.equal(plan.url, origin + route); assert.equal(plan.method, 'POST'); assert.equal(plan.body.model, api.descriptors[0].models[0].upstreamId)
  assert.equal(plan.body.stream, true); assert.deepEqual(plan.credentialRef, credentialRef); assert.deepEqual(input, before)
  assert.equal(JSON.stringify(plan).includes(secrets.apiKey), false)
})
test('rejects injection in envelope, parameters and extensions', async () => {
  const api = await implementation()
  for (const key of ['url', 'headers', 'apiKey', 'token']) {
    assert.throws(() => api.prepareRequest(request(api, { [key]: 'injected' }), call()), { code: `${prefix}_PARAMETER_DENIED` })
    assert.throws(() => api.prepareRequest(request(api, {}, { [key]: 'injected' }), call()), { code: `${prefix}_REQUEST_INVALID` })
  }
  assert.throws(() => api.prepareRequest(request(api, {}, { extensions: { ofmCredentialRef: credentialRef, url: 'https://evil.invalid' } }), call()), { code: `${prefix}_EXTENSION_DENIED` })
})
test('rejects invalid model, credentials, empty messages, tools and nontext content', async () => {
  const api = await implementation()
  for (const value of [request(api, {}, { modelId: 'unknown' }), request(api, {}, { extensions: {} }), request(api, { messages: [] }), request(api, { tools: [{}] }), request(api, { messages: [{ role: 'user', content: [{ type: 'image_url', image_url: { url: 'https://evil.invalid' } }] }] })]) assert.throws(() => api.prepareRequest(value, call()))
})
test('request, model and usage calls reject cross-account and cross-provider references', async () => {
  const api = await implementation(), plugin = await api.createPlugin(identity), other = { ...account(), accountId: 'other' }
  assert.throws(() => api.prepareRequest(request(api), call({ accountRef: other })), { code: `${prefix}_ACCOUNT_SCOPE` })
  for (const method of ['models.list', 'models.refresh', 'usage.read']) assert.throws(() => plugin.providers[providerIds[0]][method]({ accountRef: other }, call()), { code: `${prefix}_ACCOUNT_SCOPE` })
  assert.throws(() => api.prepareRequest(request(api), call({ accountRef: { ...account(), providerId: 'foreign' } })), { code: `${prefix}_ACCOUNT_SCOPE` })
})
test('unknown usage is null rather than zero and conforms to SDK', async () => {
  const api = await implementation(), plugin = await api.createPlugin(identity), value = plugin.providers[providerIds[0]]['usage.read']({ accountRef: account() }, call())
  assert.doesNotThrow(() => assertContract('UsageSnapshot', value)); assert.equal(value.state, 'unknown'); assert.equal(value.windows[0].used, null); assert.equal(value.credits, null); assert.equal(value.calls, null)
  assert.deepEqual(api.parseTokenUsage({ prompt_tokens: 3 }), { inputTokens: 3, outputTokens: null, totalTokens: null })
})
test('stream reassembles byte-split UTF-8 and emits finish only at verified EOF', async () => {
  const api = await implementation(), bytes = normal(), chunks = Array.from(bytes, (_, i) => bytes.subarray(i, i + 1)), events = await collect(api.responseEvents(chunks, responseOptions()))
  assert.deepEqual(events.map(row => row.type), ['text', 'finish']); assert.equal(events[0].payload.text, '你好'); assert.equal(events[1].reason, 'stop')
})
test('host correlation ids are accepted and CR-only SSE frames parse without truncation', async () => {
  const api = await implementation()
  assert.doesNotThrow(() => api.prepareRequest(request(api, {}, { sessionId: 'session-1', turnId: 'turn-1', timeoutMs: 1000 }), call()))
  assert.throws(() => api.prepareRequest(request(api, {}, { turnId: 'bad id' }), call()), { code: `${prefix}_REQUEST_INVALID` })
  const cr = new TextEncoder().encode(new TextDecoder().decode(normal()).replaceAll('\n', '\r'))
  const events = await collect(api.responseEvents([cr], responseOptions()))
  assert.equal(events.at(-1).type, 'finish'); assert.equal(events.find(row => row.type === 'text')?.payload.text, '你好')
})
test('upstream error is sanitized and terminal with no subsequent finish', async () => {
  const api = await implementation(), events = await collect(api.responseEvents([errorFrame(), terminal()], responseOptions()))
  assert.deepEqual(events.map(row => row.type), ['error']); assert.equal(JSON.stringify(events).includes('secret-never-echo'), false)
})
test('duplicate terminal events, empty stream and silent truncation fail closed', async () => {
  const api = await implementation()
  await assert.rejects(collect(api.responseEvents([terminal(), terminal()], responseOptions())), { code: `${prefix}_DUPLICATE_FINISH` })
  await assert.rejects(collect(api.responseEvents([], responseOptions())), { code: `${prefix}_STREAM_TRUNCATED` })
  await assert.rejects(collect(api.responseEvents([normal().subarray(0, 8)], responseOptions())))
})
test('abort cancels preparation and wakes a pending silent iterator', async () => {
  const api = await implementation(), controller = new AbortController(); let released = false
  const source = { [Symbol.asyncIterator]() { return { next: () => new Promise(() => {}), return() { released = true; return Promise.resolve({ done: true }) } } } }
  const running = collect(api.responseEvents(source, responseOptions({ signal: controller.signal })))
  setImmediate(() => controller.abort())
  await assert.rejects(running, { code: `${prefix}_CANCELLED` }); assert.equal(released, true)
  assert.throws(() => api.prepareRequest(request(api), call({ signal: controller.signal })), { code: `${prefix}_CANCELLED` })
})
test('host factory reports the missing required port and registration checks artifact binding', async () => {
  const api = await implementation()
  assert.throws(() => api[`create${factory}HostServices`](), { code: `${prefix}_RANDOM_PORT_REQUIRED` })
  assert.throws(() => api[`create${factory}ProviderRegistration`]({ artifactDigest: 'bad', ...ports() }), { code: `${prefix}_ARTIFACT_BINDING_REQUIRED` })
  const host = api[`create${factory}ProviderRegistration`]({ artifactDigest: 'a'.repeat(64), ...ports() })
  assert.equal(host.providerId, providerIds[0]); assert.equal(host.artifactDigest, 'a'.repeat(64)); assert.equal(host.integrationStatus.realUpstream, 'NOT_RUN'); await host.close()
})
test('auth accepts only explicit scoped input and close invalidates later calls', async () => {
  const api = await implementation(), host = hostFor(api), result = await host.adapter.begin(auth(authInput()))
  assert.equal(result.state, 'completed'); assert.equal(result.credential.secrets.token, secrets.token)
  await assert.rejects(host.adapter.begin(auth({ ...authInput(), url: 'https://evil.invalid' })))
  await assert.rejects(host.adapter.begin({ ...auth(authInput()), providerId: 'foreign' }))
  await host.close(); await assert.rejects(host.adapter.begin(auth(authInput())), { code: `${prefix}_HOST_CLOSED` })
})
test('host executes controlled transport and waits for completion before finish', async () => {
  const api = await implementation(), host = hostFor(api); let cancelled = 0, planned
  const transport = { requestStream: async plan => { planned = plan; return { body: [normal()], completion: Promise.resolve(), cancel: async () => { cancelled++ } } } }
  const events = await collect(host.services.execute(request(api), call({ transport })))
  assert.deepEqual(events.map(row => row.type), ['start', 'text', 'finish']); assert.equal(planned.url, origin + route); assert.equal(cancelled, 1)
  for (const event of events) assert.doesNotThrow(() => assertContract('ExecuteEvent', event))
  const failed = await collect(host.services.execute(request(api), call({ transport: { requestStream: async () => ({ body: [normal()], completion: Promise.reject(new Error('secret-never-echo')), cancel() {} }) } })))
  assert.equal(failed.at(-1).type, 'error'); assert.equal(failed.some(row => row.type === 'finish'), false); assert.equal(JSON.stringify(failed).includes('secret-never-echo'), false); await host.close()
})
test('host close aborts active transport, releases it and never finishes', async () => {
  const api = await implementation(), host = hostFor(api); let released = false
  const transport = { requestStream: async (_plan, { signal }) => ({ body: { [Symbol.asyncIterator]() { return { next: () => new Promise(() => {}), return() { released = true; return Promise.resolve({ done: true }) } } } }, completion: new Promise(() => {}), cancel() { released = true; assert.equal(signal.aborted, true) } }) }
  const iterator = host.services.execute(request(api), call({ transport })), first = await iterator.next(); assert.equal(first.value.type, 'start')
  const pending = iterator.next(); setImmediate(() => host.close()); const rest = [await pending, await iterator.next()]
  assert.equal(rest[0].value.type, 'cancelled'); assert.equal(rest[1].done, true); assert.equal(released, true)
})
test('source and build input are complete, independently implemented and live-unverified', async () => {
  await implementation(); const build = json('ofm-build.json'), manifest = json('ofm-plugin.json'), source = json('source.json')
  const list = dir => fs.readdirSync(dir, { withFileTypes: true }).flatMap(entry => entry.isDirectory() ? list(path.join(dir, entry.name)) : [path.relative(fileURLToPath(root), path.join(dir, entry.name)).replaceAll('\\', '/')])
  assert.deepEqual([...build.files].sort(), list(fileURLToPath(root)).sort()); assert.deepEqual(manifest.files, build.files); assert.ok(build.files.includes('tests/contract.test.mjs'))
  assert.equal(source.acceptance.realUpstream, 'NOT_RUN'); assert.equal(source.sha512Verified, true); assert.equal(source.shasumVerified, true)
})
test('pure SHA256 and HMAC pass public known-answer vectors', async () => {
  await implementation(); const { sha256, hmacSha256, hex } = await import('../codec.mjs')
  assert.equal(sha256('abc'), 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad')
  assert.equal(sha256(''), 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855')
  assert.equal(hex(hmacSha256('Jefe', 'what do ya want for nothing?')), '5bdcc146bf60754e6a042426089575c75a003f089d2739839dec58b964ec3843')
  assert.equal(hex(hmacSha256('x'.repeat(100), '你好')), createHmac('sha256', 'x'.repeat(100)).update('你好').digest('hex'))
})
test('TeleAgent signature uses exact wire bytes, text-hex intermediate key and vault-only bindings', async () => {
  const api = await implementation(), host = hostFor(api), body = new TextEncoder().encode('{"model":"chat-pro"}'), plan = { url: origin + route, method: 'POST', headers: {}, body }
  const signed = await host.signers.teleagent(plan, { accountRef: account(), credential: { secrets } })
  const timestamp = String(Math.floor(now / 1000)), nonce = 'fixture-random-nonce'
  const first = createHmac('sha256', 'ccc').update(`superagent-auth-v1/${secrets.token}/${secrets.installId}/${timestamp}/${nonce}`).digest('hex')
  const expected = createHmac('sha256', first).update(['superagent-auth-v1', 'POST', route, timestamp, nonce, '2.7.1', createHash('sha256').update(body).digest('hex')].join('\n')).digest('hex')
  assert.equal(signed.headers['x-superagent-signature'], expected); assert.equal(signed.headers['x-token'], undefined); assert.equal(signed.headers.authorization, undefined)
  assert.ok(host.credentialBindings.some(binding => binding.secret === 'token' && binding.name === 'x-token'))
  await assert.rejects(host.signers.teleagent({ ...plan, url: 'https://evil.invalid' + route }, { accountRef: account(), credential: { secrets } }))
  await host.close()
})
test('three consecutive auth failures open an account-local ten-minute circuit without probing upstream', async () => {
  const api = await implementation(); let tick = now, opened = 0
  const host = hostFor(api, { clock: () => tick })
  const transport = { requestStream: async () => { opened++; return { body: [errorFrame()], completion: Promise.resolve(), cancel() {} } } }
  for (let i = 0; i < 3; i++) assert.equal((await collect(host.services.execute(request(api), call({ transport })))).at(-1).error.code, 'TELEAGENT_AUTH_REQUIRED')
  assert.equal((await collect(host.services.execute(request(api), call({ transport })))).at(-1).error.code, 'TELEAGENT_AUTH_CIRCUIT_OPEN')
  assert.equal(opened, 3)
  const other = { ...account(), accountId: 'independent-account' }
  await collect(host.services.execute(request(api, {}, { accountRef: other }), call({ accountRef: other, transport })))
  assert.equal(opened, 4)
  tick += 600001
  await collect(host.services.execute(request(api), call({ transport }))); assert.equal(opened, 5)
  await host.close()
})
test('actual request, response and cancellation run in the restricted host VM', async () => {
  await implementation()
  const child = spawnSync(process.execPath, ['--experimental-vm-modules', fileURLToPath(new URL('tests/sandbox-runner.mjs', root))], { encoding: 'utf8', timeout: 30000 })
  assert.equal(child.status, 0, child.stdout + child.stderr); assert.match(child.stdout, /VM_EXECUTION_OK/)
})
