import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { createHash, createHmac } from 'node:crypto'
import { assertContract, normalizeManifestV3, verifySdkLock } from '../../../sdk/index.mjs'
import { ID, ACCOUNT, GATEWAY, WEB, descriptor, phoneOf, modelsOf, usageOf, business, normalizeChat, prepareRequest, SESSION_TTL, midnight, BODY_CAP, businessDate, videoBody } from '../protocol.mjs'
import { createLoomyHostServices } from '../host.mjs'
import { createPlugin } from '../main.mjs'
import { errorOf, pieces } from '../stream.mjs'
const accountRef = { packageId: ID, providerId: ID, accountId: 'fixture-account' }, credentialRef = { id: 'opaque-credential', revision: 1 }, credential = { secrets: { session: 'private-session' } }
const modelReply = { data: [{ id: 'spark-x', name: 'Spark X (x0.1)', capabilities: { reasoning: true, function_calling: true, vision: false }, context_window: 128000, max_tokens: 8192 }, { id: 'deepseek-v4-flash-0731', name: 'DS (x3.0)', capabilities: { vision: true } }, { id: 'Hy-Image-3.5-preview', name: 'Hy Image', type: 'image' }] }
const points = (daily = 10, balance = 20, limit = 100) => ({ code: '000000', data: { data: { dailyBalance: daily, balance, dailyLimitPoints: limit, dailyRemainingPoints: daily } } })
const collect = async source => { const out = []; for await (const value of source) out.push(value); return out }
const bytes = async function* (text) { const all = Buffer.from(text); for (let at = 0; at < all.length; at += 9) yield all.subarray(at, at + 9) }
const frame = value => 'data: ' + (typeof value === 'string' ? value : JSON.stringify(value)) + '\n\n'
const envelope = (kind = 'chat', input = { messages: [{ role: 'user', content: '你好' }] }) => ({ requestId: 'fixture-request', accountRef, kind, modelId: kind === 'chat' ? 'loomy/spark-x' : 'loomy/Hy-Image-3.5-preview', input })
function stateStore() {
  const rows = new Map(), locks = new Map()
  return { rows, async read(key) { return structuredClone(rows.get(key) ?? { revision: 0, value: null }) }, async compareAndSwap(key, revision, value) { const old = rows.get(key) ?? { revision: 0 }; assert.equal(old.revision, revision); const result = { revision: revision + 1, value: structuredClone(value) }; rows.set(key, result); return structuredClone(result) }, async withActionLease(key, fn) { const before = locks.get(key) ?? Promise.resolve(), next = before.catch(() => {}).then(fn); locks.set(key, next); try { return await next } finally { if (locks.get(key) === next) locks.delete(key) } } }
}
function fixture(options = {}) {
  const seen = [], authPorts = { async bootstrapJson(plan) { seen.push(plan); if (plan.endpointId === 'loomy.sms-send') return { code: '000000', data: { msgid: 'private-message-id' } }; if (plan.endpointId === 'loomy.sms-check') return { code: '000000', data: { session: 'private-session', userid: 'vendor-user-1' } }; if (plan.endpointId === 'loomy.models') return modelReply; throw new Error('Unexpected ' + plan.endpointId) }, ...options.authPorts }, host = createLoomyHostServices({ ...options, authPorts, clock: options.clock ?? (() => 1000) })
  const context = { accountRef, credentialRef, expectedRevision: 1, artifactDigest: 'a'.repeat(64), state: stateStore(), signal: new AbortController().signal, transport: { async requestJson(plan) { seen.push(plan); if (plan.url.endsWith('/models')) return modelReply; if (plan.url.includes('/points/records')) return points(); throw new Error('Unexpected ' + plan.url) } } }
  return { host, context, seen }
}

test('locked API3 SDK validates manifest and both factory contracts', async () => {
  assert.equal(verifySdkLock().artifactDigest, JSON.parse(fs.readFileSync(new URL('../../../sdk/sdk.lock.json', import.meta.url))).artifactDigest); normalizeManifestV3(JSON.parse(fs.readFileSync(new URL('../ofm-plugin.json', import.meta.url))))
  for (const contract of ['ofm-native-mechanism/1', 'ofm-provider-api/3']) assertContract('DescribeResult', (await createPlugin({ contract, packageId: ID, version: '0.1.1' })).providers.loomy.describe())
  assert.deepEqual(descriptor.operationKinds, ['chat', 'image', 'video']); await assert.rejects(createPlugin({ contract: 'wrong', packageId: ID, version: '0.1.0' }), { code: 'LOOMY_FACTORY_SCOPE' })
})

