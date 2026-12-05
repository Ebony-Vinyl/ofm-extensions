import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import vm from 'node:vm'
import { fileURLToPath } from 'node:url'
import { gzipSync, gunzipSync } from 'node:zlib'
import { createHash } from 'node:crypto'
import { assertContract, validateExecuteSequence } from '../../../sdk/index.mjs'
import { createPlugin, createDevinProviderRegistration } from '../main.mjs'
import { createDevinHostServices } from '../host.mjs'
import {
  ID, VERSION, SERVER, CHAT_PATH, MODELS_PATH, STATUS_PATH, EXCHANGE_PATH, WIRE,
  descriptor, models, prepareRequest, encodeModels, parseModels, fields,
  responseEvents, usageOf, errorOf,
} from '../protocol.mjs'
import { encodeChat } from '../wire.mjs'

const accountRef = { packageId: 'devin', providerId: 'devin', accountId: 'fixture' }
const credentialRef = { id: 'opaque-fixture', revision: 2 }
const credential = { secrets: { sessionToken: 'cog_fixture_private' } }
const ctx = { accountRef, credentialRef, expectedRevision: 2, artifactDigest: 'a'.repeat(64) }
const collect = async iterable => { const out = []; for await (const item of iterable) out.push(item); return out }
const request = input => ({ requestId: 'fixture-request', accountRef, kind: 'chat', modelId: 'devin/swe-2-1-medium', input: input ?? { messages: [{ role: 'user', content: 'hello' }] }, extensions: { ofmCredentialRef: credentialRef } })
const nonce = '0123456789abcdef0123456789abcdef'
const authContext = (id, input = {}) => ({ packageId: ID, providerId: ID, method: { id }, transactionId: 'auth-fixture', nonce, input })
const uint = number => { let n = BigInt(number); const out = []; do { const b = Number(n & 127n); n >>= 7n; out.push(b | (n ? 128 : 0)) } while (n); return Buffer.from(out) }
const vint = (id, n) => Buffer.concat([uint(id * 8), uint(n)])
const blob = (id, value) => { const bytes = typeof value === 'string' ? Buffer.from(value) : value; return Buffer.concat([uint(id * 8 + 2), uint(bytes.length), bytes]) }
const message = (...parts) => Buffer.concat(parts)
const frame = (payload, flags = 0) => { const b = flags & 1 ? gzipSync(payload) : payload; const size = Buffer.alloc(5); size[0] = flags; size.writeUInt32BE(b.length, 1); return Buffer.concat([size, b]) }
const end = (value = {}) => frame(Buffer.from(JSON.stringify(value)), 2)
const chunks = async function* (bytes, size = 3) { for (let i = 0; i < bytes.length; i += size) yield bytes.subarray(i, i + size) }
const modelConfig = (id = 'swe-2-1-medium', withInfo = true) => blob(1, message(blob(1, 'Fixture SWE'), blob(22, id), ...(withInfo ? [blob(23, message(vint(4, 262144), vint(13, 65536), blob(23, 'swe-2-1')))] : []), vint(24, 4)))
const status = { userStatus: { email: 'fixture@example.invalid', teamsTier: 'TEAMS_TIER_DEVIN_PRO', planStatus: { planInfo: { planName: 'Pro', billingStrategy: 'BILLING_STRATEGY_QUOTA' }, dailyQuotaRemainingPercent: 75, dailyQuotaResetAtUnix: 1900000000, weeklyQuotaResetAtUnix: 1900100000, acuLimit: 10, acuConsumed: 2, overageBalanceMicros: '1250000' } } }
const chatBytes = () => message(frame(message(blob(3, '你好'), blob(9, 'thinking'))), frame(message(vint(5, 3), blob(7, message(vint(2, 11), vint(3, 5), vint(4, 2), vint(5, 7)))), 1), end())
const unwrap = b => b[0] & 1 ? gunzipSync(b.subarray(5)) : b.subarray(5)
const textField = (bytes, n) => new TextDecoder().decode(fields(bytes).find(f => f.number === n)?.data ?? new Uint8Array())

