import rawAssert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import vm from 'node:vm'
import test, { after } from 'node:test'
import { fileURLToPath } from 'node:url'
import { assertContract, validateExecuteSequence } from '../../../sdk/index.mjs'

let assertions = 0
const assert = new Proxy(rawAssert, { get(target, key) { const value = target[key]; return typeof value === 'function' ? (...args) => { assertions++; return value(...args) } : value } })
after(() => console.log(`opendesign actualAssertions ${assertions}`))
const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)))
const read = name => JSON.parse(fs.readFileSync(path.join(root, name), 'utf8'))
const protocol = () => import('../protocol.mjs')
const hostModule = () => import('../host.mjs')
const main = () => import('../main.mjs')
const accountRef = { packageId: 'opendesign', providerId: 'opendesign', accountId: 'account-1' }
const credentialRef = { id: 'private-vault-reference', revision: 2 }
const call = overrides => ({ accountRef: structuredClone(accountRef), credentialRef, expectedRevision: 2, ...overrides })
const request = (kind = 'chat', input = {}) => ({ requestId: 'request-1', accountRef: structuredClone(accountRef), kind, modelId: 'opendesign/deepseek-v4-flash', input: { ...(kind === 'responses' ? { input: 'hello' } : { messages: [{ role: 'user', content: 'hello' }] }), ...(kind === 'messages' ? { max_tokens: 512 } : {}), ...input } })
const collect = async source => { const result = []; for await (const item of source) result.push(item); return result }
const frame = value => `data: ${typeof value === 'string' ? value : JSON.stringify(value)}\r\n\r\n`
async function* chunks(text, width = 7) { const bytes = new TextEncoder().encode(text); for (let i = 0; i < bytes.length; i += width) yield bytes.slice(i, i + width) }
const parsed = async (kind, text, options = {}) => (await protocol()).responseEvents(chunks(text), { request: request(kind), ...options })
const authContext = (method = 'device', overrides = {}) => ({ packageId: 'opendesign', providerId: 'opendesign', transactionId: 'transaction-1', nonce: 'nonce-for-fixture-123456789', method: { id: method }, input: {}, ...overrides })
const ports = overrides => ({ authPorts: { bootstrapJson: async () => ({}), withCredential: async (_ref, operation) => operation({ credential: { secrets: { runtimeKey: 'sk-amr-fixture', controlKey: 'vela_ctrl_fixture' } } }) }, hostname: () => 'fixture-host', clock: () => 1000000, ...overrides })

 test('manifest and build list close over the exact API3 package files', () => {
  assert.ok(fs.existsSync(path.join(root, 'ofm-plugin.json')))
  const manifest = read('ofm-plugin.json'), build = read('ofm-build.json')
  assert.doesNotThrow(() => assertContract('ManifestV3', manifest))
  assert.equal(manifest.id, 'opendesign'); assert.equal(manifest.version, '0.1.0'); assert.equal(manifest.kind, 'provider')
  assert.equal(manifest.providerApi, 3); assert.equal(manifest.license, 'MIT')
  const files = fs.readdirSync(root, { recursive: true }).filter(name => fs.statSync(path.join(root, name)).isFile()).map(name => name.replaceAll('\\', '/')).sort()
  assert.deepEqual([...build.files].sort(), files); assert.deepEqual(manifest.files, build.files)
  assert.ok(build.files.includes('tests/contract.test.mjs')); assert.deepEqual(build.licenseFiles, ['LICENSE']); assert.deepEqual(build.noticeFiles, ['NOTICE.md'])
})

