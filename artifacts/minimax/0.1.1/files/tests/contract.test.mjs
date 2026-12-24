import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { createHash } from 'node:crypto'
import { assertContract, normalizeManifestV3, validateExecuteSequence } from '../../../sdk/index.mjs'
import { ID, SITES, descriptors, modelsOf, usageOf, prepareRequest } from '../protocol.mjs'
import { createMiniMaxHostServices, checked } from '../host.mjs'
import { MATRIX_TOOLS } from '../matrix-schemas.mjs'
const at = 1800000000000, access = 'fixture-access-secret', refresh = 'fixture-refresh-secret', accountRef = { packageId: ID, providerId: 'minimax-code', accountId: 'fixture' }, credentialRef = { id: 'opaque-private', revision: 1 }
const modelAnswer = { providers: [{ providerId: 'minimax', config: { model_order: ['MiniMax-M3.1-Flash'], models: { 'MiniMax-M3.1-Flash': { name: 'M3 Flash', limit: { context: 524288, output: 128000 }, modalities: { input: ['text', 'image', 'video'] }, thinking_config: { mode: 'forced_on' }, thinking: { effortOptions: ['low', 'medium', 'high', 'none'] } }, 'MiniMax-M3': { limit: { context: 524288, output: 128000 }, thinking_config: { mode: 'switchable' }, modalities: { input: ['text', 'image'] } } } } }] }
const request = (kind = 'chat', model = 'MiniMax-M3.1-Flash', input = { messages: [{ role: 'user', content: 'hello' }] }, ref = accountRef) => ({ requestId: 'fixture-request', accountRef: ref, kind, modelId: `${ref.providerId}/${model}`, input })
async function* bytes(text) { const buffer = Buffer.from(text); for (let offset = 0; offset < buffer.length; offset += 2) yield buffer.subarray(offset, offset + 2) }
function stateStore() { const map = new Map(), leases = new Map(); return { async withActionLease(key, fn) { const promise = (leases.get(key) ?? Promise.resolve()).catch(() => {}).then(fn); leases.set(key, promise); try { return await promise } finally { if (leases.get(key) === promise) leases.delete(key) } }, async read(key) { return structuredClone(map.get(key) ?? { revision: 0, value: null }) }, async compareAndSwap(key, revision, value) { assert.equal((map.get(key)?.revision ?? 0), revision); map.set(key, { revision: revision + 1, value: structuredClone(value) }) } } }
function fixture(t, options = {}) {
  const now = { value: at }, ref = options.accountRef ?? accountRef, site = SITES[ref.providerId], calls = [], drafts = [], streamCancels = [], current = { value: { secrets: { site: ref.providerId, accessToken: access, refreshToken: refresh, userId: 'fixture-user', email: 'fixture@example.test', label: 'Fixture' }, expiresAt: at + 3600000 } }; let host
  const catalog = () => ({ base_resp: { status_code: 0 }, tools: Object.entries(MATRIX_TOOLS).map(([name, row]) => ({ provider: 'matrix', provider_tool_name: name, runtime_tool_name: 'connector__matrix__' + name, input_schema_json: JSON.stringify(row.input_schema) })), provider_failures: [], partial: false })
  const defaultResponse = (name, draft, privateOptions) => {
    if (name === 'device') return { status: 200, body: { user_code: 'ABCD-EFGH', device_code: 'private-device-code', verification_uri: site.account + '/activate', expires_in: 600, interval: 1 } }
    if (name === 'token') return { status: 200, body: { access_token: 'refreshed-access', refresh_token: 'refreshed-refresh', expires_in: 3600 } }
    if (name === 'identity' || name === 'identity-fallback') return { data: { userInfo: { realUserID: 'fixture-user', userEmail: 'fixture@example.test', name: 'Fixture' } }, statusInfo: { code: 0 } }
    if (name === 'models') return modelAnswer
    if (name === 'workspace') return { workspaces: [{ workspace_id: 123, workspace_type: 0, has_token_plan: true, op_group_id: 'fixture-group', token_plan_tier: 'Explore', opcredit_balance: '9.5' }] }
    if (name === 'membership') return { data: { has_token_plan: true, op_group_id: 'fixture-group', token_plan_tier: 'Explore', opcredit_balance: '9.5' } }
    if (name === 'plan' || name === 'plan-fallback') return { base_resp: { status_code: 0 }, model_remains: [{ model_name: 'general', current_interval_status: 1, current_interval_used_percent: '24%', current_interval_total_percent: '150%', start_time: at / 1000, end_time: at / 1000 + 18000, current_weekly_status: 1, current_weekly_remaining_percent: 80, weekly_boost_permille: 1500, weekly_end_time: at / 1000 + 604800 }] }
    if (name === 'title') return { current_subscribe: { current_subscribe_title: 'M Plan Explore Monthly' } }
    if (name === 'reset-list') return { base_resp: { status_code: 0 }, cards: [], total: 0 }
    if (name === 'ledger') return { details: [{ credit_type: 1, granted_amount: '1,000', remaining_amount: '9.5', expire_at_ms: at + 3600000 }, { credit_type: 2, granted_amount: '5', remaining_amount: '-1', expire_at_ms: at + 7200000 }], total_count: 2 }
    if (name === 'checkin') return { data: { days: Array.from({ length: 7 }, (_, i) => ({ day_no: i + 1, status: i < 2 ? 3 : i === 2 ? 2 : 1, is_today: i === 2, points: 10 })) } }
    if (name === 'claim') return { data: { claim_result: 1, points: 10 } }
    if (name === 'catalog') return catalog()
    if (name === 'call') return { base_resp: { status_code: 0 }, is_error: false, result_json: JSON.stringify({ ok: true, echo: JSON.parse(draft.body.arguments_json) }) }
    if (name === 'search') return { base_resp: { status_code: 0 }, results: [{ title: 'Fixture', url: 'https://example.test/', text: 'result' }] }
    throw new Error('Unknown fixture endpoint ' + name)
  }
  host = createMiniMaxHostServices({ approvedOrigins: options.approvedOrigins ?? [], clock: () => now.value, sleep: async ms => { now.value += ms }, authPorts: { bootstrapJson: async (draft, privateOptions = {}) => {
    const name = draft.endpointId.slice(draft.endpointId.indexOf('.') + 1); calls.push({ name, draft, privateOptions }); const profile = host.requestProfiles[draft.endpointId], url = new URL(profile.path, profile.origin); for (const [key, value] of Object.entries({ ...profile.queryValues, ...draft.query })) url.searchParams.set(key, value)
    drafts.push(host.signers['minimax-host']({ url: url.href, method: profile.method, headers: {}, ...(draft.body === undefined ? {} : { body: Buffer.from(JSON.stringify(draft.body)) }) }, { credential: privateOptions.credential, accountRef: { packageId: ID, providerId: profile.providerId, accountId: 'bootstrap' }, signal: privateOptions.signal })); return options.bootstrap ? options.bootstrap(name, draft, privateOptions, defaultResponse) : defaultResponse(name, draft, privateOptions)
  }, withCredential: async (_ref, fn) => { if (options.enforceExpiry && current.value.expiresAt <= now.value) throw Object.assign(new Error('AUTH_ACCOUNT_UNAVAILABLE'), { code: 'AUTH_ACCOUNT_UNAVAILABLE' }); return fn({ credential: structuredClone(current.value) }) }, refreshAccount: async (_ref, context) => { current.value = await host.adapter.refresh({ accountRef: ref, credential: structuredClone(current.value), signal: context.signal }) } } })
  const context = { accountRef: ref, credentialRef, expectedRevision: 1, artifactDigest: 'a'.repeat(64), state: stateStore(), transport: { async requestStream(prepared, streamOptions) { drafts.push(host.signers['minimax-host']({ ...prepared, body: Buffer.from(JSON.stringify(prepared.body)) }, { credential: current.value, accountRef: ref, signal: streamOptions.signal })); if (options.requestStream) return options.requestStream(prepared, streamOptions); return { status: 200, headers: {}, body: bytes(options.stream ?? 'data: {"type":"message_start","message":{"usage":{"input_tokens":10,"cache_read_input_tokens":3}}}\n\ndata: {"type":"content_block_delta","index":0,"delta":{"type":"thinking_delta","thinking":"think"}}\n\ndata: {"type":"content_block_delta","index":1,"delta":{"type":"text_delta","text":"你好"}}\n\ndata: {"type":"content_block_start","index":2,"content_block":{"type":"tool_use","id":"tool-one","name":"lookup","input":{}}}\n\ndata: {"type":"content_block_delta","index":2,"delta":{"type":"input_json_delta","partial_json":"{\\"q\\":1}"}}\n\ndata: {"type":"message_delta","delta":{"stop_reason":"tool_use"},"usage":{"output_tokens":4}}\n\ndata: {"type":"message_stop"}\n\n'), completion: Promise.resolve(), async cancel() { streamCancels.push(true) } } } } }
  t.after(() => host.close()); return { host, context, calls, drafts, current, now, catalog, streamCancels }
}
const invoke = (f, actionId, input = {}, idempotencyKey = 'fixture-action') => f.host.services.actions.invoke({ requestId: 'fixture-action', actionId, accountRef: f.context.accountRef, input, idempotencyKey, state: 'pending' }, f.context)
test('API 3 package exposes exact two regions, 16 Matrix tools and device auth', () => {
  const manifest = JSON.parse(fs.readFileSync(new URL('../ofm-plugin.json', import.meta.url))), source = JSON.parse(fs.readFileSync(new URL('../SOURCE.json', import.meta.url))); normalizeManifestV3(manifest); assert.equal(manifest.version, '0.1.1'); assert.deepEqual(manifest.contributes.providers, descriptors); assert.equal(source.reference.version, '0.2.25'); assert.match(source.registrySourceRevision, /^545c080a/); for (const row of descriptors) assertContract('ProviderDescriptor', row); assert.deepEqual(descriptors.map(row => row.id), ['minimax-code', 'minimax-code-global']); assert.equal(Object.keys(MATRIX_TOOLS).length, 16); assert.equal(manifest.contributes.tools.length, 21)
})
test('device PKCE binds both sites and polls only after its interval', async t => {
  for (const providerId of Object.keys(SITES)) { const f = fixture(t, { accountRef: { ...accountRef, providerId } }), method = providerId === 'minimax-code' ? 'device-cn' : 'device-global', input = { method: { id: method }, transactionId: 'fixture-login-' + method, nonce: '0123456789abcdef0123456789abcdef', input: {} }, waiting = await f.host.adapter.begin(input); assert.equal(waiting.presentation.userCode, 'ABCD-EFGH'); assert.equal(f.calls[0].draft.body.code_challenge_method, 'S256'); const first = await f.host.adapter.step({ ...input, privateState: waiting.privateState }); assert.equal(first.state, 'waiting'); assert.equal(f.calls.length, 1); f.now.value += 1000; const complete = await f.host.adapter.step({ ...input, privateState: waiting.privateState }); assert.equal(complete.state, 'completed'); assert.equal(complete.credential.secrets.site, providerId); assert.ok(f.calls.some(row => row.name === 'token' && row.draft.body.code_verifier.length >= 43)) }
})
test('MiniMax user-code device variant preserves milliseconds and slow-down', async t => {
  let polls = 0; const f = fixture(t, { bootstrap: (name, draft, options, next) => name === 'device' ? { status: 200, body: { user_code: 'USER-CODE', expired_in: at + 600000, interval: 200, verification_url: SITES['minimax-code'].account + '/activate' } } : name === 'token' && !polls++ ? { status: 400, body: { error: 'slow_down' } } : next(name, draft, options) }), input = { method: { id: 'device-cn' }, transactionId: 'user-code-login', nonce: '0123456789abcdef', input: {} }, waiting = await f.host.adapter.begin(input); f.now.value += 200; const pending = await f.host.adapter.step({ ...input, privateState: waiting.privateState }); assert.equal(pending.state, 'waiting'); assert.equal(f.calls.at(-1).draft.body.user_code, 'USER-CODE'); f.now.value += 1000; await f.host.adapter.step({ ...input, privateState: waiting.privateState }); assert.equal(polls, 1); f.now.value += 4200; assert.equal((await f.host.adapter.step({ ...input, privateState: waiting.privateState })).state, 'completed')
})
test('rotating refresh shares one call and reuses the result after save failure', async t => {
  const f = fixture(t), context = { accountRef, credential: f.current.value }; const [a, b] = await Promise.all([f.host.adapter.refresh(context), f.host.adapter.refresh(context)]); assert.deepEqual(a, b); assert.equal(f.calls.filter(row => row.name === 'token').length, 1); const again = await f.host.adapter.refresh(context); assert.equal(again.secrets.refreshToken, 'refreshed-refresh'); assert.equal(f.calls.filter(row => row.name === 'token').length, 1); const form = new URLSearchParams(f.drafts.find(row => row.url.includes('/oauth2/token')).body.toString()); assert.equal(form.get('refresh_token'), refresh)
})
test('refresh does not resend an uncertain single-use token and distinguishes invalid_grant', async t => {
  const f = fixture(t, { bootstrap: () => { throw Object.assign(new Error('network failed'), { code: 'NETWORK_FAILED' }) } }); await assert.rejects(f.host.adapter.refresh({ accountRef, credential: f.current.value }), /network failed/); await assert.rejects(f.host.adapter.refresh({ accountRef, credential: f.current.value }), /OUTCOME_UNKNOWN/); assert.equal(f.calls.length, 1)
  const g = fixture(t, { bootstrap: () => ({ status: 400, body: { error: 'invalid_grant' } }) }); await assert.rejects(g.host.adapter.refresh({ accountRef, credential: g.current.value }), error => error.code === 'MINIMAX_SIGN_IN_EXPIRED')
})
test('live account model limits modalities and thinking metadata remain factual', async t => {
  const f = fixture(t), models = await f.host.services.read.methods['models.list']({ accountRef }, f.context); for (const row of models) assertContract('ModelDescriptor', row); assert.equal(models[0].contextWindow, 1048576); assert.equal(models[0].maxOutput, 524288); assert.deepEqual(models[0].inputModalities, ['text', 'image', 'video']); assert.equal(models.filter(row => row.wire === 'minimax-matrix').length, 4)
  const prepared = prepareRequest({ ...request(), input: { messages: [{ role: 'user', content: 'hi' }], reasoning_effort: 'high' }, extensions: { ofmCredentialRef: credentialRef, ofmModelMetadata: models[0].extensions } }, { accountRef }); assert.equal(prepared.body.thinking.type, 'adaptive'); assert.equal(prepared.body.output_config.effort, 'high'); assert.throws(() => prepareRequest({ ...request(), input: { messages: [{ role: 'user', content: 'hi' }], reasoning_effort: 'none' }, extensions: { ofmModelMetadata: models[0].extensions } }, { accountRef }), /THINKING_REQUIRED/)
})
test('account signature includes exact desktop check-in query and isolates sites', async t => {
  const f = fixture(t); await invoke(f, 'checkin'); const draft = f.drafts.find(row => row.url.includes('/signin/claim')), url = new URL(draft.url); assert.equal(url.origin, 'https://agent.minimaxi.com'); assert.equal(url.searchParams.get('device_platform'), 'web'); assert.equal(url.searchParams.get('desktop_version'), '0.6.12'); assert.equal(url.searchParams.get('user_id'), 'fixture-user'); const md5 = text => createHash('md5').update(text).digest('hex'); assert.equal(draft.headers['x-signature'], md5(`${Math.floor(at / 1000)}I*7Cf%WZ#S&%1RlZJ&C2{}`)); assert.throws(() => f.host.signers['minimax-host']({ url: SITES['minimax-code-global'].llm + '/mavis/api/v1/llm/v1/messages', method: 'POST', body: Buffer.from('{}') }, { credential: f.current.value, accountRef: { ...accountRef, providerId: 'minimax-code-global' } }), /AUTH_SITE_MISMATCH/)
})
test('China account fallback follows only a no-response network failure', async t => {
  const f = fixture(t, { bootstrap: (name, draft, options, next) => { if (name === 'identity') throw Object.assign(new Error('TLS failed'), { code: 'TLS_FAILED' }); return next(name, draft, options) } }), result = await f.host.adapter.begin({ method: { id: 'session-cn' }, input: { session: JSON.stringify({ access, refresh, expires: at + 3600000 }) } }); assert.equal(result.state, 'completed'); assert.equal(f.calls.filter(row => row.name.startsWith('identity')).length, 2)
  const g = fixture(t, { bootstrap: () => { throw Object.assign(new Error('refused'), { status: 403 }) } }); await assert.rejects(g.host.adapter.begin({ method: { id: 'session-cn' }, input: { session: JSON.stringify({ access, refresh, expires: at + 3600000 }) } }), /refused/); assert.equal(g.calls.length, 1)
})
test('M Plan boosted windows and full credits ledger preserve units', async t => {
  const f = fixture(t), out = await f.host.services.read.methods['usage.read']({ accountRef }, f.context); assertContract('UsageSnapshot', out); assert.equal(out.plan, 'M Plan Explore Monthly'); assert.equal(out.credits, 9.5); assert.equal(out.windows[0].used, 24); assert.equal(out.windows[0].limit, 150); assert.equal(out.windows[1].used, 30); assert.equal(out.windows.at(-1).remaining, 9.5); assert.equal(out.windows.at(-1).limit, 1005); assert.equal(out.extensions.partial, false)
  const unknown = usageOf({ unknown: true, balance: null }, {}, null, accountRef, at); assert.equal(unknown.plan, null); assert.equal(unknown.state, 'unknown')
})
test('check-in claim is account-bound and durably replayed without a second claim', async t => {
  const f = fixture(t), a = await invoke(f, 'checkin'), b = await invoke(f, 'checkin'); assert.equal(a.result.outcome, 'claimed'); assert.deepEqual(a, b); assert.equal(a.result.streak, 3); assert.equal(f.calls.filter(row => row.name === 'claim').length, 1); await assert.rejects(invoke(f, 'checkin', { extra: true }), /IDEMPOTENCY_KEY_REUSED/)
})
test('live Matrix schemas govern every call and stale bundled restrictions do not win', async t => {
  let allowed = false; const f = fixture(t, { bootstrap: (name, draft, options, next) => { if (name === 'catalog') return { tools: [{ provider: 'matrix', provider_tool_name: 'new', runtime_tool_name: 'connector__matrix__new', input_schema_json: JSON.stringify({ type: 'object', properties: { prompt: { type: 'string' }, ...(allowed ? { added: { type: 'boolean' } } : {}) }, required: ['prompt'], additionalProperties: false }) }], provider_failures: [], partial: false }; return next(name, draft, options) } }); await assert.rejects(invoke(f, 'call-tool', { name: 'new', arguments: { prompt: 'x', added: true } }, 'reject-one'), /ARGUMENTS_INVALID/); assert.equal(f.calls.filter(row => row.name === 'call').length, 0); allowed = true; const result = await invoke(f, 'call-tool', { name: 'new', arguments: { prompt: 'x', added: true } }, 'accept-two'); assert.equal(result.result.echo.added, true); assert.equal(f.calls.filter(row => row.name === 'catalog').length, 2)
})
test('gateway and payload business failures are checked independently without secrets', async t => {
  assert.throws(() => checked({ base_resp: { status_code: 1008, status_msg: access } }), error => error.code === 'MINIMAX_QUOTA' && error.status === 402 && !error.message.includes(access))
  const f = fixture(t, { bootstrap: (name, draft, options, next) => name === 'call' ? { base_resp: { status_code: 0 }, result_json: JSON.stringify({ code: 2053, message: access }) } : next(name, draft, options) }); await assert.rejects(invoke(f, 'generate-image', { requests: [{ prompt: 'a' }] }), error => error.code === 'MINIMAX_QUOTA' && !error.message.includes(access))
})
test('Anthropic stream carries reasoning tool fragments and usage with identity encoding', async t => {
  const f = fixture(t), events = await Array.fromAsync(f.host.services.execute(request(), f.context)); validateExecuteSequence(events); assert.equal(events.at(-1).reason, 'tool_calls'); assert.equal(events.find(row => row.type === 'text').payload.text, '你好'); assert.equal(events.find(row => row.type === 'reasoning').payload.text, 'think'); assert.equal(events.find(row => row.type === 'usage').usage.extensions.inputTokens, 10); const signed = f.drafts.at(-1); assert.equal(signed.headers['accept-encoding'], 'identity'); assert.equal(signed.headers['x-api-key'], 'sk-xxx'); assert.equal(signed.headers['user-agent'], 'MiniMaxAgent'); assert.ok(!JSON.stringify(events).includes(access)); assert.ok(!JSON.parse(signed.body). _ofm); assert.equal(f.streamCancels.length, 1)
})
test('image operation maps requested size, resolves asset URLs and durably avoids duplicate charges', async t => {
  let assets = 0; const f = fixture(t, { bootstrap: (name, draft, options, next) => { if (name !== 'call') return next(name, draft, options); const tool = draft.body.provider_tool_name; if (tool === 'generate_image') { const args = JSON.parse(draft.body.arguments_json); assert.equal(args.requests[0].area, '1K'); assert.equal(args.requests[0].aspect_ratio, '1:1'); return { result_json: JSON.stringify({ success_items: [{ node_id: 'node-one', file_name: 'generated.png' }] }) } } if (tool === 'get_asset_url') return { result_json: JSON.stringify({ download_url: ++assets === 1 ? 'https://media.example.test/visible/a.png' : 'https://media.example.test/original/a.png' }) }; return next(name, draft, options) } }), req = request('image', 'MiniMax-Image', { prompt: 'a', size: '1024x1024' }); const events = await Array.fromAsync(f.host.services.execute(req, f.context)); validateExecuteSequence(events); assert.equal(events.at(-1).result.output.data[0].url, 'https://media.example.test/original/a.png'); await Array.fromAsync(f.host.services.execute(req, f.context)); assert.equal(f.calls.filter(row => row.name === 'call' && row.draft.body.provider_tool_name === 'generate_image').length, 1)
})
test('video submit validates current model constraints and exposes a real query task', async t => {
  const f = fixture(t, { bootstrap: (name, draft, options, next) => name === 'call' ? { result_json: JSON.stringify({ task_id: 'video-one' }) } : next(name, draft, options) }), events = await Array.fromAsync(f.host.services.execute(request('video', 'MiniMax-H3-Max', { prompt: 'a', duration: 5 }), f.context)); validateExecuteSequence(events); assert.equal(events.at(-1).result.output.queryAction, 'query-video-generation'); assert.equal(events.at(-1).result.output.queryInput.task_id, 'video-one'); const invalid = await Array.fromAsync(f.host.services.execute({ ...request('video', 'MiniMax-H3-Max', { prompt: 'a', duration: 4 }), requestId: 'bad-video' }, f.context)); assert.equal(invalid.at(-1).error.code, 'MINIMAX_TOOL_ARGUMENTS_INVALID')
})
test('named native web search uses the chosen account and retains upstream sources', async t => { const f = fixture(t), result = await invoke(f, 'web-search', { query: 'fixture', search_type: 'news' }); assert.equal(result.result.results[0].url, 'https://example.test/'); assert.equal(f.calls.at(-1).name, 'search') })
test('truncated stream and denied OAuth device response fail without secret-bearing diagnostics', async t => {
  const f = fixture(t, { stream: 'data: {"type":"content_block_delta","delta":{"text":"partial"}}\n\n' }), events = await Array.fromAsync(f.host.services.execute(request(), f.context)); validateExecuteSequence(events); assert.equal(events.at(-1).error.code, 'MINIMAX_STREAM_TRUNCATED'); const controller = new AbortController(); controller.abort(); await assert.rejects(Array.fromAsync(f.host.services.execute(request(), { ...f.context, signal: controller.signal })), /CANCELLED/)
})
test('native image operation imports a host resource through a temporary exact asset profile', async t => {
  const f = fixture(t, { approvedOrigins: ['https://media.example.test'], bootstrap: (name, draft, options, next) => { if (name !== 'call') return next(name, draft, options); return { result_json: JSON.stringify(draft.body.provider_tool_name === 'generate_image' ? { success_items: [{ node_id: 'native-node', file_name: 'native.png' }] } : { download_url: 'https://media.example.test/generated/native.png?signature=fixture-only&expires=1900000000' }) } } }), downloads = [], context = { ...f.context, async download(spec) { const matches = Object.values(f.host.requestProfiles).filter(row => row.origin === 'https://media.example.test'); assert.equal(matches.length, 1); assert.equal(matches[0].path, '/generated/native.png'); assert.equal(matches[0].queryValues.signature, 'fixture-only'); assert.equal(matches[0].signerId, undefined); assert.equal(spec.plan.credentialRef, undefined); assert.equal(spec.options.maxRedirects, 0); downloads.push(spec); return { id: 'native-resource', accountRef, mimeType: spec.mimeType, byteLength: 4, sha256: 'a'.repeat(64), expiresAt: at + 3600000, source: { packageId: ID, providerId: accountRef.providerId, operationId: 'fixture-job' }, download: { kind: 'host', resourceId: 'native-resource' } } } }, result = await f.host.operations.adapter.create(request('image', 'MiniMax-Image', { prompt: 'a' }), context)
  assert.equal(result.state, 'succeeded'); assert.equal(result.output.images[0].resourceId, 'native-resource'); assert.ok(!JSON.stringify(result).includes('signature')); assert.equal(downloads.length, 1); assert.ok(!Object.values(f.host.requestProfiles).some(row => row.origin === 'https://media.example.test'))
})
test('native video operation persists real task identifiers, polls, imports and explains local cancellation', async t => {
  let polled = 0; const f = fixture(t, { approvedOrigins: ['https://media.example.test'], bootstrap: (name, draft, options, next) => { if (name !== 'call') return next(name, draft, options); const tool = draft.body.provider_tool_name; return { result_json: JSON.stringify(tool === 'submit_video_generation' ? { task_id: 'real-task' } : tool === 'query_video_generation' ? ++polled === 1 ? { status: 'running', progress: 40 } : { status: 'completed', node_id: 'video-node' } : { download_url: 'https://media.example.test/generated/video.mp4?signature=fixed' }) } } }), context = { ...f.context, download: async spec => { assert.equal(spec.mimeType, 'video/mp4'); return { id: 'video-resource' } } }, created = await f.host.operations.adapter.create(request('video', 'MiniMax-H3', { prompt: 'a', duration: 6 }), context), handle = { accountRef, kind: 'video', state: 'queued' }, scoped = { ...context, upstreamJobId: created.upstreamJobId }
  assert.equal(created.state, 'queued'); assert.equal(created.upstreamJobId, 'MiniMax-H3::real-task'); const running = await f.host.operations.adapter.get(handle, scoped); assert.equal(running.state, 'running'); assert.equal(running.progress, 0.4); const done = await f.host.operations.adapter.get({ ...handle, state: 'running' }, scoped); assert.equal(done.state, 'succeeded'); assert.equal(done.output.resourceId, 'video-resource'); const cancelled = await f.host.operations.adapter.cancel(handle, context); assert.equal(cancelled.state, 'cancelled'); assert.equal(cancelled.extensions.upstreamMayContinue, true)
})
test('ungranted CDN origins are refused while the generation result remains replayable', async t => {
  const f = fixture(t, { bootstrap: (name, draft, options, next) => name === 'call' ? { result_json: JSON.stringify(draft.body.provider_tool_name === 'generate_image' ? { success_items: [{ node_id: 'ungranted-node', file_name: 'native.png' }] } : { download_url: 'https://ungranted.example.test/native.png' }) } : next(name, draft, options) }), context = { ...f.context, download: async () => assert.fail('No ungranted download') }, input = request('image', 'MiniMax-Image', { prompt: 'a' })
  await assert.rejects(f.host.operations.adapter.create(input, context), /ORIGIN_REQUIRED/); await assert.rejects(f.host.operations.adapter.create(input, context), /ORIGIN_REQUIRED/); assert.equal(f.calls.filter(row => row.name === 'call' && row.draft.body.provider_tool_name === 'generate_image').length, 1)
})
test('an expired vault lease refreshes before a model or account read', async t => { const f = fixture(t, { enforceExpiry: true }); f.current.value.expiresAt = at - 1000; const models = await f.host.services.read.methods['models.list']({ accountRef }, f.context); assert.ok(models.length); assert.equal(f.calls.filter(row => row.name === 'token').length, 1); assert.equal(f.current.value.secrets.accessToken, 'refreshed-access') })
test('a named Matrix action accepts a parameter newly added to the live schema', async t => {
  const f = fixture(t, { bootstrap: (name, draft, options, next) => name === 'catalog' ? { tools: [{ provider: 'matrix', provider_tool_name: 'generate_image', runtime_tool_name: 'connector__matrix__generate_image', input_schema_json: JSON.stringify({ type: 'object', properties: { requests: { type: 'array' }, new_parameter: { type: 'boolean' } }, required: ['requests'], additionalProperties: false }) }], provider_failures: [], partial: false } : next(name, draft, options) }), out = await invoke(f, 'generate-image', { requests: [{ prompt: 'x' }], new_parameter: true }, 'named-live-new'); assert.equal(out.result.echo.new_parameter, true)
})
test('native search hook returns normalized source pages for the selected account', async t => { const f = fixture(t), pages = await f.host.services.search.execute({ query: 'fixture', count: 2 }, f.context); assert.deepEqual(pages, [{ title: 'Fixture', url: 'https://example.test/', text: 'result', age: '' }]); assert.equal(f.calls.at(-1).draft.body.count, 2) })
test('partial membership fields preserve the personal workspace balance and tier', async t => { const f = fixture(t, { bootstrap: (name, draft, options, next) => name === 'membership' ? { data: { has_token_plan: true } } : next(name, draft, options) }), out = await f.host.services.read.methods['usage.read']({ accountRef }, f.context); assert.equal(out.credits, 9.5); assert.equal(out.plan, 'M Plan Explore Monthly'); assert.equal(out.extensions.groupId, 'fixture-group') })
test('a successful workspace response with no personal workspace is Free rather than unknown', async t => { const f = fixture(t, { bootstrap: (name, draft, options, next) => name === 'workspace' ? { workspaces: [] } : next(name, draft, options) }), out = await f.host.services.read.methods['usage.read']({ accountRef }, f.context); assert.equal(out.plan, 'Free'); assert.ok(!f.calls.some(row => row.name === 'plan')) })