function fixture(t, overrides = {}) {
  const calls = [], authCalls = [], cancelled = []
  const authPorts = {
    async withCredential(ref, operation, options) { assert.deepEqual(ref, accountRef); assert.equal(options.credentialRef.revision, 2); return operation({ credential, signal: options.signal }) },
    async bootstrapJson(plan, options) { authCalls.push({ plan, options }); if (plan.endpointId === 'devin.exchange') return { sessionToken: credential.secrets.sessionToken }; return status },
    async prepareLoopback(input) { authCalls.push(input); return { navigateUri: 'http://127.0.0.1:23456/callback' } },
    async authorizeLoopback(input) { authCalls.push(input); return { state: input.expectedState, code: 'private-fixture-code' } },
    ...overrides.authPorts,
  }
  const host = createDevinHostServices({ authPorts, clock: () => 1800000000000 })
  const context = { ...ctx, transport: {
    async requestStream(plan, options) {
      calls.push({ plan, options })
      assert.ok(options.bodyBytes instanceof Uint8Array, 'wire bytes must use private bodyBytes, not JSON serialization')
      const payload = plan.url.endsWith(MODELS_PATH) ? modelConfig() : chatBytes()
      return { body: chunks(payload), completion: Promise.resolve(), async cancel() { cancelled.push(plan.url) } }
    },
    async requestJson(plan, options) { calls.push({ plan, options }); return status },
    ...overrides.transport,
  } }
  t?.after(() => host.close())
  return { host, context, calls, authCalls, cancelled, authPorts }
}

test('manifest is valid API3 with the precise bundled provider identity and resource closure', () => {
  const manifest = JSON.parse(fs.readFileSync(new URL('../ofm-plugin.json', import.meta.url)))
  const build = JSON.parse(fs.readFileSync(new URL('../ofm-build.json', import.meta.url)))
  assertContract('ManifestV3', manifest)
  assert.equal(manifest.id, ID); assert.equal(manifest.version, VERSION); assert.equal(manifest.kind, 'provider')
  assert.equal(manifest.extensions.distribution, 'bundled-and-market')
  assert.deepEqual(manifest.contributes.providers, [descriptor]); assert.deepEqual(manifest.files, build.files)
  const walk = (url, prefix = '') => fs.readdirSync(url, { withFileTypes: true }).flatMap(entry => entry.isDirectory() ? walk(new URL(entry.name + '/', url), prefix + entry.name + '/') : [prefix + entry.name])
  assert.deepEqual(walk(new URL('../', import.meta.url)).sort(), [...build.files].sort())
  assert.ok(build.files.includes('tests/contract.test.mjs'))
})

test('factory accepts supported contracts and rejects wrong package, version and contract', async () => {
  for (const contract of ['ofm-provider-api/3', 'ofm-native-mechanism/1']) {
    const plugin = await createPlugin({ contract, packageId: ID, version: VERSION })
    assertContract('DescribeResult', plugin.providers.devin.describe())
    assert.deepEqual(plugin.providers.devin.describe().providers[0], descriptor)
  }
  for (const context of [{ contract: 'ofm-provider-api/3', packageId: 'other', version: VERSION }, { contract: 'ofm-provider-api/3', packageId: ID, version: '9.0.0' }, { contract: 'bogus', packageId: ID, version: VERSION }]) await assert.rejects(createPlugin(context), { code: 'DEVIN_FACTORY_IDENTITY' })
})