test('factory rejects package, version and contract confusion', async () => {
  const { createPlugin } = await main(), context = { contract: 'ofm-provider-api/3', packageId: 'opendesign', version: '0.1.0' }
  for (const bad of [{ packageId: 'other' }, { version: '0.1.14' }, { contract: 'untrusted' }]) await assert.rejects(createPlugin({ ...context, ...bad }), { code: 'OPENDESIGN_FACTORY_IDENTITY' })
  const plugin = await createPlugin(context)
  assert.equal(typeof plugin.providers.opendesign['request.prepare'], 'function')
  const legacyLoader = await createPlugin({ ...context, contract: 'ofm-native-mechanism/1' })
  assert.equal(legacyLoader.providers.opendesign.describe().packageId, 'opendesign')
  for (const file of ['main.mjs', 'host.mjs', 'protocol.mjs']) assert.equal(/(?:from\s*|import\s*\()['"]node:/.test(fs.readFileSync(path.join(root, file), 'utf8')), false, 'sandbox entry graph must not import host builtins')
})

test('descriptor and all seed models match manifest without invented tool support', async () => {
  const { descriptor, models } = await protocol(), { createPlugin } = await main()
  const plugin = await createPlugin({ contract: 'ofm-provider-api/3', packageId: 'opendesign', version: '0.1.0' })
  assert.deepEqual(descriptor, read('ofm-plugin.json').contributes.providers[0]); assert.deepEqual(descriptor.models, models)
  assert.deepEqual(plugin.providers.opendesign.describe().providers, [descriptor]); assert.equal(models.length, 12)
  assert.equal(models.find(row => row.upstreamId === 'deepseek-v4-pro').wire, 'openai-responses')
  assert.equal(models.find(row => row.upstreamId === 'glm-5.3-flash').wire, 'anthropic-messages')
  assert.equal(models.find(row => row.upstreamId === 'glm-5.3-flash').maxOutput, 131072)
  for (const model of models) { assert.doesNotThrow(() => assertContract('ModelDescriptor', model)); assert.equal(model.tools, false) }
  descriptor.models[0].name = 'mutated'
  assert.notEqual(plugin.providers.opendesign.describe().providers[0].models[0].name, 'mutated')
  descriptor.models[0].name = models[0].name
})

test('request preparation is pure and chooses each native API endpoint', async () => {
  const { prepareRequest } = await protocol()
  const crossRealm = vm.runInNewContext('(' + JSON.stringify(request()) + ')')
  assert.equal(prepareRequest(crossRealm, call()).body.model, 'deepseek-v4-flash')
  for (const [kind, suffix, wire] of [['chat', 'chat/completions', 'openai-chat'], ['responses', 'responses', 'openai-responses'], ['messages', 'messages', 'anthropic-messages']]) {
    const input = request(kind), before = structuredClone(input), plan = prepareRequest(input, call())
    assert.equal(plan.url, `https://amr-link.open-design.ai/v1/${suffix}`); assert.equal(plan.method, 'POST'); assert.equal(plan.transport, 'sse')
    assert.equal(plan.responseProtocol, wire); assert.equal(plan.body.model, 'deepseek-v4-flash'); assert.equal(plan.body.stream, true)
    assert.deepEqual(plan.credentialRef, credentialRef); assert.deepEqual(input, before)
    assert.doesNotThrow(() => assertContract('PreparedRequest', plan)); assert.equal(plan.headers, undefined)
  }
})

test('request rejection covers account, model, operation and malformed body boundaries', async () => {
  const { prepareRequest } = await protocol()
  for (const [bad, context, code] of [
    [{ ...request(), accountRef: { ...accountRef, providerId: 'other' } }, call(), 'OPENDESIGN_ACCOUNT_SCOPE'],
    [request(), call({ accountRef: { ...accountRef, accountId: 'another' } }), 'OPENDESIGN_ACCOUNT_MISMATCH'],
    [{ ...request(), modelId: '../secrets' }, call(), 'OPENDESIGN_MODEL_INVALID'],
    [{ ...request(), kind: 'embedding' }, call(), 'OPENDESIGN_OPERATION_UNSUPPORTED'],
    [request('chat', { messages: [] }), call(), 'OPENDESIGN_INPUT_INVALID'],
    [request('messages', { max_tokens: 0 }), call(), 'OPENDESIGN_INPUT_INVALID'],
    [request(), call({ credentialRef: undefined }), 'OPENDESIGN_CREDENTIAL_REF_REQUIRED'],
  ]) assert.throws(() => prepareRequest(bad, context), { code })
})

test('untrusted parameters cannot inject destination, authentication or tools', async () => {
  const { prepareRequest } = await protocol()
  for (const key of ['url', 'baseURL', 'headers', 'apiKey', 'authorization', 'credentialRef', '__proto__', 'tools', 'tool_choice']) {
    const input = JSON.parse(JSON.stringify(request().input)); Object.defineProperty(input, key, { value: 'injected', enumerable: true })
    assert.throws(() => prepareRequest({ ...request(), input }, call()), { code: 'OPENDESIGN_PARAMETER_DENIED' })
  }
  assert.throws(() => prepareRequest(request('chat', { temperature: Infinity }), call()), { code: 'OPENDESIGN_INPUT_INVALID' })
})

test('dynamic catalog preserves source facts but never substitutes guessed capacity', async () => {
  const { modelsFromCatalog } = await protocol()
  const result = modelsFromCatalog({ data: [{ id: 'new-model', metadata: {}, architecture: { input_modalities: ['text'] } }, { id: 'glm-5.3-flash', metadata: { context_limit: 1048000, context_budget: 232000 } }] }, accountRef, 1000000)
  assert.equal(result[0].contextWindow, null); assert.equal(result[0].maxOutput, null); assert.equal(result[0].tools, false)
  assert.deepEqual(result[0].accountRef, accountRef); assert.equal(result[1].maxOutput, 131072)
  assert.throws(() => modelsFromCatalog({ data: [] }, accountRef, 0), { code: 'OPENDESIGN_CATALOG_EMPTY' })
  assert.throws(() => modelsFromCatalog({ data: [{ id: '../bad' }] }, accountRef, 0), { code: 'OPENDESIGN_MODEL_INVALID' })
})

test('chat stream handles byte-split UTF8, reasoning, usage and one terminal event', async () => {
  const stream = frame({ choices: [{ delta: { reasoning_content: 'reason' } }] }) + frame({ choices: [{ delta: { content: '你好' }, finish_reason: 'stop' }], usage: { prompt_tokens: 5, completion_tokens: 2 } }) + frame('[DONE]')
  const events = await collect(await parsed('chat', stream))
  assert.deepEqual(events.map(row => row.type), ['start', 'reasoning', 'text', 'usage', 'finish'])
  assert.equal(events[2].payload.text, '你好'); assert.equal(events[3].usage.windows.find(row => row.id === 'input_tokens').used, 5)
  assert.doesNotThrow(() => validateExecuteSequence(events)); for (const event of events) assert.doesNotThrow(() => assertContract('ExecuteEvent', event))
})

test('Responses stream retains reasoning, text and authoritative completion usage', async () => {
  const stream = frame({ type: 'response.reasoning_summary_text.delta', delta: 'reason' }) + frame({ type: 'response.output_text.delta', delta: 'answer' }) + frame({ type: 'response.completed', response: { status: 'completed', usage: { input_tokens: 3, output_tokens: 8 } } })
  const events = await collect(await parsed('responses', stream))
  assert.deepEqual(events.map(row => row.type), ['start', 'reasoning', 'text', 'usage', 'finish']); assert.equal(events.at(-1).reason, 'stop')
  assert.doesNotThrow(() => validateExecuteSequence(events))
})

test('Anthropic stream distinguishes AMR plain thinking from genuine encrypted blocks', async () => {
  const stream = frame({ type: 'message_start', message: { usage: { input_tokens: 4 } } }) + frame({ type: 'content_block_start', index: 0, content_block: { type: 'redacted_thinking', thinking: 'plain', signature: 'initial' } }) + frame({ type: 'content_block_delta', index: 0, delta: { type: 'signature_delta', signature: 'signed' } }) + frame({ type: 'content_block_start', index: 1, content_block: { type: 'redacted_thinking', data: 'encrypted-data' } }) + frame({ type: 'content_block_delta', index: 2, delta: { type: 'text_delta', text: 'answer' } }) + frame({ type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 6 } }) + frame({ type: 'message_stop' })
  const events = await collect(await parsed('messages', stream))
  assert.equal(events.find(row => row.type === 'reasoning' && row.payload.text === 'plain').payload.blockType, 'thinking')
  assert.equal(events.find(row => row.payload?.signature === 'signed').payload.index, 0)
  assert.equal(events.find(row => row.payload?.data === 'encrypted-data').payload.blockType, 'redacted_thinking')
  assert.equal(events.find(row => row.type === 'usage').usage.windows.find(row => row.id === 'input_tokens').used, 4)
  assert.doesNotThrow(() => validateExecuteSequence(events))
})

test('error events are classified without leaking upstream diagnostics or fake finish', async () => {
  for (const kind of ['chat', 'responses', 'messages']) {
    const events = await collect(await parsed(kind, frame({ type: 'error', error: { status: 401, message: 'secret-do-not-echo', code: 'invalid_api_key' } })))
    assert.deepEqual(events.map(row => row.type), ['start', 'error']); assert.equal(events.at(-1).error.code, 'OPENDESIGN_AUTH_REJECTED')
    assert.equal(JSON.stringify(events).includes('secret-do-not-echo'), false); assert.doesNotThrow(() => validateExecuteSequence(events))
  }
})

test('malformed, truncated, oversized and post-terminal frames cannot succeed', async () => {
  for (const text of ['data: {bad}\n\n', frame({ choices: [{ delta: { content: 'partial' } }] }), 'data: ' + 'x'.repeat(1048577)]) {
    const events = await collect(await parsed('chat', text)); assert.equal(events.at(-1).type, 'error'); assert.equal(events.filter(row => row.type === 'finish').length, 0)
  }
  const events = await collect(await parsed('chat', frame('[DONE]') + frame({ choices: [{ delta: { content: 'after' } }] })))
  assert.equal(events.some(row => row.type === 'text'), false); assert.equal(events.at(-1).type, 'finish')
})

test('pre-aborted and mid-stream cancellation close input and emit cancelled', async () => {
  const { responseEvents } = await protocol(), cancelled = new AbortController(); cancelled.abort()
  const events = await collect(responseEvents(chunks(''), { request: request(), signal: cancelled.signal }))
  assert.deepEqual(events.map(row => row.type), ['start', 'cancelled'])
  const controller = new AbortController(); let returned = false
  const source = { [Symbol.asyncIterator]() { return this }, next() { return new Promise(() => {}) }, return() { returned = true; return Promise.resolve({ done: true }) } }
  const iterator = responseEvents(source, { request: request(), signal: controller.signal })
  assert.equal((await iterator.next()).value.type, 'start')
  const pending = iterator.next(); controller.abort(); const result = await pending
  assert.equal(result.value.type, 'cancelled'); await iterator.return(); assert.equal(returned, true)
})

test('usage parsing preserves missing values, real credit windows and USD balance', async () => {
  const { usageFromBilling } = await protocol()
  const result = usageFromBilling({ balanceUsd: '12.5', codingPlan: { eligible: true, windows: [{ durationSeconds: 18000, usedCredits: 30, limitCredits: 100, resetsAt: '2026-12-01T00:00:00Z' }, { durationSeconds: 604800, usedCredits: 200, limitCredits: 1000 }] } }, { membershipTier: 'pro' }, accountRef, 1000000)
  assert.equal(result.state, 'known'); assert.equal(result.windows.find(row => row.id === 'allowance-18000').remaining, 70)
  assert.equal(result.windows.find(row => row.id === 'wallet').remaining, 12.5); assert.equal(result.plan, 'pro')
  assert.doesNotThrow(() => assertContract('UsageSnapshot', result))
  const unknown = usageFromBilling({}, {}, accountRef, 0)
  assert.equal(unknown.state, 'unknown'); assert.equal(unknown.credits, null); assert.deepEqual(unknown.windows, [])
})

test('host factory requires declared authentication ports and artifact binding', async () => {
  const { createOpenDesignHostServices } = await hostModule(), { createOpenDesignProviderRegistration } = await main()
  assert.throws(() => createOpenDesignHostServices(), { code: 'OPENDESIGN_BOOTSTRAP_PORT_REQUIRED' })
  assert.throws(() => createOpenDesignHostServices({ authPorts: { bootstrapJson() {} } }), { code: 'OPENDESIGN_PRIVATE_CREDENTIAL_PORT_REQUIRED' })
  assert.throws(() => createOpenDesignProviderRegistration({ artifactDigest: 'bad' }), { code: 'OPENDESIGN_ARTIFACT_BINDING_REQUIRED' })
  const registration = createOpenDesignProviderRegistration({ artifactDigest: 'a'.repeat(64), ...ports() })
  assert.equal(registration.packageId, 'opendesign'); assert.equal(registration.providerId, 'opendesign'); assert.equal(registration.artifactDigest, 'a'.repeat(64))
  assert.equal(registration.integrationStatus.realUpstream, 'NOT_RUN'); await registration.close()
})

test('endpoint policies isolate runtime, control and device-secret credentials', async () => {
  const host = (await hostModule()).createOpenDesignHostServices(ports()), p = host.requestProfiles
  assert.deepEqual(p['opendesign.chat'].credentialBindings, [{ target: 'header', name: 'authorization', secret: 'runtimeKey', prefix: 'Bearer ' }])
  assert.deepEqual(p['opendesign.messages'].credentialBindings, [{ target: 'header', name: 'x-api-key', secret: 'runtimeKey' }])
  assert.equal(p['opendesign.messages'].staticHeaders['anthropic-version'], '2023-06-01')
  assert.equal(p['opendesign.workspace'].credentialBindings[0].secret, 'controlKey')
  assert.equal(p['opendesign.poll'].credentialBindings[0].target, 'body'); assert.deepEqual(p['opendesign.poll'].credentialBindings[0].path, ['deviceSecret'])
  assert.equal(p['opendesign.device'].credentialBindings.length, 0); await host.close()
})

test('API-key import stores only a runtime key and rejects control-only credentials', async () => {
  const host = (await hostModule()).createOpenDesignHostServices(ports())
  const value = await host.adapter.begin(authContext('api-key', { input: { key: 'sk-amr-fixture' } }))
  assert.equal(value.state, 'completed'); assert.deepEqual(value.credential.secrets, { runtimeKey: 'sk-amr-fixture' })
  for (const input of [{ key: 'vela_ctrl_wrong-plane' }, { key: 'bad\nheader' }, { key: 'sk-amr-fixture', url: 'https://evil.test' }]) await assert.rejects(host.adapter.begin(authContext('api-key', { input })), { code: 'OPENDESIGN_AUTH_INPUT_INVALID' })
  await assert.rejects(host.adapter.begin(authContext('api-key', { packageId: 'other', input: { key: 'x' } })), { code: 'OPENDESIGN_AUTH_SCOPE' }); await host.close()
})

test('device authorization binds private state, polls once per interval and returns two keys', async () => {
  const requests = []; let now = 1000000, polls = 0
  const host = (await hostModule()).createOpenDesignHostServices(ports({ clock: () => now, authPorts: { ...ports().authPorts, bootstrapJson: async (raw, options) => {
    requests.push({ raw, options })
    if (raw.endpointId === 'opendesign.device') return { deviceId: 'device-1', deviceSecret: 'private-secret', activationUrl: 'https://open-design.ai/cloud/cli/activate?code=ABC', userCode: 'ABC', pollIntervalSeconds: 2, expiresAt: new Date(now + 600000).toISOString() }
    return ++polls === 1 ? { status: 200, body: { status: 'pending' } } : { status: 200, body: { runtimeKey: 'sk-amr-issued', controlKey: 'vela_ctrl_issued', user: { email: 'fixture@example.test' } } }
  } } }))
  const initial = await host.adapter.begin(authContext()); assert.equal(initial.state, 'waiting'); assert.equal(initial.presentation.userCode, 'ABC')
  assert.equal(JSON.stringify(initial.presentation).includes('private-secret'), false); assert.deepEqual(requests[0].raw.body, { cliVersion: '0.1.4', host: 'fixture-host', profile: 'prod' })
  const context = authContext('device', { privateState: initial.privateState })
  await host.adapter.step(context); assert.equal(polls, 0); now += 2000
  const waiting = await host.adapter.step(context); assert.equal(waiting.state, 'waiting'); assert.equal(polls, 1)
  assert.deepEqual(requests[1].raw.pathParams, { deviceId: 'device-1' }); assert.equal(requests[1].raw.body, undefined)
  assert.equal(requests[1].options.credential.secrets.deviceSecret, 'private-secret')
  now += 2000; const done = await host.adapter.step(authContext('device', { privateState: waiting.privateState }))
  assert.deepEqual(done.credential.secrets, { runtimeKey: 'sk-amr-issued', controlKey: 'vela_ctrl_issued' }); assert.equal(done.state, 'completed')
  await assert.rejects(host.adapter.step({ ...context, nonce: 'different-valid-nonce-123456789' }), { code: 'OPENDESIGN_AUTH_TRANSACTION_MISMATCH' }); await host.close()
})

test('device login refuses malicious activation URLs, expiry and terminal rejection', async () => {
  const make = (start, poll = {}) => (hostModule()).then(({ createOpenDesignHostServices }) => createOpenDesignHostServices(ports({ authPorts: { ...ports().authPorts, bootstrapJson: async raw => raw.endpointId === 'opendesign.device' ? start : poll } })))
  const initial = { deviceId: 'device-1', deviceSecret: 'private', activationUrl: 'https://evil.test/activate', expiresAt: new Date(1001000).toISOString() }
  const unnamed = (await hostModule()).createOpenDesignHostServices(ports({ hostname: undefined }))
  await assert.rejects(unnamed.adapter.begin(authContext()), { code: 'OPENDESIGN_HOSTNAME_REQUIRED' }); await unnamed.close()
  let named
  const configured = (await hostModule()).createOpenDesignHostServices(ports({ hostname: undefined, configuration: { deviceHost: 'explicit-device' }, authPorts: { ...ports().authPorts, bootstrapJson: async raw => { named = raw.body.host; return { ...initial, activationUrl: 'https://open-design.ai/cloud/cli/activate' } } } }))
  assert.equal((await configured.adapter.begin(authContext())).state, 'waiting'); assert.equal(named, 'explicit-device'); await configured.close()
  const malicious = await make(initial); await assert.rejects(malicious.adapter.begin(authContext()), { code: 'OPENDESIGN_ACTIVATION_URL_DENIED' }); await malicious.close()
  const expired = await make({ ...initial, activationUrl: 'https://open-design.ai/cloud/cli/activate', expiresAt: new Date(1).toISOString() })
  await assert.rejects(expired.adapter.begin(authContext()), { code: 'OPENDESIGN_DEVICE_EXPIRED' }); await expired.close()
  const refused = await make({ ...initial, activationUrl: 'https://open-design.ai/cloud/cli/activate', pollIntervalSeconds: 1 }, { status: 401, body: { error: 'invalid_device_secret' } })
  const state = await refused.adapter.begin(authContext()); state.privateState.nextPollAt = 0
  await assert.rejects(refused.adapter.step(authContext('device', { privateState: state.privateState })), { code: 'OPENDESIGN_DEVICE_REJECTED' }); await refused.close()
})

test('host model discovery is account-bound and does not fall back on auth failure', async () => {
  const host = (await hostModule()).createOpenDesignHostServices(ports()), seen = []
  const context = call({ transport: { requestJson: async plan => { seen.push(plan); return { data: [{ id: 'new-model', metadata: { context_limit: 4096 } }] } } } })
  const rows = await host.services.read.methods['models.list']({ accountRef }, context)
  assert.equal(rows[0].id, 'opendesign/new-model'); assert.equal(seen[0].url, 'https://amr-link.open-design.ai/v1/models'); assert.deepEqual(seen[0].credentialRef, credentialRef)
  await assert.rejects(host.services.read.methods['models.list']({ accountRef }, call({ transport: { requestJson: async () => { throw Object.assign(new Error('private-detail'), { status: 401 }) } } })), { code: 'OPENDESIGN_AUTH_REJECTED' })
  await host.close()
})

test('host usage reads workspace, preflight and summary without exposing control keys', async () => {
  const host = (await hostModule()).createOpenDesignHostServices(ports()), seen = []
  const result = await host.services.read.methods['usage.read']({ accountRef }, call({ transport: { requestJson: async plan => {
    seen.push(plan); return plan.url.endsWith('/current') ? { activeWorkspaceId: 'workspace-1' } : plan.url.endsWith('/preflight') ? { balanceUsd: 7 } : { membershipTier: 'plus' }
  } } }))
  assert.equal(result.plan, 'plus'); assert.equal(result.windows[0].remaining, 7)
  assert.deepEqual(seen.map(row => row.url), ['https://amr-api.open-design.ai/api/v1/workspaces/current', 'https://amr-api.open-design.ai/api/v1/workspaces/workspace-1/billing/preflight', 'https://amr-api.open-design.ai/api/v1/billing/summary'])
  assert.equal(JSON.stringify(seen).includes('vela_ctrl_'), false); await host.close()
})

test('runtime-only accounts report allowance unknown and summary failure stays partial', async () => {
  const { createOpenDesignHostServices } = await hostModule()
  const host = createOpenDesignHostServices(ports({ authPorts: { ...ports().authPorts, withCredential: async (_ref, fn) => fn({ credential: { secrets: { runtimeKey: 'sk-amr-fixture' } } }) } }))
  const result = await host.services.read.methods['usage.read']({ accountRef }, call())
  assert.equal(result.state, 'unknown'); assert.equal(result.extensions.reason, 'control-key-required'); await host.close()
  const partial = createOpenDesignHostServices(ports())
  const snapshot = await partial.services.read.methods['usage.read']({ accountRef }, call({ transport: { requestJson: async plan => {
    if (plan.url.endsWith('/current')) return { workspaceId: 'workspace-1' }
    if (plan.url.endsWith('/preflight')) return { balanceUsd: 1 }
    throw Object.assign(new Error('never expose'), { status: 503 })
  } } }))
  assert.equal(snapshot.state, 'error'); assert.equal(snapshot.windows[0].remaining, 1); assert.equal(snapshot.error.code, 'OPENDESIGN_USAGE_PARTIAL'); await partial.close()
})

test('host execution uses controlled stream port, validates entitlement and closes transport', async () => {
  const host = (await hostModule()).createOpenDesignHostServices(ports()); let cancelled = 0, sent
  const context = call({ transport: { requestJson: async () => ({ data: [{ id: 'deepseek-v4-flash' }] }), requestStream: async plan => {
    sent = plan; return { body: chunks(frame({ choices: [{ delta: { content: 'answer' }, finish_reason: 'stop' }] }) + frame('[DONE]')), completion: Promise.resolve(), cancel: async () => { cancelled++ } }
  } } })
  const events = await collect(host.services.execute(request(), context))
  assert.equal(sent.url, 'https://amr-link.open-design.ai/v1/chat/completions'); assert.deepEqual(sent.credentialRef, credentialRef)
  assert.equal(events.at(-1).type, 'finish'); assert.equal(cancelled, 1); assert.doesNotThrow(() => validateExecuteSequence(events))
  const denied = await collect(host.services.execute({ ...request(), modelId: 'opendesign/not-entitled' }, context))
  assert.equal(denied.at(-1).error.code, 'OPENDESIGN_MODEL_UNAVAILABLE'); await host.close()
})

test('host never emits success if transport completion fails after protocol finish', { timeout: 3000 }, async () => {
  const host = (await hostModule()).createOpenDesignHostServices(ports())
  const context = call({ transport: { requestJson: async () => ({ data: [{ id: 'deepseek-v4-flash' }] }), requestStream: async () => ({ body: chunks(frame('[DONE]')), completion: Promise.resolve().then(() => { throw Object.assign(new Error('private'), { status: 503 }) }), cancel: async () => {} }) } })
  const events = await collect(host.services.execute(request(), context)); assert.equal(events.at(-1).type, 'error'); assert.equal(events.some(row => row.type === 'finish'), false)
  await host.close()
  const pendingHost = (await hostModule()).createOpenDesignHostServices(ports()), abort = new AbortController()
  let drained; const protocolDone = new Promise(resolve => { drained = resolve })
  const pendingContext = call({ signal: abort.signal, transport: { requestJson: async () => ({ data: [{ id: 'deepseek-v4-flash' }] }), requestStream: async () => ({ body: (async function* () { try { yield new TextEncoder().encode(frame('[DONE]')) } finally { drained() } })(), completion: new Promise(() => {}), cancel: async () => {} }) } })
  const running = collect(pendingHost.services.execute(request(), pendingContext)); await protocolDone
  await new Promise(resolve => setImmediate(resolve)); abort.abort()
  const cancelled = await running; assert.equal(cancelled.at(-1).type, 'cancelled'); assert.equal(cancelled.some(row => row.type === 'finish'), false); await pendingHost.close()
})

test('host close cancels in-flight streams and disallows new authentication', async () => {
  const host = (await hostModule()).createOpenDesignHostServices(ports()); let opened
  const ready = new Promise(resolve => { opened = resolve })
  const context = call({ transport: { requestJson: async () => ({ data: [{ id: 'deepseek-v4-flash' }] }), requestStream: async () => {
    opened(); return { body: { [Symbol.asyncIterator]() { return this }, next: () => new Promise(() => {}), return: async () => ({ done: true }) }, completion: Promise.resolve(), cancel: async () => {} }
  } } })
  const running = collect(host.services.execute(request(), context)); await ready; await host.close(); const events = await running
  assert.equal(events.at(-1).type, 'cancelled')
  await assert.rejects(host.adapter.begin(authContext('api-key', { input: { key: 'sk-amr-fixture' } })), { code: 'OPENDESIGN_HOST_CLOSED' })
})

test('source evidence records locked provenance, entrypoint conclusion and live NOT_RUN', () => {
  const source = read('source.json')
  assert.equal(source.upstream.package, '@magpie-community/opencode-opendesign-auth'); assert.equal(source.upstream.version, '0.1.14'); assert.equal(source.upstream.license, 'MIT')
  assert.equal(source.upstream.integrity, 'sha512-bLKUsylGsaQ6iClVVQnNEiU/tLJtGmmKOtx3mJF4ZMZ8pJ9HRKJcZcSIuEnAdSEg6Mde2i2d4txp1qI/h4WvLg==')
  assert.equal(source.upstream.shasum, '5de2f7273bd6b16ee4317fe8a0269a38aacbce31'); assert.equal(source.acceptance.realUpstream, 'NOT_RUN')
  assert.equal(source.entrypoints.protocolImplementation, 'index.mjs'); assert.ok(source.gaps.length > 0)
})
