import strict from 'node:assert/strict'
import { test, after } from 'node:test'
import fs from 'node:fs'
import { createHash } from 'node:crypto'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { assertContract } from '../../../sdk/index.mjs'

let assertions = 0
const assert = new Proxy(strict, { get(target, key) { const value = target[key]; return typeof value === 'function' ? (...args) => { assertions++; return value(...args) } : value } })
after(() => console.log(`# awsQuickAssertions ${assertions}`))
const root = new URL('../', import.meta.url)
const json = name => JSON.parse(fs.readFileSync(new URL(name, root), 'utf8'))
async function implementation() {
  assert.ok(fs.existsSync(new URL('protocol.mjs', root)), 'independent aws-quick protocol implementation is required')
  return { ...await import('../protocol.mjs'), ...await import('../host.mjs'), ...await import('../main.mjs') }
}
const accountRef = { packageId: 'aws-quick', providerId: 'aws-quick', accountId: 'fixture-account' }
const credentialRef = { id: 'fixture-credential', revision: 1 }
const call = (extra = {}) => ({ accountRef, credentialRef, ...extra })
const request = (input = {}, extra = {}) => ({ requestId: 'fixture-request', accountRef, kind: 'chat', modelId: 'aws-quick/fast', input: { messages: [{ role: 'user', content: 'hello' }], ...input }, extensions: { ofmCredentialRef: credentialRef }, ...extra })
const identity = { packageId: 'aws-quick', version: '0.1.1', contract: 'ofm-provider-api/3' }
const now = 1795824000000
const device = 'a0000000-0000-4000-8000-000000000001'
const session = () => ({ provider: 'social', idToken: 'fixture.session.token', actorArn: 'arn:aws:quicksight:us-east-1:123456789012:user/default/fixture', awsAccountId: '123456789012', outpostId: device, expiresAt: now + 3600000 })
const authContext = input => ({ packageId: 'aws-quick', providerId: 'aws-quick', method: { id: 'session-import' }, transactionId: 'fixture-auth', nonce: 'fixture-nonce-long-enough', input })
const collect = async iterable => { const values = []; for await (const value of iterable) values.push(value); return values }
const waitAbort = signal => new Promise(resolve => { if (signal.aborted) resolve(); else signal.addEventListener('abort', resolve, { once: true }) })

// The fixture encoder is deliberately independent of the production decoder.
function checksum(bytes) { let state = 0xffffffff; for (const byte of bytes) { state ^= byte; for (let bit = 0; bit < 8; bit++) state = state & 1 ? (state >>> 1) ^ 0xedb88320 : state >>> 1 } return (state ^ 0xffffffff) >>> 0 }
function frame(event, extraHeaders = {}) {
  const fields = { ':message-type': 'event', ':event-type': 'rawOutputEvent', ':content-type': 'application/json', ...extraHeaders }
  const headers = Buffer.concat(Object.entries(fields).map(([key, value]) => { const k = Buffer.from(key), v = Buffer.from(value), size = Buffer.alloc(2); size.writeUInt16BE(v.length); return Buffer.concat([Buffer.from([k.length]), k, Buffer.from([7]), size, v]) }))
  const payload = Buffer.from(JSON.stringify({ payload: Buffer.from(JSON.stringify(event)).toString('base64') }))
  const result = Buffer.alloc(16 + headers.length + payload.length); result.writeUInt32BE(result.length); result.writeUInt32BE(headers.length, 4); result.writeUInt32BE(checksum(result.subarray(0, 8)), 8); headers.copy(result, 12); payload.copy(result, 12 + headers.length); result.writeUInt32BE(checksum(result.subarray(0, -4)), result.length - 4); return result
}
const ready = () => frame({ type: 'session_established', payload: {} })
const delta = (text, thread = 'thread-1') => frame({ type: 'text_delta', thread_id: thread, payload: { delta: text } })
const done = (payload = {}, thread = 'thread-1') => frame({ type: 'message_complete', thread_id: thread, payload })
const unpack = bytes => JSON.parse(Buffer.from(JSON.parse(Buffer.from(bytes).toString()).payload.payload, 'base64').toString())
function ports(extra = {}) {
  const credential = { secrets: session(), expiresAt: session().expiresAt }
  return { clock: () => now, authPorts: { withCredential: async (ref, operation) => { assert.deepEqual(ref, accountRef); return operation({ credential }) }, bootstrapJson: async () => { throw new Error('unexpected bootstrap') } }, webSocket: { open: async () => { throw new Error('unexpected socket') } }, ...extra }
}