test('entrypoint loads with only package-local mjs modules in the host restricted worker', async () => {
  if (typeof vm.SourceTextModule !== 'function') {
    const { spawnSync } = await import('node:child_process')
    const run = spawnSync(process.execPath, ['--experimental-vm-modules', '--test', '--test-name-pattern=entrypoint loads', fileURLToPath(import.meta.url)], { encoding: 'utf8' })
    assert.equal(run.status, 0, run.stderr + run.stdout)
    return
  }
  const context = vm.createContext({ TextEncoder, TextDecoder, URL, URLSearchParams, AbortController, structuredClone })
  const cache = new Map()
  const moduleFor = name => {
    if (cache.has(name)) return cache.get(name)
    assert.match(name, /^[A-Za-z0-9.-]+\.mjs$/)
    const module = new vm.SourceTextModule(fs.readFileSync(new URL('../' + name, import.meta.url), 'utf8'), { context, identifier: name, importModuleDynamically() { throw Error('Host imports forbidden') } })
    cache.set(name, module); return module
  }
  const entry = moduleFor('main.mjs')
  await entry.link(specifier => { assert.ok(specifier.startsWith('./'), 'worker cannot import host builtins or packages: ' + specifier); return moduleFor(specifier.slice(2)) })
  await entry.evaluate()
  const plugin = await entry.namespace.createPlugin({ contract: 'ofm-native-mechanism/1', packageId: ID, version: VERSION })
  assertContract('DescribeResult', structuredClone(plugin.providers.devin.describe()))
  assertContract('PreparedRequest', structuredClone(plugin.providers.devin['request.prepare'](request(), ctx)))
})

test('reviewed static models agree with descriptor and never claim account entitlement', () => {
  assert.deepEqual(descriptor.models, models); assert.ok(models.length > 0)
  for (const row of models) { assertContract('ModelDescriptor', row); assert.equal(row.providerId, 'devin'); assert.equal(row.source.verifiedAt, null) }
})

test('prepareRequest is pure, scopes accounts and declares the exact POST and credential reference', () => {
  const input = request(); const before = structuredClone(input)
  const plan = prepareRequest(input, ctx)
  assertContract('PreparedRequest', plan)
  assert.equal(plan.url, SERVER + CHAT_PATH); assert.equal(plan.method, 'POST'); assert.equal(plan.transport, 'binary'); assert.equal(plan.responseProtocol, WIRE)
  assert.deepEqual(plan.credentialRef, credentialRef); assert.deepEqual(input, before)
  assert.deepEqual(plan, prepareRequest(input, ctx)); assert.equal(plan.body.model, 'swe-2-1-medium')
  assert.equal(JSON.stringify(plan).includes(credential.secrets.sessionToken), false)
})

test('invalid input, injected endpoints, headers and raw credentials are refused', () => {
  for (const name of ['url', 'baseURL', 'headers', 'apiKey', 'authorization', 'sessionToken']) assert.throws(() => prepareRequest(request({ messages: request().input.messages, [name]: 'injected' }), ctx), { code: 'DEVIN_PARAMETER_DENIED' })
  for (const value of [{ messages: [] }, { messages: [{ role: 'tool', content: 'orphan', tool_call_id: 'unknown' }] }, { messages: request().input.messages, temperature: NaN }, { messages: request().input.messages, max_tokens: -1 }, { messages: request().input.messages, stop: ['unsupported'] }, { messages: request().input.messages, tool_choice: 'required' }]) assert.throws(() => prepareRequest(request(value), ctx), error => error.code.startsWith('DEVIN_'))
  assert.throws(() => prepareRequest({ ...request(), extensions: {} }, ctx), { code: 'DEVIN_CREDENTIAL_REFERENCE_REQUIRED' })
  assert.throws(() => prepareRequest(request(), { ...ctx, accountRef: { ...accountRef, accountId: 'other' } }), { code: 'DEVIN_ACCOUNT_SCOPE_MISMATCH' })
})

test('binary request carries metadata, source enum, sampling and instructions in first user prompt', () => {
  const plan = prepareRequest(request({ messages: [{ role: 'system', content: 'system instruction' }, { role: 'user', content: 'question' }], temperature: 0, max_tokens: 25 }), ctx)
  const encoded = encodeChat(plan.body, credential.secrets.sessionToken, 'windows')
  const wire = unwrap(encoded.bodyBytes), head = fields(wire).find(f => f.number === 1).data
  assert.equal(textField(head, 3), credential.secrets.sessionToken); assert.equal(textField(head, 5), 'windows')
  assert.equal(textField(wire, 21), 'swe-2-1-medium')
  assert.equal(fields(wire).find(f => f.number === 7).value, 5)
  const prompt = fields(wire).find(f => f.number === 3).data
  assert.match(textField(prompt, 3), /system instruction[\s\S]*question/)
  const sampling = fields(wire).find(f => f.number === 8).data
  assert.equal(fields(sampling).find(f => f.number === 2).value, 25)
  assert.equal(fields(sampling).find(f => f.number === 5).value, 0.000001)
})

