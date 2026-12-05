import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { assertContract, normalizeManifestV3 } from '../../../sdk/index.mjs'
import { SITES, configuredSites, parseModels, pickSite, prepare, usageFromEnvelope } from '../protocol.mjs'
import { createQoderHostServices } from '../host.mjs'
import { decodeBody, encodeBody } from '../crypto.mjs'
import { classifyFailure, transformQoderStream } from '../stream.mjs'

const accountRef = { packageId: 'qoder', providerId: 'qoder-cn', accountId: 'fixture-account' }, credentialRef = { id: 'opaque', revision: 1 }
const variants = configuredSites(), site = pickSite(variants, 'qoder-cn')
const rawModel = { key: 'dfmodel', display_name: 'DeepSeek Flash', enable: true, is_reasoning: true, is_vl: true, max_input_tokens: 100, max_output_tokens: 1000, context_config: { small: { token_count: 100, is_default: true }, large: { token_count: 100000 } }, thinking_config: { enabled: { efforts: { low: {}, high: { is_default: true } } }, disabled: {} }, price_factor: 0.1, api_key: 'must-not-leak', url: 'https://must-not-leak.invalid' }
const model = () => parseModels({ app: [rawModel, { key: 'disabled', enable: false }], chat: [rawModel] }, accountRef, site, 1000)[0]
const envelope = (input, metadata = model().extensions) => ({ requestId: 'request-1', accountRef, kind: 'chat', modelId: 'dfmodel', sessionId: 'conversation', input, extensions: { ofmCredentialRef: credentialRef, ofmModelMetadata: metadata } })
const bytes = async function* (text) { const buffer = new TextEncoder().encode(text); for (let i = 0; i < buffer.length; i += 13) yield buffer.slice(i, i + 13) }
async function transformed(text) { let output = ''; for await (const part of transformQoderStream(bytes(text), { requestId: 'fixture-request' })) output += new TextDecoder().decode(part); return output }

test('five provider factories validate against the single API3 SDK in each mechanism contract', async () => {
  normalizeManifestV3(JSON.parse(fs.readFileSync(new URL('../ofm-plugin.json', import.meta.url))))
  const { createPlugin } = await import('../main.mjs')
  for (const contract of ['ofm-native-mechanism/1', 'ofm-provider-api/3']) {
    const plugin = await createPlugin({ contract, packageId: 'qoder', version: '0.1.0' })
    assert.equal(Object.keys(plugin.providers).length, 5)
    for (const provider of Object.values(plugin.providers)) assertContract('DescribeResult', provider.describe())
  }
})

test('enterprise and VPC routes require explicit exact configuration, with separate host network grants', () => {
  const host = createQoderHostServices({ configuration: { enterpriseOrigins: ['https://company.example.com'], vpcInstances: ['seat-one'] } })
  assert.deepEqual(host.requiredNetworkOrigins.sort(), ['https://company.example.com', 'https://seat-one.vpc.qoder.com.cn', 'https://seat-one-openapi.vpc.qoder.com.cn', 'https://seat-one-gateway.vpc.qoder.com.cn'].sort()); host.close()
  assert.throws(() => pickSite(variants, 'qwenwork-enterprise', { origin: 'https://company.example.com' }), { code: 'QODER_ENTERPRISE_ORIGIN_NOT_CONFIGURED' })
  assert.throws(() => configuredSites({ enterpriseOrigins: ['http://example.com'] }), { code: 'QODER_INVALID_ORIGIN' })
  assert.throws(() => configuredSites({ vpcInstances: ['../bad'] }), { code: 'QODER_INVALID_VPC_INSTANCE' })
})