test('model config reports offered maxContext only above the verified window and M4 keeps its measured limits', async t => {
  const rows = {
    'DeepSeek-Flash': { limit: { context: 400000, output: 128000 }, context_window_options: [400000, 1000000], modalities: { input: ['text'] } },
    'MiniMax-M4': { limit: { context: 400000, output: 128000 }, context_window_options: [1000000], modalities: { input: ['text'] } },
    'MiniMax-M3.1-Flash': { limit: { context: 400000, output: 128000 }, context_window_options: ['1000000', 'x', null, -1], modalities: { input: ['text'] } },
  }
  const f = fixture(t, { bootstrap: (name, draft, options, next) => name === 'models' ? { providers: [{ providerId: 'minimax', config: { model_order: Object.keys(rows), models: rows } }] } : next(name, draft, options) })
  const models = await f.host.services.read.methods['models.list']({ accountRef }, f.context), byId = id => models.find(row => row.upstreamId === id)
  assert.equal(byId('DeepSeek-Flash').contextWindow, 400000); assert.equal(byId('DeepSeek-Flash').extensions.maxContext, 1000000)
  assert.equal(byId('MiniMax-M4').contextWindow, 1048536); assert.equal(byId('MiniMax-M4').maxOutput, 262144); assert.equal(byId('MiniMax-M4').extensions.maxContext, undefined)
  assert.equal(byId('MiniMax-M3.1-Flash').extensions.maxContext, undefined)
})