test('large requests are gzip framed and advertise only request gzip encoding', () => {
  const plan = prepareRequest(request({ messages: [{ role: 'user', content: 'x'.repeat(9000) }] }), ctx)
  const encoded = encodeChat(plan.body, 'cog_test', 'linux')
  assert.equal(encoded.bodyBytes[0], 1); assert.equal(encoded.headers['connect-content-encoding'], 'gzip')
  assert.equal(textField(unwrap(encoded.bodyBytes), 21), 'swe-2-1-medium')
})

test('tools preserve calls and results, descriptions move to instructions, and interrupted calls settle', () => {
  const input = { messages: [{ role: 'user', content: 'ask' }, { role: 'assistant', content: '', tool_calls: [{ id: 'call_one', type: 'function', function: { name: 'lookup', arguments: '{"q":1}' } }, { id: 'call_two', type: 'function', function: { name: 'lookup', arguments: '{}' } }] }, { role: 'tool', tool_call_id: 'call_one', content: 'found' }, { role: 'user', content: 'continue' }], tools: [{ type: 'function', function: { name: 'lookup', description: 'Find a result', parameters: { type: 'object' } } }] }
  const wire = unwrap(encodeChat(prepareRequest(request(input), ctx).body, 'cog_test', 'windows').bodyBytes)
  const prompts = fields(wire).filter(f => f.number === 3).map(f => f.data)
  assert.match(textField(prompts[0], 3), /Find a result/)
  assert.ok(prompts.some(p => textField(p, 7) === 'call_one' && textField(p, 3) === 'found'))
  assert.ok(prompts.some(p => textField(p, 7) === 'call_two' && /interrupted/i.test(textField(p, 3))))
  assert.match(textField(fields(wire).find(f => f.number === 10).data, 2), /instructions/i)
})

test('unverified multimodal inputs are rejected rather than silently discarded', () => {
  assert.throws(() => prepareRequest(request({ messages: [{ role: 'user', content: [{ type: 'image_url', image_url: { url: 'https://private.invalid/a.png' } }] }] }), ctx), { code: 'DEVIN_TEXT_ONLY' })
})

test('model RPC uses unframed protobuf metadata and dynamic catalog preserves unknown capacities', () => {
  const wire = encodeModels('cog_model', 'linux')
  assert.equal(textField(fields(wire).find(f => f.number === 1).data, 3), 'cog_model')
  const rows = parseModels(message(modelConfig(), modelConfig('unknown-variant', false)), accountRef, 1000)
  for (const row of rows) assertContract('ModelDescriptor', row)
  assert.equal(rows[0].contextWindow, 262144); assert.equal(rows[0].maxOutput, 65536)
  assert.equal(rows[1].contextWindow, null); assert.equal(rows[1].maxOutput, null); assert.equal(rows[0].extensions.free, true)
  assert.throws(() => parseModels(new Uint8Array(), accountRef, 1), { code: 'DEVIN_EMPTY_MODEL_CATALOG' })
})

test('fragmented and gzip Connect replies preserve unicode, reasoning, usage and finish reason', async () => {
  const events = await collect(responseEvents(chunks(chatBytes()), undefined, gunzipSync))
  assert.equal(events.find(row => row.type === 'text').payload.text, '你好')
  assert.equal(events.find(row => row.type === 'reasoning').payload.text, 'thinking')
  assert.deepEqual(events.find(row => row.type === 'tokens').tokens, { input: 11, output: 5, cacheWrite: 2, cacheRead: 7 })
  assert.equal(events.at(-1).reason, 'length')
})

