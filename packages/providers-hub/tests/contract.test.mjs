import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { spawnSync } from 'node:child_process'
import { createHash, createHmac } from 'node:crypto'
import test from 'node:test'
import { assertContract } from '../../../sdk/index.mjs'
import * as protocol from '../protocol.mjs'

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)))
const manifest = JSON.parse(fs.readFileSync(path.join(root, 'ofm-plugin.json'), 'utf8'))
const ids = ['hub-astudio', 'hub-accio', 'hub-lobsterai', 'hub-magicrew', 'hub-magicrew-intl', 'hub-autoclaw', 'hub-autoclaw-cn', 'hub-loomy', 'hub-monkeycode', 'hub-monkeycode-intl', 'hub-qiniu']
const identity = { packageId: 'providers-hub', version: '0.1.1', contract: 'ofm-provider-api/3' }
const account = providerId => ({ packageId: 'providers-hub', providerId, accountId: 'account-a' })
const credentialRef = { id: 'vault-fixture', revision: 1 }
const context = providerId => ({ ...identity, providerId, accountRef: account(providerId), credentialRef, now: 1795867200000,
  timestampSeconds: 1795867200, deviceId: 'fixture-device', model: { upstreamId: '1Drift-fixture-model' },
  modelEndpoint: 'https://maas-api.cn-huabei-1.xf-yun.com/v2' })
const request = providerId => ({ kind: 'chat', providerId, requestId: 'fixture-request', accountRef: account(providerId),
  modelId: `${providerId}/fixture-model`, input: { model: `${providerId}/fixture-model`, messages: [{ role: 'user', content: 'hello' }], stream: true },
  extensions: { ofmCredentialRef: credentialRef } })
const loadHost = () => import('../host.mjs')
const loadMain = () => import('../main.mjs')
const event = payload => `data: ${JSON.stringify(payload)}\n\n`
const stream = text => new ReadableStream({ start(controller) { controller.enqueue(new TextEncoder().encode(text)); controller.close() } })
async function collect(providerId, text, options) { return Array.fromAsync(protocol.responseEvents(providerId, stream(text), options)) }
const code = expected => error => error?.code === expected
const finish = { choices: [{ delta: {}, finish_reason: 'stop' }] }
const ports = (answer = {}) => ({ requestJson: async () => ({ status: 200, body: answer }), withCredential: async (_ref, callback) => callback({ secrets: { accessToken: 'fixture-token' } }) })

test('manifest is a provider API3 package with exactly the eleven locked providerIds', () => {
  assert.doesNotThrow(() => assertContract('ManifestV3', manifest))
  assert.equal(manifest.id, identity.packageId)
  assert.equal(manifest.version, identity.version)
  assert.equal(manifest.kind, 'provider')
  assert.deepEqual(manifest.contributes.providers.map(row => row.id), ids)
  assert.deepEqual(protocol.PROVIDER_IDS, ids)
})

test('immutable file lists match all real files and include provenance, licensing and contract tests', () => {
  const build = JSON.parse(fs.readFileSync(path.join(root, 'ofm-build.json'), 'utf8'))
  const files = fs.readdirSync(root, { recursive: true }).filter(name => fs.statSync(path.join(root, name)).isFile()).map(name => name.replaceAll('\\', '/')).sort()
  assert.equal(build.schemaVersion, 1)
  assert.deepEqual([...build.files].sort(), files)
  assert.deepEqual(manifest.files, build.files)
  assert.deepEqual(build.licenseFiles, ['LICENSE'])
  assert.deepEqual(build.noticeFiles, ['NOTICE.md'])
  assert.ok(files.includes('tests/contract.test.mjs'))
  const source = JSON.parse(fs.readFileSync(path.join(root, 'source.json'), 'utf8'))
  assert.equal(source.reference.package, 'magpie-providers-hub')
  assert.equal(source.reference.version, '0.13.6')
  assert.equal(source.reference.integrityVerified, true)
  assert.equal(source.acceptance.realUpstream, 'NOT_RUN')
})

test('factory accepts the actual native loader handshake while rejecting unrelated contracts', async () => {
  const { createPlugin } = await loadMain()
  const plugin = await createPlugin({ ...identity, contract: 'ofm-native-mechanism/1' })
  assert.deepEqual(Object.keys(plugin.providers), ids)
})

