import rawAssert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import test, { after } from 'node:test'
import { fileURLToPath } from 'node:url'
import { spawnSync } from 'node:child_process'
import { assertContract, validateExecuteSequence } from '../../../sdk/index.mjs'

const ID = 'junie', TITLE = 'Junie', PREFIX = 'JUNIE', URL_EXPECTED = 'https://ingrazzio-cloud-prod.labs.jb.gg/v1/responses', MODEL = 'junie-lite'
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

test('JetBrains free allowance route uses exact license headers and Luna body semantics', async () => {
  const host = (await h()).createJunieHostServices(ports()), profile = host.requestProfiles['junie.responses']
  assert.equal(profile.staticHeaders['x-forced-license-free'], '2'); assert.equal(profile.staticHeaders['x-client-feature-id'], 'junie')
  assert.equal(profile.staticHeaders['grazie-agent'], '{"name":"junie:cli","version":"4171.6:4171.6"}')
  assert.equal(profile.staticHeaders['jetbrains-llm-context'], 'purpose=ISSUE_AGENT')
  const plan = (await p()).prepareRequest(request(), call())
  assert.equal(plan.body.store, false); assert.equal(plan.body.prompt_cache_retention, '24h'); assert.deepEqual(plan.body.text, { format: { type: 'text' } })
  assert.equal(plan.body.reasoning.effort, 'low'); assert.equal(plan.body.model, 'gpt-6-luna')
  assert.throws(() => (host.services.read.methods['models.list'])({ accountRef: { ...accountRef, accountId: 'foreign' } }, call()), { code: 'JUNIE_ACCOUNT_MISMATCH' })
  await host.close()
})

test('JetBrains refresh-token exchange prefers id_token and preserves a rotated refresh token', async () => {
  const seen = [], host = (await h()).createJunieHostServices(ports({ authPorts: { bootstrapJson: async (raw, options) => {
    seen.push({ raw, options }); return { access_token: 'userinfo-access', id_token: 'inference-id-token', refresh_token: 'rotated-refresh', expires_in: 3600 }
  } } }))
  const value = await host.adapter.begin(auth('refresh-token', { input: { refreshToken: 'original-refresh' } }))
  assert.equal(value.credential.secrets.accessToken, 'inference-id-token'); assert.equal(value.credential.secrets.refreshToken, 'rotated-refresh')
  assert.equal(seen[0].raw.body.client_id, 'junie-cli'); assert.equal(seen[0].raw.body.grant_type, 'refresh_token')
  assert.equal(seen[0].raw.body.refresh_token, undefined); assert.equal(seen[0].options.credential.secrets.refreshToken, 'original-refresh')
  const next = await host.adapter.refresh({ accountRef, credential: value.credential }); assert.equal(next.secrets.accessToken, 'inference-id-token')
  const signed = host.signers['junie-form']({ body: new TextEncoder().encode(JSON.stringify({ client_id: 'junie-cli', code: 'a+b' })) })
  assert.equal(new TextDecoder().decode(signed.body), 'client_id=junie-cli&code=a%2Bb'); await host.close()
})

test('refresh accepts camelCase token replies and missing refresh material fails as reauth', async () => {
  const host = (await h()).createJunieHostServices(ports({ authPorts: { bootstrapJson: async () => ({ idToken: 'camel-id', refreshToken: 'camel-refresh', expiresIn: 1800 }) } }))
  const value = await host.adapter.begin(auth('refresh-token', { input: { refreshToken: 'original-refresh' } }))
  assert.equal(value.credential.secrets.accessToken, 'camel-id'); assert.equal(value.credential.secrets.refreshToken, 'camel-refresh'); assert.equal(value.credential.expiresAt, 1000000 + 1800000)
  await assert.rejects(host.adapter.refresh({ accountRef, credential: { secrets: { accessToken: 'no-refresh' } } }), { code: 'JUNIE_REAUTH_REQUIRED' })
  await host.close()
})