test('Connect tool fragments preserve upstream call identity and finish as tool_calls', async () => {
  const bytes = message(frame(blob(6, message(blob(1, 'Bash:0#opaque'), blob(2, 'lookup'), blob(3, '{"q":')))), frame(blob(6, blob(3, '1}'))), end())
  const events = await collect(responseEvents(chunks(bytes)))
  assert.equal(events[0].payload.id, 'Bash:0#opaque'); assert.equal(events[0].payload.name, 'lookup')
  assert.equal(events.filter(row => row.type === 'tool-call').map(row => row.payload.fragment).join(''), '{"q":1}')
  assert.equal(events.at(-1).reason, 'tool_calls')
})

test('Connect authentication quota context and unknown errors have sanitized stable codes', async () => {
  for (const [code, expected, http] of [['unauthenticated', 'DEVIN_AUTH_REJECTED', 401], ['resource_exhausted', 'DEVIN_USAGE_LIMIT', 429], ['invalid_argument', 'DEVIN_REQUEST_REJECTED', 400], ['unavailable', 'DEVIN_UPSTREAM_UNAVAILABLE', 503], ['internal', 'DEVIN_UPSTREAM_ERROR', 502]]) {
    await assert.rejects(collect(responseEvents(chunks(end({ error: { code, message: 'private cog_fixture_private' } })))), { code: expected, status: http })
  }
})

test('truncated frames, malformed protobuf, missing terminal and content-free replies fail closed', async () => {
  for (const bytes of [chatBytes().subarray(0, 8), frame(blob(3, 'partial')), message(frame(blob(7, vint(2, 3))), end()), message(frame(Buffer.from([26, 20, 1])), end())]) await assert.rejects(collect(responseEvents(chunks(bytes))), error => /^DEVIN_(?:STREAM|PROTOBUF|RESPONSE)_/.test(error.code))
})

test('terminal frame drains transport EOF before closing so host completion is not cancelled', async () => {
  let ended = false, cancelledEarly = false, index = 0
  const source = { [Symbol.asyncIterator]() { return { async next() { if (index++ === 0) return { value: chatBytes(), done: false }; ended = true; return { done: true } }, async return() { if (!ended) cancelledEarly = true; return { done: true } } } } }
  const events = await collect(responseEvents(source, undefined, gunzipSync))
  assert.equal(events.at(-1).type, 'finish'); assert.equal(ended, true); assert.equal(cancelledEarly, false)
})

test('AbortSignal interrupts a blocked stream read without waiting for another upstream byte', async () => {
  const stop = new AbortController(); let returned = 0
  const source = { [Symbol.asyncIterator]() { return { next: () => new Promise(() => {}), return() { returned++; return Promise.resolve({ done: true }) } } } }
  const pending = collect(responseEvents(source, stop.signal))
  stop.abort()
  await assert.rejects(pending, { code: 'DEVIN_CANCELLED' }); assert.equal(returned, 1)
})

test('usage reads planStatus daily weekly ACUs and dollars including exhausted omitted percentage', () => {
  const snapshot = usageOf(status, accountRef, 123)
  assertContract('UsageSnapshot', snapshot)
  assert.equal(snapshot.state, 'known'); assert.equal(snapshot.plan, 'Pro')
  assert.equal(snapshot.windows.find(w => w.id === 'daily').used, 25)
  assert.equal(snapshot.windows.find(w => w.id === 'weekly').remaining, 0)
  assert.equal(snapshot.windows.find(w => w.id === 'acus').used, 2)
  assert.equal(snapshot.windows.find(w => w.id === 'overage').remaining, 1.25)
})

test('unknown usage remains unknown and zero balance remains known', () => {
  const unknown = usageOf({ userStatus: {} }, accountRef, 1)
  assertContract('UsageSnapshot', unknown); assert.equal(unknown.state, 'unknown'); assert.equal(unknown.credits, null)
  const zero = usageOf({ userStatus: { planStatus: { overageBalanceMicros: '0' } } }, accountRef, 1)
  assert.equal(zero.windows[0].remaining, 0)
  assert.equal(errorOf(401, {}).code, 'DEVIN_AUTH_REJECTED'); assert.equal(errorOf(429, {}).code, 'DEVIN_USAGE_LIMIT')
})