test('factory rejects mismatched packageId, version and contract', async () => {
  const { createPlugin } = await loadMain()
  for (const change of [{ packageId: 'other' }, { version: '9.9.9' }, { contract: 'ofm-provider-api/2' }]) {
    await assert.rejects(createPlugin({ ...identity, ...change }), code('HUB_FACTORY_IDENTITY'))
  }
})

const urls = {
  'hub-astudio': 'https://maas-api.cn-huabei-1.xf-yun.com/v2/chat/completions',
  'hub-accio': `https://phoenix-gw.alibaba.com/api/adk/llm/generateContent?sg_k=${createHash('md5').update('fixture-request').digest('hex')}`,
  'hub-lobsterai': 'https://lobsterai-server.youdao.com/api/proxy/v1/chat/completions',
  'hub-magicrew': 'https://i-magic-service.letsmagic.cn/v1/chat/completions',
  'hub-magicrew-intl': 'https://magic-service.magicrew.ai/v1/chat/completions',
  'hub-autoclaw': 'https://autoglm-api.autoglm.ai/autoclaw-proxy/proxy/autoclaw/chat/completions',
  'hub-autoclaw-cn': 'https://autoglm-acceleration-api.zhipuai.cn/autoclaw-proxy/proxy/autoclaw/chat/completions',
  'hub-loomy': 'https://loomyad.xunfei.cn/api/v1/chat/completions',
  'hub-monkeycode': 'https://proxy.monkeycode-ai.com/v1/messages',
  'hub-monkeycode-intl': 'https://proxy.monkeycode-ai.net/v1/messages',
  'hub-qiniu': 'https://api.qnaigc.com/v1/chat/completions',
}
const bindings = {
  'hub-astudio': [{ target: 'header', name: 'authorization', secret: 'apiKey', prefix: 'Bearer ' }],
  'hub-accio': [{ target: 'body', name: 'token', secret: 'accessToken' }],
  'hub-lobsterai': [{ target: 'header', name: 'authorization', secret: 'accessToken', prefix: 'Bearer ' }],
  'hub-magicrew': [{ target: 'header', name: 'authorization', secret: 'apiKey', prefix: 'Bearer ' }, { target: 'header', name: 'organization-code', secret: 'organizationCode' }],
  'hub-magicrew-intl': [{ target: 'header', name: 'authorization', secret: 'apiKey', prefix: 'Bearer ' }, { target: 'header', name: 'organization-code', secret: 'organizationCode' }],
  'hub-autoclaw': [{ target: 'header', name: 'X-Authorization', secret: 'accessToken', prefix: 'Bearer ' }],
  'hub-autoclaw-cn': [{ target: 'header', name: 'X-Authorization', secret: 'accessToken', prefix: 'Bearer ' }],
  'hub-loomy': [{ target: 'header', name: 'authorization', secret: 'accessToken', prefix: 'Bearer ' }],
  'hub-monkeycode': [{ target: 'header', name: 'x-api-key', secret: 'apiKey' }],
  'hub-monkeycode-intl': [{ target: 'header', name: 'x-api-key', secret: 'apiKey' }],
  'hub-qiniu': [{ target: 'header', name: 'authorization', secret: 'apiKey', prefix: 'Bearer ' }],
}
for (const id of ids) {
  test(`${id}: describe exactly matches manifest descriptor including auth required fields and extensions`, async () => {
    const { createPlugin } = await loadMain()
    const plugin = await createPlugin(identity)
    const description = plugin.providers[id].describe()
    assert.equal(description.providers[0].id, id)
    assert.deepEqual(description.providers[0], manifest.contributes.providers.find(row => row.id === id))
    assert.deepEqual(description.contributes.providers, description.providers)
    assert.deepEqual(protocol.descriptorOf(id), description.providers[0])
    const models = await plugin.providers[id]['models.list']({}, context(id))
    for (const model of models) {
      assert.equal(model.providerId, id)
      assert.deepEqual(model.accountRef, account(id))
      assert.ok(model.id.startsWith(`${id}/`))
      assert.ok(model.contextWindow === null || Number.isSafeInteger(model.contextWindow))
    }
  })
  test(`${id}: legal request.prepare binds the reviewed URL, method, body and private credential reference`, async () => {
    const { createPlugin } = await loadMain()
    const { CREDENTIAL_BINDINGS, REQUEST_PROFILES } = await loadHost()
    const plugin = await createPlugin(identity)
    const plan = await plugin.providers[id]['request.prepare'](request(id), context(id))
    assert.equal(plan.url, urls[id])
    assert.equal(plan.method, 'POST')
    assert.equal(plan.transport, 'sse')
    assert.deepEqual(plan.credentialRef, credentialRef)
    assert.equal(plan.body.model, id === 'hub-accio' ? '1Drift-fixture-model' : 'fixture-model')
    if (id === 'hub-accio') assert.equal(plan.body.properties.normalized_response, 'true')
    assert.deepEqual(CREDENTIAL_BINDINGS[id].chat, bindings[id])
    assert.deepEqual(REQUEST_PROFILES[`${id}.chat`].credentialBindings, bindings[id])
    if (id === 'hub-lobsterai') {
      assert.equal(REQUEST_PROFILES[`${id}.chat`].staticHeaders['X-LobsterAI-Client-Capabilities'], 'chat,vision,tools')
      assert.equal(REQUEST_PROFILES[`${id}.models`].staticHeaders['X-LobsterAI-Client-Version'], '2026.9.4')
      assert.equal(REQUEST_PROFILES[`${id}.usage`].staticHeaders['X-LobsterAI-Client-Version'], '2026.9.4')
    }
    assert.equal(plan.headers.authorization, undefined)
    assert.equal(plan.body.token, undefined)
    assert.ok(!JSON.stringify(plan).includes('fixture-token'))
    if (id === 'hub-accio') {
      assert.deepEqual(plan.body.contents, [{ role: 'user', parts: [{ text: 'hello' }] }])
      assert.equal(plan.body.request_id, 'fixture-request')
      assert.equal(plan.body.user_request_id, 'fixture-request')
      assert.equal(plan.body.properties.appKey, 'OneChat')
      assert.equal(plan.body.properties.normalized_response, 'true')
    } else if (id.startsWith('hub-monkeycode')) {
      assert.deepEqual(plan.body.messages, [{ role: 'user', content: [{ type: 'text', text: 'hello' }] }])
      assert.equal(plan.headers['anthropic-version'], '2023-06-01')
    } else {
      assert.equal(plan.body.messages.at(-1).content, 'hello')
      if (id.startsWith('hub-autoclaw')) assert.equal(plan.headers['X-Auth-Sign'], createHash('md5').update('100003&1795867200&38d2391985e2369a5fb8227d8e6cd5e5').digest('hex'))
    }
    assert.throws(() => protocol.prepareRequest(id, { ...request(id), providerId: 'other' }, context(id)), code('HUB_PROVIDER_MISMATCH'))
    assert.throws(() => protocol.prepareRequest(id, request(id), { ...context(id), providerId: 'other' }), code('HUB_PROVIDER_MISMATCH'))
  })
}

