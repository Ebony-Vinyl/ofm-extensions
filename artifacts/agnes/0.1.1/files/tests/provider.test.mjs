import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { validateContract } from '../../../../dsh-our-free-model/packages/plugin-sdk/src/index.mjs'
const ref = { packageId: 'agnes', providerId: 'agnes', accountId: 'one' }
const digest = 'a'.repeat(64)
const credentialRef = { id: 'credential', revision: 1 }
const context = { packageId: 'agnes', accountRef: ref, artifactDigest: digest, expectedRevision: 1, credentialRef, requestId: 'read', signal: new AbortController().signal }
const mod = () => import('../protocol.mjs')
const host = () => import('../host.mjs')
// AuthAuthority adapters are already registration-bound; no packageId/providerId fields.
const auth = (id, input = null) => ({ method: { id }, transactionId: 'transaction', nonce: 'n'.repeat(24), signal: context.signal, input })
const models = { data: [{ id: 'agnes-new' }, { id: 'agnes-image-x' }, { id: 'agnes-2.0-flash' }, { id: 'agnes-new' }] }

test('Agnes catalog is live-account derived and unknown capacities stay null', async () => {
  const p = await mod(); const rows = p.parseModels(models, ref)
  assert.deepEqual(rows.map(r => r.upstreamId), ['agnes-new'])
  assert.equal(rows[0].contextWindow, null); assert.equal(rows[0].maxOutput, null)
  assert.equal(rows[0].tools, true); assert.equal(validateContract('ModelDescriptor', rows[0]).ok, true)
  assert.throws(() => p.parseModels({ data: [{ id: '' }] }, ref), /CATALOG/)
})

test('Agnes plan and balance usage retain actual amounts and never invent missing zeroes', async () => {
  const p = await mod()
  const s = p.parseUsage({ legacy: { plan_name: 'Pro', usage: { text_generation: { weekly: { limit: 50, used: 7 } } } }, agent: { tier_name: 'Team', monthly_credits: 100 }, credits: { plan_balance_credits: 72, window_limit_credits: 30, window_used_credits: 2, pack_balance_credits: 4 } }, ref, 100)
  assert.equal(s.windows.find(w => w.id === 'agent-monthly').remaining, 72)
  assert.equal(s.windows.find(w => w.id === 'text_generation-weekly').used, 7)
  assert.equal(validateContract('UsageSnapshot', s).ok, true)
  const b = p.parseUsage({ balance: { available_total_minor: 1234, currency: 'USD' } }, ref, 100)
  assert.equal(b.windows[0].remaining, 12.34); assert.equal(b.windows[0].currency, 'USD')
  assert.equal(p.parseUsage({}, ref, 100).state, 'unknown')
})

test('Agnes chat preserves tools and image parts but cannot redirect or cross accounts', async () => {
  const p = await mod(); const input = { messages: [{ role: 'user', content: [{ type: 'image_url', image_url: { url: 'https://example.invalid/a.png' } }] }], tools: [{ type: 'function', function: { name: 't', parameters: {} } }], stream: true }
  const request = { requestId: 'chat', kind: 'chat', accountRef: ref, modelId: 'agnes/agnes-new', input, extensions: { ofmCredentialRef: credentialRef } }
  const prepared = p.prepareChat(request, context)
  assert.equal(prepared.url, 'https://apihub.agnes-ai.com/v1/chat/completions')
  assert.deepEqual(prepared.body.tools, input.tools); assert.deepEqual(prepared.body.messages, input.messages)
  assert.equal(validateContract('PreparedRequest', prepared).ok, true)
  assert.throws(() => p.prepareChat({ ...request, accountRef: { ...ref, accountId: 'other' } }, context), /SCOPE/)
  assert.throws(() => p.prepareChat({ ...request, input: { ...input, baseURL: 'https://evil.invalid' } }, context), /PARAMETER/)
})