test('account catalog exports model keys and selective metadata without credentials or disabled duplicates', () => {
  const models = parseModels({ app: [rawModel, { key: 'off', enable: false }], chat: [rawModel, { key: 'auto', enable: true }] }, accountRef, site, 1000)
  assert.equal(models.length, 1); assert.equal(models[0].id, 'dfmodel'); assert.equal(models[0].contextWindow, 100000)
  assert.equal(JSON.stringify(models).includes('must-not-leak'), false)
  assert.deepEqual(models[0].extensions.efforts, ['low', 'high']); assertContract('ModelDescriptor', models[0])
  assert.equal(parseModels({ qwork: [{ key: 'pro' }] }, { ...accountRef, providerId: 'qwenwork' }, SITES.qwenwork, 1000).length, 1)
})

test('prepare preserves caller history, recovers lost tool ids, isolates tool images and chooses a listed context', () => {
  const prepared = prepare(envelope({ max_tokens: 200, messages: [{ role: 'system', content: 'Keep this.' }, { role: 'user', content: 'Question' }, { role: 'assistant', content: null, tool_calls: [{ id: 'first', type: 'function', function: { name: 'read', arguments: '{}' } }, { id: 'second', type: 'function', function: { name: 'look', arguments: '{}' } }] }, { role: 'tool', tool_call_id: 'lost', content: 'first result' }, { role: 'tool', tool_call_id: 'second', content: [{ type: 'image_url', image_url: { url: 'data:image/png;base64,eA==' } }] }], tools: [{ type: 'function', function: { name: 'read', parameters: { type: 'object' } } }] }))
  assertContract('PreparedRequest', prepared)
  assert.equal(prepared.body.messages.filter(m => m.role === 'tool')[0].tool_call_id, 'first')
  assert.equal(typeof prepared.body.messages.filter(m => m.role === 'tool')[0].content, 'string')
  assert.equal(prepared.body.messages.at(-1).role, 'user')
  assert.equal(prepared.body.messages.at(-1).content[0].type, 'image_url')
  assert.equal(prepared.body.parameters.context_length, 100000)
  assert.match(prepared.body.system[0].text, /Keep this/)
  assert.equal(prepared.url.includes('Encode=1'), true)
  assert.throws(() => prepare(envelope({ messages: [] }, {})), { code: 'QODER_MODEL_CONFIGURATION_REQUIRED' })
})

test('retained WASM is actually invoked by COSY signer, codec is reversible, and one task spans tool loops', async t => {
  const host = createQoderHostServices({ clock: () => 1000 }); t.after(() => host.close())
  const secrets = { accessToken: 'fixture-access-token', refreshToken: 'fixture-refresh-token', machineId: 'fixture-machine', userId: 'fixture-user', accountData: JSON.stringify({ providerId: 'qoder-cn', apiOrigin: site.api, openApiOrigin: site.openapi }) }
  const context = { accountRef, credential: { secrets }, credentialRef }
  const input = { messages: [{ role: 'user', content: 'Question' }] }
  const first = prepare(envelope(input)), second = prepare({ ...envelope({ messages: [...input.messages, { role: 'assistant', content: null, tool_calls: [{ id: 'call-1', function: { name: 'read', arguments: '{}' } }] }, { role: 'tool', tool_call_id: 'call-1', content: 'result' }] }), requestId: 'request-2' })
  const draft = plan => ({ url: plan.url, method: plan.method, headers: plan.headers, body: Buffer.from(JSON.stringify(plan.body)) })
  const signed = await host.signers['qoder-cosy'](draft(first), context), signed2 = await host.signers['qoder-cosy'](draft(second), context)
  assert.match(signed.headers.authorization, /^Bearer COSY\./)
  assert.equal(signed.headers.authorization.includes(secrets.accessToken), false)
  assert.equal(signed.headers['cosy-version'], '1.1.96-hotfix.8')
  const plain = JSON.parse(decodeBody(Buffer.from(signed.body).toString())), plain2 = JSON.parse(decodeBody(Buffer.from(signed2.body).toString()))
  assert.equal(plain._ofmTaskHint, undefined); assert.equal(plain.business.begin_at, 1000)
  assert.equal(plain.request_set_id, plain2.request_set_id); assert.notEqual(plain.session_id, 'conversation')
  assert.equal(plain2.business.stage, 'processing')
  const [, payload, signature] = signed.headers.authorization.split('.')
  const expected = createHash('md5').update([payload, signed.headers['cosy-key'], signed.headers['cosy-date'], Buffer.from(signed.body).toString(), new URL(first.url).pathname.slice(5)].join('\n')).digest('hex')
  assert.equal(signature, expected)
  assert.equal(decodeBody(encodeBody('JSON 与 Unicode 😀')), 'JSON 与 Unicode 😀')
  assert.equal(fs.statSync(new URL('../qoder-auth-wasm.wasm', import.meta.url)).size, 298606)
})

