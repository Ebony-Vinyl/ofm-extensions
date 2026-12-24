import assert from 'node:assert/strict'
import test from 'node:test'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { createHash, randomBytes } from 'node:crypto'
import { assertContract } from '../../../sdk/index.mjs'
const root = new URL('../', import.meta.url), P = () => import('../protocol.mjs'), H = () => import('../host.mjs')
const ref = { packageId: 'sensenova', providerId: 'sensenova-token-plan', accountId: 'account-a' }
const ctx = (extra = {}) => ({ packageId: ref.packageId, providerId: ref.providerId, artifactDigest: 'a'.repeat(64), expectedRevision: 1, accountRef: ref, credentialRef: { id: 'cred-a', revision: 1 }, ...extra })
const request = (kind = 'chat', input = {}, extra = {}) => ({ requestId: 'req-a', accountRef: ref, kind, modelId: 'glm-5.3', input: { ...(kind === 'responses' ? { input: 'hello' } : { messages: [{ role: 'user', content: 'hello' }] }), ...input }, extensions: { ofmCredentialRef: { id: 'cred-a', revision: 1 } }, ...extra })
const hash = value => createHash('sha256').update(value).digest('hex')
const auth = (method = 'browser-pkce', input = {}, extra = {}) => ({ transactionId: 'login-a', nonce: 'nonce-0123456789012345', method: { id: method }, input, ...extra })
const collect = async source => { const out = []; for await (const e of source) { assertContract('ExecuteEvent', e); out.push(e) }; return out }
const row = (id, extra = {}) => ({ id, name: id, context_length: 1048576, max_output_length: 65536, input_modalities: ['text'], output_modalities: ['text'], supported_features: ['tools', 'reasoning'], ...extra })
const catalog = { data: [row('glm-5.3'), row('deepseek-flash'), row('deepseek-v4.1-flash'), row('sensenova-u1.5-lite', { output_modalities: ['image'] })] }
const pools = { plan: { name: 'Free Plan' }, pools: [{ name: 'General', model_ids: ['glm-5.3', 'deepseek-flash'], window_5h: { limit: '120000', used: '120000', reset_at: '1793483140' } }] }
async function fixture(extra = {}) {
  const { createSenseNovaHostServices } = await H()
  const calls = [], closed = []
  const credential = extra.credential ?? { secrets: { accessToken: 'console-token', refreshToken: 'refresh-a', apiKey: 'sk-model-key', tokenHost: 'browser', username: 'alice' }, expiresAt: Date.now() + 3600000 }
  const authPorts = {
    async withCredential(_ref, fn) { return fn({ credential }) },
    async bootstrapJson(plan, options) {
      calls.push({ plan, options })
      if (plan.endpointId.endsWith('.token')) return { status: 200, body: { access_token: 'new-access', refresh_token: 'new-refresh', expires_in: 10800 } }
      if (plan.endpointId === 'sensenova.probe') return { status: 200, body: catalog }
      if (plan.endpointId === 'sensenova.keys.list') return { api_keys: [], total_count: 0 }
      if (plan.endpointId === 'sensenova.keys.create') return { id: 'created-a', api_key_plain: 'sk-created-a' }
      if (plan.endpointId === 'sensenova.keys.delete') return {}
      if (plan.endpointId === 'sensenova.jwks') return { keys: [{ kid: 'public:hydra.openid.id-token', kty: 'RSA', n: 'public-modulus', e: 'AQAB' }] }
      throw Error('unhandled ' + plan.endpointId)
    },
    browserCapture: { async open(input) { calls.push({ browser: input }); return { result: Promise.resolve({ code: 'code-a', state: input.expectedState, redirectUrl: 'https://platform.sensenova.cn/?code=code-a&state=' + input.expectedState }), async close() { closed.push('browser') } } } },
    async refreshAccount() { calls.push({ refresh: true }); return true },
    ...extra.authPorts,
  }
  const transport = { async requestJson(plan) { calls.push({ plan }); if (plan.url.includes('pool-usage')) return pools; if (plan.url.endsWith('/models')) return catalog; throw Error('unexpected transport') } }
  const host = createSenseNovaHostServices({ authPorts, hash, random: randomBytes, hostTag: 'machine-a', ...extra, ...(extra.authPorts ? { authPorts } : {}) })
  return { host, calls, closed, credential, context: ctx({ transport }) }
}

