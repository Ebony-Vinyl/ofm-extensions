import test, { after } from 'node:test'
import strictAssert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createCipheriv } from 'node:crypto'
import { assertContract } from '../../../sdk/index.mjs'
import { createPlugin } from '../main.mjs'
import { createMiniMaxDesignHostServices } from '../host.mjs'
import { ID, VERSION, SITES, prepareRequest } from '../protocol.mjs'

let assertionCalls = 0
const assert = new Proxy(strictAssert, { get(target, key) {
  const value = target[key]
  return typeof value === 'function' ? (...args) => { assertionCalls++; return value(...args) } : value
} })
after(() => console.log(`contractAssertions ${assertionCalls}`))
const contract = (name, value) => assert.doesNotThrow(() => assertContract(name, value))
const manifest = JSON.parse(readFileSync(new URL('../ofm-plugin.json', import.meta.url), 'utf8'))
const factoryContext = { contract: 'ofm-native-mechanism/1', packageId: ID, version: VERSION }
const ref = (providerId = ID) => ({ packageId: ID, providerId, accountId: 'fixture' })
const credentialRef = { id: 'fixture-credential', revision: 1 }, signal = new AbortController().signal
const config = (providerId = ID) => ({ enabled_providers: ['anthropic', 'openai'], provider: {
  anthropic: { npm: '@ai-sdk/anthropic', options: { baseURL: SITES[providerId].defaultLlmBase }, models: { alpha: { id: 'alpha', display_name: 'Fixture Alpha', limit: { context: 400000, output: 128000 }, options: { thinking: { type: 'adaptive' }, effort: 'medium' }, variants: { high: { thinking: { type: 'adaptive' }, effort: 'high' } } } } },
  openai: { npm: '@ai-sdk/openai', models: { gamma: { id: 'gamma_high', name: 'Fixture Gamma', options: { store: true, reasoningEffort: 'medium' } } } },
} })
const mediaConfig = { imageModels: [{ id: 'g-image-2.6-sunburst', backend: 'openai', model_name: 'gpt-image-2.6-sunburst' }], videoModels: [{ id: 'MiniMax-H3', backend: 'minimax_v3', params: { duration: { options: ['5', '10'], default: '5' } } }] }
const jwt = (uid = 'uid') => 'fixture.' + Buffer.from(JSON.stringify({ sub: uid, exp: 9999999999 })).toString('base64url') + '.signature'
const encrypt = (value, key) => {
  // Deterministic test-only AES-GCM material, constructed just like native.test.mjs.
  const iv = Buffer.alloc(12, 3), cipher = createCipheriv('aes-256-gcm', key, iv)
  const data = Buffer.concat([cipher.update(value), cipher.final()])
  return 'v2enc:' + [iv, cipher.getAuthTag(), data].map(bytes => bytes.toString('base64')).join(':')
}
function material(providerId) {
  const key = Buffer.alloc(32, 7)
  return { configFile: providerId.endsWith('global') ? 'hub-config-global.json' : 'hub-config.json', tokenKeyBase64: key.toString('base64'), config: {
    tokens: { accessToken: encrypt(jwt(), key), adAttribution: { url: SITES[providerId].cloud } }, user: { userID: 'uid' }, selectedGroupIds: { uid: 'group' }, deviceId: 'device',
    lkgProviderConfig: encrypt(JSON.stringify(config(providerId)), key),
  } }
}
function statePort() {
  const values = new Map(), tails = new Map()
  return { values, async read(key) { return structuredClone(values.get(key) ?? { revision: 0, value: null }) },
    async compareAndSwap(key, revision, value) {
      const old = values.get(key) ?? { revision: 0 }; if (old.revision !== revision) throw new Error('REVISION_CONFLICT')
      const next = { revision: revision + 1, value: structuredClone(value) }; values.set(key, next); return structuredClone(next)
    },
    async withActionLease(key, operation) {
      const previous = tails.get(key) ?? Promise.resolve(); let release
      const current = new Promise(resolve => { release = resolve }); tails.set(key, current); await previous
      try { return await operation() } finally { release(); if (tails.get(key) === current) tails.delete(key) }
    },
  }
}
function harness(t, providerId = ID) {
  const accountRef = ref(providerId), calls = [], native = [], requests = [], downloads = [], state = statePort()
  let credential = { secrets: { accessToken: jwt(), site: providerId, userId: 'uid', groupId: 'group' } }, failSubmit = false, nativeError = false, returned = 0
  const host = createMiniMaxDesignHostServices({ approvedOrigins: ['https://cdn.fixture.invalid'], clock: () => 100000, authPorts: {
    async withCredential(actual, operation) { assert.deepEqual(actual, accountRef); return operation({ credential, signal }) },
    desktopImport: { async readSelected(input) { assert.equal(input.selection, 'selected-design'); return material(providerId) } },
    async bootstrapJson(plan, options) {
      calls.push({ plan, options })
      const name = plan.endpointId.slice(plan.endpointId.lastIndexOf('.') + 1)
      if (name === 'profile') return { status: 200, body: { uid: 'uid', user_name: 'Fixture' } }
      if (name === 'config') return { status: 200, body: config(providerId) }
      if (name === 'media') return { status: 200, body: structuredClone(mediaConfig) }
      if (name === 'wallet') return { status: 200, body: { wallets: [{ source: 1, total_credit: 0, plan_name: 'Pro', sub_credits: [{ credit_type: 1, credit: 5 }] }] } }
      throw new Error('Unexpected fixture endpoint: ' + plan.endpointId)
    },
  } })
  t.after(() => host.close())
  const context = () => ({ accountRef, credentialRef, expectedRevision: 1, signal, state, transport: {
    execute(plan) {
      native.push(plan)
      return (async function* () {
        try {
          if (nativeError) { yield { requestId: plan.requestId, sequence: 0, type: 'error', error: { code: 'MINIMAX_DESIGN_QUOTA', message: 'quota', stage: 'request', retryable: false, details: { status: 403 } } }; return }
          yield { requestId: plan.requestId, sequence: 0, type: 'start', payload: { wire: plan.responseProtocol } }
          yield { requestId: plan.requestId, sequence: 1, type: 'text', payload: { text: 'answer' } }
          yield { requestId: plan.requestId, sequence: 2, type: 'finish', reason: 'stop' }
        } finally { returned++ }
      })()
    },
    async requestJson(plan) {
      requests.push(plan)
      if (plan.method === 'POST') { if (failSubmit) throw new Error('fixture submission outcome unknown'); return { task_id: 'task-1', data: { task_id: 'task-1' } } }
      if (new URL(plan.url).pathname.includes('/video/')) return { status: 'completed', file_id: 'file', video_url: 'https://cdn.fixture.invalid/video.mp4?signature=fixture-only', file: { download_url: 'https://cdn.fixture.invalid/video.mp4?signature=fixture-only' }, data: { task_status: 'succeed', task_result: { videos: [{ url: 'https://cdn.fixture.invalid/video.mp4?signature=fixture-only' }] } } }
      return { status: 'completed', image_urls: ['https://cdn.fixture.invalid/image.png?signature=fixture-only'] }
    },
  },
    async request(plan) {
      assert.equal(plan.credentialRef, undefined)
      const profile = Object.values(host.requestProfiles).find(row => row.origin === new URL(plan.url).origin && row.path === new URL(plan.url).pathname && row.signerId === undefined)
      assert.ok(profile); assert.equal(profile.privateQuery, true); assert.deepEqual(profile.credentialBindings, [])
      return { status: 200, headers: { 'content-type': 'image/png' }, body: (async function* () { yield Buffer.from('fixture') })(), async cancel() {} }
    },
    async download(spec) {
      assert.equal(spec.plan.credentialRef, undefined); assert.equal(spec.options.maxRedirects, 0); assert.equal(spec.options.retry.maxAttempts, 1)
      downloads.push(spec); return { id: 'resource-' + downloads.length }
    },
  })
  const request = (kind = 'chat', modelId = 'alpha', input = { messages: [{ role: 'user', content: 'hello' }] }, requestId = 'fixture-request') => ({ requestId, accountRef, kind, modelId, input })
  return { host, calls, native, requests, downloads, state, context, request, get credential() { return credential }, get returned() { return returned },
    set nativeError(value) { nativeError = value }, set failSubmit(value) { failSubmit = value },
    async login() { const result = await host.adapter.begin({ providerId, method: { id: 'selected-import' }, input: { selection: 'selected-design' }, transactionId: 'fixture-transaction', nonce: 'fixture-nonce-123456', signal }); if (result.credential) credential = result.credential; return result },
    async collect(input = request(), extra = {}) { const events = []; for await (const event of host.services.execute(input, { ...context(), ...extra })) { contract('ExecuteEvent', event); events.push(event) }; return events },
  }
}

