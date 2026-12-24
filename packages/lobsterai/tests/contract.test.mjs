import rawAssert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import test, { after } from 'node:test'
import { fileURLToPath } from 'node:url'
import { spawnSync } from 'node:child_process'
import { assertContract, validateExecuteSequence } from '../../../sdk/index.mjs'

const ID = 'lobsterai', TITLE = 'LobsterAI', PREFIX = 'LOBSTERAI', URL_EXPECTED = 'https://lobsterai-server.youdao.com/api/proxy/v1/chat/completions', MODEL = 'deepseek-flash'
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

test('Youdao token validation and rotating refresh use endpoint-specific vault bindings', async () => {
  const seen = [], host = (await h()).createLobsterAIHostServices(ports({ authPorts: { bootstrapJson: async (raw, options) => {
    seen.push({ raw, options })
    if (raw.endpointId === 'lobsterai.models') return { code: 0, data: [{ modelId: 'deepseek-flash', accessible: true }] }
    return { code: 0, data: { accessToken: 'new-access', refreshToken: 'new-refresh' } }
  } } }))
  const value = await host.adapter.begin(auth('token', { input: { accessToken: 'pasted-access', refreshToken: 'pasted-refresh' } }))
  assert.equal(value.credential.secrets.accessToken, 'pasted-access'); assert.equal(seen[0].raw.query.keyfrom, 'magpie')
  assert.equal(seen[0].options.credential.secrets.accessToken, 'pasted-access')
  const next = await host.adapter.refresh({ accountRef, credential: value.credential })
  assert.equal(next.secrets.refreshToken, 'new-refresh'); assert.equal(next.secrets.accessToken, 'new-access')
  assert.equal(seen.at(-1).raw.body.keyfrom, 'magpie'); assert.equal(seen.at(-1).raw.body.version, '2026.11.16')
  assert.equal(seen.at(-1).raw.body.refreshToken, undefined); assert.equal(seen.at(-1).options.credential.secrets.refreshToken, 'pasted-refresh')
  assert.deepEqual(host.requestProfiles['lobsterai.refresh'].credentialBindings, [{ target: 'body', path: ['refreshToken'], secret: 'refreshToken' }]); await host.close()
})

test('Youdao browser hash-route login carries return_to and validates callback state before exchange', async () => {
  let authorization, exchanged
  const host = (await h()).createLobsterAIHostServices(ports({ authPorts: {
    prepareLoopback: async () => ({ navigateUri: 'http://127.0.0.1:34567/auth/callback' }),
    authorizeLoopback: async raw => { authorization = raw; return { state: raw.expectedState, code: 'code-issued' } },
    bootstrapJson: async (raw, options) => { exchanged = { raw, options }; return { code: 0, data: { accessToken: 'access-issued', refreshToken: 'refresh-issued' } } },
  } }))
  const done = await host.adapter.begin(auth('browser')); assert.equal(done.state, 'completed')
  const url = new URL(authorization.authorizationUrl), params = new URLSearchParams(url.hash.split('?')[1])
  assert.equal(url.origin, 'https://lobsterai.youdao.com'); assert.equal(params.get('source'), 'electron')
  assert.equal(params.get('state'), 'host-nonce-12345678901234567890')
  const redirect = new URL(params.get('redirect_uri')); assert.equal(redirect.pathname, '/auth/callback'); assert.ok(redirect.searchParams.get('return_to').includes('electronLogin=success'))
  assert.equal(exchanged.raw.body.authCode, undefined); assert.equal(exchanged.options.credential.secrets.authCode, 'code-issued'); await host.close()
  const refused = (await h()).createLobsterAIHostServices(ports({ authPorts: {
    prepareLoopback: async () => ({ navigateUri: 'http://127.0.0.1:34567/auth/callback' }), authorizeLoopback: async () => ({ state: 'wrong-state', code: 'code-issued' }), bootstrapJson: async () => { assert.fail('must not exchange wrong-state callbacks') },
  } }))
  await assert.rejects(refused.adapter.begin(auth('browser')), { code: 'LOBSTERAI_CALLBACK_REJECTED' }); await refused.close()
})