test('usage marks free credits, lists fallback plan windows and reads sorted reset cards', async t => {
  const quota = { base_resp: { status_code: 0 }, model_remains: [
    { model_name: 'general', current_interval_status: 1, current_interval_used_percent: '98.5%', current_interval_total_percent: '100%', current_weekly_status: 1, current_weekly_remaining_percent: 80, weekly_end_time: at / 1000 + 604800 },
    { model_name: 'video', current_interval_status: 1, current_interval_used_percent: '100%', current_interval_total_percent: '100%', current_weekly_status: 1, current_weekly_remaining_percent: 50, weekly_end_time: at / 1000 + 604800 },
  ] }
  const ledger = { details: [{ credit_type: 1, granted_amount: '100', remaining_amount: '50', expire_at_ms: at + 1000 }, { credit_type: 2, granted_amount: '50', remaining_amount: '20', expire_at_ms: at + 2000 }], total_count: 2 }
  const cards = { base_resp: { status_code: 0 }, total: 3, cards: [
    { source_type: 'campaign', out_biz_no: 'later', expire_time: at + 9000 }, { source_type: 'campaign', out_biz_no: 'soon', expire_time: at + 2000 }, { source_type: 'campaign', out_biz_no: 'gone', expire_time: at - 1 },
  ] }
  const f = fixture(t, { bootstrap: (name, draft, options, next) => name === 'plan' ? quota : name === 'ledger' ? ledger : name === 'reset-list' ? cards : next(name, draft, options) })
  const out = await f.host.services.read.methods['usage.read']({ accountRef }, f.context)
  assert.equal(out.extensions.creditsAside, true); assert.equal(out.extensions.creditsFree, true)
  assert.deepEqual(out.extensions.creditsFallback, ['general-interval'])
  assert.deepEqual(out.extensions.minimax.resets, { count: 2, until: new Date(at + 2000).toISOString(), each: [{ until: new Date(at + 2000).toISOString() }, { until: new Date(at + 9000).toISOString() }] })
  assert.equal(out.extensions.minimax.signIn, 'renewed')
  const reset = f.drafts.find(row => row.url.includes('/backend/account/reset_card/list')); assert.match(reset.url, /page=1/); assert.match(reset.url, /size=20/); assert.equal(reset.headers['x-group-id'], 'fixture-group')
})

