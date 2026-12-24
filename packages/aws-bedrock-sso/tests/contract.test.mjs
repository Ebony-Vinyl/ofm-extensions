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
const packageId = 'aws-bedrock-sso', prefix = 'BEDROCK_SSO', factory = 'AwsBedrockSso'
const providerIds = ['bedrock-sso']
const origin = 'https://bedrock-runtime.us-west-2.amazonaws.com', route = '/model/us.anthropic.claude-opus-5-5/converse-stream'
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
const secrets = { accessKeyId: 'AKIDEXAMPLE', secretAccessKey: 'fixture-private-key', sessionToken: 'fixture-session-token' }
function ports(extra = {}) { return { clock: () => now, awsSso: { authorize: async () => {}, credentialsFor: async () => ({ ...secrets, expiresAt: now + 3600000 }) }, ...extra } }
const authInput = () => ({ profile: 'fixture-profile' })
const auth = input => ({ packageId, providerId: providerIds[0], method: { id: 'sso' }, transactionId: 'fixture-auth', nonce: 'fixture-transaction-nonce', input })
const hostFor = (api, extra = {}) => api[`create${factory}HostServices`](ports(extra))
const sse = values => new TextEncoder().encode(values.map(value => `data: ${typeof value === 'string' ? value : JSON.stringify(value)}\n\n`).join(''))
function crc(bytes) { let n = 0xffffffff; for (const byte of bytes) { n ^= byte; for (let bit = 0; bit < 8; bit++) n = n & 1 ? (n >>> 1) ^ 0xedb88320 : n >>> 1 } return (n ^ 0xffffffff) >>> 0 }
function frame(type, payload, messageType = 'event') {
  const entries = { ':message-type': messageType, ':event-type': type, ':content-type': 'application/json' }
  const headers = Buffer.concat(Object.entries(entries).map(([key, value]) => {
    const a = Buffer.from(key), b = Buffer.from(value), size = Buffer.alloc(2); size.writeUInt16BE(b.length)
    return Buffer.concat([Buffer.from([a.length]), a, Buffer.from([7]), size, b])
  }))
  const body = Buffer.from(JSON.stringify(payload)), bytes = Buffer.alloc(16 + headers.length + body.length)
  bytes.writeUInt32BE(bytes.length); bytes.writeUInt32BE(headers.length, 4); bytes.writeUInt32BE(crc(bytes.subarray(0, 8)), 8)
  headers.copy(bytes, 12); body.copy(bytes, 12 + headers.length); bytes.writeUInt32BE(crc(bytes.subarray(0, -4)), bytes.length - 4); return bytes
}
const normal = () => Buffer.concat([frame('messageStart', { role: 'assistant' }), frame('contentBlockDelta', { contentBlockIndex: 0, delta: { text: '你好' } }), frame('contentBlockStop', { contentBlockIndex: 0 }), frame('messageStop', { stopReason: 'end_turn' })])
const terminal = () => frame('messageStop', { stopReason: 'end_turn' })
const errorFrame = () => frame('AccessDeniedException', { message: 'secret-never-echo' }, 'exception')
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
  assert.equal(plan.url, origin + route); assert.equal(plan.method, 'POST')
  assert.deepEqual(plan.body.messages, [{ role: 'user', content: [{ text: 'hello' }] }])
  assert.equal(plan.body.stream, undefined); assert.deepEqual(plan.credentialRef, credentialRef); assert.deepEqual(input, before)
  assert.equal(JSON.stringify(plan).includes(secrets.secretAccessKey), false)
})
test('request accepts host sessionId/turnId fields and rejects invalid correlation ids or timeout', async () => {
  const api = await implementation()
  assert.doesNotThrow(() => api.prepareRequest(request(api, {}, { sessionId: 'session-1', turnId: 'turn-1', timeoutMs: 1000 }), call()))
  assert.throws(() => api.prepareRequest(request(api, {}, { sessionId: 'bad id' }), call()), { code: `${prefix}_REQUEST_INVALID` })
  assert.throws(() => api.prepareRequest(request(api, {}, { timeoutMs: 0 }), call()), { code: `${prefix}_REQUEST_INVALID` })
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
test('upstream error is sanitized and terminal with no subsequent finish', async () => {
  const api = await implementation(), events = await collect(api.responseEvents([errorFrame(), terminal()], responseOptions()))
  assert.deepEqual(events.map(row => row.type), ['error']); assert.equal(JSON.stringify(events).includes('secret-never-echo'), false)
})
test('duplicate terminal events, empty stream and silent truncation fail closed', async () => {
  const api = await implementation()
  await assert.rejects(collect(api.responseEvents([normal(), terminal()], responseOptions())), { code: `${prefix}_DUPLICATE_FINISH` })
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
  assert.throws(() => api[`create${factory}HostServices`](), { code: `${prefix}_SSO_PORT_REQUIRED` })
  assert.throws(() => api[`create${factory}ProviderRegistration`]({ artifactDigest: 'bad', ...ports() }), { code: `${prefix}_ARTIFACT_BINDING_REQUIRED` })
  const host = api[`create${factory}ProviderRegistration`]({ artifactDigest: 'a'.repeat(64), ...ports() })
  assert.equal(host.providerId, providerIds[0]); assert.equal(host.artifactDigest, 'a'.repeat(64)); assert.equal(host.integrationStatus.realUpstream, 'NOT_RUN'); await host.close()
})
test('auth accepts only explicit scoped input and close invalidates later calls', async () => {
  const api = await implementation(), host = hostFor(api), result = await host.adapter.begin(auth(authInput()))
  assert.equal(result.state, 'completed'); assert.equal(result.credential.secrets.accessKeyId, secrets.accessKeyId)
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
test('SigV4 signature matches an independent Node reference including canonical query and temporary credentials', async () => {
  const api = await implementation(), { signRequest } = await import('../codec.mjs')
  const body = new TextEncoder().encode('{}'), url = origin + route + '?z=last&a=hello%20world&a=first'
  const signed = signRequest({ method: 'POST', url, headers: { 'content-type': 'application/json' }, body }, secrets, { region: 'us-west-2', service: 'bedrock', timestamp: '20150830T123600Z' })
  const hash = value => createHash('sha256').update(value).digest('hex'), hmac = (key, value) => createHmac('sha256', key).update(value).digest()
  const names = 'content-type;host;x-amz-content-sha256;x-amz-date;x-amz-security-token'
  const canonicalHeaders = 'content-type:application/json\nhost:bedrock-runtime.us-west-2.amazonaws.com\nx-amz-content-sha256:' + hash(body) + '\nx-amz-date:20150830T123600Z\nx-amz-security-token:fixture-session-token\n'
  const canonical = ['POST', route, 'a=first&a=hello%20world&z=last', canonicalHeaders, names, hash(body)].join('\n')
  const stringToSign = ['AWS4-HMAC-SHA256', '20150830T123600Z', '20150830/us-west-2/bedrock/aws4_request', hash(canonical)].join('\n')
  const key = hmac(hmac(hmac(hmac('AWS4' + secrets.secretAccessKey, '20150830'), 'us-west-2'), 'bedrock'), 'aws4_request')
  const expected = createHmac('sha256', key).update(stringToSign).digest('hex')
  assert.equal(signed.authorization, 'AWS4-HMAC-SHA256 Credential=AKIDEXAMPLE/20150830/us-west-2/bedrock/aws4_request, SignedHeaders=' + names + ', Signature=' + expected)
  const host = hostFor(api), draft = { url: origin + route, method: 'POST', headers: {}, body }
  assert.match((await host.signers.sigv4(draft, { accountRef: account(), credential: { secrets, expiresAt: now + 1000 } })).headers.authorization, /^AWS4-HMAC-SHA256/)
  await assert.rejects(host.signers.sigv4({ ...draft, url: 'https://evil.invalid' + route }, { accountRef: account(), credential: { secrets } }))
  assert.deepEqual(host.credentialBindings, []); await host.close()
})
test('eventstream CRC corruption and invalid message order are rejected', async () => {
  const api = await implementation(), bytes = normal(); bytes[8] ^= 1
  await assert.rejects(collect(api.responseEvents([bytes], responseOptions())), { code: 'BEDROCK_SSO_EVENTSTREAM_CRC' })
  await assert.rejects(collect(api.responseEvents([terminal()], responseOptions())), { code: 'BEDROCK_SSO_EVENT_ORDER' })
})
test('SSO role credentials refresh only through the explicit host port', async () => {
  const api = await implementation(), host = hostFor(api), imported = await host.adapter.begin(auth(authInput()))
  const renewed = await host.adapter.refresh({ accountRef: account(), credential: imported.credential })
  assert.equal(renewed.secrets.accessKeyId, secrets.accessKeyId); assert.equal(renewed.expiresAt, now + 3600000)
  await host.close()
})
test('actual request, response and cancellation run in the restricted host VM', async () => {
  await implementation()
  const child = spawnSync(process.execPath, ['--experimental-vm-modules', fileURLToPath(new URL('tests/sandbox-runner.mjs', root))], { encoding: 'utf8', timeout: 30000 })
  assert.equal(child.status, 0, child.stdout + child.stderr); assert.match(child.stdout, /VM_EXECUTION_OK/)
})