test('device PKCE can resume from encrypted private state and job-token fallback stays provider-specific', async t => {
  const calls = [], ports = { async bootstrapJson(plan) { calls.push(plan); if (plan.endpointId.endsWith('.poll')) return { token: 'fixture-device', refresh_token: 'fixture-device-refresh', user_id: 'fixture-user', expires_in: 3600 }; if (plan.endpointId.endsWith('.job')) throw Object.assign(new Error('not supported'), { status: 403 }); return { id: 'fixture-user', name: 'Fixture', organization_id: 'org-1', organization_name: 'Fixture organization' } } }
  const first = createQoderHostServices({ authPorts: ports, clock: () => 1000 }); const pending = await first.adapter.begin({ method: { id: 'qoder-team-device' }, input: {}, transactionId: 'auth-1', nonce: 'authority-nonce' }); first.close()
  assert.equal(pending.state, 'waiting'); assert.equal(pending.presentation.url.includes(pending.privateState.verifier), false)
  const restored = createQoderHostServices({ authPorts: ports, clock: () => 2000 }); t.after(() => restored.close())
  const result = await restored.adapter.step({ method: { id: 'qoder-team-device' }, privateState: structuredClone(pending.privateState), input: {} })
  assert.equal(result.state, 'completed'); assert.equal(result.credential.secrets.accessToken, 'fixture-device')
  assert.equal(JSON.parse(result.credential.secrets.accountData).deviceChat, 'true')
  assert.equal(JSON.parse(result.credential.secrets.accountData).organizationId, 'org-1')
  assert.equal(result.credential.expiresAt, 3602000)
  assert.match(result.label, /Fixture organization/)
  assert.equal(Object.values(result.credential.secrets).includes('true'), false)
})

test('PAT exchange and QwenWork business refresh use their real distinct APIs and expiry units', async t => {
  const calls = [], host = createQoderHostServices({ clock: () => 1000, authPorts: { async bootstrapJson(plan) { calls.push(plan); if (plan.endpointId.endsWith('.pat')) return { token: 'fixture-job', refresh_token: 'fixture-job-refresh', expires_in: 5000 }; if (plan.endpointId.endsWith('.device-refresh')) return { token: 'fixture-next', refresh_token: 'fixture-next-refresh', expires_in: 20 }; return { id: 'fixture-user', email: 'fixture@example.invalid' } } } }); t.after(() => host.close())
  const pat = await host.adapter.begin({ method: { id: 'qoder-pat' }, input: { pat: 'fixture-pat' } })
  assert.equal(pat.credential.expiresAt, 6000); assert.equal(pat.credential.secrets.pat, 'fixture-pat')
  assert.deepEqual(calls[0].body, { personal_token: 'fixture-pat' })
  const next = await host.adapter.refresh({ credential: { secrets: { accessToken: 'fixture-old', refreshToken: 'fixture-old-refresh', deviceRefresh: 'fixture-old-refresh', usageToken: 'fixture-old', accountData: JSON.stringify({ providerId: 'qwenwork', apiOrigin: SITES.qwenwork.api, deviceChat: 'true', identity: 'biz', teamId: 'fixture-team' }) } } })
  assert.equal(next.expiresAt, 21000); const refresh = calls.find(c => c.endpointId.endsWith('.device-refresh'))
  assert.equal(refresh.body.target, 'biz'); assert.equal(refresh.body.team_id, 'fixture-team'); assert.equal(refresh.body.client_id, SITES.qwenwork.clientId)
})