test('credits fallback requires remaining credits and compares absolute windows as percentages', () => {
  const member = { hasTokenPlan: true, tier: 'Explore', title: 'M Plan Explore Monthly', balance: 100, groupId: 'fixture-group', expiresAt: null }
  const scenario = (used, cap, usedPercent, granted, remaining) => usageOf(member, { model_remains: [
    { model_name: 'general', current_interval_status: 1, current_interval_used_percent: usedPercent, current_interval_used_count: used, current_interval_total_count: cap },
  ] }, [{ credit_type: 1, granted_amount: String(granted), remaining_amount: String(remaining), expire_at_ms: at + 1000 }], accountRef, at)
  const smallUse = scenario(100, 1000, '10%', 1000, 800)
  assert.equal(smallUse.windows.find(w => w.id === 'credits').used, 200)
  assert.equal(smallUse.windows.find(w => w.id === 'general-interval').unit, 'items')
  assert.deepEqual(smallUse.extensions.creditsFallback, [])
  const lowCreditsUse = scenario(100, 1000, '10%', 1000, 950)
  assert.equal(lowCreditsUse.windows.find(w => w.id === 'credits').used, 50)
  assert.deepEqual(lowCreditsUse.extensions.creditsFallback, [])
  const nearLimit = scenario(980, 1000, '98%', 1000, 800)
  assert.deepEqual(nearLimit.extensions.creditsFallback, ['general-interval'])
  const largePool = scenario(980, 1000, '98%', 10000, 9900)
  assert.equal(largePool.windows.find(w => w.id === 'credits').used, 100)
  assert.deepEqual(largePool.extensions.creditsFallback, ['general-interval'])
  const exhausted = scenario(980, 1000, '98%', 1000, 0)
  assert.equal(exhausted.windows.find(w => w.id === 'credits').remaining, 0)
  assert.deepEqual(exhausted.extensions.creditsFallback, [])
})