test('Agnes API auth validates catalog and keeps console token private; refresh preserves profile', async () => {
  const { createAgnesHostServices } = await host(); const calls = []
  const h = createAgnesHostServices({ authPorts: { bootstrapJson: async (plan, options) => { calls.push({ plan, options }); return models } } })
  const result = await h.adapter.begin(auth('api-key', { apiKey: 'cpk-test', keyProfile: 'plan', consoleToken: 'Bearer console-test' }))
  assert.equal(result.credential.secrets.consoleToken, 'console-test')
  assert.equal(calls[0].plan.url, 'https://apihub.agnes-ai.com/v1/models')
  assert.equal(result.credential.secrets.keyProfile, 'plan')
  assert.deepEqual(await h.adapter.refresh({ credential: result.credential, signal: context.signal }), result.credential)
  await assert.rejects(h.adapter.begin(auth('api-key', { apiKey: 'bad', keyProfile: 'other' })), /PROFILE/)
  await h.close(); await assert.rejects(h.adapter.begin(auth('api-key', { apiKey: 'x' })), /CLOSED/)
})

test('Agnes browser auth reveals the correct personal key and validates it', async () => {
  const { createAgnesHostServices } = await host(); const paths = []
  const h = createAgnesHostServices({ authPorts: {
    authorizeBrowser: async options => { assert.equal(options.isolatedProfile, true); return { token: 'console-test' } },
    bootstrapJson: async plan => { paths.push(new URL(plan.url).pathname); if (plan.url.includes('/v1/models')) return models; if (plan.url.includes('/token?')) return { code: 200, data: { items: [{ id: 11, status: 1 }] } }; if (plan.url.includes('/token/11/key')) return { code: 200, data: { key: 'sk-personal' } }; return { code: 200, data: {} } },
  } })
  const result = await h.adapter.begin(auth('browser-default'))
  assert.equal(result.credential.secrets.apiKey, 'sk-personal')
  assert.equal(result.credential.secrets.keyProfile, 'default'); assert.ok(paths.includes('/api/token/11/key'))
})

test('Agnes console refusal preserves API credential; services enforce artifact/revision scope', async () => {
  const { createAgnesHostServices } = await host()
  const h = createAgnesHostServices({ authPorts: { withCredential: async (r, fn, opts) => { assert.equal(opts.expectedRevision, 1); return fn({ credential: { secrets: { keyProfile: 'plan', consoleToken: 'console' } }, signal: opts.signal }) } } })
  const c = { ...context, transport: { requestJson: async () => ({ code: 401 }) } }
  const result = await h.services.read.methods['usage.read']({ accountRef: ref }, c)
  assert.equal(result.state, 'error'); assert.equal(result.extensions.apiCredentialKept, true)
  assert.equal(JSON.stringify(result).includes('console'), false)
  await assert.rejects(h.services.read.methods['models.list']({ accountRef: ref }, { ...c, expectedRevision: 2 }), /SCOPE/)
})

test('Agnes request profiles cover every browser key-reveal endpoint', async () => {
  const { REQUEST_PROFILES } = await host()
  const profiles = Object.values(REQUEST_PROFILES)
  for (const [path, method] of [['/api/user/self', 'GET'], ['/api/user/agentplan/key/reveal', 'POST'], ['/api/user/subscription/key/reveal', 'POST'], ['/api/token', 'GET']]) {
    assert.ok(profiles.some(p => p.origin === 'https://platform-backend.agnes-ai.com' && p.path === path && p.method === method), `missing ${method} ${path}`)
  }
  assert.deepEqual(REQUEST_PROFILES.tokens.queryKeys, ['key_profile'])
  assert.equal(REQUEST_PROFILES.tokenKey.path, '/api/token/{tokenId}/key')
  assert.equal(REQUEST_PROFILES.tokenKey.pathParams.tokenId.pattern, '^[0-9]{1,16}$')
})