test('phone normalization, resumable SMS login, nonce binding and requested fourteen-day session', async t => {
  assert.equal(phoneOf('+86 138-0013-8000'), '13800138000'); assert.throws(() => phoneOf('12345'), { code: 'LOOMY_PHONE_INVALID' })
  const { host, seen } = fixture(), auth = { method: { id: 'sms' }, transactionId: 'auth-1', nonce: 'authority-nonce', input: { phone: '13800138000' } }
  const pending = await host.adapter.begin(auth); await host.close(); assert.equal(JSON.stringify(pending.presentation).includes('private-message-id'), false); assert.equal(JSON.stringify(pending.presentation).includes('13800138000'), false)
  const restored = fixture(); t.after(() => restored.host.close()); const done = await restored.host.adapter.step({ ...auth, privateState: structuredClone(pending.privateState), input: { code: '123456' } })
  assert.equal(done.credential.secrets.session, 'private-session'); assert.equal(done.credential.expiresAt, 1000 + SESSION_TTL); assert.equal(done.label, '138****8000'); assert.equal(seen[0].body.param.expire, 300); assert.equal(restored.seen[0].body.param.expire, 1209600)
  await assert.rejects(restored.host.adapter.step({ ...auth, nonce: 'wrong', privateState: pending.privateState, input: { code: '123456' } }), { code: 'LOOMY_AUTH_TRANSACTION_MISMATCH' })
  await assert.rejects(restored.host.adapter.refresh({ credential }), { code: 'LOOMY_SIGN_IN_REQUIRED' })
})

test('manual session is verified against live models and never scans a home credential store', async t => {
  const { host, seen } = fixture(); t.after(() => host.close()); const result = await host.adapter.begin({ method: { id: 'session' }, input: { session: 'private-session' } }); assert.equal(result.state, 'completed'); assert.equal(result.credential.expiresAt, undefined); assert.equal(seen[0].endpointId, 'loomy.models')
})

test('account HMAC binds exact serialized body, path, date, nonce and Content-MD5', async t => {
  const { host } = fixture(); t.after(() => host.close()); const body = Buffer.from(JSON.stringify({ base: { appid: 'GM3LOOMY' }, param: { phone: '13800138000' } })), path = '/login/phone/sendMsgCode', signed = host.signers['loomy-account']({ url: ACCOUNT + path, method: 'POST', body }, {})
  const md5 = createHash('md5').update(body).digest('base64'), expected = createHmac('sha1', 'zsak6eadrbawz683wf5r3m2snrwj868r').update(['POST', path, '', md5, 'application/json', signed.headers.date, signed.headers.nonce, '', ''].join('\n')).digest('base64')
  assert.equal(signed.headers.authorization, 'account 2thryby66wxi53sk:' + expected); assert.equal(signed.headers['content-md5'], md5); assert.deepEqual(signed.body, body)
  assert.throws(() => host.signers['loomy-account']({ url: ACCOUNT + '/unrelated', method: 'POST', body }, {}), { code: 'LOOMY_ENDPOINT_DENIED' })
})

test('gateway signer sends both session headers and UTF-8 charset, and image asks JSON', async t => {
  const { host } = fixture(); t.after(() => host.close())
  for (const [path, accept] of [['/api/v1/chat/completions', 'text/event-stream'], ['/api/v1/images/generations', 'application/json']]) { const signed = host.signers['loomy-session']({ url: GATEWAY + path, method: 'POST', body: Buffer.from('{}') }, { accountRef, credential }); assert.equal(signed.headers.token, 'private-session'); assert.equal(signed.headers.authorization, 'Bearer private-session'); assert.equal(signed.headers['content-type'], 'application/json;charset=utf-8'); assert.equal(signed.headers.accept, accept) }
  assert.throws(() => host.signers['loomy-session']({ url: GATEWAY + '/api/v1/chat/completions?token=leak', method: 'POST' }, { accountRef, credential }), { code: 'LOOMY_ENDPOINT_DENIED' })
})