test('boosted 150% windows compare against their boosted limit instead of raw percent points', () => {
  const member = { hasTokenPlan: true, tier: 'Explore', title: 'M Plan Explore Monthly', balance: 100, groupId: 'fixture-group', expiresAt: null }
  const scenario = usedPercent => usageOf(member, { model_remains: [
    { model_name: 'general', current_weekly_status: 1, current_weekly_used_percent: usedPercent, current_weekly_total_percent: '150%', weekly_boost_permille: 1500, weekly_end_time: at / 1000 + 604800 },
  ] }, [{ credit_type: 1, granted_amount: '1000', remaining_amount: '900', expire_at_ms: at + 1000 }], accountRef, at)
  const partial = scenario('100%'), partialWeekly = partial.windows.find(w => w.id === 'general-weekly')
  assert.equal(partialWeekly.unit, '%'); assert.equal(partialWeekly.limit, 150); assert.equal(partialWeekly.used, 100)
  assert.deepEqual(partial.extensions.creditsFallback, [])
  const nearLimit = scenario('147%'), nearWeekly = nearLimit.windows.find(w => w.id === 'general-weekly')
  assert.equal(nearWeekly.limit, 150); assert.equal(nearWeekly.used, 147)
  assert.deepEqual(nearLimit.extensions.creditsFallback, ['general-weekly'])
})