test('host factory rejects each missing required private port with an explicit code', () => {
  assert.throws(() => createDevinHostServices(), { code: 'DEVIN_PRIVATE_CREDENTIAL_PORT_REQUIRED' })
  assert.throws(() => createDevinHostServices({ authPorts: { withCredential() {} } }), { code: 'DEVIN_BOOTSTRAP_PORT_REQUIRED' })
})

test('registration binds immutable artifact identity and declares Basic raw-token injection', async t => {
  const f = fixture(t)
  const registration = await createDevinProviderRegistration({ artifactDigest: 'b'.repeat(64), authPorts: f.authPorts })
  t.after(() => registration.close())
  assert.equal(registration.packageId, ID); assert.equal(registration.providerId, ID); assert.equal(registration.artifactDigest, 'b'.repeat(64))
  assert.deepEqual(registration.credentialBindings, [{ target: 'header', name: 'authorization', secret: 'sessionToken', prefix: 'Basic ' }])
  assert.equal(registration.requestProfiles['devin.chat'].origin, SERVER)
  await assert.rejects(createDevinProviderRegistration({ artifactDigest: 'bad', authPorts: f.authPorts }), { code: 'DEVIN_ARTIFACT_BINDING_REQUIRED' })
})

test('API key and session tokens validate account identity through host bootstrap only', async t => {
  const f = fixture(t)
  const result = await f.host.adapter.begin(authContext('api-key', { apiKey: credential.secrets.sessionToken }))
  assert.equal(result.state, 'completed'); assert.equal(result.credential.secrets.sessionToken, credential.secrets.sessionToken)
  assert.equal(result.label, 'fixture@example.invalid'); assert.equal(f.authCalls[0].plan.endpointId, 'devin.status')
  assert.equal(f.authCalls[0].plan.body.metadata.apiKey, credential.secrets.sessionToken)
  await assert.rejects(f.host.adapter.begin(authContext('api-key', { apiKey: 'bad\r\nkey' })), { code: 'DEVIN_CREDENTIAL_INVALID' })
  await assert.rejects(f.host.adapter.begin(authContext('api-key', { apiKey: 'cog_key', url: 'https://invalid.test' })), { code: 'DEVIN_AUTH_INPUT_INVALID' })
})

test('PKCE uses prepared loopback callback, nonce state and exact verifier in server exchange', async t => {
  const f = fixture(t); const result = await f.host.adapter.begin(authContext('browser'))
  assert.equal(result.state, 'completed')
  const prepared = f.authCalls.find(row => row.callbackPath), browser = f.authCalls.find(row => row.authorizationUrl), exchange = f.authCalls.find(row => row.plan?.endpointId === 'devin.exchange')
  assert.equal(prepared.callbackMethod, 'GET'); assert.equal(prepared.responseMode, 'text')
  const url = new URL(browser.authorizationUrl); assert.equal(url.origin + url.pathname, 'https://app.devin.ai/auth/cli/continue')
  assert.equal(url.searchParams.get('state'), nonce); assert.equal(url.searchParams.get('code_challenge_method'), 'S256')
  assert.equal(url.searchParams.get('code_challenge'), createHash('sha256').update(exchange.plan.body.code_verifier).digest('base64url'))
  assert.equal(exchange.plan.body.redirect_uri, browser.navigateUri)
  assert.equal(JSON.stringify(result).includes('private-fixture-code'), false)
})

test('PKCE rejects wrong state and unsafe callback before exchanging any code', async t => {
  const f = fixture(t, { authPorts: { authorizeLoopback: async () => ({ state: 'wrong', code: 'code' }) } })
  await assert.rejects(f.host.adapter.begin(authContext('browser')), { code: 'DEVIN_CALLBACK_REJECTED' })
  assert.equal(f.authCalls.some(row => row.plan?.endpointId === 'devin.exchange'), false)
  const bad = fixture(t, { authPorts: { prepareLoopback: async () => ({ navigateUri: 'https://evil.invalid/callback' }) } })
  await assert.rejects(bad.host.adapter.begin(authContext('browser')), { code: 'DEVIN_CALLBACK_URI_INVALID' })
})