test('COSY response envelopes retain reasoning, XML and fragmented native tools, quota and truncation errors', async () => {
  const frames = [{ body: JSON.stringify({ choices: [{ delta: { reasoning_content: 'think', content: 'Hi <tool_call>{"name":"lookup","arguments":{"q":"x"}}</tool_call>' } }] }), statusCodeValue: 200 }, { body: JSON.stringify({ choices: [{ delta: { tool_calls: [{ index: 0, id: 'one', function: { name: 'read', arguments: '{"x":' } }] } }] }) }, { body: JSON.stringify({ choices: [{ delta: { tool_calls: [{ index: 0, function: { arguments: '1}' } }] } }] }) }, { body: JSON.stringify({ choices: [{ delta: { tool_calls: [{ index: 0, id: 'two', function: { name: 'write', arguments: '{}' } }] }, finish_reason: 'tool_calls' }] }) }, { body: '[DONE]' }]
  const out = await transformed(frames.map(v => `data: ${JSON.stringify(v)}\n\n`).join(''))
  assert.match(out, /reasoning_content/); assert.match(out, /lookup/); assert.match(out, /read/); assert.match(out, /write/)
  assert.equal(out.includes('\\"x\\":1}'), true)
  await assert.rejects(transformed('data: {"body":"{\\"code\\":\\"10605\\",\\"message\\":\\"busy\\"}","statusCodeValue":200}\n\n'), { code: 'QODER_QUEUED' })
  await assert.rejects(transformed('data: {"body":"{\\"choices\\":[{\\"delta\\":{\\"content\\":\\"part\\"}}]}"}\n\n'), { code: 'QODER_STREAM_TRUNCATED' })
  assert.equal(classifyFailure(403, { code: '10605', message: 'queued' }).code, 'QODER_QUEUED')
  assert.equal(classifyFailure(403, { code: '112', message: 'credit' }).code, 'QODER_QUOTA')
})

test('quota preserves unknown numbers, true zero and personal/shared credit pools', () => {
  const snapshot = usageFromEnvelope(accountRef, site, { displayMode: 'qoder', qoderUsage: { userType: 'Pro', userQuota: { total: 100, used: 20 }, addOnQuota: { total: 10, remaining: 7 }, orgResourcePackage: { total: 0, used: 0 } } }, null, 1000)
  assertContract('UsageSnapshot', snapshot); assert.equal(snapshot.credits, 87)
  const unknown = usageFromEnvelope(accountRef, site, { displayMode: 'qoder', qoderUsage: { userQuota: { total: 100 } } }, null, 1000)
  assert.equal(unknown.windows[0].used, null); assert.equal(unknown.credits, null)
  const qw = usageFromEnvelope({ ...accountRef, providerId: 'qwenwork' }, SITES.qwenwork, { data: { plan: { name: 'Personal' }, quota: { total: null, used: null, remaining: 30 } } }, { daily_credits: { total_balance: 10 } }, 1000)
  assert.equal(qw.credits, 30); assert.equal(qw.windows[0].used, null); assert.equal(qw.windows[1].remaining, 10)
})

test('host observations are credential-revision/account scoped, cancel before I/O and refresh expired accounts', async t => {
  let calls = 0, renewed = 0, expired = false
  const stored = { accessToken: 'fixture-access', machineId: 'fixture-machine', userId: 'fixture-user', accountData: JSON.stringify({ providerId: 'qoder-cn', apiOrigin: site.api, openApiOrigin: site.openapi }) }
  const host = createQoderHostServices({ clock: () => 1000, authPorts: { async withCredential(_ref, fn) { if (expired) throw Object.assign(new Error('expired'), { code: 'AUTH_ACCOUNT_UNAVAILABLE' }); return fn({ credential: { secrets: stored, expiresAt: 1000000 } }) }, async refreshAccount() { renewed++ } } }); t.after(() => host.close())
  const context = { packageId: 'qoder', providerId: 'qoder-cn', accountRef, credentialRef, expectedRevision: 1, artifactDigest: 'a'.repeat(64), transport: { async requestJson() { calls++; return { app: [rawModel] } } } }
  await host.services.read.methods['models.list']({ accountRef }, context)
  await host.services.read.methods['models.list']({ accountRef }, context)
  assert.equal(calls, 1)
  const another = { ...accountRef, accountId: 'another-account' }
  await host.services.read.methods['models.list']({ accountRef: another }, { ...context, accountRef: another })
  assert.equal(calls, 2)
  const controller = new AbortController(); controller.abort()
  await assert.rejects(host.services.read.methods['models.refresh']({ accountRef }, { ...context, signal: controller.signal }), { code: 'QODER_CANCELLED' })
  await assert.rejects(host.services.read.methods['models.list']({ accountRef: another }, context), { code: 'QODER_ACCOUNT_SCOPE' })
  expired = true; await host.beforeRequest({ accountRef }, context); assert.equal(renewed, 1)
})