test('free accounts do not read reset cards and Global check-in unavailable codes are ineligible', async t => {
  const free = fixture(t, { bootstrap: (name, draft, options, next) => name === 'workspace' ? { workspaces: [{ workspace_id: 123, workspace_type: 0, has_token_plan: false }] } : name === 'membership' ? { data: { has_token_plan: false } } : next(name, draft, options) })
  const freeUsage = await free.host.services.read.methods['usage.read']({ accountRef }, free.context); assert.equal(freeUsage.extensions.minimax.resets, undefined); assert.ok(!free.calls.some(row => row.name === 'reset-list'))
  const globalRef = { ...accountRef, providerId: 'minimax-code-global' }
  const unavailable = fixture(t, { accountRef: globalRef, bootstrap: (name, draft, options, next) => name === 'checkin' ? { status: 200, body: { base_resp: { status_code: 1406010471, status_msg: 'Daily check-in Credits are currently unavailable' } } } : next(name, draft, options) })
  const one = await invoke(unavailable, 'checkin'); assert.equal(one.result.outcome, 'ineligible')
  const unpaid = fixture(t, { accountRef: globalRef, bootstrap: (name, draft, options, next) => name === 'checkin' ? { status: 500, body: { base_resp: { status_code: 1406011050, status_msg: 'paid plan required' } } } : name === 'plan-fallback' ? { base_resp: { status_code: 2062 } } : next(name, draft, options) })
  const two = await invoke(unpaid, 'checkin'); assert.equal(two.result.outcome, 'ineligible'); assert.match(two.result.message, /paid plan/i)
})