test('Agnes native worker describes and prepares without ambient host globals', async t => {
  const { NativeRuntime } = await import('../../../../dsh-our-free-model/src/plugin-platform/runtime.mjs')
  const { preparePackage, runtimeBinding } = await import('../../../scripts/artifact-lib/index.mjs')
  const { fileURLToPath } = await import('node:url')
  const root = fileURLToPath(new URL('../', import.meta.url)), pkg = preparePackage(root)
  const raw = JSON.parse(readFileSync(new URL('../ofm-plugin.json', import.meta.url), 'utf8'))
  const runtime = new NativeRuntime({ host: { manifestVersions: [3], providerApis: [3], providerApiVersion: '3.0.0', hostVersion: '2.9.1', platform: 'win32-x64', contributionKinds: ['providers'], operationKinds: ['chat'], capabilities: ['private-provider-services'], runtimeDependencies: [] } })
  t.after(() => runtime.shutdown())
  await runtime.install({ root, ...runtimeBinding(raw, pkg.resources), artifactDigest: pkg.descriptor.digest })
  const describe = await runtime.invoke({ packageId: 'agnes', kind: 'providers', id: 'agnes', method: 'describe' })
  assert.equal(describe.packageId, 'agnes')
  const request = { requestId: 'native', kind: 'chat', modelId: 'agnes/live', accountRef: ref, input: { messages: [{ role: 'user', content: 'test' }] }, extensions: { ofmCredentialRef: credentialRef } }
  const prepared = await runtime.invoke({ packageId: 'agnes', kind: 'providers', id: 'agnes', method: 'request.prepare', input: request, accountRef: ref })
  assert.equal(prepared.body.model, 'live')
})

test('Agnes manifest and loader conform to the authoritative SDK', async () => {
  const manifest = JSON.parse(readFileSync(new URL('../ofm-plugin.json', import.meta.url), 'utf8'))
  assert.deepEqual(validateContract('ManifestV3', manifest).issues, [])
  const { createPlugin } = await import('../main.mjs')
  const plugin = await createPlugin({ contract: 'ofm-native-mechanism/1', packageId: 'agnes', version: manifest.version })
  assert.deepEqual(validateContract('DescribeResult', plugin.providers.agnes.describe()).issues, [])
  await assert.rejects(createPlugin({ contract: 'wrong' }), /IDENTITY/)
})

const cnRef = { packageId: 'agnes', providerId: 'agnes-cn', accountId: 'one' }
const cnContext = { ...context, accountRef: cnRef }
const cnAuth = input => ({ method: { id: 'api-key' }, providerId: 'agnes-cn', transactionId: 'transaction', nonce: 'n'.repeat(24), signal: cnContext.signal, input })

test('Agnes China site is its own provider: API-key only, live text catalog, no USD cost', async () => {
  const p = await mod()
  const rows = p.parseModels({ data: [{ id: 'agnes-3.0-flash' }, { id: 'agnes-image-x' }, { id: 'agnes-2.0-flash' }, { id: 'agnes-3.0-flash' }] }, cnRef)
  assert.deepEqual(rows.map(r => r.id), ['agnes-cn/agnes-3.0-flash'])
  assert.equal(rows[0].providerId, 'agnes-cn'); assert.equal(rows[0].upstreamId, 'agnes-3.0-flash')
  assert.equal(validateContract('ModelDescriptor', rows[0]).ok, true)
  const prepared = p.prepareChat({ requestId: 'chat', kind: 'chat', accountRef: cnRef, modelId: 'agnes-cn/agnes-3.0-flash', input: { messages: [{ role: 'user', content: 'hi' }] }, extensions: { ofmCredentialRef: credentialRef } }, cnContext)
  assert.equal(prepared.url, 'https://api.agnes-ai.cn/v1/chat/completions'); assert.equal(prepared.body.model, 'agnes-3.0-flash')
  assert.equal(validateContract('PreparedRequest', prepared).ok, true)
  assert.throws(() => p.prepareChat({ requestId: 'chat', kind: 'chat', accountRef: cnRef, modelId: 'agnes/agnes-3.0-flash', input: { messages: [{ role: 'user', content: 'hi' }] }, extensions: { ofmCredentialRef: credentialRef } }, cnContext), /MODEL_MISMATCH/)
})