test('live catalog keeps vendor tools, modalities and point rates; reviewed image IDs are explicit', () => {
  const rows = modelsOf(modelReply, accountRef, 1000); rows.forEach(model => assertContract('ModelDescriptor', model)); const spark = rows.find(row => row.upstreamId === 'spark-x'); assert.equal(spark.name, 'Spark X'); assert.equal(spark.extensions.pointRate, 0.1); assert.equal(spark.tools, true); assert.equal(spark.contextWindow, 128000)
  assert.deepEqual(rows.find(row => row.upstreamId === 'deepseek-v4-flash-0731').inputModalities, ['text', 'image']); assert.equal(rows.find(row => row.upstreamId === 'qwen-image-3.0-pro').extensions.upstreamAvailability, 'NOT_RUN')
  assert.throws(() => modelsOf({ code: '100002', data: [] }, accountRef, 1000), { code: 'LOOMY_SESSION_EXPIRED' }); assert.throws(() => modelsOf({ data: [] }, accountRef, 1000), { code: 'LOOMY_EMPTY_MODEL_CATALOG' })
})

test('reasoning folds only supported levels and legacy DeepSeek alone receives data-URI markers', () => {
  const content = [{ type: 'text', text: 'look' }, { type: 'image_url', image_url: { url: 'data:image/png;base64,eA==' } }, { type: 'image_url', image_url: { url: 'https://example.com/pic.png' } }], input = { messages: [{ role: 'user', content }], reasoning_effort: 'max', reasoning: { effort: 'ultra' }, tools: [{ type: 'function', function: { name: 'lookup', parameters: { type: 'object' } } }] }
  const old = normalizeChat(input, 'deepseek-v4-flash-0731'); assert.equal(old.reasoning_effort, 'high'); assert.equal(old.reasoning.effort, undefined); assert.match(old.messages[0].content[0].text, /<image_base64>/); assert.equal(old.messages[0].content[1].image_url.url, 'https://example.com/pic.png'); assert.deepEqual(old.tools, input.tools)
  for (const id of ['deepseek-v4.1-flash', 'deepseek-v4-flash-1017']) assert.deepEqual(normalizeChat(input, id).messages, input.messages)
  assert.equal(input.messages[0].content.length, 3); assertContract('PreparedRequest', prepareRequest(envelope(), { accountRef }))
})

test('usage routes on daily plus permanent wallets, preserves zeros and unknown amounts and Beijing expiry', () => {
  const at = Date.parse('2026-11-28T15:59:59Z'), result = usageOf(points(0, 20), accountRef, at); assertContract('UsageSnapshot', result); assert.equal(result.credits, 20); assert.equal(result.windows[0].used, 100); assert.equal(result.windows[0].limit, 120); assert.equal(result.windows[0].resetsAt, null); assert.equal(result.windows[1].resetsAt, Date.parse('2026-11-28T16:00:00Z'))
  const partial = usageOf({ code: '000000', data: { dailyBalance: 0 } }, accountRef, at); assertContract('UsageSnapshot', partial); assert.equal(partial.credits, null); assert.equal(partial.windows[0].limit, null); assert.equal(partial.windows[0].remaining, 0)
  assert.throws(() => usageOf({ code: '000000', data: { records: [] } }, accountRef, at), { code: 'LOOMY_BALANCE_FIELDS_MISSING' }); assert.equal(midnight(at), result.windows[1].resetsAt)
})

test('business auth codes expire sessions; proxy HTTP denial keeps login and length errors keep vendor status', () => {
  assert.throws(() => business({ code: '100002' }), { code: 'LOOMY_SESSION_EXPIRED', status: 401 }); assert.throws(() => business({ code: '020002' }, 403), { code: 'LOOMY_SESSION_EXPIRED' }); assert.throws(() => business({}, 401), { code: 'LOOMY_GATEWAY_BLOCKED', status: 502 })
  assert.equal(errorOf(403, '<html>denied</html>').code, 'LOOMY_GATEWAY_BLOCKED'); assert.equal(errorOf(400, { error: { message: '内容太长了，请精简输入' } }).details.status, 400); assert.equal(errorOf(200, { code: '100002' }).details.status, 401)
})