test('1008 is classified as a non-retryable model refusal while account quota stays account-wide', async t => {
  let classifier
  const f = fixture(t, { requestStream: async (prepared, options) => { classifier = options.trustedHttpFailure.classify; throw Object.assign(new Error('model unpaid'), { code: 'MINIMAX_MODEL_UNPAID', status: 429 }) } })
  const events = await Array.fromAsync(f.host.services.execute(request('chat', 'MiniMax-M3.1-Flash'), f.context)); validateExecuteSequence(events)
  assert.equal(classifier({ status: 402, diagnostic: { error: { message: 'insufficient balance (1008)' } } }).code, 'MINIMAX_MODEL_UNPAID')
  assert.equal(classifier({ status: 403, diagnostic: { base_resp: { status_code: 1008 } } }).code, 'MINIMAX_MODEL_UNPAID')
  assert.equal(classifier({ status: 402, diagnostic: { error: { message: '积分余额不足' } } }).code, 'MINIMAX_QUOTA')
  const error = events.at(-1).error; assert.equal(error.code, 'MINIMAX_MODEL_UNPAID'); assert.equal(error.retryable, false); assert.deepEqual(error.details, { status: 403, model: 'MiniMax-M3.1-Flash' })
  const streamed = fixture(t, { stream: 'data: {"type":"error","error":{"type":"permission_error","message":"insufficient balance (1008)"}}\n\n' })
  const out = await Array.fromAsync(streamed.host.services.execute(request('chat', 'MiniMax-M3.1-Flash'), streamed.context)); assert.equal(out.at(-1).error.code, 'MINIMAX_MODEL_UNPAID'); assert.equal(out.at(-1).error.retryable, false)
})

test('a failed model refresh keeps the account-scoped last good catalogue', async t => {
  let calls = 0
  const f = fixture(t, { bootstrap: (name, draft, options, next) => { if (name === 'models' && ++calls > 1) throw Object.assign(new Error('catalog down'), { status: 503 }); return next(name, draft, options) } })
  const first = await f.host.services.read.methods['models.list']({ accountRef }, f.context), second = await f.host.services.read.methods['models.refresh']({ accountRef }, f.context)
  assert.ok(first.length > 0); assert.deepEqual(second.map(row => row.id), first.map(row => row.id)); assert.equal(calls, 2)
})