test('Agnes China site refuses a pasted console token and never sends it anywhere', async () => {
  const p = await mod()
  assert.equal(p.isConsoleToken('eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.sig'), true)
  assert.equal(p.isConsoleToken('sk-abcdef'), false)
  const { createAgnesHostServices } = await host(); let calls = 0; const urls = []
  const h = createAgnesHostServices({ authPorts: { bootstrapJson: async plan => { calls++; urls.push(plan.url); return { data: [{ id: 'agnes-3.0-flash' }] } } } })
  await assert.rejects(h.adapter.begin(cnAuth({ apiKey: 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.sig' })), { code: 'AGNES_CONSOLE_TOKEN_NOT_A_KEY' })
  assert.equal(calls, 0)
  const ok = await h.adapter.begin(cnAuth({ apiKey: 'cn-key' }))
  assert.deepEqual(ok.credential.secrets, { apiKey: 'cn-key' })
  assert.equal(calls, 1)
  assert.equal(urls[0], 'https://api.agnes-ai.cn/v1/models')
  await assert.rejects(h.adapter.begin(cnAuth({ apiKey: 'cn-key', consoleToken: 'x' })), { code: 'AGNES_AUTH_INPUT_INVALID' })
})

test('Agnes China site usage follows New API billing and renews only on two clean reads', async () => {
  const p = await mod()
  const renewed = p.parseCnUsage({ subscription: { hard_limit_usd: 10 }, used: { total_usage: 250 } }, cnRef, 100)
  assert.equal(renewed.state, 'known'); assert.equal(renewed.windows[0].remaining, 7.5); assert.equal(renewed.windows[0].currency, null)
  assert.equal(renewed.extensions.signIn, 'renewed'); assert.equal(validateContract('UsageSnapshot', renewed).ok, true)
  const kept = p.parseCnUsage({ subscription: { hard_limit_usd: 10, error: { message: 'x' } }, used: { total_usage: 250 } }, cnRef, 100)
  assert.equal(kept.extensions.signIn, 'kept'); assert.equal(kept.state, 'known')
  const partial = p.parseCnUsage({ subscription: { hard_limit_usd: 10 } }, cnRef, 100)
  assert.equal(partial.state, 'unknown'); assert.equal(partial.extensions.signIn, 'kept'); assert.equal(partial.windows.length, 0)
  const unlimited = p.parseCnUsage({ subscription: { hard_limit_usd: 100000000 }, used: { total_usage: 250 } }, cnRef, 100)
  assert.equal(unlimited.state, 'unknown'); assert.equal(unlimited.extensions.signIn, 'renewed')
})

test('Agnes China site host reads models and billing from api.agnes-ai.cn', async () => {
  const { createAgnesHostServices } = await host(); const urls = []
  const h = createAgnesHostServices({ clock: () => 100, authPorts: { withCredential: async (r, fn, opts) => { assert.equal(r.providerId, 'agnes-cn'); return fn({ credential: { secrets: { apiKey: 'cn-key' } }, signal: opts.signal }) } } })
  const ctx = { ...cnContext, transport: { requestJson: async plan => { urls.push(plan.url); if (plan.url.endsWith('/v1/models')) return { status: 200, data: { data: [{ id: 'agnes-3.0-flash' }] } }; if (plan.url.endsWith('/subscription')) return { status: 200, data: { hard_limit_usd: 5 } }; return { status: 200, data: { total_usage: 100 } } } } }
  const rows = await h.services.read.methods['models.list']({ accountRef: cnRef }, ctx)
  assert.deepEqual(rows.map(r => r.id), ['agnes-cn/agnes-3.0-flash'])
  const usage = await h.services.read.methods['usage.read']({ accountRef: cnRef }, ctx)
  assert.equal(usage.windows[0].remaining, 4); assert.equal(usage.extensions.signIn, 'renewed')
  assert.ok(urls.includes('https://api.agnes-ai.cn/v1/models'))
  assert.ok(urls.includes('https://api.agnes-ai.cn/v1/dashboard/billing/subscription'))
  assert.ok(urls.includes('https://api.agnes-ai.cn/v1/dashboard/billing/usage'))
})

test('Agnes request profiles cover the China site endpoints', async () => {
  const { REQUEST_PROFILES } = await host()
  for (const [id, path] of [['cnModels', '/v1/models'], ['cnChat', '/v1/chat/completions'], ['cnSubscription', '/v1/dashboard/billing/subscription'], ['cnUsage', '/v1/dashboard/billing/usage']]) {
    assert.equal(REQUEST_PROFILES[id].origin, 'https://api.agnes-ai.cn'); assert.equal(REQUEST_PROFILES[id].path, path)
  }
})