test('stream handles fragmented UTF-8, reasoning and tools and rejects successful-HTTP business refusals', async () => {
  const events = await collect(pieces(bytes(frame({ choices: [{ delta: { content: '你好', reasoning_content: 'think', tool_calls: [{ id: 'call-1', index: 0, function: { name: 'lookup', arguments: '{"q":' } }] } }] }) + frame({ choices: [{ delta: { tool_calls: [{ index: 0, function: { arguments: '"x"}' } }] }, finish_reason: 'tool_calls' }], usage: { prompt_tokens: 5 } }) + frame('[DONE]')))); assert.equal(events[0].payload.text, '你好'); assert.equal(events.filter(row => row.type === 'tool-call').map(row => row.payload.fragment).join(''), '{"q":"x"}'); assert.equal(events.at(-1).reason, 'tool_calls')
  await assert.rejects(collect(pieces(bytes('{"code":"100002","desc":"private vendor message"}'))), error => error.failure.code === 'LOOMY_SESSION_EXPIRED')
  await assert.rejects(collect(pieces(bytes(frame({ choices: [{ delta: { content: 'partial' } }] })))), { code: 'LOOMY_STREAM_TRUNCATED' })
})

test('website checkin uses the account cookie, confirms the day and persists the idempotent verdict', async t => {
  const { host, context } = fixture(); t.after(() => host.close()); let webPosts = 0; const date = businessDate(1000)
  context.transport.requestJson = async plan => { assert.equal(plan.url, WEB + '/api/workspace/points/daily-check-in'); assert.equal(plan.method, 'POST'); assert.deepEqual(plan.body, { businessDate: date }); webPosts++; return { success: true, data: { dailyCheckIn: { status: 'claimed', businessDate: date, amount: 5000, resetsAt: date + 'T16:00:00.000Z' } } } }
  const action = { requestId: 'checkin-1', actionId: 'checkin', accountRef, input: {}, idempotencyKey: 'same-key', state: 'running' }, result = await host.services.actions.invoke(action, context)
  assertContract('ActionInvocation', result); assert.equal(result.state, 'succeeded'); assert.equal(result.result.outcome, 'done'); assert.equal(result.result.credits, 5000); assert.equal(result.result.until, date + 'T16:00:00.000Z')
  const repeated = await host.services.actions.invoke(action, context); assert.deepEqual(result.result, repeated.result); assert.equal(webPosts, 1)
})

test('checkin without a website cookie sends nothing and a refused day is recorded as failed without replay', async t => {
  const { host, context } = fixture(); t.after(() => host.close()); let posts = 0
  const action = { requestId: 'checkin-1', actionId: 'checkin', accountRef, input: {}, idempotencyKey: 'uncertain-key', state: 'running' }
  context.transport.requestJson = async plan => { posts++; return { success: false, code: 'E_DAY', message: 'today already claimed elsewhere' } }
  const refused = await host.services.actions.invoke(action, context); assert.equal(refused.state, 'succeeded'); assert.equal(refused.result.outcome, 'failed'); assert.match(refused.result.message, /未签到/); assert.equal(posts, 1)
  const again = await host.services.actions.invoke(action, context); assert.deepEqual(again.result, refused.result); assert.equal(posts, 1)
  const signer = fixture(); t.after(() => signer.host.close())
  assert.throws(() => signer.host.signers['loomy-web']({ url: WEB + '/api/workspace/points/daily-check-in', method: 'POST', body: {} }, { credential: { secrets: { session: 'private-session' } } }), { code: 'LOOMY_WEB_SESSION_REQUIRED' })
  const signed = signer.host.signers['loomy-web']({ url: WEB + '/api/workspace/points/daily-check-in', method: 'POST', body: {} }, { credential: { secrets: { session: 'private-session', webSession: 'web-cookie' } } })
  assert.equal(signed.headers.cookie, 'loomy_web_session=web-cookie'); assert.equal(JSON.stringify(signed.headers).includes('private-session'), false)
})

test('image operations call the actual generation route and import only declared exact CDN bytes without credentials', async t => {
  const { host, context } = fixture({ approvedOrigins: ['https://images.example.invalid'] }); t.after(() => host.close()); let downloaded, probed
  context.transport.requestJson = async plan => plan.url.endsWith('/models') ? modelReply : (assert.equal(plan.url, GATEWAY + '/api/v1/images/generations'), assert.equal(plan.body.prompt, 'a cat'), { data: [{ url: 'https://images.example.invalid/output.png?signature=private-image-ticket' }], points_consumed: 110 })
  context.request = async plan => { probed = plan; return { headers: { 'content-type': 'image/png' }, async cancel() {} } }; context.download = async spec => { downloaded = spec; return { id: 'owned-resource' } }
  const result = await host.operations.adapter.create(envelope('image', { prompt: 'a cat' }), context); assert.equal(result.state, 'succeeded'); assert.deepEqual(result.output.images, [{ resourceId: 'owned-resource' }]); assert.equal(result.output.pointsConsumed, 110); assert.equal(JSON.stringify(result).includes('private-image-ticket'), false); assert.equal(probed.credentialRef, undefined); assert.equal(downloaded.plan.credentialRef, undefined); assert.equal(downloaded.mimeType, 'image/png'); assert.equal(Object.keys(host.requestProfiles).some(key => key.startsWith('loomy.asset-')), false)
  assert.throws(() => prepareRequest(envelope('image', { prompt: 'cat', image: 'input' }), { accountRef }), { code: 'LOOMY_IMAGE_GENERATION_ONLY' })
})