test('Youdao catalog omits inaccessible and virtual models without invented capabilities', async () => {
  const { modelsFromPayload } = await p()
  const rows = modelsFromPayload({ code: 0, data: [{ modelId: 'yd-fast' }, { modelId: 'yd-ultra' }, { modelId: 'private', accessible: false }, { modelId: 'new-model', modelName: 'New', contextWindow: 4096, supportsImage: true, supportsToolCalling: false }] }, accountRef)
  assert.equal(rows.length, 1); assert.equal(rows[0].id, 'lobsterai/new-model'); assert.equal(rows[0].contextWindow, 4096); assert.equal(rows[0].maxOutput, null)
  assert.equal(rows[0].tools, false); assert.deepEqual(rows[0].inputModalities, ['text'])
  assert.throws(() => modelsFromPayload({ code: 40101, message: 'private-message' }, accountRef), { code: 'LOBSTERAI_AUTH_REJECTED' })
  const host = (await h()).createLobsterAIHostServices(ports()), catalog = { code: 0, data: [{ modelId: 'new-model' }] }
  const found = await host.services.read.methods['models.list']({ accountRef }, call({ transport: { requestJson: async () => catalog } }))
  assert.equal(found[0].id, 'lobsterai/new-model'); await host.close()
})

test('Youdao Kimi K3 fixed sampling and modern thinking-level contract are distinct', async () => {
  const { prepareRequest } = await p()
  const kimi = prepareRequest(request({ modelId: 'lobsterai/kimi-k3', input: { messages: [{ role: 'user', content: 'hi' }], temperature: 0.7, top_p: 0.9, reasoning_effort: 'low', max_completion_tokens: 20 } }), call())
  assert.equal(kimi.body.reasoning_effort, 'max'); assert.equal(kimi.body.temperature, undefined); assert.equal(kimi.body.top_p, undefined); assert.equal(kimi.body.max_tokens, 20)
  const deepseek = prepareRequest(request({ input: { ...request().input, reasoning_effort: 'xhigh' } }), call())
  assert.deepEqual(deepseek.body.lobsterai_options, { version: 1, thinking: { level: 'max' } }); assert.equal(deepseek.body.reasoning_effort, undefined)
})

test('Youdao campaign balances and plan quota preserve missing used instead of zero', async () => {
  const { usageFromPayload } = await p()
  const quota = usageFromPayload({ code: 0, data: { monthlyCreditsLimit: 100, monthlyCreditsUsed: 12, planName: 'Standard' } }, accountRef, 1000000)
  assert.equal(quota.windows[0].used, 12); assert.equal(quota.windows[0].remaining, 88)
  const missing = usageFromPayload({ code: 0, data: { monthlyCreditsLimit: 100 } }, accountRef)
  assert.equal(missing.windows[0].used, null); assert.equal(missing.windows[0].remaining, null)
  const campaign = usageFromPayload({ code: 0, data: {} }, accountRef, 1000000, { code: 0, data: { totalCreditsRemaining: 9, creditItems: [{ creditsRemaining: 3, label: 'Daily check-in', expiresAt: '2026-12-01T00:00:00' }] } })
  assert.equal(campaign.windows[0].used, null); assert.equal(campaign.windows[0].remaining, 3); assert.equal(campaign.windows[0].resetsAt, Date.parse('2026-12-01T00:00:00+08:00'))
  assert.doesNotThrow(() => assertContract('UsageSnapshot', campaign))
  const host = (await h()).createLobsterAIHostServices(ports()), seen = []
  await host.services.read.methods['usage.read']({ accountRef }, call({ transport: { requestJson: async plan => { seen.push(plan.url); return { code: 0, data: {} } } } }))
  assert.deepEqual(seen, ['https://lobsterai-server.youdao.com/api/user/quota?keyfrom=magpie', 'https://lobsterai-server.youdao.com/api/user/profile-summary?keyfrom=magpie']); await host.close()
})

