import test from 'node:test'
import assert from 'node:assert/strict'
import { createCipheriv, randomBytes } from 'node:crypto'
import { assertContract } from '../../../../dsh-our-free-model/packages/plugin-sdk/src/index.mjs'
import { createMiniMaxDesignHostServices } from '../host.mjs'
import { SITES, prepareRequest, chatModels, mediaModels, usageOf, parseRemoteConfig, bootstrapMediaSpecs, parseModelsConfig } from '../protocol.mjs'
const signal = new AbortController().signal, ref = (providerId = 'minimax-design') => ({ packageId: 'minimax-design', providerId, accountId: 'fixture' })
const jwt = (uid = 'uid', revision = 1, exp = 9999999999) => 'fixture.' + Buffer.from(JSON.stringify({ sub: uid, n: revision, exp })).toString('base64url') + '.signature'
const config = (providerId = 'minimax-design') => ({ enabled_providers: ['anthropic', 'openai'], provider: { anthropic: { npm: '@ai-sdk/anthropic', options: { baseURL: SITES[providerId].defaultLlmBase }, models: { alpha: { id: 'alpha', display_name: 'Gamma-Op', reasoning: true, limit: { context: 400000, output: 128000 }, options: { thinking: { type: 'adaptive' }, effort: 'medium' }, variants: { high: { thinking: { type: 'adaptive' }, effort: 'high' } } } } }, openai: { npm: '@ai-sdk/openai', models: { gamma: { id: 'gamma_high', name: 'Gamma', options: { store: true, reasoningEffort: 'medium' } } } }, google: { npm: '@ai-sdk/google', models: { omega: {} } } } })
const mediaConfig = { imageModels: [{ id: 'g-image-2.6-sunburst', backend: 'openai', model_name: 'gpt-image-2.6-sunburst', params: { resolution: { default: '1k', options: ['1k', '2k'] } } }, { id: 'MiniMax-H3-Image', backend: 'minimax_image', params: { resolution: { default: '4K', options: ['1K', '2K', '4K'] } } }, { id: 'hidden', backend: 'openai', visibility: 'hidden' }], videoModels: [{ id: 'MiniMax-H3', backend: 'minimax_v3', params: { duration: { options: ['5', '10'], default: '5' } } }] }
const encrypt = (value, key) => { const iv = randomBytes(12), cipher = createCipheriv('aes-256-gcm', key, iv), data = Buffer.concat([cipher.update(value), cipher.final()]); return 'v2enc:' + [iv, cipher.getAuthTag(), data].map(value => value.toString('base64')).join(':') }
const material = (providerId = 'minimax-design', uid = 'uid', group = 'group', n = 1) => { const key = randomBytes(32); return { configFile: providerId.endsWith('global') ? 'hub-config-global.json' : 'hub-config.json', tokenKeyBase64: key.toString('base64'), config: { tokens: { accessToken: encrypt(jwt(uid, n), key), adAttribution: { url: SITES[providerId].cloud } }, user: { userID: uid }, selectedGroupIds: group ? { [uid]: group } : {}, deviceId: 'device', lkgProviderConfig: encrypt(JSON.stringify(config(providerId)), key) } } }
function statePort() {
  const values = new Map(), tails = new Map()
  return { values, async read(key) { return structuredClone(values.get(key) ?? { revision: 0, value: null }) }, async compareAndSwap(key, revision, value) { const old = values.get(key) ?? { revision: 0 }; if (old.revision !== revision) throw new Error('REVISION_CONFLICT'); const next = { revision: revision + 1, value: structuredClone(value) }; values.set(key, next); return next }, async withActionLease(key, fn) { const before = tails.get(key) ?? Promise.resolve(); let release; const next = new Promise(resolve => { release = resolve }); tails.set(key, next); await before; try { return await fn() } finally { release(); if (tails.get(key) === next) tails.delete(key) } } }
}
function harness(providerId = 'minimax-design') {
  let host, credential, revision = 1, imported = material(providerId), now = 100000, failConfig = false, walletMode = '', nextProfileUid = 'uid', submissionFails = false, media = structuredClone(mediaConfig), nextTask = 0, pendingMedia = false
  const calls = [], requests = [], downloads = [], state = statePort(), native = [], controls = { profile: 'uid' }
  const ports = {
    async bootstrapJson(plan, options) {
      calls.push({ plan, options }); const name = plan.endpointId.slice(plan.endpointId.lastIndexOf('.') + 1)
      if (name === 'profile') return { status: 200, body: { uid: nextProfileUid, user_name: 'Fixture user' } }
      if (name === 'config') { if (failConfig) throw new Error('offline'); return { status: 200, body: config(providerId) } }
      if (name === 'media') return { status: 200, body: media }
      if (name === 'wallet') { if (walletMode === 'denied') return { status: 403, body: { message: 'team scope restriction' } }; if (walletMode === 'expired') return { status: 403, body: { message: 'token expired' } }; return { status: 200, body: { wallets: [{ source: 1, total_credit: 0, plan_name: 'Pro', end_time: '09/29/2027', sub_credits: [{ credit_type: 1, credit: 5, records: [{ credit: 2, end_time: 200000 }, { credit: 1, end_time: 200000 }] }] }] } } }
      if (name === 'balance') return { status: 200, body: { total_credit: 20, team_credit: 7 } }
      throw new Error('unexpected endpoint')
    },
    desktopImport: { async readSelected(input) { assert.equal(input.selection, 'selected-design'); return structuredClone(imported) } },
    async withCredential(accountRef, fn) { assert.deepEqual(accountRef, ref(providerId)); return fn({ credential, signal }) },
    async refreshAccount(accountRef) { const value = await host.adapter.refresh({ credential, accountRef, signal }); credential = value.credential; revision++; return { revision } },
  }
  host = createMiniMaxDesignHostServices({ authPorts: ports, approvedOrigins: ['https://cdn.fixture.invalid'], clock: () => now })
  const context = () => ({ accountRef: ref(providerId), credentialRef: { id: 'credential', revision }, expectedRevision: revision, signal, state,
    transport: {
      async requestJson(plan, options) {
        requests.push({ plan, options }); const url = new URL(plan.url)
        if (url.pathname === '/api/v1/files/upload') return { url: 'https://cdn.fixture.invalid/reference.png' }
        if (plan.method === 'POST') { if (submissionFails) throw new Error('connection lost after write'); return { task_id: 'task-' + ++nextTask, data: { task_id: 'task-' + nextTask } } }
        if (url.pathname.includes('/video/') && url.pathname.includes('/files/')) return { file: { download_url: 'https://cdn.fixture.invalid/video.mp4?signature=private-value' } }
        if (url.pathname.includes('/video/')) return pendingMedia ? { status: 'running' } : { status: 'completed', file_id: 'file', video_url: 'https://cdn.fixture.invalid/video.mp4?signature=private-value', data: { task_status: 'succeed', task_result: { videos: [{ url: 'https://cdn.fixture.invalid/video.mp4?signature=private-value' }] } }, output: { task_status: 'SUCCEEDED', video_url: 'https://cdn.fixture.invalid/video.mp4?signature=private-value' } }
        return pendingMedia ? { status: 'running' } : { status: 'completed', image_urls: ['https://cdn.fixture.invalid/image.png?signature=private-value'] }
      },
      execute(plan) { native.push(plan); return (async function* () { yield { requestId: plan.requestId, sequence: 0, type: 'start', payload: { wire: plan.responseProtocol } }; yield { requestId: plan.requestId, sequence: 1, type: 'text', payload: { text: 'answer' } }; yield { requestId: plan.requestId, sequence: 2, type: 'finish', reason: 'stop' } })() },
    },
    async request(plan) { assert.equal(plan.credentialRef, undefined); const match = Object.values(host.requestProfiles).find(row => row.origin === new URL(plan.url).origin && row.path === new URL(plan.url).pathname && row.signerId === undefined); assert.ok(match); assert.equal(match.privateQuery, true); return { status: 200, headers: { 'content-type': 'image/png' }, body: (async function* () { yield Buffer.from('fixture') })(), async cancel() {} } },
    async download(spec) { assert.equal(spec.plan.credentialRef, undefined); assert.equal(spec.options.maxRedirects, 0); assert.equal(spec.options.retry.maxAttempts, 1); downloads.push(spec); return { id: 'resource-' + downloads.length } },
  })
  return { host, state, calls, requests, downloads, native, context, get credential() { return credential }, set imported(value) { imported = value }, set profileUid(value) { nextProfileUid = value }, set failConfig(value) { failConfig = value }, set walletMode(value) { walletMode = value }, set submissionFails(value) { submissionFails = value }, set mediaConfig(value) { media = value }, set pendingMedia(value) { pendingMedia = value }, async login(method = 'selected-import', input) { const result = await host.adapter.begin({ providerId, method: { id: method }, transactionId: 'transaction', nonce: 'fixture-nonce-123456', input: input ?? (method === 'selected-import' ? { selection: 'selected-design' } : { accessToken: jwt() }), signal }); if (result.credential) credential = result.credential; return result }, tick() { now += 310000 }, request(kind, modelId, input = { prompt: 'make a fixture' }, requestId = 'request') { return { requestId, accountRef: ref(providerId), kind, modelId, input } } }
}
test('MiniMax Design authenticates selected AES-GCM material and masked tokens in both isolated regions', async () => {
  for (const provider of Object.keys(SITES)) {
    const h = harness(provider), result = await h.login(); assert.equal(result.state, 'completed'); assert.equal(result.region, SITES[provider].region); assert.equal(result.credential.secrets.groupId, 'group'); assert.equal(result.credential.secrets.userId, 'uid'); assert.equal(result.credential.secrets.importSelection, 'selected-design')
    const manual = await h.login('access-token', { accessToken: jwt(), groupId: 'manual-group' }); assert.equal(manual.credential.secrets.groupId, 'manual-group'); assert.equal(manual.credential.secrets.importSelection, undefined); await h.host.close()
  }
  const bad = harness(); bad.profileUid = 'different'; await assert.rejects(bad.login(), /IDENTITY_MISMATCH/)
  const other = harness('minimax-design-global'); other.imported = material(); await assert.rejects(other.login(), /REGION_MISMATCH/); await bad.host.close(); await other.host.close()
})
test('MiniMax Design import waits are transaction-bound and poll repair without home-directory access', async () => {
  const h = harness(); h.imported = { config: { tokens: {} } }; const wait = await h.login(); assert.equal(wait.state, 'waiting'); assert.equal(wait.presentation.pollAfterMs, 2000)
  await assert.rejects(h.host.adapter.step({ providerId: 'minimax-design', method: { id: 'selected-import' }, transactionId: 'different', nonce: 'fixture-nonce-123456', privateState: wait.privateState, signal }), /TRANSACTION/)
  h.imported = material(); const done = await h.host.adapter.step({ providerId: 'minimax-design', method: { id: 'selected-import' }, transactionId: 'transaction', nonce: 'fixture-nonce-123456', privateState: wait.privateState, signal }); assert.equal(done.state, 'completed'); await h.host.close()
})
test('MiniMax Design adopts verified token/workspace changes and ignores another selected account', async () => {
  const h = harness(); await h.login(); const original = h.credential.secrets.accessToken
  h.imported = material('minimax-design', 'uid', '', 2); await h.host.beforeRequest({}, h.context()); assert.notEqual(h.credential.secrets.accessToken, original); assert.equal(h.credential.secrets.groupId, undefined)
  const accepted = h.credential.secrets.accessToken; h.imported = material('minimax-design', 'other', 'foreign', 3); await h.host.beforeRequest({}, h.context()); assert.equal(h.credential.secrets.accessToken, accepted)
  const signed = h.host.signers['minimax-design']({ url: SITES['minimax-design'].cloud + '/api/v1/account/profile', method: 'GET', headers: {} }, { credential: h.credential, accountRef: ref() }); assert.equal(signed.headers['x-group-id'], undefined); assert.equal(signed.headers.token, accepted)
  assert.throws(() => h.host.signers['minimax-design']({ url: SITES['minimax-design-global'].cloud + '/api/v1/account/profile', method: 'GET' }, { credential: h.credential, accountRef: ref() }), /SCOPE/); await h.host.close()
})
test('MiniMax Design live chat/media catalogs retain IDs, SDKs and aliases, with explicit LKG fallback', async () => {
  const h = harness(); await h.login(); const methods = h.host.services.read.methods, rows = await methods['models.list']({}, h.context())
  for (const row of rows) assertContract('ModelDescriptor', row)
  assert.ok(rows.some(row => row.upstreamId === 'alpha' && row.wire === 'anthropic-messages')); assert.ok(rows.some(row => row.upstreamId === 'gamma_high' && row.wire === 'openai-responses')); assert.ok(rows.some(row => row.upstreamId === 'gpt-image-2.6-sunburst')); assert.equal(rows.some(row => row.id.includes('omega') || row.id.includes('hidden')), false)
  const minimized = rows.find(row => row.upstreamId === 'MiniMax-H3-Image'); assert.equal(minimized.extensions.designMediaSpec.defaultResolution, '2K')
  const before = h.calls.length; await methods['models.list']({}, h.context()); assert.equal(h.calls.length, before)
  h.failConfig = true; const fallback = await methods['models.refresh']({}, h.context()); assert.equal(fallback.find(row => row.upstreamId === 'alpha').extensions.catalogBasis, 'selected-lkg'); await h.host.close()
})
test('MiniMax Design projects canonical Chat to native protocols and forces Responses store:false', async () => {
  const h = harness(); await h.login()
  for (const model of ['alpha', 'gamma_high']) {
    const input = { messages: [{ role: 'system', content: 'system' }, { role: 'user', content: 'hello' }], reasoning_effort: 'high', store: true, tools: [{ type: 'function', function: { name: 'read', parameters: { type: 'object' } } }] }, request = h.request('chat', model, input)
    const events = []; for await (const event of h.host.services.execute(request, h.context())) { assertContract('ExecuteEvent', event); events.push(event) }; assert.equal(events.at(-1).type, 'finish')
  }
  assert.equal(h.native[0].body.output_config.effort, 'high'); assert.equal(h.native[0].body.tools[0].name, 'read'); assert.equal(h.native[1].body.store, false); assert.equal(h.native[1].body.reasoning.effort, 'high'); assert.equal(h.native[1].body.model, 'gamma_high')
  const rows = await h.host.services.read.methods['models.list']({}, h.context()), meta = rows[0].extensions
  assert.throws(() => prepareRequest({ ...h.request('chat', 'alpha', { headers: {} }), extensions: { ofmCredentialRef: h.context().credentialRef, ofmModelMetadata: meta } }, h.context()), /DENIED/)
  await h.host.close()
})
test('MiniMax Design wallets preserve zero balance and same-expiry batches; team balance fallback is scoped', async () => {
  const h = harness(); await h.login(); const usage = await h.host.services.read.methods['usage.read']({}, h.context()); assertContract('UsageSnapshot', usage); assert.equal(usage.credits, 0); assert.equal(usage.plan, 'Pro'); assert.equal(usage.extensions.windowApplicability['credit-detail-1'].expiringAmount, 3)
  h.walletMode = 'denied'; const balance = await h.host.services.read.methods['usage.read']({}, h.context()); assert.equal(balance.credits, 7); assert.equal(balance.extensions.windowApplicability['credit-detail-1'].aside, true)
  h.walletMode = 'expired'; await assert.rejects(h.host.services.read.methods['usage.read']({}, h.context()), /REAUTH/); await h.host.close()
})
test('MiniMax Design image operations submit once, persist resumable tasks, download approved signed assets and refuse masks', async () => {
  const h = harness(); await h.login(); const request = h.request('image', 'gpt-image-2.6-sunburst'), adapter = h.host.operations.adapter
  const created = await adapter.create(request, h.context()); assert.equal(created.state, 'queued'); assert.equal(h.requests.filter(row => row.plan.method === 'POST').length, 1)
  await adapter.create(request, h.context()); assert.equal(h.requests.filter(row => row.plan.method === 'POST').length, 1)
  const handle = { ...request, state: 'queued', upstreamJobId: created.upstreamJobId }; h.pendingMedia = true; assert.equal((await adapter.get(handle, { ...h.context(), upstreamJobId: created.upstreamJobId })).state, 'running')
  h.pendingMedia = false; const result = await adapter.get(handle, { ...h.context(), upstreamJobId: created.upstreamJobId }); assert.equal(result.state, 'succeeded'); assert.equal(result.output.images[0].resourceId, 'resource-1'); assert.equal(h.downloads.length, 1); assert.match(h.downloads[0].plan.url, /signature=/)
  await assert.rejects(adapter.create(h.request('image', 'gpt-image-2.6-sunburst', { prompt: 'x', mask: 'mask' }, 'mask-request'), h.context()), /MASK/)
  await assert.rejects(adapter.create({ ...request, input: { prompt: 'different' } }, h.context()), /IDEMPOTENCY/); await h.host.close()
})
test('MiniMax Design native video operations poll/download, bind workspace and report local-only cancellation', async () => {
  const h = harness(); await h.login(); const adapter = h.host.operations.adapter, request = h.request('video', 'MiniMax-H3'), created = await adapter.create(request, h.context()), handle = { ...request, state: 'queued', upstreamJobId: created.upstreamJobId }
  const result = await adapter.get(handle, { ...h.context(), upstreamJobId: created.upstreamJobId }); assert.equal(result.state, 'succeeded'); assert.equal(result.output.resourceId, 'resource-1'); assert.equal(h.downloads[0].mimeType, 'video/mp4')
  h.imported = material('minimax-design', 'uid', 'new-group', 2); await h.host.beforeRequest({}, h.context()); await assert.rejects(adapter.get(handle, { ...h.context(), upstreamJobId: created.upstreamJobId }), /WORKSPACE_CHANGED/)
  const cancelled = await adapter.cancel(handle, h.context()); assert.equal(cancelled.state, 'cancelled'); assert.equal(cancelled.extensions.upstreamMayContinue, true); await h.host.close()
})
test('MiniMax Design unknown submission outcomes are never replayed after a failed write', async () => {
  const h = harness(); await h.login(); h.submissionFails = true; const request = h.request('image', 'MiniMax-H3-Image')
  await assert.rejects(h.host.operations.adapter.create(request, h.context()), /connection lost/); h.submissionFails = false
  await assert.rejects(h.host.operations.adapter.create(request, h.context()), /OUTCOME_UNKNOWN/); assert.equal(h.requests.filter(row => row.plan.method === 'POST').length, 1); await h.host.close()
})
test('MiniMax Design every retained image/video backend builds a real submission from region-scoped specs', async () => {
  for (const kind of ['image', 'video']) {
    const specs = bootstrapMediaSpecs(SITES['minimax-design-global']), seen = new Set()
    for (const spec of specs.filter(row => row.kind === kind)) {
      if (seen.has(spec.backend)) continue; seen.add(spec.backend)
      const h = harness('minimax-design-global'); h.mediaConfig = { imageModels: [], videoModels: [] }; await h.login()
      // The live fixture explicitly supplies one frozen spec through the source
      // parser so routing and canonical IDs still use the normal public path.
      h.mediaConfig = { imageModels: kind === 'image' ? [{ id: spec.upstreamId, backend: spec.backend, model_name: spec.modelName }] : [], videoModels: kind === 'video' ? [{ id: spec.upstreamId, backend: spec.backend, model_name: spec.modelName }] : [] }
      const input = { prompt: 'fixture', ...(spec.backend === 'kling_avatar' ? { input_reference: 'data:image/png;base64,YWJj', extra: { sound_file: 'data:audio/wav;base64,YWJj' } } : {}) }
      const created = await h.host.operations.adapter.create(h.request(kind, spec.id, input, spec.backend), h.context()); assert.equal(created.state, 'queued', spec.backend); assert.ok(h.requests.some(row => row.plan.method === 'POST'), spec.backend); await h.host.close()
    }
    assert.equal(seen.size, kind === 'image' ? 5 : 5) // seedance is domestic-only and covered below
  }
  const h = harness(); await h.login(); h.mediaConfig = { imageModels: [], videoModels: [{ id: 'seedance2.5', backend: 'seedance', model_name: 'seedance2.5' }] }; const created = await h.host.operations.adapter.create(h.request('video', 'seedance-2.5'), h.context()); assert.equal(created.state, 'queued'); await h.host.close()
})
test('MiniMax Design keeps source quota semantics in native chat errors and operation failures', async () => {
  const h = harness(); await h.login(); const context = h.context()
  context.transport.execute = plan => (async function* () { yield { requestId: plan.requestId, sequence: 0, type: 'error', error: { code: 'MINIMAX_DESIGN_QUOTA', message: 'MINIMAX_DESIGN_QUOTA', stage: 'request', retryable: false, details: { status: 403 } } } })()
  const events = []; for await (const event of h.host.services.execute(h.request('chat', 'alpha', { messages: [{ role: 'user', content: 'question' }] }), context)) events.push(event)
  assert.equal(events[0].error.details.status, 402); assertContract('ExecuteEvent', events[0])
  context.transport.requestJson = async () => { throw Object.assign(new Error('quota'), { code: 'MINIMAX_DESIGN_QUOTA', status: 403 }) }
  await assert.rejects(h.host.operations.adapter.create(h.request('image', 'MiniMax-H3-Image'), context), error => error.code === 'QUOTA_EXCEEDED' && error.status === 402)
  await h.host.close()
})
test('MiniMax Design selected LKG fallback cannot expose credential-like model options', async () => {
  const h = harness(), imported = material(), lkg = config(), key = Buffer.from(imported.tokenKeyBase64, 'base64')
  lkg.provider.anthropic.models.alpha.options.privateKey = 'private-value'
  lkg.provider.anthropic.models.alpha.options.sessionToken = 'session-value'
  lkg.provider.anthropic.models.alpha.options.extraSecret = 'secret-value'
  imported.config.lkgProviderConfig = encrypt(JSON.stringify(lkg), key); h.imported = imported; await h.login(); h.failConfig = true
  const rows = await h.host.services.read.methods['models.list']({}, h.context()), alpha = rows.find(row => row.upstreamId === 'alpha')
  assert.doesNotMatch(JSON.stringify(alpha), /private-value|session-value|secret-value/); assert.equal(alpha.extensions.designSpec.options.thinking.type, 'adaptive'); await h.host.close()
})