test('request rejects parameter injection, mismatched account and missing credentials', () => {
  const id = 'hub-lobsterai'
  for (const field of ['url', 'headers', 'apiKey', 'baseURL']) assert.throws(() => protocol.prepareRequest(id, { ...request(id), input: { ...request(id).input, [field]: 'untrusted' } }, context(id)))
  assert.throws(() => protocol.prepareRequest(id, request(id), { ...context(id), accountRef: { ...account(id), accountId: 'account-b' } }), code('HUB_ACCOUNT_SCOPE_MISMATCH'))
  assert.throws(() => protocol.prepareRequest(id, { ...request(id), extensions: {} }, context(id)), code('HUB_CREDENTIAL_REFERENCE_REQUIRED'))
  assert.throws(() => protocol.prepareRequest('hub-astudio', request('hub-astudio'), { ...context('hub-astudio'), modelEndpoint: 'https://attacker.example/v1' }), code('HUB_ASTUDIO_ENDPOINT_DENIED'))
  assert.throws(() => protocol.prepareRequest('hub-astudio', request('hub-astudio'), { ...context('hub-astudio'), modelEndpoint: undefined }), code('HUB_ASTUDIO_MODEL_ENDPOINT_REQUIRED'))
})

test('models.list and usage.read reject accountId mismatch at plugin and host boundaries before I/O', async () => {
  const { createPlugin } = await loadMain()
  const { createProvidersHubHostServices } = await loadHost()
  let calls = 0
  const host = createProvidersHubHostServices({ requestJson: async () => { calls++; return {} }, withCredential: async (_ref, fn) => { calls++; return fn({}) } })
  const plugin = await createPlugin(identity)
  for (const id of ids) {
    const input = { accountRef: { ...account(id), accountId: 'account-b' } }
    for (const method of ['models.list', 'usage.read']) {
      await assert.rejects(async () => plugin.providers[id][method](input, context(id)), code('HUB_ACCOUNT_SCOPE_MISMATCH'))
      await assert.rejects(async () => host.services.read.methods[`${id}.${method}`](input, context(id)), code('HUB_ACCOUNT_SCOPE_MISMATCH'))
    }
  }
  assert.equal(calls, 0)
  await host.close()
})