test('manifest satisfies ManifestV3 and the exact package identity', () => {
  contract('ManifestV3', manifest)
  assert.equal(manifest.id, 'minimax-design'); assert.equal(manifest.version, '0.1.1'); assert.equal(manifest.kind, 'provider')
  assert.equal(ID, manifest.id); assert.equal(VERSION, manifest.version)
})
test('createPlugin registers both regional providers from the manifest', async () => {
  const plugin = await createPlugin(factoryContext)
  assert.deepEqual(Object.keys(plugin.providers), manifest.contributes.providers.map(row => row.id))
  for (const provider of manifest.contributes.providers) assert.equal(typeof plugin.providers[provider.id]['request.prepare'], 'function')
})
test('createPlugin accepts both OFM factory contracts with exact identity', async () => {
  for (const contract of ['ofm-native-mechanism/1', 'ofm-provider-api/3']) {
    const plugin = await createPlugin({ ...factoryContext, contract })
    assert.deepEqual(Object.keys(plugin.providers), manifest.contributes.providers.map(row => row.id))
  }
  await assert.rejects(createPlugin({ ...factoryContext, contract: 'invalid' }), { message: 'MINIMAX_DESIGN_FACTORY_SCOPE' })
})
test('createPlugin rejects an incorrect packageId with MINIMAX_DESIGN_FACTORY_SCOPE', async () => {
  await assert.rejects(createPlugin({ ...factoryContext, packageId: 'other' }), { message: 'MINIMAX_DESIGN_FACTORY_SCOPE' })
})
test('createPlugin rejects an incorrect version with MINIMAX_DESIGN_FACTORY_SCOPE', async () => {
  await assert.rejects(createPlugin({ ...factoryContext, version: '9.9.9' }), { message: 'MINIMAX_DESIGN_FACTORY_SCOPE' })
})
test('createPlugin rejects an incorrect contract with MINIMAX_DESIGN_FACTORY_SCOPE', async () => {
  await assert.rejects(createPlugin({ ...factoryContext, contract: 'invalid' }), { message: 'MINIMAX_DESIGN_FACTORY_SCOPE' })
})
test('regional registrations match the manifest and optional describe results satisfy DescribeResult', async () => {
  const plugin = await createPlugin(factoryContext)
  assert.deepEqual(Object.keys(plugin.providers), manifest.contributes.providers.map(row => row.id))
  for (const provider of manifest.contributes.providers) {
    const registration = plugin.providers[provider.id]
    if (typeof registration.describe === 'function') {
      contract('DescribeResult', await registration.describe({}, { accountRef: ref(provider.id), signal }))
    }
  }
})
test('selected encrypted AES-GCM sign-in verifies identity in both isolated regions', async t => {
  for (const provider of manifest.contributes.providers) {
    const h = harness(t, provider.id), result = await h.login()
    assert.equal(result.state, 'completed'); assert.equal(result.region, SITES[provider.id].region)
    assert.equal(result.credential.secrets.userId, 'uid'); assert.equal(result.credential.secrets.groupId, 'group'); assert.equal(result.credential.secrets.importSelection, 'selected-design')
    assert.equal(h.calls[0].plan.endpointId, provider.id + '.profile')
  }
})
test('models.list yields live account-scoped chat and media models for both manifest providers', async t => {
  for (const provider of manifest.contributes.providers) {
    const h = harness(t, provider.id), rows = await h.host.services.read.methods['models.list']({}, h.context())
    assert.ok(rows.some(row => row.upstreamId === 'alpha')); assert.ok(rows.some(row => row.upstreamId === 'gamma_high'))
    assert.ok(rows.some(row => row.operationKinds.includes('image'))); assert.ok(rows.some(row => row.operationKinds.includes('video')))
    for (const row of rows) { contract('ModelDescriptor', row); assert.equal(row.providerId, provider.id); assert.deepEqual(row.accountRef, ref(provider.id)); assert.ok(row.operationKinds.every(kind => provider.operationKinds.includes(kind))) }
    const count = h.calls.length; await h.host.services.read.methods['models.list']({}, h.context()); assert.equal(h.calls.length, count)
  }
})
test('request.prepare fixes native routes, bodies, credential references and Responses store:false', async t => {
  const plugin = await createPlugin(factoryContext)
  for (const provider of manifest.contributes.providers) {
    const h = harness(t, provider.id), rows = await h.host.services.read.methods['models.list']({}, h.context())
    for (const modelId of ['alpha', 'gamma_high']) {
      const row = rows.find(row => row.upstreamId === modelId), input = { ...h.request('chat', row.id, { messages: [{ role: 'user', content: 'hello' }], reasoning_effort: 'high', store: true }), extensions: { ofmCredentialRef: credentialRef, ofmModelMetadata: row.extensions } }, before = structuredClone(input)
      const plan = await plugin.providers[provider.id]['request.prepare'](input, h.context())
      contract('PreparedRequest', plan); assert.equal(plan.method, 'POST'); assert.equal(plan.transport, 'sse'); assert.deepEqual(plan.credentialRef, credentialRef)
      assert.equal(plan.body.model, modelId); assert.equal(plan.body.stream, true); assert.deepEqual(input, before)
      assert.ok(manifest.permissions.network.includes(new URL(plan.url).origin))
      assert.equal(plan.url, row.extensions.designSpec.url + (modelId === 'alpha' ? '/messages' : '/responses'))
      if (modelId === 'alpha') { assert.equal(plan.body.output_config.effort, 'high'); assert.deepEqual(plan.body.messages, [{ role: 'user', content: [{ type: 'text', text: 'hello' }] }]) }
      else { assert.equal(plan.body.store, false); assert.equal(plan.body.reasoning.effort, 'high'); assert.deepEqual(plan.body.input, [{ role: 'user', content: 'hello' }]) }
    }
  }
})
test('parameter injection and unapproved gateways are rejected with exact codes', async t => {
  const h = harness(t), row = (await h.host.services.read.methods['models.list']({}, h.context())).find(row => row.upstreamId === 'alpha')
  const input = { ...h.request(), extensions: { ofmCredentialRef: credentialRef, ofmModelMetadata: row.extensions } }
  for (const key of ['url', 'headers', 'accessToken', 'groupId', 'deviceId']) assert.throws(() => prepareRequest({ ...input, input: { messages: [], [key]: 'injected' } }, h.context()), { code: 'MINIMAX_DESIGN_PARAMETER_DENIED' })
  const widened = structuredClone(input); widened.extensions.ofmModelMetadata.designSpec.url = 'https://unapproved.invalid/v1'
  assert.throws(() => prepareRequest(widened, h.context()), { code: 'MINIMAX_DESIGN_GATEWAY_DENIED' })
})
test('trusted signer binds credentials to its own regional profile, never the other provider', t => {
  for (const provider of manifest.contributes.providers) {
    const h = harness(t, provider.id), draft = { url: SITES[provider.id].cloud + '/api/v1/account/profile', method: 'GET' }
    assert.deepEqual(h.host.credentialBindings, []); assert.equal(h.host.requestProfiles[provider.id + '.profile'].signerId, 'minimax-design')
    const signed = h.host.signers['minimax-design'](draft, { credential: h.credential, accountRef: ref(provider.id), signal })
    assert.equal(signed.headers.token, h.credential.secrets.accessToken); assert.equal(signed.headers['x-group-id'], 'group')
    const other = manifest.contributes.providers.find(row => row.id !== provider.id)
    assert.throws(() => h.host.signers['minimax-design']({ ...draft, url: SITES[other.id].cloud + '/api/v1/account/profile' }, { credential: h.credential, accountRef: ref(provider.id) }), { code: 'MINIMAX_DESIGN_SIGNER_SCOPE_DENIED' })
  }
})
test('usage.read preserves a real zero wallet balance rather than treating it as unknown', async t => {
  const h = harness(t), usage = await h.host.services.read.methods['usage.read']({}, h.context())
  contract('UsageSnapshot', usage); assert.equal(usage.credits, 0); assert.equal(usage.plan, 'Pro'); assert.equal(usage.state, 'known'); assert.equal(usage.calls, null)
  assert.equal(h.calls.at(-1).plan.endpointId, 'minimax-design.wallet')
})
test('native chat delegates correctly prepared models and closes the response iterator', async t => {
  const h = harness(t), events = await h.collect()
  assert.deepEqual(events.map(row => row.type), ['start', 'text', 'finish']); assert.equal(events[1].payload.text, 'answer')
  assert.equal(h.native[0].body.model, 'alpha'); assert.equal(h.native[0].responseProtocol, 'anthropic-messages'); assert.equal(h.returned, 1)
})
test('native quota errors are normalized to status 402 and retain their contract code', async t => {
  const h = harness(t); h.nativeError = true
  const events = await h.collect(); assert.equal(events[0].type, 'error'); assert.equal(events[0].error.code, 'MINIMAX_DESIGN_QUOTA'); assert.equal(events[0].error.details.status, 402)
  assert.equal(h.host.onHttpFailure({ status: 403, diagnostic: { message: 'insufficient credits' } }).code, 'MINIMAX_DESIGN_QUOTA')
})
test('unknown model is rejected before native execution and AbortSignal yields cancellation', async t => {
  const h = harness(t), invalid = await h.collect(h.request('chat', 'not-in-catalog'))
  assert.equal(invalid.at(-1).error.code, 'MINIMAX_DESIGN_MODEL_UNAVAILABLE'); assert.equal(h.native.length, 0)
  const controller = new AbortController(); controller.abort()
  const events = await h.collect(h.request(), { signal: controller.signal })
  assert.equal(events.at(-1).type, 'cancelled'); assert.equal(h.native.length, 0)
})
test('image operation submits once, resumes persisted task and returns only host resource IDs', async t => {
  const h = harness(t), adapter = h.host.operations.adapter, request = h.request('image', 'gpt-image-2.6-sunburst', { prompt: 'fixture image' })
  assert.deepEqual(h.host.operations.kinds, ['image', 'video']); assert.equal(h.host.operations.async, true)
  const created = await adapter.create(request, h.context()); assert.equal(created.state, 'queued')
  await adapter.create(request, h.context()); assert.equal(h.requests.filter(row => row.method === 'POST').length, 1)
  const handle = { ...request, state: 'queued', upstreamJobId: created.upstreamJobId }, result = await adapter.get(handle, { ...h.context(), upstreamJobId: created.upstreamJobId })
  assert.equal(result.state, 'succeeded'); assert.deepEqual(result.output.images, [{ resourceId: 'resource-1' }])
  assert.doesNotMatch(JSON.stringify(result), /signature=|fixture-only/); assert.equal(h.downloads.length, 1)
  assert.equal(Object.keys(h.host.requestProfiles).some(key => key.includes('.asset-')), false)
})
test('video operation polls to a host resource and reports local-only upstream cancellation', async t => {
  const h = harness(t), adapter = h.host.operations.adapter, request = h.request('video', 'MiniMax-H3', { prompt: 'fixture video' })
  const created = await adapter.create(request, h.context()), handle = { ...request, state: 'queued', upstreamJobId: created.upstreamJobId }
  const result = await adapter.get(handle, { ...h.context(), upstreamJobId: created.upstreamJobId })
  assert.equal(result.state, 'succeeded'); assert.equal(result.output.resourceId, 'resource-1'); assert.equal(h.downloads[0].mimeType, 'video/mp4')
  const cancelled = await adapter.cancel(handle, h.context()); assert.equal(cancelled.state, 'cancelled'); assert.equal(cancelled.extensions.upstreamMayContinue, true)
})
test('media refuses masks and never replays a submission with an uncertain result', async t => {
  const h = harness(t), adapter = h.host.operations.adapter
  await assert.rejects(adapter.create(h.request('image', 'gpt-image-2.6-sunburst', { prompt: 'fixture', mask: 'forbidden' }), h.context()), { code: 'MINIMAX_DESIGN_MASK_NOT_SUPPORTED' })
  const request = h.request('image', 'gpt-image-2.6-sunburst', { prompt: 'fixture' }); h.failSubmit = true
  await assert.rejects(adapter.create(request, h.context()), { message: 'fixture submission outcome unknown' }); h.failSubmit = false
  await assert.rejects(adapter.create(request, h.context()), { code: 'MINIMAX_DESIGN_SUBMISSION_OUTCOME_UNKNOWN' })
  assert.equal(h.requests.filter(row => row.method === 'POST').length, 1)
})
test('missing lazy credential, auth transport and operation state ports fail explicitly', async t => {
  const host = createMiniMaxDesignHostServices(); t.after(() => host.close())
  const context = { accountRef: ref(), credentialRef, signal }
  await assert.rejects(host.services.read.methods['models.list']({}, context), { code: 'MINIMAX_DESIGN_PRIVATE_CREDENTIAL_PORT_REQUIRED' })
  await assert.rejects(host.adapter.begin({ providerId: ID, method: { id: 'access-token' }, input: { accessToken: jwt() }, transactionId: 'fixture-transaction', nonce: 'fixture-nonce-123456', signal }), { code: 'MINIMAX_DESIGN_AUTH_TRANSPORT_REQUIRED' })
  const h = harness(t)
  await assert.rejects(h.host.operations.adapter.create(h.request('image', 'gpt-image-2.6-sunburst', { prompt: 'fixture' }), { ...h.context(), state: undefined }), { code: 'MINIMAX_DESIGN_OPERATION_STATE_REQUIRED' })
})