test('model host caches by account credential revision and refreshes explicitly', async t => {
  const f = fixture(t)
  const first = await f.host.services.read.methods['models.list']({ accountRef }, f.context)
  assert.equal(first[0].upstreamId, 'swe-2-1-medium')
  await f.host.services.read.methods['models.list']({ accountRef }, f.context); assert.equal(f.calls.length, 1)
  await f.host.services.read.methods['models.refresh']({ accountRef }, f.context); assert.equal(f.calls.length, 2)
  assert.equal(f.calls[0].plan.url, SERVER + MODELS_PATH); assert.equal(f.calls[0].plan.headers['content-type'], 'application/proto')
  assert.equal(f.cancelled.length, 2)
})

test('usage host uses private JSON metadata and produces SDK snapshot', async t => {
  const f = fixture(t); const usage = await f.host.services.read.methods['usage.read']({ accountRef }, f.context)
  assertContract('UsageSnapshot', usage); assert.equal(usage.state, 'known')
  assert.equal(f.calls[0].plan.url, SERVER + STATUS_PATH)
  assert.equal(f.calls[0].plan.body.metadata.apiKey, credential.secrets.sessionToken)
})

test('host execution uses real wire bytes and produces ordered SDK events with no credentials', async t => {
  const f = fixture(t)
  const events = await collect(f.host.services.execute(request(), f.context))
  validateExecuteSequence(events)
  assert.equal(events.at(-1).type, 'finish'); assert.equal(events.at(-1).reason, 'length')
  assert.equal(events.find(e => e.type === 'usage').usage.windows.find(w => w.id === 'input_tokens').used, 20)
  assert.equal(JSON.stringify(events).includes(credential.secrets.sessionToken), false)
  assert.equal(f.calls.at(-1).plan.url, SERVER + CHAT_PATH); assert.ok(f.calls.at(-1).options.bodyBytes.length > 5)
  assert.equal(f.cancelled.length, 2)
})

test('host execution surfaces sanitized upstream errors and always releases its stream', async t => {
  const f = fixture(t); const original = f.context.transport.requestStream
  f.context.transport.requestStream = async (plan, options) => plan.url.endsWith(MODELS_PATH) ? original(plan, options) : { body: chunks(end({ error: { code: 'unauthenticated', message: credential.secrets.sessionToken } })), completion: Promise.resolve(), async cancel() { f.cancelled.push('chat') } }
  const events = await collect(f.host.services.execute(request(), f.context)); validateExecuteSequence(events)
  assert.equal(events.at(-1).error.code, 'DEVIN_AUTH_REJECTED'); assert.equal(JSON.stringify(events).includes(credential.secrets.sessionToken), false)
  assert.ok(f.cancelled.includes('chat'))
})

test('cancel and close abort pending calls and prevent subsequent reads', async t => {
  const f = fixture(t); await f.host.services.read.methods['models.list']({ accountRef }, f.context)
  const stop = new AbortController(); let cancelled = 0
  f.context.transport.requestStream = async (_plan, options) => ({ body: { [Symbol.asyncIterator]() { return { next: () => new Promise(() => {}), return: async () => ({ done: true }) } } }, completion: Promise.resolve(), async cancel() { cancelled++ } })
  const execution = collect(f.host.services.execute(request(), { ...f.context, signal: stop.signal }))
  setImmediate(() => stop.abort())
  const events = await execution; validateExecuteSequence(events); assert.equal(events.at(-1).type, 'cancelled'); assert.equal(cancelled, 1)
  await f.host.close()
  await assert.rejects(f.host.services.read.methods['models.list']({ accountRef }, f.context), { code: 'DEVIN_HOST_CLOSED' })
})