test('dynamic catalogs preserve account routes and unknown capabilities', () => {
  const accio = protocol.listModels('hub-accio', { catalogPayload: { data: [{ modelList: [{ visible: true, modelCode: '1Drift-private-route', modelDisplayName: 'Fixture model' }] }] } }, context('hub-accio'))
  assert.equal(accio[0].id, 'hub-accio/fixture-model')
  assert.equal(accio[0].upstreamId, '1Drift-private-route')
  assert.equal(accio[0].contextWindow, null)
  const loomy = protocol.listModels('hub-loomy', { catalogPayload: { object: 'list', data: [{ id: 'live-model', type: 'chat', context_length: 32000 }] } }, context('hub-loomy'))
  assert.equal(loomy.length, 1)
  assert.equal(loomy[0].contextWindow, 32000)
  const qiniu = protocol.listModels('hub-qiniu', { catalogPayload: { data: [{ id: 'vendor/model' }] } }, context('hub-qiniu'))
  assert.equal(qiniu[0].inputModalities.includes('image'), false)
})

test('incomplete normalized tool responses are not advertised as model tool support', () => {
  for (const id of ids) for (const model of protocol.listModels(id, {}, context(id))) assert.equal(model.tools, false)
})

test('optional Qiniu usage credentials stay unknown without I/O and refresh cannot pretend to renew tokens', async () => {
  const { createProvidersHubHostServices } = await loadHost()
  let requests = 0
  const host = createProvidersHubHostServices({ requestJson: async () => { requests++; throw Error('unexpected request') }, withCredential: async (_ref, fn) => fn({ secrets: { apiKey: 'fixture-key' } }) })
  const snapshot = await host.services.read.methods['hub-qiniu.usage.read']({}, context('hub-qiniu'))
  assert.equal(snapshot.state, 'unknown')
  assert.ok(snapshot.windows.every(row => row.used === null))
  assert.equal(requests, 0)
  await assert.rejects(host.adapter.refresh({ credential: { secrets: { accessToken: 'expired' } } }), code('HUB_AUTH_RESTART_REQUIRED'))
  await host.close()
})

test('Qiniu missing or non-token usage stays unknown, explicit zero is known, units scale correctly', () => {
  for (const payload of [{}, { data: [] }, { data: [{ items: [{ unit_name: 'requests', total: 0 }] }] }]) {
    const snapshot = protocol.readUsage('hub-qiniu', payload, account('hub-qiniu'))
    assert.equal(snapshot.state, 'unknown')
    assert.ok(snapshot.windows.every(row => row.used === null))
  }
  const snapshot = protocol.readUsage('hub-qiniu', { data: [{ items: [{ unit_name: 'token', total: 537.1, unit_size_default: 1000 }] }] }, account('hub-qiniu'))
  assert.equal(snapshot.state, 'known')
  assert.equal(snapshot.windows[0].used, 537100)
  assert.equal(protocol.readUsage('hub-qiniu', { data: [{ items: [{ unit_name: 'token', total: 0 }] }] }, account('hub-qiniu')).windows[0].used, 0)
})

test('provider-specific quota parsers keep known balances without inventing limits', () => {
  const cases = [
    ['hub-astudio', { data: { memberBalance: 2 } }, 2],
    ['hub-accio', { data: { entitlement: { daily: { total: 10, remaining: 4 } } } }, 4],
    ['hub-lobsterai', { data: { totalCreditsRemaining: 3 } }, 3],
    ['hub-magicrew', { data: { total_points: 12 } }, 12],
    ['hub-magicrew-intl', { data: { total_points: 13 } }, 13],
    ['hub-autoclaw', { data: { total_balance: 14 } }, 14],
    ['hub-autoclaw-cn', { data: { total_balance: 15 } }, 15],
    ['hub-loomy', { data: { balance: 16 } }, 16],
    ['hub-monkeycode', { data: { balance: 17000 } }, 17],
    ['hub-monkeycode-intl', { data: { balance: 18000 } }, 18],
  ]
  for (const [id, payload, remaining] of cases) {
    const result = protocol.readUsage(id, payload, account(id))
    assert.equal(result.state, 'known')
    assert.equal(result.windows[0].remaining, remaining)
    assert.deepEqual(result.accountRef, account(id))
  }
})