test('Youdao dynamic model cache is account/revision scoped and auth errors do not fall back to seeds', async () => {
  const host = (await h()).createLobsterAIHostServices(ports())
  await host.services.read.methods['models.list']({ accountRef }, call({ transport: { requestJson: async () => ({ code: 0, data: [{ modelId: 'new-model' }] }) } }))
  const context = call({ transport: { requestStream: async plan => { assert.equal(plan.body.model, 'new-model'); return { body: chunks(success()), completion: Promise.resolve(), cancel: async () => {} } } } })
  const valid = await collect(host.services.execute(request({ modelId: 'lobsterai/new-model' }), context)); assert.equal(valid.at(-1).type, 'finish')
  const denied = await collect(host.services.execute(request({ modelId: 'lobsterai/new-model' }), { ...context, credentialRef: { ...credentialRef, revision: 3 } }))
  assert.equal(denied.at(-1).error.code, 'LOBSTERAI_MODEL_UNSUPPORTED')
  await assert.rejects(host.services.read.methods['models.list']({ accountRef }, call({ transport: { requestJson: async () => ({ code: 40100 }) } })), { code: 'LOBSTERAI_AUTH_REJECTED' }); await host.close()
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

test('Youdao usage keeps partial quota on non-auth profile failure and sanitizes auth errors', async () => {
  const host = (await h()).createLobsterAIHostServices(ports()), quota = { code: 0, data: { monthlyCreditsLimit: 100, monthlyCreditsUsed: 12 } }
  const usage = transport => host.services.read.methods['usage.read']({ accountRef }, call({ transport }))
  for (const failure of [Object.assign(new Error('private-profile-detail'), { status: 503 }), { code: 500, message: 'private-profile-code' }]) {
    const partial = await usage({ requestJson: async plan => plan.url.includes('/api/user/quota') ? quota : (failure instanceof Error ? Promise.reject(failure) : failure) })
    assert.equal(partial.windows[0].remaining, 88); assert.equal(partial.windows[0].used, 12)
    assert.deepEqual(partial.extensions, { campaignBalance: 'unknown', profileRead: 'failed' })
    assert.equal(JSON.stringify(partial).includes('private-profile'), false); assert.doesNotThrow(() => assertContract('UsageSnapshot', partial))
  }
  for (const failingPath of ['/api/user/quota', '/api/user/profile-summary']) {
    const transport = { requestJson: async plan => {
      if (plan.url.includes(failingPath)) throw Object.assign(new Error('Bearer private-token'), { status: 401 })
      return quota
    } }
    await assert.rejects(usage(transport), error => error.code === 'LOBSTERAI_AUTH_REJECTED' && error.status === 401 && error.message === 'LOBSTERAI_AUTH_REJECTED' && !JSON.stringify(error).includes('private-token'))
  }
  await host.close()
})

test('Youdao CR-only SSE frames parse across byte splits without truncation', async () => {
  const { responseEvents } = await p(), rows = await collect(responseEvents(chunks(success().replaceAll('\n', '\r'), 1), { request: request() }))
  assert.equal(rows.find(row => row.type === 'text').payload.text, '你好'); assert.equal(rows.at(-1).type, 'finish'); assert.equal(rows.at(-1).reason, 'stop')
  assert.doesNotThrow(() => validateExecuteSequence(rows))
})

test('Youdao refresh without a refresh token fails closed as reauthentication required', async () => {
  let calls = 0
  const host = (await h()).createLobsterAIHostServices(ports({ authPorts: { bootstrapJson: async () => { calls++; return { code: 0, data: { accessToken: 'new' } } } } }))
  for (const credential of [{ secrets: {} }, { secrets: { refreshToken: '' } }, { secrets: { refreshToken: null } }, undefined]) {
    await assert.rejects(host.adapter.refresh({ accountRef, ...(credential === undefined ? {} : { credential }) }), { code: 'LOBSTERAI_REAUTH_REQUIRED' })
  }
  assert.equal(calls, 0); await host.close()
})

export { assert, p, h, m, accountRef, credentialRef, call, request, collect, chunks, frame, ports, auth }