test('image download denies an ungranted origin and requires no wildcard permissions', async t => {
  const { host, context } = fixture(); t.after(() => host.close()); context.transport.requestJson = async plan => plan.url.endsWith('/models') ? modelReply : { data: [{ url: 'https://ungranted.example.invalid/image.png' }] }
  await assert.rejects(host.operations.adapter.create(envelope('image', { prompt: 'cat' }), context), error => error.code === 'LOOMY_ASSET_NETWORK_GRANT_REQUIRED' && error.requiredNetworkOrigins[0] === 'https://ungranted.example.invalid')
  assert.throws(() => createLoomyHostServices({ configuration: { imageOrigins: ['https://*.example.invalid'] } }), { code: 'LOOMY_IMAGE_ORIGIN_INVALID' })
})

test('host chat emits SDK events and cancellation, scopes model cache and closes stream lifecycle', async t => {
  const { host, context } = fixture(); t.after(() => host.close()); let cancelled = 0
  context.transport.requestStream = async () => ({ body: bytes(frame({ choices: [{ delta: { content: 'answer' }, finish_reason: 'stop' }], usage: { prompt_tokens: 3 } }) + frame('[DONE]')), completion: Promise.resolve(), async cancel() { cancelled++ } })
  const result = await collect(host.services.execute(envelope(), context)); result.forEach(event => assertContract('ExecuteEvent', event)); assert.equal(result.at(-1).type, 'finish'); assert.equal(result.find(row => row.type === 'usage').usage.windows.find(row => row.id === 'input_tokens').used, 3); assert.equal(result.find(row => row.type === 'usage').usage.windows.find(row => row.id === 'output_tokens').state, 'unknown'); assert.equal(cancelled, 1); assert.equal(JSON.stringify(result).includes('private-session'), false)
  const stopped = new AbortController(); stopped.abort(); const output = await collect(host.services.execute(envelope(), { ...context, signal: stopped.signal })); assert.equal(output.at(-1).type, 'cancelled')
  await host.close(); await assert.rejects(host.services.read.methods['models.list']({ accountRef }, context), { code: 'LOOMY_CLOSED' })
})