test('normal OpenAI stream emits one finish even with finish_reason plus DONE and a usage trailer', async () => {
  const result = await collect('hub-lobsterai', event({ choices: [{ delta: { content: '你好' } }] }) + event(finish) + event({ usage: { total_tokens: 2 } }) + 'data: [DONE]\n\n')
  assert.deepEqual(result.map(row => row.type), ['text', 'usage', 'finish'])
  assert.equal(result[0].payload.text, '你好')
})

test('error events terminate without finish, even when the source later sends success', async () => {
  for (const [id, errorFrame, completion] of [
    ['hub-lobsterai', { error: { message: 'denied' } }, finish],
    ['hub-accio', { error_code: 402, error_message: 'denied' }, { turn_complete: true }],
    ['hub-monkeycode', { type: 'error', error: { message: 'denied' } }, { type: 'message_stop' }],
  ]) {
    const result = await collect(id, event(errorFrame) + event(completion))
    assert.deepEqual(result.map(row => row.type), ['error'])
  }
})

test('duplicate semantic finishes are protocol errors, not repeated success', async () => {
  await assert.rejects(collect('hub-lobsterai', event(finish) + event(finish)), code('HUB_STREAM_DUPLICATE_FINISH'))
  await assert.rejects(collect('hub-accio', event({ turn_complete: true }) + event({ turn_complete: true })), code('HUB_STREAM_DUPLICATE_FINISH'))
})

test('empty and silently truncated EOF are errors, not success', async () => {
  await assert.rejects(collect('hub-lobsterai', ''), code('HUB_STREAM_INCOMPLETE'))
  await assert.rejects(collect('hub-lobsterai', event({ choices: [{ delta: { content: 'partial' } }] })), code('HUB_STREAM_INCOMPLETE'))
  await assert.rejects(collect('hub-lobsterai', 'data: {malformed}\n\n'), code('HUB_STREAM_JSON_INVALID'))
})

test('Accio and MonkeyCode stream completions retain co-located text and usage', async () => {
  const accio = await collect('hub-accio', event({ content: { parts: [{ text: 'ok' }] }, usage_metadata: { total_token_count: 2 }, turn_complete: true }))
  assert.deepEqual(accio.map(row => row.type), ['text', 'usage', 'finish'])
  const monkey = await collect('hub-monkeycode', event({ type: 'content_block_delta', delta: { type: 'text_delta', text: 'ok' } }) + event({ type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 1 } }) + event({ type: 'message_stop' }))
  assert.deepEqual(monkey.map(row => row.type), ['text', 'usage', 'finish'])
})

test('AbortSignal cancels blocked reads and never yields finish', async () => {
  const controller = new AbortController()
  let cancelled = false
  const source = new ReadableStream({ cancel() { cancelled = true } })
  const pending = Array.fromAsync(protocol.responseEvents('hub-loomy', source, { signal: controller.signal }))
  controller.abort()
  const result = await pending
  assert.deepEqual(result.map(row => row.type), ['cancelled'])
  assert.equal(cancelled, true)
})