test('nine-file API3 source package exists', () => {
  for (const name of ['ofm-plugin.json', 'ofm-build.json', 'main.mjs', 'protocol.mjs', 'host.mjs', 'source.json', 'LICENSE', 'NOTICE.md', 'tests/contract.test.mjs']) assert.ok(fs.existsSync(new URL(name, root)), name)
})
test('live rows without supported_features use curated or default capabilities and businesses filter Token Plan', async () => {
  const { modelsFromCatalog } = await P()
  const models = modelsFromCatalog({ data: [
    { id: 'sensenova-6.9-flash', context_length: 1048576, max_output_length: 393216, input_modalities: ['text', 'image'], output_modalities: ['text'], businesses: ['tokenplan', 'metered'] },
    { id: 'future-model', context_length: 131072, max_output_length: 8192, input_modalities: ['text'], output_modalities: ['text'] },
    { id: 'metered-only', businesses: ['metered'], output_modalities: ['text'] },
    { id: 'explicit-off', supported_features: [], output_modalities: ['text'] },
  ] }, ref)
  assert.deepEqual(models.map(m => m.id), ['sensenova-6.9-flash', 'future-model', 'explicit-off'])
  assert.equal(models[0].tools, true); assert.equal(models[0].extensions.reasoning, true)
  assert.deepEqual(models[0].extensions.reasoningEfforts, ['none', 'low', 'high', 'max'])
  assert.equal(models[1].tools, true); assert.equal(models[1].extensions.reasoning, true)
  assert.deepEqual(models[1].extensions.reasoningEfforts, ['none', 'low', 'high', 'max'])
  assert.equal(models[2].tools, false); assert.equal(models[2].extensions.reasoning, false)
})
test('403 and 404 keep the last good catalogue while 401 clears it', async () => {
  const f = await fixture({ credential: { secrets: { apiKey: 'sk-only' } } })
  const first = await f.host.services.read.methods['models.list']({ accountRef: ref }, f.context)
  assert.deepEqual(first.map(m => m.id), ['glm-5.3', 'deepseek-flash'])
  for (const status of [403, 404]) {
    f.context.transport = { async requestJson() { throw Object.assign(Error('refused'), { status }) } }
    const kept = await f.host.services.read.methods['models.refresh']({ accountRef: ref }, f.context)
    assert.deepEqual(kept.map(m => m.id), ['glm-5.3', 'deepseek-flash'])
  }
  f.context.transport = { async requestJson() { throw Object.assign(Error('unauthorized'), { status: 401 }) } }
  assert.deepEqual(await f.host.services.read.methods['models.refresh']({ accountRef: ref }, f.context), [])
  await f.host.close()
})
test('bootstrap fallback follows 0.3.7 models and dedicated pool default ids narrow to 6.8 lite', async () => {
  const { fallbackModels, usageFromPools } = await P()
  const ids = fallbackModels(ref).map(m => m.id)
  assert.ok(ids.includes('sensenova-6.9-flash')); assert.ok(ids.includes('sensenova-6.8-flash')); assert.ok(!ids.includes('deepseek-v4-flash'))
  assert.equal(fallbackModels(ref).find(m => m.id === 'kimi-k3').maxOutput, 131072)
  const usage = usageFromPools({ pools: [{ name: 'Flash', pool_type: 'dedicated', window_7d: { limit: 10, remaining: 5 } }] }, ref, 1)
  assert.deepEqual(usage.extensions.scopes[0].models, ['sensenova-6.8-flash-lite'])
})
test('Responses only lists documented models while explicit live capability flags win', async () => {
  const { modelsFromCatalog, fallbackModels } = await P()
  assert.deepEqual(fallbackModels(ref, 'responses').map(m => m.id), ['sensenova-6.9-flash', 'sensenova-6.8-flash-lite', 'deepseek-flash', 'kimi-k3'])
  const live = modelsFromCatalog({ data: [
    { id: 'sensenova-6.9-flash', context_length: 1048576, max_output_length: 393216, input_modalities: ['text', 'image'], output_modalities: ['text'] },
    row('glm-5.3'),
    { id: 'sensenova-6.8-flash', context_length: 1048576, max_output_length: 131072, input_modalities: ['text', 'image'], output_modalities: ['text'] },
  ] }, ref, null, 'responses')
  assert.deepEqual(live.map(m => m.id), ['sensenova-6.9-flash'])
  const explicit = modelsFromCatalog({ data: [
    { id: 'future-model', context_length: 131072, max_output_length: 8192, input_modalities: ['text'], output_modalities: ['text'], reasoning: false, supports_tools: true },
  ] }, ref)
  assert.equal(explicit[0].extensions.reasoning, false); assert.deepEqual(explicit[0].extensions.reasoningEfforts, []); assert.equal(explicit[0].tools, true)
})
test('manifest, source identity and exact build inventory match provider contract', async () => {
  const m = JSON.parse(fs.readFileSync(new URL('ofm-plugin.json', root))), b = JSON.parse(fs.readFileSync(new URL('ofm-build.json', root))), s = JSON.parse(fs.readFileSync(new URL('source.json', root)))
  assertContract('ManifestV3', m); assert.equal(m.id, 'sensenova'); assert.equal(m.kind, 'provider'); assert.equal(m.version, '0.1.1')
  assert.equal(b.files.length, 9); assert.deepEqual(b.files.sort(), m.files.sort()); for (const name of b.files) assert.ok(fs.existsSync(new URL(name, root)))
  assert.deepEqual(m.contributes.providers, [(await P()).descriptor]); assert.equal(s.upstream.version, '0.3.7'); assert.equal(s.upstream.license, 'MIT'); assert.equal(s.taskId, 'C029'); assert.equal(s.acceptance.realUpstream, 'NOT_RUN')
})
test('factory validates package, version and contract independently', async () => {
  const { createPlugin } = await import('../main.mjs')
  for (const contract of ['ofm-native-mechanism/1', 'ofm-provider-api/3']) assert.equal(typeof (await createPlugin({ contract, packageId: 'sensenova', version: '0.1.1' })).providers[ref.providerId]['request.prepare'], 'function')
  for (const bad of [{ packageId: 'bad' }, { version: '0.2.0' }, { contract: 'bad' }]) await assert.rejects(createPlugin({ contract: 'ofm-provider-api/3', packageId: 'sensenova', version: '0.1.1', ...bad }), /FACTORY/)
})
test('unknown configuration, origin overrides, invalid artifact and missing auth ports fail explicitly', async () => {
  const { createSenseNovaHostServices } = await H(), { createSenseNovaProviderRegistration } = await import('../main.mjs')
  for (const configuration of [{ url: 'https://evil.test' }, { baseURL: 'https://evil.test' }, { prune_old_keys: 'true' }]) assert.throws(() => createSenseNovaHostServices({ configuration }), /CONFIGURATION/)
  assert.throws(() => createSenseNovaProviderRegistration({ artifactDigest: 'bad' }), /ARTIFACT/)
  const h = createSenseNovaHostServices()
  await assert.rejects(h.adapter.begin(auth()), /PKCE_PORT_NOT_READY/); await h.close()
})
test('base64, JWT identity and injected hashing match external known answers', async () => {
  const p = await P()
  assert.equal(hash('abc'), 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad')
  assert.equal(hash(''), 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855')
  assert.equal(p.base64url(new TextEncoder().encode('f')), 'Zg'); assert.equal(p.base64url(new TextEncoder().encode('foobar')), 'Zm9vYmFy')
  const token = 'e30.' + p.base64url(new TextEncoder().encode('{"ext":{"username":"alice"},"sub":"uid-a"}')) + '.sig'
  assert.deepEqual(p.identityFromTokens({ access_token: token }), { username: 'alice', uid: 'uid-a' })
  const pkce = p.pkcePair(() => new Uint8Array(48).fill(1), hash)
  assert.equal(pkce.challenge, Buffer.from(createHash('sha256').update(pkce.verifier).digest()).toString('base64url'))
})
test('authorization and form preserve state echo, offline scope and host split', async () => {
  const { authorizeUrl, exchangeForm, refreshForm } = await P()
  const url = new URL(authorizeUrl({ challenge: 'challenge-a', state: 'state-a' }))
  assert.equal(url.searchParams.get('prompt'), 'login'); assert.equal(url.searchParams.get('scope'), 'openid offline offline_access')
  assert.equal(new URLSearchParams(exchangeForm('code-a', 'verifier-a', 'state-a')).get('state'), 'state-a')
  assert.equal(new URLSearchParams(refreshForm('refresh-a')).has('state'), false)
})
test('live catalogue intersects plan, omits stray and image-only models and preserves measured output limits', async () => {
  const { modelsFromCatalog } = await P()
  const models = modelsFromCatalog(catalog, ref, ['deepseek-flash'], 'chat')
  assert.equal(models.length, 1); assert.equal(models[0].maxOutput, 393216); assertContract('ModelDescriptor', models[0])
  assert.deepEqual(modelsFromCatalog(catalog, ref, [], 'chat'), [])
  assert.deepEqual(modelsFromCatalog(catalog, ref, null, 'chat').map(m => m.id), ['glm-5.3', 'deepseek-flash'])
})
test('live capability fields gate tools, reasoning and tiers rather than curated guesses', async () => {
  const { modelsFromCatalog } = await P()
  const m = modelsFromCatalog({ data: [row('kimi-k3'), row('flat', { supported_features: [], context_length: null })] }, ref)
  assert.deepEqual(m[0].extensions.reasoningEfforts, ['low', 'medium', 'high', 'max']); assert.equal(m[0].inputModalities.includes('image'), false)
  assert.equal(m[1].tools, false); assert.equal(m[1].contextWindow, null); assert.deepEqual(m[1].extensions.reasoningEfforts, [])
})
test('chat, responses and messages build pinned paths, body, protocol and private binding', async () => {
  const { prepareRequest } = await P()
  for (const [kind, suffix, wire] of [['chat', '/chat/completions', 'openai-chat'], ['responses', '/responses', 'openai-responses'], ['messages', '/messages', 'anthropic-messages']]) {
    const plan = prepareRequest(request(kind), ctx())
    assertContract('PreparedRequest', plan); assert.equal(plan.url, 'https://token.sensenova.cn/v1' + suffix); assert.equal(plan.responseProtocol, wire); assert.equal(plan.body.model, 'glm-5.3'); assert.deepEqual(plan.credentialRef, ctx().credentialRef)
    assert.equal(plan.headers.authorization, undefined); assert.equal(plan.headers['x-api-key'], undefined)
  }
  assert.throws(() => prepareRequest(request('chat', { headers: { authorization: 'bad' } }), ctx()), /INPUT/)
  assert.throws(() => prepareRequest(request('chat', {}, { accountRef: { ...ref, accountId: 'b' } }), ctx()), /SCOPE/)
  assert.throws(() => prepareRequest(request('chat', {}, { extensions: {} }), ctx()), /CREDENTIAL/)
})
test('deep pollution, accessors, injected endpoints and untrusted configuration are refused', async () => {
  const { prepareRequest, modelsFromCatalog } = await P(), { createSenseNovaHostServices } = await H()
  const bad = JSON.parse('{"messages":[{"role":"user","content":{"__proto__":{"pwned":true}}}]}')
  assert.throws(() => prepareRequest(request('chat', bad), ctx()), /UNSAFE/)
  assert.throws(() => modelsFromCatalog(JSON.parse('{"data":[{"id":"x","constructor":{}}]}'), ref), /UNSAFE/)
  assert.throws(() => createSenseNovaHostServices({ configuration: JSON.parse('{"__proto__":{}}') }), /UNSAFE/)
  const body = { messages: [] }; Object.defineProperty(body, 'url', { enumerable: true, get() { throw Error('must not execute') } })
  assert.throws(() => prepareRequest({ ...request(), input: body }, ctx()), /UNSAFE/); assert.equal({}.pwned, undefined)
})
test('API key normalization, authoritative refusal and best-effort probe failures', async () => {
  const f = await fixture()
  const result = await f.host.adapter.begin(auth('api-key', { apiKey: ' Bearer "sk-pasted" ' }))
  assert.equal(result.credential.secrets.apiKey, 'sk-pasted'); assert.equal(result.credential.secrets.accessToken, undefined); await f.host.close()
  for (const status of [401, 403, 500]) {
    const g = await fixture({ authPorts: { async bootstrapJson() { throw Object.assign(Error('refused'), { status }) } } })
    if (status < 500) await assert.rejects(g.host.adapter.begin(auth('api-key', { apiKey: 'sk-test' })), /KEY_REJECTED/)
    else assert.equal((await g.host.adapter.begin(auth('api-key', { apiKey: 'sk-test' }))).state, 'completed')
    await g.host.close()
  }
})
test('browser PKCE exchange echoes issued state, creates key and closes capture', async () => {
  const f = await fixture()
  const started = await f.host.adapter.begin(auth()); assert.equal(started.state, 'waiting')
  const out = await f.host.adapter.step(auth('browser-pkce', {}, { privateState: started.privateState }))
  assert.equal(out.state, 'completed'); assert.equal(out.credential.secrets.apiKey, 'sk-created-a'); assert.equal(out.credential.secrets.tokenHost, 'browser')
  const token = f.calls.find(c => c.plan?.endpointId === 'sensenova.browser.token'), browser = f.calls.find(c => c.browser).browser
  assert.equal(new URLSearchParams(token.plan.body).get('state'), browser.expectedState); assert.deepEqual(f.closed, ['browser']); await f.host.close()
})
test('browser transaction mismatch, callback origin/state rejection and cancellation release capture', async () => {
  const f = await fixture({ configuration: { create_key: false } })
  const start = await f.host.adapter.begin(auth())
  await assert.rejects(f.host.adapter.step(auth('browser-pkce', {}, { nonce: 'wrong-0123456789012345', privateState: start.privateState })), /TRANSACTION/)
  await f.host.adapter.cancel(auth()); assert.deepEqual(f.closed, ['browser']); await f.host.close()
  const g = await fixture({ authPorts: { browserCapture: { async open() { return { result: Promise.resolve({ code: 'c', state: 'wrong', redirectUrl: 'https://evil.test' }), async close() {} } } } } })
  const s = await g.host.adapter.begin(auth()); await assert.rejects(g.host.adapter.step(auth('browser-pkce', {}, { privateState: s.privateState })), /CALLBACK/); await g.host.close()
})
test('quota-only browser sign-in keeps console tokens without advertising models', async () => {
  const f = await fixture({ configuration: { create_key: false }, credential: { secrets: { accessToken: 'console-only' } } })
  const start = await f.host.adapter.begin(auth()), out = await f.host.adapter.step(auth('browser-pkce', {}, { privateState: start.privateState }))
  assert.equal(out.credential.secrets.apiKey, undefined); assert.deepEqual(await f.host.services.read.methods['models.list']({ accountRef: ref }, f.context), [])
  assert.ok(!f.calls.some(c => c.plan?.endpointId === 'sensenova.keys.create')); await f.host.close()
})
test('rotating refresh selects browser or legacy IAM host, preserves key and maps invalid_grant only to expired', async () => {
  for (const tokenHost of ['browser', 'password', undefined]) {
    const f = await fixture()
    const credential = { secrets: { accessToken: 'a', refreshToken: 'r', apiKey: 'sk-keep', ...(tokenHost ? { tokenHost } : {}) } }
    const out = await f.host.adapter.refresh({ ...ctx(), credential })
    assert.equal(out.secrets.refreshToken, 'new-refresh'); assert.equal(out.secrets.apiKey, 'sk-keep')
    assert.ok(f.calls.some(c => c.plan?.endpointId === `sensenova.${tokenHost === 'browser' ? 'browser' : 'iam'}.token`)); await f.host.close()
  }
  const f = await fixture({ authPorts: { async bootstrapJson() { return { status: 400, body: { error: 'invalid_grant', error_description: 'revoked' } } } } })
  await assert.rejects(f.host.adapter.refresh({ ...ctx(), credential: f.credential }), e => e.code === 'SENSENOVA_INVALID_GRANT' && e.signIn === 'expired' && e.dead === true); await f.host.close()
})
test('model listing reads plan first, empty coverage avoids catalogue and key-only never reads pools', async () => {
  const f = await fixture()
  const out = await f.host.services.read.methods['models.list']({ accountRef: ref }, f.context)
  assert.deepEqual(out.map(m => m.id), ['glm-5.3', 'deepseek-flash']); assert.match(f.calls[0].plan.url, /pool-usage/)
  await f.host.close()
  const g = await fixture(); g.context.transport.requestJson = async plan => { assert.match(plan.url, /pool-usage/); return { pools: [] } }
  assert.deepEqual(await g.host.services.read.methods['models.list']({ accountRef: ref }, g.context), []); await g.host.close()
  const k = await fixture({ credential: { secrets: { apiKey: 'sk-only' } } })
  const models = await k.host.services.read.methods['models.list']({ accountRef: ref }, k.context)
  assert.equal(models.length, 2); assert.ok(k.calls.every(c => !c.plan?.url?.includes('pool-usage'))); await k.host.close()
})
test('catalogue cache is account+revision scoped, key rejection never revives fallback', async () => {
  const f = await fixture({ credential: { secrets: { apiKey: 'sk-only' } } })
  await f.host.services.read.methods['models.list']({ accountRef: ref }, f.context)
  const other = { ...ref, accountId: 'b' }, context = ctx({ accountRef: other, transport: { async requestJson() { throw Object.assign(Error('refused'), { status: 401 }) } } })
  assert.deepEqual(await f.host.services.read.methods['models.list']({ accountRef: other }, context), [])
  await f.host.close()
})
test('unreadable plan preserves fallback marked unknown rather than exposing raw catalogue', async () => {
  const f = await fixture(); f.context.transport.requestJson = async plan => { assert.match(plan.url, /pool-usage/); return { message: 'no pools' } }
  const models = await f.host.services.read.methods['models.list']({ accountRef: ref }, f.context)
  assert.ok(models.every(m => m.extensions.fallback)); assert.ok(models.some(m => m.id === 'sensenova-6.9-flash')); assert.ok(!models.some(m => m.id === 'deepseek-v4.1-flash' || m.id === 'sensenova-u1.5-lite')); await f.host.close()
})
test('quota windows include dedicated exclusions, overage, grants and earliest expiry', async () => {
  const { usageFromPools } = await P()
  const u = usageFromPools({ pools: [{ name: 'General', pool_type: 'default', window_5h: { limit: '100', used: '120' }, grant_balance: '100', nearest_grant_expiry: '2100000000' }, { name: 'Flash', pool_type: 'dedicated', model_ids: ['lite'], window_7d: { limit: '100', remaining: '30' }, grant_balance: '50.5', nearest_grant_expiry: '2000000000' }] }, ref, 1)
  assertContract('UsageSnapshot', u); assert.equal(u.windows[0].used, 120); assert.equal(u.windows[1].used, 70); assert.equal(u.credits, 150.5)
  assert.deepEqual(u.extensions.scopes[0].notModels, ['lite']); assert.equal(u.extensions.grantsExpireAt, 2000000000000)
  const unknown = usageFromPools({ pools: [{ window_5h: { limit: '10' } }] }, ref, 1)
  assert.equal(unknown.windows[0].state, 'unknown'); assert.equal(unknown.windows[0].used, null)
})
test('API-key-only usage stays unknown and console 401 recovery uses host lock and committed revision', async () => {
  const f = await fixture({ credential: { secrets: { apiKey: 'sk-only' } } })
  const u = await f.host.services.read.methods['usage.read']({ accountRef: ref }, f.context)
  assertContract('UsageSnapshot', u); assert.equal(u.state, 'unknown'); assert.equal(u.windows[0].used, null); await f.host.close()
  const g = await fixture(); let count = 0
  g.context.transport.requestJson = async () => { if (++count === 1) throw Object.assign(Error('expired'), { status: 401 }); return pools }
  await assert.rejects(g.host.services.read.methods['usage.read']({ accountRef: ref }, g.context), /REVISION_RETRY/)
  assert.equal(g.calls.filter(c => c.refresh).length, 1); assert.equal(count, 1); await g.host.close()
})
test('key names are host+account scoped, full account never prunes to make space', async () => {
  const { keyPrefix } = await P()
  assert.notEqual(keyPrefix('host-a', 'alice', hash), keyPrefix('host-a', 'bob', hash)); assert.notEqual(keyPrefix('host-a', 'alice', hash), keyPrefix('host-b', 'alice', hash))
  const f = await fixture({ authPorts: { async bootstrapJson(plan) { if (plan.endpointId.endsWith('.token')) return { access_token: 'a', refresh_token: 'r' }; if (plan.endpointId === 'sensenova.keys.list') return { api_keys: [], total_count: 20 }; throw Error('no mutation allowed') } } })
  const s = await f.host.adapter.begin(auth()); await assert.rejects(f.host.adapter.step(auth('browser-pkce', {}, { privateState: s.privateState })), /KEY_LIMIT/); await f.host.close()
})
test('new-key rejection cleans up only the key created by this sign-in', async () => {
  const calls = [], f = await fixture({ delay: async () => {}, authPorts: { async bootstrapJson(plan) { calls.push(plan); if (plan.endpointId.endsWith('.token')) return { access_token: 'a', refresh_token: 'r' }; if (plan.endpointId.endsWith('.list')) return { api_keys: [], total_count: 0 }; if (plan.endpointId.endsWith('.create')) return { id: 'mine', api_key_plain: 'sk-created' }; if (plan.endpointId.endsWith('.delete')) return {}; if (plan.endpointId === 'sensenova.probe') throw Object.assign(Error('rejected'), { status: 401 }); throw Error('bad endpoint') } } })
  const s = await f.host.adapter.begin(auth()); await assert.rejects(f.host.adapter.step(auth('browser-pkce', {}, { privateState: s.privateState })), /KEY_REJECTED/)
  assert.deepEqual(calls.filter(p => p.endpointId.endsWith('.delete')).map(p => p.pathParams.id), ['mine']); await f.host.close()
})
test('headless OIDC seals secret to JWE, validates redirect state and never stores secret', async () => {
  let state, sealed, seen = [], f = await fixture({ authPorts: {
    async walkRequest(input) { seen.push(input); if (input.url.includes('/oauth2/auth')) { state = new URL(input.url).searchParams.get('state'); return { status: 302, headers: { location: 'https://platform.sensenova.cn/?login_challenge=challenge-a', 'set-cookie': ['sid=a; Path=/; Secure'] }, text: '' } }; return { status: 200, headers: {}, text: '' } },
    async sealLoginSecret(input) { sealed = input; return 'header.key.iv.cipher.tag' },
    async bootstrapJson(plan) { if (plan.endpointId === 'sensenova.jwks') return { keys: [{ kid: 'public:hydra.openid.id-token', kty: 'RSA', n: 'n', e: 'AQAB' }] }; if (plan.endpointId === 'sensenova.iam.login') { assert.equal(plan.body.is_encrypt, true); assert.equal(plan.body.password, 'header.key.iv.cipher.tag'); return { redirect: 'https://platform.sensenova.cn/?code=code-a&state=' + state } }; if (plan.endpointId.endsWith('.token')) return { access_token: 'a', refresh_token: 'r' }; throw Error('unexpected') },
  } })
  const out = await f.host.adapter.begin(auth('account-password', { username: 'alice', password: 'secret-input' }))
  assert.equal(out.state, 'completed'); assert.equal(sealed.plaintext, 'secret-input'); assert.equal(out.credential.secrets.password, undefined)
  assert.ok(!JSON.stringify(seen).includes('secret-input')); await f.host.close()
})
test('OIDC redirect and cookie guards reject offsite/downgrade and honor path, domain and deletion', async () => {
  const { allowedLoginUrl, collectCookies, cookieHeader } = await P()
  assert.equal(allowedLoginUrl('https://platform.sensenova.cn/x'), true)
  for (const url of ['http://platform.sensenova.cn/x', 'https://evil.test/?code=x', 'https://sensenova.cn.evil.test/', 'https://u:p@platform.sensenova.cn/']) assert.equal(allowedLoginUrl(url), false)
  const jar = new Map(); collectCookies(jar, ['sid=a; Path=/; Secure', 'other=b; Domain=evil.test; Path=/'], 'https://platform.sensenova.cn/x', 0)
  assert.equal(cookieHeader(jar, 'https://platform.sensenova.cn/y', 1), 'sid=a'); assert.equal(cookieHeader(jar, 'https://iam.sensecoreapi.cn/', 1), '')
  collectCookies(jar, ['sid=; Max-Age=0; Path=/'], 'https://platform.sensenova.cn/', 2); assert.equal(cookieHeader(jar, 'https://platform.sensenova.cn/', 3), '')
})
test('all three response wires decode bytes and reject error-to-finish, duplicate finish and silent EOF', async () => {
  const { responseEvents } = await P()
  for (const [wire, frames] of [
    ['openai-chat', [{ choices: [{ delta: { content: 'hi' }, finish_reason: null }] }, { choices: [{ delta: {}, finish_reason: 'stop' }] }, '[DONE]']],
    ['openai-responses', [{ type: 'response.output_text.delta', delta: 'hi' }, { type: 'response.completed', response: { status: 'completed' } }]],
    ['anthropic-messages', [{ type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'hi' } }, { type: 'message_stop' }]],
  ]) {
    const source = async function* () { for (const frame of frames) { const bytes = new TextEncoder().encode('data: ' + (typeof frame === 'string' ? frame : JSON.stringify(frame)) + '\n\n'); yield bytes.slice(0, 3); yield bytes.slice(3) } }
    const events = await collect(responseEvents(source(), { requestId: 'req-a', accountRef: ref, wire }))
    assert.equal(events.find(e => e.type === 'text').payload.text, 'hi'); assert.equal(events.at(-1).type, 'finish')
  }
  const run = frames => responseEvents((async function* () { for (const f of frames) yield f })(), { requestId: 'req-a', accountRef: ref, wire: 'openai-chat' })
  await assert.rejects(collect(run([])), /TRUNCATED/)
  await assert.rejects(collect(run([{ choices: [{ finish_reason: 'stop' }] }, { choices: [{ finish_reason: 'stop' }] }])), /DUPLICATE/)
  const errorEvents = await collect(run([{ error: { message: 'private sk-1234567890123456789012345' } }, { choices: [{ finish_reason: 'stop' }] }]))
  assert.deepEqual(errorEvents.map(e => e.type), ['error']); assert.ok(!JSON.stringify(errorEvents).includes('sk-'))
})
test('cleanup is idempotent, aborts active auth and closes captures; no arbitrary tools/filesystem surface', async () => {
  const f = await fixture(); await f.host.adapter.begin(auth()); await f.host.close(); await f.host.close()
  assert.deepEqual(f.closed, ['browser']); await assert.rejects(f.host.adapter.begin(auth()), /CLOSED/)
  assert.equal(f.host.services.tools, undefined); assert.equal(f.host.services.operations, undefined); assert.equal(f.host.services.execute, undefined)
  const p = await P(); const ac = new AbortController(); ac.abort(); assert.throws(() => p.prepareRequest(request(), ctx({ signal: ac.signal })), /CANCELLED/)
})
test('request defaults to a real stream flag and profiles bind messages via x-api-key only', async () => {
  const { prepareRequest } = await P(), f = await fixture()
  assert.equal(prepareRequest(request(), ctx()).body.stream, true)
  assert.deepEqual(f.host.requestProfiles['sensenova.messages'].credentialBindings, [{ target: 'header', name: 'x-api-key', secret: 'apiKey' }])
  assert.equal(f.host.requestProfiles['sensenova.browser.token'].redirectMode, 'manual')
  assert.equal(f.host.requestProfiles['sensenova.keys.list'].queryValues.page_size, '20')
  await f.host.close()
})
test('keyless inference requests fail before any model transport', async () => {
  const f = await fixture({ credential: { secrets: { accessToken: 'console-only' } } })
  await assert.rejects(f.host.beforeRequest({ accountRef: ref }, { ...f.context, operation: 'request.execute' }), /KEY_REQUIRED/)
  await f.host.close()
})
test('browser step abort settles even if capture ignores cancellation, with no leaked capture', async () => {
  let closes = 0
  const f = await fixture({ authPorts: { browserCapture: { async open() { return { result: new Promise(() => {}), async close() { closes++ } } } } } })
  const start = await f.host.adapter.begin(auth()), ac = new AbortController()
  const pending = f.host.adapter.step(auth('browser-pkce', {}, { signal: ac.signal, privateState: start.privateState }))
  ac.abort()
  const result = await Promise.race([pending.then(() => 'success', e => e.code), new Promise(resolve => setTimeout(() => resolve('hung'), 50))])
  assert.equal(result, 'SENSENOVA_CANCELLED'); assert.equal(closes, 1); await f.host.close()
})
test('transient token errors keep sign-in and never echo private vendor credentials', async () => {
  const f = await fixture({ authPorts: { async bootstrapJson() { return { status: 500, body: { error: 'server_error', error_description: 'Bearer sk-secret-value-012345678901' } } } } })
  await assert.rejects(f.host.adapter.refresh({ ...ctx(), credential: f.credential }), e => e.code === 'SENSENOVA_TOKEN_REJECTED' && e.dead === false && e.signIn === undefined && !e.message.includes('sk-'))
  await f.host.close()
})
test('newest two pruning protects manual, foreign-account, active and unknown-age keys', async () => {
  const { keyPrefix } = await P(), prefix = keyPrefix('machine-a', 'sensenova-' + hash('r').slice(0, 12), hash), deletes = [], probes = []
  const rows = [
    { id: 'old', displayname: prefix + 'old', create_time: '2026-01-01T00:00:00Z' },
    { id: 'newer', displayname: prefix + 'newer', create_time: '2026-01-02T00:00:00Z' },
    { id: 'unknown', displayname: prefix + 'unknown', create_time: 'invalid' },
    { id: 'manual', displayname: 'manual', create_time: '2025-01-01T00:00:00Z' },
    { id: 'foreign', displayname: keyPrefix('machine-a', 'bob', hash) + 'old', create_time: '2025-01-01T00:00:00Z' },
  ]
  const f = await fixture({ configuration: { prune_old_keys: true }, authPorts: { async bootstrapJson(plan) {
    if (plan.endpointId.endsWith('.token')) return { access_token: 'a', refresh_token: 'r' }
    if (plan.endpointId.endsWith('.list')) return { api_keys: rows, total_count: rows.length }
    if (plan.endpointId.endsWith('.create')) { rows.push({ id: 'created', displayname: plan.body.displayname, create_time: '2026-11-29T00:00:00Z' }); return { id: 'created', api_key_plain: 'sk-created' } }
    if (plan.endpointId.endsWith('.delete')) { deletes.push(plan.pathParams.id); return {} }
    if (plan.endpointId === 'sensenova.probe') { probes.push(plan); return {} }
    throw Error('unexpected')
  } } })
  const s = await f.host.adapter.begin(auth()); await f.host.adapter.step(auth('browser-pkce', {}, { privateState: s.privateState }))
  assert.deepEqual(deletes, ['old']); assert.equal(probes.length, 1); await f.host.close()
})
test('usage 401 recovery reads only after a committed newer credential revision', async () => {
  const f = await fixture({ authPorts: { async refreshAccount() { return { revision: 2, credential: { id: 'cred-b', revision: 2 } } }, async bootstrapJson(plan, options) { assert.equal(plan.endpointId, 'sensenova.pools'); assert.equal(options.credential.secrets.accessToken, 'console-token'); return pools } } })
  f.context.transport.requestJson = async () => { throw Object.assign(Error('expired'), { status: 401 }) }
  const u = await f.host.services.read.methods['usage.read']({ accountRef: ref }, f.context)
  assert.equal(u.state, 'known'); await f.host.close()
})
test('headless login refuses offsite challenge before any secret is sealed', async () => {
  let sealed = false
  const f = await fixture({ authPorts: { async walkRequest() { return { status: 302, headers: { location: 'https://evil.test/?login_challenge=stolen' }, text: '' } }, async sealLoginSecret() { sealed = true; return '' } } })
  await assert.rejects(f.host.adapter.begin(auth('account-password', { username: 'alice', password: 'p' })), /REDIRECT_DENIED/)
  assert.equal(sealed, false); await f.host.close()
})
test('short login secrets validate as compact JWE, not by substring coincidence', async () => {
  let issued
  const f = await fixture({ authPorts: {
    async walkRequest(plan) { issued = new URL(plan.url).searchParams.get('state'); return { status: 302, headers: { location: 'https://platform.sensenova.cn/?login_challenge=c' }, text: '' } },
    async sealLoginSecret() { return 'header.key.iv.cipher.tag' },
    async bootstrapJson(plan) { if (plan.endpointId === 'sensenova.jwks') return { keys: [{ kid: 'public:hydra.openid.id-token', kty: 'RSA', n: 'n', e: 'AQAB' }] }; if (plan.endpointId === 'sensenova.iam.login') return { redirect: 'https://platform.sensenova.cn/?code=c&state=' + issued }; return { access_token: 'a', refresh_token: 'r' } },
  } })
  assert.equal((await f.host.adapter.begin(auth('account-password', { username: 'a', password: 'a' }))).state, 'completed'); await f.host.close()
})
test('domain cookies within official parent scope remain valid, cookie names and paths do not overwrite each other', async () => {
  const { collectCookies, cookieHeader } = await P(), jar = new Map()
  collectCookies(jar, ['sid=parent; Domain=sensenova.cn; Path=/; Secure', 'sid=local; Path=/console; Secure'], 'https://platform.sensenova.cn/console/login', 0)
  assert.equal(cookieHeader(jar, 'https://platform.sensenova.cn/console/keys', 1), 'sid=local; sid=parent')
  assert.equal(cookieHeader(jar, 'https://console.sensenova.cn/', 1), 'sid=parent')
  assert.equal(cookieHeader(jar, 'https://iam.sensecoreapi.cn/', 1), '')
})
test('invalid live capability types never promote tools or reasoning and custom inherited payload is rejected', async () => {
  const { modelsFromCatalog, prepareRequest } = await P()
  const models = modelsFromCatalog({ data: [row('x', { supported_features: 'tools reasoning' })] }, ref)
  assert.equal(models[0].tools, false); assert.deepEqual(models[0].extensions.reasoningEfforts, [])
  const inherited = Object.create(Object.assign(Object.create(null), { messages: [] }))
  assert.throws(() => prepareRequest({ ...request(), input: inherited }, ctx()), /UNSAFE/)
})
test('host VM executes request construction, byte response parsing and cancellation with only permitted globals', () => {
  const script = `import assert from 'node:assert/strict';import fs from 'node:fs';import {SourceTextModule,createContext} from 'node:vm';const root=new URL(${JSON.stringify(root.href)}),modules=new Map(),context=createContext({setTimeout,clearTimeout,TextEncoder,TextDecoder,AbortController,URL,URLSearchParams,structuredClone,console:{log(){},warn(){},error(){}}},{codeGeneration:{strings:false,wasm:false}});async function load(url){if(modules.has(url.href))return modules.get(url.href);const m=new SourceTextModule(fs.readFileSync(url,'utf8'),{context,identifier:url.href,importModuleDynamically(){throw Error('DYNAMIC_IMPORT_DENIED')}});modules.set(url.href,m);await m.link(s=>{assert.ok(s.startsWith('./')||s.startsWith('../'));return load(new URL(s,url))});return m};const m=await load(new URL('main.mjs',root));await m.evaluate();const plugin=await m.namespace.createPlugin({contract:'ofm-native-mechanism/1',packageId:'sensenova',version:'0.1.1'}),request=${JSON.stringify(request())},ref=${JSON.stringify(ref)};assert.equal(plugin.providers['sensenova-token-plan']['request.prepare'](request,{accountRef:ref}).body.model,'glm-5.3');const p=modules.get(new URL('protocol.mjs',root).href).namespace;let events=[];for await(const e of p.responseEvents((async function*(){yield new TextEncoder().encode('data: {"choices":[{"delta":{"content":"你好"},"finish_reason":"stop"}]}\\n\\n')})(),{requestId:'req-a',accountRef:ref,wire:'openai-chat'}))events.push(e);assert.equal(events.at(-1).type,'finish');const ac=new AbortController();ac.abort();assert.throws(()=>p.prepareRequest(request,{accountRef:ref,signal:ac.signal}),/CANCELLED/);`
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sensenova-vm-')), scriptPath = path.join(dir, 'vm-check.mjs'); fs.writeFileSync(scriptPath, script)
  let result
  try { result = spawnSync(process.execPath, ['--experimental-vm-modules', scriptPath], { encoding: 'utf8', timeout: 15000, windowsHide: true }) } finally { fs.rmSync(dir, { recursive: true, force: true }) }
  assert.equal(result.status, 0, result.error ? String(result.error) : result.stderr || result.stdout)
})