test('campaign side effects persist an attempt before claim and never claim twice on uncertain read-back', async t => {
  let value = null, revision = 0, claims = 0
  const stored = { accessToken: 'fixture-access', usageToken: 'fixture-device', machineId: 'fixture-machine', userId: 'fixture-user', accountData: JSON.stringify({ providerId: 'qoder-cn', apiOrigin: site.api }) }
  const host = createQoderHostServices({ clock: () => 1000, authPorts: { async withCredential(_ref, fn) { return fn({ credential: { secrets: stored } }) } } }); t.after(() => host.close())
  const context = { accountRef, credentialRef, providerId: 'qoder-cn', expectedRevision: 1, artifactDigest: 'a'.repeat(64), state: { async read() { return { value, revision } }, async withActionLease(_key, fn) { return fn() }, async compareAndSwap(_key, expected, next) { assert.equal(expected, revision); value = next; revision++ } }, transport: { async requestJson(plan) { if (plan.method === 'POST') { assert.equal(value.campaignId, 'campaign-1'); claims++; return { status: 'PENDING' } }; return { campaigns: [{ campaignId: 'campaign-1', actionType: 'CLAIM_BENEFIT', claimStatus: 'CLAIMABLE', benefit: { amount: 100 } }] } } } }
  const invocation = { requestId: 'action-1', actionId: 'checkin', accountRef, input: {}, idempotencyKey: 'idempotency-1', state: 'pending' }
  const first = await host.services.actions.invoke(invocation, context), second = await host.services.actions.invoke(invocation, context)
  assertContract('ActionInvocation', first); assert.equal(first.result.outcome, 'unknown'); assert.equal(second.result.outcome, 'unknown'); assert.equal(claims, 1)
})

test('worker entry is pure and all local imports load inside the actual native VM boundary', () => {
  const script = `
    import assert from 'node:assert/strict'
    import fs from 'node:fs'
    import { SourceTextModule, createContext } from 'node:vm'
    const root = new URL(${JSON.stringify(new URL('../', import.meta.url).href)})
    const manifest = JSON.parse(fs.readFileSync(new URL('ofm-plugin.json', root)))
    const modules = new Map(), context = createContext({ structuredClone, URL, TextEncoder })
    async function load(url) { if (modules.has(url.href)) return modules.get(url.href); const module = new SourceTextModule(fs.readFileSync(url, 'utf8'), { context, identifier: url.href }); modules.set(url.href, module); await module.link(specifier => { assert.ok(specifier.startsWith('./')); return load(new URL(specifier, url)) }); return module }
    const entry = await load(new URL(manifest.main, root)); await entry.evaluate(); const plugin = await entry.namespace.createPlugin({ contract: 'ofm-native-mechanism/1', packageId: 'qoder', version: '0.1.0' }); assert.equal(Object.keys(plugin.providers).length, 5)
  `
  const result = spawnSync(process.execPath, ['--experimental-vm-modules', '--input-type=module', '-e', script], { encoding: 'utf8', timeout: 15000, windowsHide: true })
  assert.equal(result.status, 0, result.stderr || result.stdout)
})