test('PKCE runs only with host entropy and loopback ports, binds state, and uses public SHA vectors', async () => {
  const codec = await import('../codec.mjs')
  assert.equal(codec.sha256('abc'), 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad')
  assert.equal(codec.sha256(''), 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855')
  assert.equal(codec.base64Encode(new TextEncoder().encode('foobar')), 'Zm9vYmFy')
  const missing = (await h()).createJunieHostServices(ports())
  await assert.rejects(missing.adapter.begin(auth('browser')), { code: 'JUNIE_PKCE_PORT_REQUIRED' }); await missing.close()
  let authorize, tokenCall
  const host = (await h()).createJunieHostServices(ports({ randomBytes: () => new Uint8Array(32).fill(42), authPorts: {
    prepareLoopback: async () => ({ navigateUri: 'http://127.0.0.1:62345/' }),
    authorizeLoopback: async raw => { authorize = raw; return { state: raw.expectedState, code: 'authorized-code' } },
    bootstrapJson: async (raw, options) => { tokenCall = { raw, options }; return { id_token: 'issued-id', refresh_token: 'issued-refresh', expires_in: 3600 } },
  } }))
  const result = await host.adapter.begin(auth('browser')); assert.equal(result.state, 'completed')
  const url = new URL(authorize.authorizationUrl); assert.equal(url.origin, 'https://junie.jetbrains.com'); assert.equal(url.pathname, '/cli-auth')
  assert.equal(url.searchParams.get('client_id'), 'junie-cli'); assert.equal(url.searchParams.get('state'), 'host-nonce-12345678901234567890')
  assert.equal(url.searchParams.get('scope'), 'offline_access openid jb-authn-service')
  const verifier = tokenCall.options.credential.secrets.codeVerifier
  assert.equal(verifier.length, 43); assert.equal(url.searchParams.get('code_challenge'), codec.base64Encode(Uint8Array.from(codec.sha256(verifier).match(/../g), x => parseInt(x, 16))).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, ''))
  assert.equal(tokenCall.raw.body.code, undefined); assert.equal(tokenCall.raw.body.code_verifier, undefined); await host.close()
})

test('JetBrains balance-only usage is not percent used and service calls stay controlled', async () => {
  const { usageFromPayload } = await p()
  const value = usageFromPayload({ balanceLeft: 0, balanceUnit: 'GZL', licenseType: 'FREE', active: true }, accountRef, 1000000)
  assert.equal(value.state, 'known'); assert.equal(value.windows[0].remaining, 0); assert.equal(value.windows[0].used, null)
  assert.equal(value.plan, 'FREE'); assert.doesNotThrow(() => assertContract('UsageSnapshot', value))
  const host = (await h()).createJunieHostServices(ports()); let seen
  const result = await host.services.read.methods['usage.read']({ accountRef }, call({ transport: { requestJson: async plan => { seen = plan; return { balanceLeft: 9, balanceUnit: 'GZL' } } } }))
  assert.equal(seen.url, 'https://ingrazzio-cloud-prod.labs.jb.gg/auth/test'); assert.equal(result.windows[0].remaining, 9)
  for (const raw of ['UPDATE_REQUIRED', 'NO_LICENSE']) {
    const failure = await collect((await p()).responseEvents(chunks(frame({ type: 'error', error: { code: raw } })), { request: request() }))
    assert.equal(failure.at(-1).error.code, raw === 'UPDATE_REQUIRED' ? 'JUNIE_CLIENT_UPDATE_REQUIRED' : 'JUNIE_LICENSE_REQUIRED')
  }
  await host.close()
})

test('usage HTTP failures are classified without leaking response bodies', async () => {
  for (const [status, code] of [[401, 'JUNIE_AUTH_REJECTED'], [429, 'JUNIE_USAGE_LIMIT']]) {
    const host = (await h()).createJunieHostServices(ports())
    await assert.rejects(host.services.read.methods['usage.read']({ accountRef }, call({ transport: { requestJson: async () => ({ status, body: { error: { code: 'secret-code' } } }) } })), error => error.code === code && !JSON.stringify(error).includes('secret-code'))
    await assert.rejects(host.services.read.methods['usage.read']({ accountRef }, call({ transport: { requestJson: async () => { throw Object.assign(new Error('secret-detail'), { status }) } } })), error => error.code === code && !JSON.stringify(error).includes('secret-detail'))
    await host.close()
  }
})

test('JetBrains rejects state confusion and invalid_grant without exposing vendor details', async () => {
  let calls = 0
  const host = (await h()).createJunieHostServices(ports({ randomBytes: () => new Uint8Array(32).fill(1), authPorts: {
    prepareLoopback: async () => ({ navigateUri: 'http://127.0.0.1:62345/' }), authorizeLoopback: async () => ({ state: 'foreign-state', code: 'bad-code' }),
    bootstrapJson: async () => { calls++; return { error: 'invalid_grant', error_description: 'secret-detail' } },
  } }))
  await assert.rejects(host.adapter.begin(auth('browser')), { code: 'JUNIE_CALLBACK_REJECTED' }); assert.equal(calls, 0)
  await assert.rejects(host.adapter.begin(auth('refresh-token', { input: { refreshToken: 'bad-refresh' } })), error => { assert.equal(error.code, 'JUNIE_AUTH_REJECTED'); assert.equal(error.message.includes('secret-detail'), false); return true })
  await host.close()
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

export { assert, p, h, m, accountRef, credentialRef, call, request, collect, chunks, frame, ports, auth }