test('manifest matches the provider API 3 identity and reviewed distribution', async () => {
  await implementation(); const manifest = json('ofm-plugin.json')
  assert.doesNotThrow(() => assertContract('ManifestV3', manifest)); assert.equal(manifest.id, 'aws-quick'); assert.equal(manifest.version, '0.1.1'); assert.equal(manifest.kind, 'provider'); assert.equal(manifest.providerApi, 3); assert.equal(manifest.extensions.distribution, 'bundled-and-market')
})
test('factory rejects wrong package, version and contract without side effects', async () => {
  const { createPlugin } = await implementation()
  for (const patch of [{ packageId: 'other' }, { version: '0.1.14' }, { contract: 'unknown' }]) await assert.rejects(createPlugin({ ...identity, ...patch }), { code: 'AWS_QUICK_FACTORY_IDENTITY' })
  for (const contract of ['ofm-provider-api/3', 'ofm-native-mechanism/1']) assert.ok((await createPlugin({ ...identity, contract })).providers['aws-quick'])
})
test('descriptor and model list are identical to manifest and conservatively scoped', async () => {
  const { createPlugin, providerDescriptor, models } = await implementation(), provider = (await createPlugin(identity)).providers['aws-quick']
  assert.deepEqual(providerDescriptor, json('ofm-plugin.json').contributes.providers[0]); assert.deepEqual(provider.describe().providers, [providerDescriptor]); const listed = await provider['models.list']({ accountRef }, call()); assert.deepEqual(listed.map(({ accountRef: ignored, ...model }) => model), models); assert.deepEqual(models.map(m => m.upstreamId), ['fast', 'balanced', 'smart', 'advanced'])
  for (const model of models) { assert.equal(model.contextWindow, null); assert.equal(model.maxOutput, null); assert.equal(model.tools, false); assert.deepEqual(model.inputModalities, ['text']) }
  await assert.rejects(async () => provider['models.list']({ accountRef: { ...accountRef, accountId: 'other' } }, call()), { code: 'AWS_QUICK_ACCOUNT_SCOPE' })
})
test('prepareRequest fixes WebSocket URL and emits only a vault reference', async () => {
  const { prepareRequest, WS_ORIGIN, WS_PATH, RESPONSE_PROTOCOL } = await implementation(), original = request(), before = structuredClone(original), plan = prepareRequest(original, call())
  assert.doesNotThrow(() => assertContract('PreparedRequest', plan)); assert.equal(plan.url, WS_ORIGIN + WS_PATH + '?surfaceType=QUICK_WORK_DESKTOP_WINDOWS&channel=prod'); assert.equal(plan.transport, 'websocket'); assert.equal(plan.method, 'GET'); assert.equal(plan.responseProtocol, RESPONSE_PROTOCOL); assert.deepEqual(plan.credentialRef, credentialRef); assert.equal(plan.body.agent_mode, 'fast'); assert.equal(plan.body.text, 'hello'); assert.equal(plan.body.web_search_enabled, false); assert.equal(JSON.stringify(plan).includes('fixture.session.token'), false); assert.deepEqual(original, before)
})
test('caller instructions use custom_prompt and transcript is isolated per turn', async () => {
  const { prepareRequest } = await implementation(), plan = prepareRequest(request({ messages: [{ role: 'system', content: 'policy' }, { role: 'assistant', content: 'previous' }, { role: 'user', content: [{ type: 'text', text: 'next' }] }] }), call())
  assert.equal(plan.body.custom_prompt, 'policy'); assert.deepEqual(JSON.parse(plan.body.text), [{ role: 'assistant', content: 'previous' }, { role: 'user', content: 'next' }]); assert.equal(plan.body.system_prompt, undefined)
})
test('rejects request injection, caller-controlled transport and inline credentials', async () => {
  const { prepareRequest } = await implementation()
  for (const key of ['url', 'headers', 'apiKey', 'token', 'tenantOrigin']) assert.throws(() => prepareRequest(request({ [key]: 'injected' }), call()), { code: 'AWS_QUICK_PARAMETER_DENIED' })
  for (const key of ['url', 'headers', 'apiKey']) assert.throws(() => prepareRequest(request({}, { [key]: 'injected' }), call()), { code: 'AWS_QUICK_REQUEST_INVALID' })
  assert.throws(() => prepareRequest(request({}, { extensions: { ofmCredentialRef: credentialRef, url: 'https://evil.invalid' } }), call()), { code: 'AWS_QUICK_EXTENSION_DENIED' })
})
test('rejects invalid model, accounts, credentials, modalities and unsupported controls', async () => {
  const { prepareRequest } = await implementation()
  for (const [value, code] of [[request({}, { modelId: 'aws-quick/unknown' }), 'AWS_QUICK_MODEL_UNSUPPORTED'], [request({}, { kind: 'image' }), 'AWS_QUICK_REQUEST_INVALID'], [request({}, { extensions: {} }), 'AWS_QUICK_CREDENTIAL_REF'], [request({ tools: [{}] }), 'AWS_QUICK_CLIENT_TOOLS_UNSUPPORTED'], [request({ temperature: 1 }), 'AWS_QUICK_PARAMETER_DENIED'], [request({ messages: [{ role: 'user', content: [{ type: 'image_url', image_url: { url: 'https://evil.invalid' } }] }] }), 'AWS_QUICK_TEXT_ONLY'], [request({ messages: [] }), 'AWS_QUICK_MESSAGES_INVALID']]) assert.throws(() => prepareRequest(value, call()), { code })
  assert.throws(() => prepareRequest(request(), call({ accountRef: { ...accountRef, accountId: 'other' } })), { code: 'AWS_QUICK_ACCOUNT_SCOPE' }); assert.throws(() => prepareRequest(request({ messages: [{ role: 'user', content: 'x'.repeat(65000) }] }), call()), { code: 'AWS_QUICK_FRAME_TOO_LARGE' })
})
test('prepareRequest honors an already aborted signal', async () => { const { prepareRequest } = await implementation(); const controller = new AbortController(); controller.abort(); assert.throws(() => prepareRequest(request(), call({ signal: controller.signal })), { code: 'AWS_QUICK_CANCELLED' }) })
test('uplink encoder produces binary rawInputEvent envelopes and budgets wire bytes', async () => { const { encodeInputEvent } = await implementation(); const event = { type: 'ping', payload: { timestamp: now } }; assert.deepEqual(unpack(encodeInputEvent(event)), event); assert.throws(() => encodeInputEvent({ type: 'user_message', payload: { text: '界'.repeat(20000) } }), { code: 'AWS_QUICK_FRAME_TOO_LARGE' }) })
test('response decoder validates CRC and reassembles arbitrary UTF-8 frame splits', async () => {
  const { responseEvents } = await implementation(), bytes = Buffer.concat([ready(), delta('你好'), done({ text: '你好' })]), chunks = Array.from(bytes, (_, i) => bytes.subarray(i, i + 1)), values = await collect(responseEvents(chunks, { threadId: 'thread-1' }))
  assert.deepEqual(values.map(v => v.type), ['session-ready', 'text', 'finish']); assert.equal(values[1].payload.text, '你好'); assert.equal(values[2].reason, 'stop')
})
test('response continuation waits for final message and suppresses full-text duplicates', async () => {
  const { responseEvents } = await implementation(), values = await collect(responseEvents([delta('first'), done({ text: 'first', continuation_expected: true }), frame({ type: 'message_start', thread_id: 'thread-1', payload: { role: 'assistant' } }), frame({ type: 'text_complete', thread_id: 'thread-1', payload: { text: 'second' } }), done({ text: 'second' })], { threadId: 'thread-1' }))
  assert.deepEqual(values.filter(v => v.type === 'text').map(v => v.payload.text), ['first', 'second']); assert.equal(values.filter(v => v.type === 'finish').length, 1)
})
test('parser ignores other threads, PII handshakes and server-side tool progress', async () => {
  const { responseEvents } = await implementation(), values = await collect(responseEvents([frame({ type: 'connected', payload: { user: { email: 'private@example.invalid' } } }), delta('other', 'other-thread'), frame({ type: 'tool_start', thread_id: 'thread-1', payload: { name: 'internal_tool', arguments: 'private' } }), done({ text: 'answer' })], { threadId: 'thread-1' }))
  assert.equal(JSON.stringify(values).includes('private'), false); assert.equal(values.some(v => v.type === 'tool-call'), false); assert.equal(values.find(v => v.type === 'text').payload.text, 'answer')
})
test('maps sanitized quota, auth, guardrail and abort terminal events', async () => {
  const { responseEvents } = await implementation()
  for (const [type, payload, expected] of [['error', { code: 'usage_limit', message: 'secret-token' }, 'AWS_QUICK_QUOTA'], ['error', { code: 'UnauthorizedException' }, 'AWS_QUICK_AUTH_EXPIRED'], ['guardrail_blocked', {}, 'AWS_QUICK_GUARDRAIL'], ['stream_truncated', {}, 'AWS_QUICK_STREAM_TRUNCATED']]) { const values = await collect(responseEvents([frame({ type, payload })])); assert.equal(values[0].error.code, expected); assert.equal(JSON.stringify(values).includes('secret-token'), false) }
  assert.equal((await collect(responseEvents([frame({ type: 'turn_aborted', payload: {} })])))[0].type, 'cancelled')
})
test('AWS exception headers are classified without leaking raw payloads', async () => { const { responseEvents } = await implementation(), values = await collect(responseEvents([frame({ secret: 'never echo' }, { ':message-type': 'exception', ':exception-type': 'ThrottlingException' })])); assert.equal(values[0].error.code, 'AWS_QUICK_THROTTLED'); assert.equal(values[0].error.retryable, true); assert.equal(JSON.stringify(values).includes('never echo'), false) })
test('fails closed on prelude CRC, message CRC, malformed frames and missing termination', async () => {
  const { responseEvents } = await implementation(); for (const offset of [8, -1]) { const bytes = delta('x'); bytes[offset < 0 ? bytes.length + offset : offset] ^= 1; await assert.rejects(collect(responseEvents([bytes])), { code: 'AWS_QUICK_EVENTSTREAM_CRC' }) }
  const malformed = delta('x'); malformed.writeUInt32BE(malformed.length, 4); malformed.writeUInt32BE(checksum(malformed.subarray(0, 8)), 8); await assert.rejects(collect(responseEvents([malformed])), { code: 'AWS_QUICK_EVENTSTREAM_INVALID' }); await assert.rejects(collect(responseEvents([delta('partial')])), { code: 'AWS_QUICK_STREAM_TRUNCATED' }); await assert.rejects(collect(responseEvents([done().subarray(0, 9)])), { code: 'AWS_QUICK_EVENTSTREAM_TRUNCATED' })
})
test('AbortSignal interrupts a silent pending iterator and releases it', async () => {
  const { responseEvents } = await implementation(), controller = new AbortController(); let released = false
  const source = { [Symbol.asyncIterator]() { return { next: () => new Promise(() => {}), return() { released = true; return Promise.resolve({ done: true }) } } } }
  const consuming = collect(responseEvents(source, { signal: controller.signal })); setImmediate(() => controller.abort()); await assert.rejects(consuming, { code: 'AWS_QUICK_CANCELLED' }); assert.equal(released, true)
})
test('turn token usage preserves unknowns and never invents capacity or cost', async () => { const { parseTurnUsage } = await implementation(); const value = parseTurnUsage({ input_tokens: 12, output_tokens: 4, cache_read_tokens: 9 }); assert.equal(value.inputTokens, 12); assert.equal(value.outputTokens, 4); assert.equal(value.cacheReadTokens, 9); assert.equal(value.totalTokens, null); assert.equal(value.costUsd, null); assert.equal(parseTurnUsage({ input_tokens: -1, output_tokens: '4' }).inputTokens, null); assert.equal(parseTurnUsage({ output_tokens: '4' }).outputTokens, null) })
test('usage endpoint unwraps entitlements, keeping minutes separate from token usage', async () => {
  const { parseEntitlements } = await implementation(), usage = parseEntitlements({ eventResponse: { getAvailableEntitlementUnitsResponse: JSON.stringify({ entitlements: [{ unitType: 'AGENT', numMinsAvailable: 30, numMinsProvisioned: 120 }, { unitType: 'UNKNOWN' }], subscriptionMetadata: { subscriptionType: 'PRO' } }) } }, accountRef, now)
  assert.doesNotThrow(() => assertContract('UsageSnapshot', usage)); assert.equal(usage.windows[0].unit, 'minutes'); assert.equal(usage.windows[0].used, 90); assert.equal(usage.windows[0].remaining, 30); assert.equal(usage.windows[1].state, 'unknown'); assert.equal(usage.windows[1].used, null); assert.equal(usage.credits, null); assert.equal(usage.plan, 'PRO'); assert.equal(parseEntitlements({}, accountRef, now).state, 'unknown')
})
test('host factory rejects missing private credential and WebSocket ports clearly', async () => { const { createAwsQuickHostServices } = await implementation(); assert.throws(() => createAwsQuickHostServices(), { code: 'AWS_QUICK_CREDENTIAL_PORT_REQUIRED' }); assert.throws(() => createAwsQuickHostServices({ authPorts: ports().authPorts }), { code: 'AWS_QUICK_WEBSOCKET_PORT_REQUIRED' }) })
test('host registration is artifact-bound and declares token bindings, not SigV4', async () => {
  const { createAwsQuickProviderRegistration } = await implementation(); assert.throws(() => createAwsQuickProviderRegistration({ artifactDigest: 'bad', ...ports() }), { code: 'AWS_QUICK_ARTIFACT_BINDING_REQUIRED' }); const host = createAwsQuickProviderRegistration({ artifactDigest: 'a'.repeat(64), ...ports() }); assert.equal(host.packageId, 'aws-quick'); assert.equal(host.providerId, 'aws-quick'); assert.equal(host.credentialBindings[0].target, 'query'); assert.equal(host.credentialBindings[0].secret, 'idToken'); assert.equal(host.requestProfiles['aws-quick.chat'].privateQuery, true); assert.equal(host.requestProfiles['aws-quick.chat'].signerId, undefined); assert.equal(host.integrationStatus.productionRegistration, 'NOT_RUN'); await host.close()
})
test('manual session import stores only explicitly supplied, validated credentials in vault output', async () => {
  const { createAwsQuickHostServices } = await implementation(), host = createAwsQuickHostServices(ports()), value = await host.adapter.begin(authContext(session()))
  assert.equal(value.state, 'completed'); assert.equal(value.credential.secrets.idToken, session().idToken); assert.equal(value.credential.expiresAt, session().expiresAt); assert.equal(value.label, 'Amazon Quick'); assert.equal(value.credential.secrets.tenantOrigin, undefined); await host.close(); await assert.rejects(host.adapter.begin(authContext(session())), { code: 'AWS_QUICK_HOST_CLOSED' })
})
test('auth rejects foreign scopes, expired sessions, enterprise signing and endpoint overrides', async () => {
  const { createAwsQuickHostServices } = await implementation(), host = createAwsQuickHostServices(ports())
  for (const [patch, code] of [[{ provider: 'enterprise' }, 'AWS_QUICK_ENTERPRISE_SIGNING_UNSUPPORTED'], [{ expiresAt: now - 1 }, 'AWS_QUICK_AUTH_EXPIRED'], [{ tenantOrigin: 'https://evil.invalid' }, 'AWS_QUICK_SESSION_INVALID'], [{ idToken: 'bad\r\nheader' }, 'AWS_QUICK_SESSION_INVALID'], [{ awsAccountId: '999999999999' }, 'AWS_QUICK_SESSION_INVALID']]) await assert.rejects(host.adapter.begin(authContext({ ...session(), ...patch })), { code })
  await assert.rejects(host.adapter.begin({ ...authContext(session()), providerId: 'other' }), { code: 'AWS_QUICK_AUTH_CONTEXT' }); await assert.rejects(host.adapter.step(authContext({})), { code: 'AWS_QUICK_AUTH_RESTART_REQUIRED' }); await host.close()
})
test('OIDC refresh binds secrets in private body and preserves rotated refresh token', async () => {
  const { createAwsQuickHostServices } = await implementation(); let captured
  const p = ports(); p.authPorts.bootstrapJson = async (plan, options) => { captured = { plan, options }; return { idToken: 'next.session.token', refreshToken: 'next-refresh', expiresIn: 1800 } }
  const host = createAwsQuickHostServices(p), previous = { secrets: { ...session(), refreshToken: 'old-refresh', clientId: 'client-id', clientSecret: 'private-client' }, expiresAt: now + 1000 }, next = await host.adapter.refresh({ credential: previous })
  assert.equal(captured.plan.endpointId, 'aws-quick.refresh'); assert.deepEqual(captured.plan.body, { grantType: 'refresh_token' }); assert.equal(captured.options.credential, previous); assert.equal(host.requestProfiles['aws-quick.refresh'].credentialBindings.find(b => b.secret === 'refreshToken').target, 'body'); assert.equal(next.secrets.refreshToken, 'next-refresh'); assert.equal(next.secrets.idToken, 'next.session.token'); assert.equal(next.expiresAt, now + 1800000); assert.equal(previous.secrets.refreshToken, 'old-refresh'); await host.close()
})
test('refresh accepts snake_case and access-token replies and still requires renewable credentials', async () => { const { createAwsQuickHostServices } = await implementation(), p = ports(), host = createAwsQuickHostServices(p); await assert.rejects(host.adapter.refresh({ credential: { secrets: session(), expiresAt: now + 1000 } }), { code: 'AWS_QUICK_REAUTH_REQUIRED' }); p.authPorts.bootstrapJson = async () => ({ access_token: 'access-only', refresh_token: 'next-refresh', expires_in: 3600 }); const next = await host.adapter.refresh({ credential: { secrets: { ...session(), refreshToken: 'refresh', clientId: 'client' } } }); assert.equal(next.secrets.idToken, 'access-only'); assert.equal(next.secrets.refreshToken, 'next-refresh'); assert.equal(next.expiresAt, now + 3600000); await host.close() })
test('refresh derives expiry from a JWT when expires_in is omitted and rejects invalid replies', async () => { const { createAwsQuickHostServices } = await implementation(), p = ports(), host = createAwsQuickHostServices(p); const claims = Buffer.from(JSON.stringify({ exp: Math.floor((now + 7200000) / 1000) })).toString('base64url'); p.authPorts.bootstrapJson = async () => ({ id_token: 'fixture.' + claims + '.sig', expires_in: 0 }); const next = await host.adapter.refresh({ credential: { secrets: { ...session(), refreshToken: 'refresh', clientId: 'client' } } }); assert.equal(next.expiresAt, now + 7200000); p.authPorts.bootstrapJson = async () => ({ expires_in: 3600 }); await assert.rejects(host.adapter.refresh({ credential: { secrets: { ...session(), refreshToken: 'refresh-2', clientId: 'client' } } }), { code: 'AWS_QUICK_REFRESH_INVALID' }); await host.close() })
test('host executes handshake before user_message and closes a normal socket', async () => {
  const { createAwsQuickHostServices } = await implementation(), sent = []; let closed = 0, opened
  const p = ports({ webSocket: { open: async (plan, options) => { opened = { plan, options }; return { send: async bytes => { sent.push(unpack(bytes)) }, events: { async *[Symbol.asyncIterator]() { assert.deepEqual(sent.map(e => e.type), ['session_connect']); yield ready(); assert.deepEqual(sent.map(e => e.type), ['session_connect', 'user_message']); const thread = sent[1].payload.thread_id; yield delta('answer', thread); yield frame({ type: 'turn_usage', thread_id: thread, payload: { input_tokens: 5, output_tokens: 2 } }); yield done({ text: 'answer' }, thread) } }, close: async () => { closed++ } } } } })
  const host = createAwsQuickHostServices(p), events = await collect(host.services.execute(request(), call()))
  assert.deepEqual(events.map(e => e.type), ['start', 'text', 'usage', 'finish']); for (const event of events) assert.doesNotThrow(() => assertContract('ExecuteEvent', event)); assert.equal(sent[0].payload.actor_id, session().actorArn); assert.equal(sent[1].payload.agent_mode, 'fast'); assert.equal(new URL(opened.plan.url).searchParams.has('token'), false); assert.deepEqual(opened.options.credentialBindings, host.credentialBindings); assert.equal(closed, 1); await host.close()
})
test('host cancellation sends stop_generation, wakes silence and closes the socket', async () => {
  const { createAwsQuickHostServices } = await implementation(), controller = new AbortController(), sent = []; let closed = 0
  const host = createAwsQuickHostServices(ports({ webSocket: { open: async (_plan, { signal }) => ({ send: async bytes => { const value = unpack(bytes); sent.push(value); if (value.type === 'user_message') setImmediate(() => controller.abort()) }, events: { async *[Symbol.asyncIterator]() { yield ready(); await waitAbort(signal) } }, close: async () => { closed++ } }) } }))
  const events = await collect(host.services.execute(request(), call({ signal: controller.signal }))); assert.equal(events.at(-1).type, 'cancelled'); assert.equal(events.some(v => v.type === 'finish'), false); assert.ok(sent.some(e => e.type === 'stop_generation')); assert.equal(closed, 1); await host.close()
})
test('missing handshake times out without sending a user turn or leaking diagnostics', async () => {
  const { createAwsQuickHostServices } = await implementation(), sent = []; let closed = 0
  const host = createAwsQuickHostServices(ports({ handshakeTimeoutMs: 15, webSocket: { open: async (_plan, { signal }) => ({ send: async bytes => sent.push(unpack(bytes)), events: { async *[Symbol.asyncIterator]() { await waitAbort(signal) } }, close: async () => { closed++ } }) } }))
  const events = await collect(host.services.execute(request(), call())); assert.equal(events.at(-1).error.code, 'AWS_QUICK_HANDSHAKE_TIMEOUT'); assert.deepEqual(sent.map(e => e.type), ['session_connect']); assert.equal(closed, 1); await host.close()
})
test('closing the host cancels in-flight calls and rejects subsequent operations', async () => {
  const { createAwsQuickHostServices } = await implementation(); let host
  host = createAwsQuickHostServices(ports({ webSocket: { open: async (_plan, { signal }) => ({ send: async bytes => { if (unpack(bytes).type === 'user_message') setImmediate(() => host.close()) }, events: { async *[Symbol.asyncIterator]() { yield ready(); await waitAbort(signal) } }, close: async () => {} }) } }))
  assert.equal((await collect(host.services.execute(request(), call()))).at(-1).type, 'cancelled'); assert.equal((await collect(host.services.execute(request(), call()))).at(-1).error.code, 'AWS_QUICK_HOST_CLOSED')
})
test('usage.read is account-scoped and binds the bearer without exposing it in plans', async () => {
  const { createAwsQuickHostServices, TENANT_ORIGIN } = await implementation(); let captured
  const host = createAwsQuickHostServices(ports()), context = call({ transport: { requestJson: async plan => { captured = plan; return { entitlements: [{ unitType: 'CHAT', numMinsAvailable: 2, numMinsProvisioned: 10 }] } } } }), value = await host.services.read.methods['usage.read']({ accountRef }, context)
  assert.equal(captured.url, TENANT_ORIGIN + '/integration/quick-work/qbs-event'); assert.equal(captured.method, 'POST'); assert.equal(captured.body.eventBody.getAvailableEntitlementUnits.awsAccountId, '123456789012'); assert.equal(JSON.stringify(captured).includes(session().idToken), false); assert.equal(host.requestProfiles['aws-quick.usage'].credentialBindings[0].prefix, 'Bearer '); assert.equal(value.windows[0].used, 8); await assert.rejects(host.services.read.methods['usage.read']({ accountRef: { ...accountRef, accountId: 'foreign' } }, context), { code: 'AWS_QUICK_ACCOUNT_SCOPE' }); await host.close()
})
test('cancellation does not wait for a noncooperative WebSocket open, and closes its late socket', async () => {
  const { createAwsQuickHostServices } = await implementation(), controller = new AbortController(); let release, entered, settled = false, closed = 0
  const opened = new Promise(resolve => { entered = resolve }), gate = new Promise(resolve => { release = resolve })
  const host = createAwsQuickHostServices(ports({ webSocket: { open: async () => { entered(); await gate; return { send: async () => {}, events: { async *[Symbol.asyncIterator]() {} }, close: async () => { closed++ } } } } }))
  const consuming = collect(host.services.execute(request(), call({ signal: controller.signal }))).then(events => { settled = true; return events })
  try { await opened; controller.abort(); await new Promise(setImmediate); assert.equal(settled, true, 'cancellation must not await socket open') } finally { release(); await consuming; await new Promise(setImmediate); await host.close() }
  assert.equal(closed, 1); assert.equal((await consuming).at(-1).type, 'cancelled')
})
test('consumer early return stops the cloud turn before closing exactly once', async () => {
  const { createAwsQuickHostServices } = await implementation(), sent = []; let closed = 0
  const host = createAwsQuickHostServices(ports({ webSocket: { open: async () => ({ send: async bytes => { sent.push(unpack(bytes)) }, events: { async *[Symbol.asyncIterator]() { yield ready(); yield delta('partial', sent.find(e => e.type === 'user_message').payload.thread_id) } }, close: async () => { closed++ } }) } }))
  for await (const event of host.services.execute(request(), call())) { if (event.type === 'text') break }
  assert.equal(sent.filter(e => e.type === 'stop_generation').length, 1); assert.equal(closed, 1); await host.close()
})
test('unexpected generation before session acknowledgement fails closed', async () => {
  const { createAwsQuickHostServices } = await implementation(), sent = []
  const host = createAwsQuickHostServices(ports({ webSocket: { open: async () => ({ send: async bytes => { sent.push(unpack(bytes)) }, events: { async *[Symbol.asyncIterator]() { yield frame({ type: 'text_delta', payload: { delta: 'must not expose' } }) } }, close: async () => {} }) } }))
  const events = await collect(host.services.execute(request(), call())); assert.equal(events.at(-1).error.code, 'AWS_QUICK_HANDSHAKE_REQUIRED'); assert.deepEqual(sent.map(e => e.type), ['session_connect']); assert.equal(JSON.stringify(events).includes('must not expose'), false); await host.close()
})
test('every request gets a fresh working session and cloud thread, even for repeated request IDs', async () => {
  const { createAwsQuickHostServices } = await implementation(), sessions = [], threads = []
  const host = createAwsQuickHostServices(ports({ webSocket: { open: async plan => { sessions.push(new URL(plan.url).searchParams.get('workingSessionId')); let thread; return { send: async bytes => { const event = unpack(bytes); if (event.type === 'user_message') { thread = event.payload.thread_id; threads.push(thread) } }, events: { async *[Symbol.asyncIterator]() { yield ready(); yield done({ text: 'answer' }, thread) } }, close: async () => {} } } } }))
  for (let i = 0; i < 2; i++) assert.equal((await collect(host.services.execute(request(), call()))).at(-1).type, 'finish')
  assert.equal(new Set(sessions).size, 2); assert.equal(new Set(threads).size, 2); await host.close()
})
test('refresh rotation replays a fresh result safely without reusing the consumed refresh token', async () => {
  const { createAwsQuickHostServices } = await implementation(), p = ports(); let calls = 0
  p.authPorts.bootstrapJson = async () => { calls++; return { idToken: 'new.id.token', refreshToken: 'rotated-refresh', expiresIn: 600 } }
  const host = createAwsQuickHostServices(p), context = { credential: { secrets: { ...session(), refreshToken: 'single-use-refresh', clientId: 'client' }, expiresAt: now + 1000 } }, first = await host.adapter.refresh(context); first.secrets.refreshToken = 'caller-mutation'; const second = await host.adapter.refresh(context)
  assert.equal(calls, 1); assert.equal(second.secrets.refreshToken, 'rotated-refresh'); await host.close()
})
test('invalid base64 is rejected even inside a CRC-valid EventStream frame', async () => {
  const { responseEvents } = await implementation(), bytes = delta('answer'), payloadOffset = 12 + bytes.readUInt32BE(4)
  bytes[payloadOffset + Buffer.byteLength('{"payload":"')] = 33; bytes.writeUInt32BE(checksum(bytes.subarray(0, -4)), bytes.length - 4)
  await assert.rejects(collect(responseEvents([bytes])), { code: 'AWS_QUICK_EVENTSTREAM_INVALID' })
})
test('pure JavaScript SHA-256 matches published vectors and independent multiblock hashes', async () => {
  assert.ok(fs.existsSync(new URL('codec.mjs', root)), 'sandbox-compatible bytes module is required')
  const { sha256 } = await import('../codec.mjs')
  assert.equal(sha256('abc'), 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad')
  assert.equal(sha256(''), 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855')
  for (const text of ['界'.repeat(100), 'a'.repeat(55), 'b'.repeat(56), 'c'.repeat(64), 'd'.repeat(1000)]) assert.equal(sha256(text), createHash('sha256').update(text).digest('hex'))
})
test('sandbox base64 matches RFC 4648 vectors and rejects malformed encodings', async () => {
  assert.ok(fs.existsSync(new URL('codec.mjs', root)), 'sandbox-compatible bytes module is required')
  const { base64Encode, base64Decode } = await import('../codec.mjs')
  for (const [plain, encoded] of [['', ''], ['f', 'Zg=='], ['fo', 'Zm8='], ['foo', 'Zm9v'], ['foob', 'Zm9vYg=='], ['fooba', 'Zm9vYmE='], ['foobar', 'Zm9vYmFy']]) { assert.equal(base64Encode(new TextEncoder().encode(plain)), encoded); assert.equal(new TextDecoder().decode(base64Decode(encoded)), plain) }
  for (const encoded of ['!', 'Zg', 'Zg=', '=m9v', 'Zh==']) assert.throws(() => base64Decode(encoded))
})
test('actual VM graph prepares requests, decodes binary streams and cancels without Node globals', async () => {
  const code = `import fs from 'node:fs'; import vm from 'node:vm';
    const context = vm.createContext({setTimeout,clearTimeout,TextEncoder,TextDecoder,AbortController,URL,URLSearchParams,structuredClone,console:{log(){},warn(){},error(){}}},{codeGeneration:{strings:false,wasm:false}});
    const cache = new Map(); function load(url) { if(cache.has(url)) return cache.get(url); const task = (async()=>{const module=new vm.SourceTextModule(fs.readFileSync(new URL(url),'utf8'),{context,identifier:url,importModuleDynamically(){throw Error('DYNAMIC_IMPORT_DENIED')}}); await module.link((specifier,parent)=>{if(!specifier.startsWith('./'))throw Error('HOST_IMPORT_DENIED');return load(new URL(specifier,parent.identifier).href)});return module})();cache.set(url,task);return task;}
    const module = await load(${JSON.stringify(new URL('main.mjs', root).href)}); await module.evaluate(); const plugin = await module.namespace.createPlugin(${JSON.stringify(identity)});
    const plan = plugin.providers['aws-quick']['request.prepare'](${JSON.stringify(request())},${JSON.stringify(call())});
    const protocol = await load(${JSON.stringify(new URL('protocol.mjs', root).href)});
    const frames = ${JSON.stringify([Array.from(ready()), Array.from(delta('sandbox answer')), Array.from(done({ text: 'sandbox answer' }))])}.map(row=>new Uint8Array(row));
    const events=[]; for await(const event of protocol.namespace.responseEvents(frames,{threadId:'thread-1'}))events.push(event.type);
    const controller = new AbortController(); let cancelled; const silent = {[Symbol.asyncIterator](){return{next:()=>new Promise(()=>{}),return:async()=>({done:true})}}};
    const consume = (async()=>{try{for await(const value of protocol.namespace.responseEvents(silent,{signal:controller.signal})){} }catch(error){cancelled=error.code}})();setTimeout(()=>controller.abort(),0);await consume;
    console.log(JSON.stringify({requestId:plan.requestId,transport:plan.transport,events,cancelled,buffer:vm.runInContext('typeof Buffer',context)}));`
  const result = spawnSync(process.execPath, ['--experimental-vm-modules', '--input-type=module', '-e', code], { encoding: 'utf8', timeout: 10000 })
  assert.equal(result.status, 0, String(result.stdout) + String(result.stderr)); assert.deepEqual(JSON.parse(result.stdout), { requestId: 'fixture-request', transport: 'websocket', events: ['session-ready', 'text', 'finish'], cancelled: 'AWS_QUICK_CANCELLED', buffer: 'undefined' })
})
test('stream terminal semantics reject duplicate finish and never turn errors or empty EOF into success', async () => {
  const { responseEvents } = await implementation()
  await assert.rejects(collect(responseEvents([])), { code: 'AWS_QUICK_STREAM_TRUNCATED' })
  await assert.rejects(collect(responseEvents([delta('answer'), done({ text: 'answer' }), done({ text: 'answer' })])), { code: 'AWS_QUICK_DUPLICATE_FINISH' })
  const failed = await collect(responseEvents([frame({ type: 'error', payload: { code: 'usage_limit' } }), done({ text: 'must not finish' })])); assert.deepEqual(failed.map(event => event.type), ['error'])
})
test('vault references compare by identity and revision, not JSON property order', async () => {
  const { prepareRequest } = await implementation(), reordered = { revision: 1, id: 'fixture-credential' }
  assert.doesNotThrow(() => prepareRequest(request({}, { extensions: { ofmCredentialRef: reordered } }), call()))
  assert.throws(() => prepareRequest(request(), call({ credentialRef: { id: 'other', revision: 1 } })), { code: 'AWS_QUICK_CREDENTIAL_REF' })
})
test('usage HTTP failures are classified without leaking response bodies and numeric strings stay conservative', async () => { const { createAwsQuickHostServices, parseEntitlements } = await implementation(); for (const [status, code] of [[401, 'AWS_QUICK_AUTH_EXPIRED'], [403, 'AWS_QUICK_AUTH_EXPIRED'], [429, 'AWS_QUICK_THROTTLED'], [500, 'AWS_QUICK_UPSTREAM']]) { const host = createAwsQuickHostServices(ports({ transport: { requestJson: async () => ({ status, body: { secret: 'must-not-leak' } }) } })); await assert.rejects(host.services.read.methods['usage.read']({ accountRef }, call({ transport: { requestJson: async () => ({ status, body: { secret: 'must-not-leak' } }) } })), error => error.code === code && !JSON.stringify(error).includes('must-not-leak')); await host.close() } const parsed = parseEntitlements({ entitlements: [{ unitType: 'CHAT', numMinsAvailable: '2', numMinsProvisioned: '10' }] }, accountRef, now); assert.equal(parsed.windows[0].remaining, 2); assert.equal(parsed.windows[0].used, 8) })
test('build input exactly matches real files, includes contract tests and reviewed license metadata', async () => {
  await implementation(); const manifest = json('ofm-plugin.json'), build = json('ofm-build.json'), source = json('source.json'); const walk = (dir, prefix = '') => fs.readdirSync(dir, { withFileTypes: true }).flatMap(entry => entry.isDirectory() ? walk(new URL(entry.name + '/', dir), prefix + entry.name + '/') : [prefix + entry.name]); const actual = walk(root).sort()
  assert.deepEqual([...build.files].sort(), actual); assert.deepEqual(manifest.files, build.files); assert.ok(build.files.includes('tests/contract.test.mjs')); assert.deepEqual(build.licenseFiles, ['LICENSE']); assert.deepEqual(build.noticeFiles, ['NOTICE.md']); assert.equal(source.upstream.package, 'magpie-aws-quick'); assert.equal(source.upstream.version, '0.1.25'); assert.equal(source.upstream.gitHead, '4b0e92bdbb8d234f0cc84adc4bd777bf9b492168'); assert.equal(source.upstream.tarball, 'https://registry.npmjs.org/magpie-aws-quick/-/magpie-aws-quick-0.1.25.tgz'); assert.equal(source.upstream.integrity, 'sha512-rnFcNiPGe+zg0mZwjZr7ahDN+juhKGEE6gRmTuV2PXdXKEwqlN6ALbtzQv6wPSGXRIu+H96ceyLfbJl9elfKxQ=='); assert.equal(source.upstream.shasum, 'ea6279a3814964604bcd70e09b4da0bd8eaa6b54'); assert.equal(source.upstream.license, 'MIT'); assert.equal(source.verification.sha512, true); assert.equal(source.verification.shasum, true); assert.equal(source.acceptance.realUpstream, 'NOT_RUN'); assert.ok(source.gaps.length > 0); assert.ok(source.gaps.some(gap => gap.includes('0.1.25') && gap.includes('refresh'))); assert.equal(manifest.contributes.providers[0].evidence.version, '0.1.25'); assert.ok(fs.readFileSync(new URL('NOTICE.md', root), 'utf8').includes('magpie-aws-quick@0.1.25')); assert.ok(fs.readFileSync(new URL('LICENSE', root), 'utf8').includes('OFM Extensions contributors')); assert.equal(fileURLToPath(root).endsWith('aws-quick/'), process.platform !== 'win32')
})