test('model requests name Loomy 2.0 client, per-account device id and chat ids without the install id', async t => {
  const { host } = fixture(); t.after(() => host.close())
  const cred = id => ({ secrets: { session: 'private-session', userId: id } })
  const chatA = host.signers['loomy-session']({ url: GATEWAY + '/api/v1/chat/completions', method: 'POST', body: Buffer.from('{}') }, { accountRef, credential: cred('user-a') })
  assert.equal(chatA.headers['X-Loomy-Client'], 'loomy-desktop/2.0.0'); assert.equal(chatA.headers['X-Loomy-Kernel'], 'pi/1.4.0'); assert.match(chatA.headers['X-Loomy-Device-ID'], /^desktop-[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/); assert.equal(chatA.headers.chatid.length, 36); assert.notEqual(chatA.headers.chatid, chatA.headers.msgid)
  const chatB = host.signers['loomy-session']({ url: GATEWAY + '/api/v1/chat/completions', method: 'POST', body: Buffer.from('{}') }, { accountRef, credential: cred('user-b') })
  assert.notEqual(chatA.headers['X-Loomy-Device-ID'], chatB.headers['X-Loomy-Device-ID'])
  const againA = host.signers['loomy-session']({ url: GATEWAY + '/api/v1/chat/completions', method: 'POST', body: Buffer.from('{}') }, { accountRef, credential: cred('user-a') })
  assert.equal(againA.headers.chatid, chatA.headers.chatid); assert.notEqual(againA.headers.msgid, chatA.headers.msgid); assert.equal(againA.headers['X-Loomy-Device-ID'], chatA.headers['X-Loomy-Device-ID'])
  assert.equal(/homedir|USERPROFILE|readFileSync|node:fs/.test(fs.readFileSync(new URL('../host.mjs', import.meta.url), 'utf8')), false)
  const image = host.signers['loomy-session']({ url: GATEWAY + '/api/v1/images/generations', method: 'POST', body: Buffer.from('{}') }, { accountRef, credential: cred('user-a') })
  assert.equal(image.headers['X-Loomy-Request-Purpose'], 'image_generate'); assert.equal('X-Loomy-Kernel' in image.headers, false)
  const video = host.signers['loomy-session']({ url: GATEWAY + '/api/v1/videos', method: 'POST', body: Buffer.from('{}') }, { accountRef, credential: cred('user-a') })
  assert.equal(video.headers['X-Loomy-Client'], 'loomy-desktop/2.0.0'); assert.ok(video.headers['Idempotency-Key']); assert.ok(video.headers.TurnId); assert.equal('X-Loomy-Kernel' in video.headers, false)
  assert.throws(() => host.signers['loomy-session']({ url: GATEWAY + '/api/v1/videos/video-evil%2F..', method: 'GET' }, { accountRef, credential: cred('user-a') }), { code: 'LOOMY_ENDPOINT_DENIED' })
})

test('a chat request over the 3 MiB cap is refused as 413 before it is sent', async t => {
  const { host, context } = fixture(); t.after(() => host.close()); let sent = 0
  context.transport.requestJson = async plan => plan.url.endsWith('/models') ? modelReply : points()
  context.transport.requestStream = async () => { sent++; throw new Error('must not send') }
  const events = await collect(host.services.execute(envelope('chat', { messages: [{ role: 'user', content: 'x'.repeat(BODY_CAP + 10) }] }), context))
  assert.equal(sent, 0); assert.equal(events.at(-1).type, 'error'); assert.equal(events.at(-1).error.code, 'LOOMY_BODY_TOO_LARGE'); assert.equal(events.at(-1).error.details.status, 413)
})

test('a pasted account JSON brings its session and optional web session', async t => {
  const { host } = fixture(); t.after(() => host.close())
  const result = await host.adapter.begin({ method: { id: 'session' }, input: { session: JSON.stringify({ token: 'json-session', webSession: 'loomy_web_session=web-cookie' }) } })
  assert.equal(result.state, 'completed'); assert.equal(result.credential.secrets.session, 'json-session'); assert.equal(result.credential.secrets.webSession, 'web-cookie')
  await assert.rejects(host.adapter.begin({ method: { id: 'session' }, input: { session: JSON.stringify([{ access: 'a' }, { access: 'b' }]) } }), { code: 'LOOMY_IMPORT_ONE_ACCOUNT_ONLY' })
})

test('Seedance video models are video models and a video task body is shaped for the videos API', () => {
  const rows = modelsOf({ data: [{ id: 'seedance-2.0-mini', name: 'Seedance', type: 'video' }, { id: 'seedance-2.0-pro', name: 'Seedance Pro', capabilities: { output_modalities: ['video'] } }] }, accountRef, 1000)
  assert.deepEqual(rows.filter(r => r.operationKinds[0] === 'video').map(r => [r.upstreamId, r.outputModalities[0]]), [['seedance-2.0-mini', 'video'], ['seedance-2.0-pro', 'video']])
  const body = videoBody({ prompt: 'a cat', size: '1080p', seconds: 8 }, 'seedance-2.0-pro'); assert.deepEqual(body, { model: 'seedance-2.0-pro', size: '1080p', prompt: 'a cat', seconds: 8, generate_audio: true })
  assert.throws(() => videoBody({ prompt: 'a cat', size: '1080p' }, 'seedance-2.0-mini'), { code: 'LOOMY_VIDEO_MODEL_720P_ONLY' }); assert.throws(() => videoBody({ prompt: 'a cat', last_frame: 'x' }, 'seedance-2.0-pro'), { code: 'LOOMY_VIDEO_FIRST_FRAME_ONLY' }); assert.throws(() => videoBody({ prompt: 'a cat', seconds: 3 }, 'seedance-2.0-pro'), { code: 'LOOMY_VIDEO_SECONDS_INVALID' })
})