test('host requires explicit ports, authenticates only declared secrets, and closes deterministically', async () => {
  const { createProvidersHubHostServices, REQUEST_PROFILES } = await loadHost()
  assert.throws(() => createProvidersHubHostServices(), code('HUB_REQUEST_JSON_PORT_REQUIRED'))
  assert.throws(() => createProvidersHubHostServices({ requestJson() {} }), code('HUB_PRIVATE_CREDENTIAL_PORT_REQUIRED'))
  assert.equal(REQUEST_PROFILES['hub-astudio.chat'].originPattern, 'https://*.xf-yun.com')
  const host = createProvidersHubHostServices(ports())
  const authContext = { ...context('hub-monkeycode'), method: { id: 'api-key' }, transactionId: 'auth-fixture', nonce: 'fixture-nonce-0123456789', input: { apiKey: 'fixture-key' }, version: '0.1.1' }
  await assert.rejects(host.adapter.begin(authContext), code('HUB_CREDENTIAL_INVALID'))
  const credential = await host.adapter.begin({ ...authContext, input: { apiKey: 'fixture-key', signingSecret: 'fixture-secret' } })
  assert.equal(credential.state, 'completed')
  await assert.rejects(host.adapter.begin({ ...authContext, input: { apiKey: 'fixture-key', signingSecret: 'fixture-secret', url: 'https://attacker.example' } }), code('HUB_AUTH_INPUT_INVALID'))
  await host.close()
  await assert.rejects(host.adapter.begin(authContext), code('HUB_HOST_CLOSED'))
})

test('standard read methods dispatch by account provider for production candidates', async () => {
  const { createProvidersHubHostServices } = await loadHost()
  const seen = []
  const host = createProvidersHubHostServices({ requestJson: async (plan, options) => { seen.push({ plan, options }); return { status: 200, body: { data: { total_balance: 4 } } } },
    withCredential: async (_ref, fn) => fn({ secrets: { accessToken: 'fixture-token' } }) })
  assert.equal(typeof host.services.read.methods['models.list'], 'function')
  assert.equal(typeof host.services.read.methods['models.refresh'], 'function')
  assert.equal(typeof host.services.read.methods['usage.read'], 'function')
  const ref = context('hub-autoclaw-cn')
  const usage = await host.services.read.methods['usage.read']({ accountRef: account('hub-autoclaw-cn') }, ref)
  assert.equal(usage.state, 'known')
  assert.equal(seen[0].plan.url, 'https://autoglm-acceleration-api.zhipuai.cn/agent-assetmgr/api/v2/wallets?biz_app_id=autoclaw')
  await assert.rejects(async () => host.services.read.methods['usage.read']({ accountRef: { ...account('hub-qiniu'), accountId: 'other' } }, { ...ref, accountRef: account('hub-qiniu') }), code('HUB_ACCOUNT_SCOPE_MISMATCH'))
  await host.close()
})

test('host I/O uses account-scoped private credentials and reviewed request profiles only', async () => {
  const { createProvidersHubHostServices } = await loadHost()
  const seen = []
  const host = createProvidersHubHostServices({ requestJson: async (plan, options) => { seen.push({ plan, options }); return { status: 200, body: { data: { total_balance: 4 } } } },
    withCredential: async (ref, fn, options) => { assert.deepEqual(ref, account('hub-autoclaw-cn')); assert.deepEqual(options.credentialRef, credentialRef); return fn({ secrets: { accessToken: 'fixture-token' } }) } })
  const snapshot = await host.services.read.methods['hub-autoclaw-cn.usage.read']({}, context('hub-autoclaw-cn'))
  assert.equal(snapshot.state, 'known')
  assert.equal(seen[0].plan.url, 'https://autoglm-acceleration-api.zhipuai.cn/agent-assetmgr/api/v2/wallets?biz_app_id=autoclaw')
  assert.equal(seen[0].plan.method, 'GET')
  assert.deepEqual(seen[0].options.credentialBindings, [{ target: 'header', name: 'Authorization', secret: 'accessToken', prefix: 'Bearer ' }])
  assert.equal(typeof seen[0].options.signer, 'function')
  await host.close()
})

test('pure JS digests match published SHA256, SHA1, MD5 and RFC HMAC vectors', async () => {
  const { digestHex, hmacBytes, hex, base64 } = await import('../bytes.mjs')
  assert.equal(digestHex('sha256', 'abc'), 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad')
  assert.equal(digestHex('sha1', 'abc'), 'a9993e364706816aba3e25717850c26c9cd0d89d')
  assert.equal(digestHex('md5', 'abc'), '900150983cd24fb0d6963f7d28e17f72')
  assert.equal(hex(hmacBytes('sha256', new Uint8Array(20).fill(0x0b), 'Hi There')), 'b0344c61d8db38535ca8afceaf0bf12b881dc200c9833da726e9376c2e32cff7')
  assert.equal(hex(hmacBytes('sha1', new Uint8Array(20).fill(0x0b), 'Hi There')), 'b617318655057264e28bc0b6fb378c8ef146be00')
  assert.equal(base64(new TextEncoder().encode('foobar')), 'Zm9vYmFy')
  for (const algorithm of ['sha256', 'sha1', 'md5']) for (const text of ['', 'a'.repeat(56), 'a'.repeat(1000), '中文😀']) {
    assert.equal(digestHex(algorithm, text), createHash(algorithm).update(text).digest('hex'))
    assert.equal(hex(hmacBytes(algorithm, 'long key '.repeat(20), text)), createHmac(algorithm, 'long key '.repeat(20)).update(text).digest('hex'))
  }
})

test('MonkeyCode and Qiniu sign UTF8 bytes without Node globals', async () => {
  const { createProvidersHubHostServices } = await loadHost()
  const host = createProvidersHubHostServices(ports())
  const monkey = host.signers['providers-hub.monkeycode']({ body: new TextEncoder().encode(JSON.stringify({ system: '中文' })), headers: {} }, { credential: { secrets: { signingSecret: 'key' } } })
  assert.equal(monkey.headers['X-OhMyAgent-Signature'], 'v1=' + createHmac('sha256', 'key').update('中文').digest('hex'))
  const url = 'https://api.qiniu.com/ai/inapi/v3/stat/new?g=day'
  const qiniu = host.signers['providers-hub.qiniu-usage']({ method: 'GET', url, headers: {} }, { credential: { secrets: { accessKey: 'ak', secretKey: 'sk' } } })
  assert.equal(qiniu.headers.authorization, 'Qiniu ak:' + createHmac('sha1', 'sk').update('GET /ai/inapi/v3/stat/new?g=day\nHost: api.qiniu.com\n\n').digest('base64').replaceAll('+', '-').replaceAll('/', '_'))
  await host.close()
})

test('registration requires immutable digest and a declared providerId', async () => {
  const { createProvidersHubProviderRegistration } = await loadMain()
  assert.throws(() => createProvidersHubProviderRegistration({ artifactDigest: 'bad', providerId: ids[0] }), code('HUB_ARTIFACT_BINDING_REQUIRED'))
  assert.throws(() => createProvidersHubProviderRegistration({ artifactDigest: 'a'.repeat(64), providerId: 'other' }), code('HUB_PROVIDER_UNKNOWN'))
  const registration = createProvidersHubProviderRegistration({ artifactDigest: 'a'.repeat(64), providerId: 'hub-accio', ports: ports() })
  assert.equal(registration.providerId, 'hub-accio')
  assert.equal(registration.artifactDigest, 'a'.repeat(64))
  await registration.close()
})

test('entire entry graph loads and prepares all eleven providers in the real loader global set', () => {
  const script = `import fs from 'node:fs'; import path from 'node:path'; import vm from 'node:vm';
    const root = process.argv[1]; const manifest = JSON.parse(fs.readFileSync(path.join(root, 'ofm-plugin.json')));
    const context = vm.createContext({ setTimeout, clearTimeout, TextEncoder, TextDecoder, AbortController, URL, URLSearchParams, structuredClone, console });
    const modules = new Map(); const get = name => { if(modules.has(name)) return modules.get(name); const m = new vm.SourceTextModule(fs.readFileSync(path.join(root,name),'utf8'), {context,identifier:name});modules.set(name,m);return m; };
    const entry = get('main.mjs'); await entry.link((s,m) => { if(!s.startsWith('./')) throw Error('HOST_IMPORT_DENIED');return get(path.posix.join(path.posix.dirname(m.identifier),s)); });await entry.evaluate();
    const plugin = await entry.namespace.createPlugin(${JSON.stringify(identity)});
    const fixtures = ${JSON.stringify(ids.map(id => ({ id, input: request(id), call: context(id) })))};
    for(const f of fixtures){ if(plugin.providers[f.id].describe().providers[0].id!==f.id) throw Error('BAD_ID');const plan = await plugin.providers[f.id]['request.prepare'](f.input,f.call);if(plan.method!=='POST'||!plan.url.startsWith('https://'))throw Error('BAD_PLAN'); }
    console.log('vm prepare 11 OK');`
  const result = spawnSync(process.execPath, ['--experimental-vm-modules', '--input-type=module', '-e', script, root], { encoding: 'utf8', timeout: 15000 })
  assert.equal(result.status, 0, result.stderr)
  assert.match(result.stdout, /vm prepare 11 OK/)
})
