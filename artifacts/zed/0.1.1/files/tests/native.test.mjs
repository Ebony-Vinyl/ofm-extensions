import test from 'node:test'
import assert from 'node:assert/strict'
import { constants, createPublicKey, publicEncrypt } from 'node:crypto'
import { assertContract } from '../../../../dsh-our-free-model/packages/plugin-sdk/src/index.mjs'
import { createZedHostServices } from '../host.mjs'
import { organizationOf, planOf, modelsOf, prepareRequest } from '../protocol.mjs'
import { transformZedStream } from '../stream.mjs'
const signal = new AbortController().signal, accountRef = { packageId: 'zed', providerId: 'zed', accountId: 'account' }
const me = { user: { legacy_user_id: 42, github_login: 'fixture' }, organizations: [{ id: 'free', is_personal: true }, { id: 'paid' }], default_organization_id: 'free', plans_by_organization: { free: 'zed_free', paid: 'zed_business' }, plan: { plan_v3: 'zed_pro', subscription_period: { ended_at: '2026-12-01T00:00:00Z' } } }
const catalog = { models: [{ id: 'claude-fixture', provider: 'anthropic', display_name: 'Claude fixture', max_token_count: 200000, max_output_tokens: 8192, supports_images: true, supported_effort_levels: [{ value: 'HIGH' }] }, { id: 'gpt-fixture', provider: 'open_ai' }, { id: 'grok-fixture', provider: 'x_ai' }, { id: 'gemini-fixture', provider: 'google', supported_effort_levels: [{ value: 'LOW' }] }, { id: 'disabled', provider: 'open_ai', is_disabled: true }] }
function harness() {
  let credential, revision = 1, host, callback, failModels = false, now = 100, meValue = structuredClone(me)
  const calls = [], refreshes = []
  const ports = { async bootstrapJson(plan, options) { calls.push({ plan, options }); if (plan.endpointId === 'zed.me') return structuredClone(meValue); if (plan.endpointId === 'zed.token') return { token: 'fixture-model-token' }; if (plan.endpointId === 'zed.models') { if (failModels) { const status = failModels; failModels = false; throw Object.assign(new Error('stale'), { status }) } return catalog } throw new Error('unexpected endpoint') }, async withCredential(ref, fn, options) { assert.deepEqual(ref, accountRef); if (options.expectedRevision !== undefined && options.expectedRevision !== revision) throw Object.assign(new Error('conflict'), { code: 'AUTH_REVISION_CONFLICT' }); return fn({ credential, signal }) }, async refreshAccount(ref) { refreshes.push(ref); const result = await host.adapter.refresh({ credential, accountRef, signal }); credential = result.credential; revision++; return { revision } }, async prepareLoopback(input) { callback = input; assert.equal(input.callbackPath, '/'); return { navigateUri: 'http://127.0.0.1:49222/' } }, async authorizeLoopback(input) { const url = new URL(input.authorizationUrl); assert.equal(url.origin, 'https://zed.dev'); assert.equal(url.searchParams.get('native_app_port'), '49222'); const key = createPublicKey({ key: Buffer.from(url.searchParams.get('native_app_public_key'), 'base64url'), format: 'der', type: 'pkcs1' }); assert.equal(await callback.correlation.verify({ user_id: '42', access_token: 'invalid' }), false); const ciphertext = publicEncrypt({ key, padding: constants.RSA_PKCS1_OAEP_PADDING, oaepHash: 'sha256' }, Buffer.from('fixture-access-token')).toString('base64url'); assert.equal(await callback.correlation.verify({ user_id: '42', access_token: ciphertext }), true); return { user_id: '42', access_token: ciphertext } } }
  host = createZedHostServices({ authPorts: ports, clock: () => now })
  return { host, calls, refreshes, get credential() { return credential }, set credential(value) { credential = value }, get context() { return { accountRef, expectedRevision: revision, credentialRef: { id: 'credential', revision }, signal } }, async login(method = 'manual-import') { const result = await host.adapter.begin({ method: { id: method }, input: method === 'manual-import' ? { userId: '42', accessToken: 'fixture-access-token' } : {}, transactionId: 'transaction', nonce: 'nonce', signal }); credential = result.credential; return result }, stale(status = 401) { failModels = status }, changeMe(value) { meValue = value }, tick() { now += 20 * 60000 } }
}
const envelope = (provider = 'anthropic', kind = 'chat', input = { messages: [{ role: 'system', content: 'system text' }, { role: 'user', content: 'Question' }] }) => ({ requestId: 'request', accountRef, kind, modelId: ({ anthropic: 'claude-fixture', open_ai: 'gpt-fixture', x_ai: 'grok-fixture', google: 'gemini-fixture' })[provider], sessionId: 'session', input, extensions: { ofmCredentialRef: { id: 'credential', revision: 1 }, ofmModelMetadata: { zedProvider: provider } } })
test('Zed selects only the actual organization plan and source priority, respecting hosted-model disable flags', () => {
  assert.equal(organizationOf(me, 'free'), 'paid'); assert.equal(planOf(me, 'free'), 'zed_free')
  const changed = structuredClone(me); changed.plans_by_organization.paid = 'zed_free'; assert.equal(organizationOf(changed, 'paid'), 'paid'); delete changed.plans_by_organization.free; assert.equal(planOf(changed, 'free'), '')
  changed.configuration_by_organization = { paid: { is_zed_model_provider_enabled: false } }; changed.plans_by_organization.free = 'zed_pro'; assert.equal(organizationOf(changed, 'paid'), 'free')
})
test('Zed browser uses fresh RSA proof plus upstream identity and private authority credentials, and import is verified', async () => {
  const h = harness(), result = await h.login('browser'); assert.equal(result.state, 'completed'); assert.equal(result.label, 'fixture'); assert.equal(result.credential.secrets.organizationId, 'paid'); assert.equal(result.plan, 'Business'); assert.equal(result.credential.secrets.accessToken, 'fixture-access-token')
  assert.equal(h.calls.filter(row => row.plan.endpointId === 'zed.me').length, 1); assert.equal(h.calls.find(row => row.plan.endpointId === 'zed.token').plan.body.organization_id, 'paid')
  const denied = harness(); denied.changeMe({ ...me, user: { legacy_user_id: 99 } }); await assert.rejects(denied.login(), /IDENTITY_MISMATCH/)
  const disabled = harness(); disabled.changeMe({ ...me, configuration_by_organization: { paid: { is_zed_model_provider_enabled: false }, free: { is_zed_model_provider_enabled: false } } }); await assert.rejects(disabled.login(), /DISABLED/)
})
test('Zed models are live account descriptors with all four vendors, lowercase efforts and single stale-token renewal', async () => {
  const h = harness(); await h.login(); h.stale(); const methods = h.host.services.read.methods, models = await methods['models.list']({}, h.context)
  assert.equal(models.length, 4); for (const model of models) assertContract('ModelDescriptor', model)
  assert.equal(models[0].wire, 'anthropic-messages'); assert.deepEqual(models[0].extensions.reasoningLevels, ['high']); assert.equal(h.refreshes.length, 1)
  const count = h.calls.filter(row => row.plan.endpointId === 'zed.models').length; await methods['models.list']({}, h.context); assert.equal(h.calls.filter(row => row.plan.endpointId === 'zed.models').length, count)
  assert.throws(() => modelsOf({ models: [] }, accountRef, 100), /NO_CALLABLE/)
  h.tick(); await h.host.beforeRequest({}, h.context); assert.equal(h.refreshes.length, 2)
})
test('Zed canonical Chat projects tools/images to native vendor protocols and retains native normalization rules', () => {
  for (const provider of ['anthropic', 'open_ai', 'x_ai', 'google']) { const plan = prepareRequest(envelope(provider), { accountRef, signal }); assertContract('PreparedRequest', plan); assert.equal(plan.body.provider, provider); assert.equal(plan.transport, 'sse') }
  const anthropic = prepareRequest(envelope('anthropic', 'messages', { messages: [{ role: 'user', content: [{ type: 'tool_result', tool_use_id: 'c', content: 'result' }] }, { role: 'system', content: 'keep in place' }], thinking: { display: 'highlights' }, context_management: { edits: [{ type: 'clear_thinking_20251015' }, { type: 'compact_20260112' }] } }), { accountRef })
  assert.equal(anthropic.body.provider_request.messages[0].content[0].is_error, false); assert.equal(anthropic.body.provider_request.thinking.display, 'summarized'); assert.equal(anthropic.body.provider_request.context_management.edits.length, 1)
  const google = prepareRequest(envelope('google', 'chat', { messages: [{ role: 'user', content: 'Question' }], reasoning_effort: 'high', tools: [{ type: 'function', function: { name: 'lookup', parameters: { type: 'object' } } }], tool_choice: 'required' }), { accountRef })
  assert.equal(google.body.provider_request.generationConfig.thinkingConfig.thinkingLevel, 'HIGH'); assert.equal(google.body.provider_request.toolConfig.functionCallingConfig.mode, 'any'); assert.equal(google.body.provider_request.model, 'models/gemini-fixture')
  const chat = prepareRequest(envelope('x_ai', 'chat', { messages: [{ role: 'user', content: 'Question' }], max_tokens: 321 }), { accountRef }); assert.equal(chat.body.provider_request.max_completion_tokens, 321)
  assert.throws(() => prepareRequest(envelope('anthropic', 'chat', { messages: [], accessToken: 'injected' }), { accountRef }), /DENIED/)
  assert.throws(() => prepareRequest(envelope(), { accountRef: { ...accountRef, accountId: 'other' } }), /MISMATCH/)
})
test('Zed signer scopes credentials and hashes session/thread/prompt identifiers without leaking transport metadata', async () => {
  const h = harness(); await h.login(); const sign = request => { const plan = prepareRequest(request, { accountRef }); return h.host.signers['zed-model']({ url: plan.url, method: plan.method, body: Buffer.from(JSON.stringify(plan.body)), headers: {} }, { credential: h.credential, signal }) }
  const first = sign(envelope('open_ai')), a = JSON.parse(first.body), continuation = envelope('open_ai'); continuation.input.messages.push({ role: 'assistant', content: null, tool_calls: [{ id: 'c', type: 'function', function: { name: 'lookup', arguments: '{}' } }] }, { role: 'tool', tool_call_id: 'c', content: 'result' }); const b = JSON.parse(sign(continuation).body)
  assert.equal(a.thread_id, b.thread_id); assert.equal(a.prompt_id, b.prompt_id); continuation.input.messages.push({ role: 'user', content: 'Next question' }); const c = JSON.parse(sign(continuation).body); assert.equal(a.thread_id, c.thread_id); assert.notEqual(a.prompt_id, c.prompt_id)
  assert.doesNotMatch(JSON.stringify(a), /ofmSessionId|"session"/); assert.equal(first.headers.authorization, 'Bearer fixture-model-token')
  assert.throws(() => h.host.signers['zed-model']({ url: 'https://other.invalid/completions', method: 'POST' }, { credential: h.credential }), /SCOPE/)
})
test('Zed NDJSON conversion preserves native events, failure status, truncation, cancellation and safe xAI cut-short behavior', async () => {
  const bytes = async function* (rows) { const value = Buffer.from(rows.map(row => JSON.stringify(row)).join('\n')); for (let index = 0; index < value.length; index += 7) yield value.subarray(index, index + 7) }, read = async (rows, wire) => { let text = ''; for await (const chunk of transformZedStream(bytes(rows), { responseProtocol: wire, signal })) text += Buffer.from(chunk); return text }
  const result = await read([{ status: 'started' }, { event: { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: '答案' } } }, { status: 'stream_ended' }], 'anthropic-messages'); assert.match(result, /event: content_block_delta/); assert.match(result, /答案/)
  await assert.rejects(read([{ status: { failed: { code: 'upstream_http_429', message: 'private error' } } }], 'openai-chat'), error => error.code === 'ZED_RATE_LIMIT' && error.status === 429)
  await assert.rejects(read([{ event: { type: 'content_block_delta', delta: { text: 'partial' } } }], 'anthropic-messages'), /TRUNCATED/)
  assert.match(await read([{ event: { choices: [{ index: 0, delta: { content: 'partial' } }] } }], 'openai-chat'), /reply was cut short/)
  await assert.rejects(read([{ event: { choices: [{ delta: { tool_calls: [{ index: 0 }] } }] } }], 'openai-chat'), /TRUNCATED/)
  const controller = new AbortController(); controller.abort(); await assert.rejects(async () => { for await (const _ of transformZedStream(bytes([{ status: 'started' }]), { signal: controller.signal })) {} }, /CANCELLED/)
})
test('Zed usage exposes actual plan/period/overdue status with unknown allowance rather than invented quotas', async () => {
  const h = harness(); await h.login(); h.changeMe({ ...me, plan: { ...me.plan, has_overdue_invoices: true } }); const usage = await h.host.services.read.methods['usage.read']({}, h.context)
  assertContract('UsageSnapshot', usage); assert.equal(usage.plan, 'Business'); assert.equal(usage.state, 'unknown'); assert.deepEqual(usage.windows, []); assert.equal(usage.extensions.overdueInvoices, true); assert.equal(usage.extensions.billingPeriodEndsAt, Date.parse('2026-12-01T00:00:00Z'))
})
test('Zed empty org plans produce vault-compatible nonempty secrets without repeated usage refreshes', async () => {
  const h = harness(); h.changeMe({ ...me, plans_by_organization: {} }); await h.login()
  assert.equal(h.credential.secrets.plan, undefined); assert.ok(Object.values(h.credential.secrets).every(value => typeof value === 'string' && value.length > 0))
  await h.host.services.read.methods['usage.read']({}, h.context); await h.host.services.read.methods['usage.read']({}, h.context); assert.equal(h.refreshes.length, 0)
})
test('Zed private recovery refreshes stale tokens and only retries a 402 when an actual usable org changed', async () => {
  const h = harness(); await h.login(); const request = envelope('open_ai')
  assert.deepEqual(await h.host.onRequestFailure({ request, status: 401 }, h.context), { retry: true }); assert.equal(h.refreshes.length, 1)
  assert.deepEqual(await h.host.onRequestFailure({ request, status: 402 }, h.context), { retry: false }); assert.equal(h.refreshes.length, 1)
  h.changeMe({ ...me, organizations: [...me.organizations, { id: 'new' }], plans_by_organization: { free: 'zed_free', paid: 'zed_free', new: 'zed_pro' } })
  assert.deepEqual(await h.host.onRequestFailure({ request, status: 402 }, h.context), { retry: true }); assert.equal(h.credential.secrets.organizationId, 'new'); assert.equal(h.refreshes.length, 2)
})
// plugins#2183 (viowai, on gcp-ai): Google answers 400 "ref loops are only supported if they include optional or nullable property values" for Codex's request_environment_input, a JSON value as zod 4.6.7 writes z.json(). The loop is broken (ref-loops.mjs); a schema with no loop goes as it came.
const ZOD_JSON_TOOL = '{"$schema":"https://json-schema.org/draft/2020-12/schema","type":"object","properties":{"request":{"type":"string"},"value":{"$ref":"#/$defs/__schema0"},"extra":{"$ref":"#/$defs/__schema1"}},"required":["request","value"],"additionalProperties":false,"$defs":{"__schema0":{"anyOf":[{"type":"string"},{"type":"number"},{"type":"boolean"},{"type":"null"},{"type":"array","items":{"$ref":"#/$defs/__schema0"}},{"type":"object","propertyNames":{"type":"string"},"additionalProperties":{"$ref":"#/$defs/__schema0"}}]},"__schema1":{"anyOf":[{"type":"string"},{"type":"number"},{"type":"boolean"},{"type":"null"},{"type":"array","items":{"$ref":"#/$defs/__schema1"}},{"type":"object","propertyNames":{"type":"string"},"additionalProperties":{"$ref":"#/$defs/__schema1"}}]}}}'
test('Zed breaks a Gemini tool schema whose $refs loop through required fields and sends any other schema as it came (plugins#2183)', () => {
  const schema = JSON.parse(ZOD_JSON_TOOL), original = structuredClone(schema)
  const plan = prepareRequest(envelope('google', 'chat', { messages: [{ role: 'user', content: 'Question' }], tools: [{ type: 'function', function: { name: 'request_environment_input', description: 'ask', parameters: schema } }] }), { accountRef })
  const want = JSON.parse(ZOD_JSON_TOOL)
  delete want.$defs.__schema0.anyOf[5].additionalProperties
  delete want.$defs.__schema1.anyOf[5].additionalProperties
  assert.deepEqual(plan.body.provider_request.tools[0].functionDeclarations[0].parameters, want)
  assert.deepEqual(schema, original)
  const plain = { type: 'object', properties: { q: { type: 'string' } }, required: ['q'] }
  const other = prepareRequest(envelope('google', 'chat', { messages: [{ role: 'user', content: 'Question' }], tools: [{ type: 'function', function: { name: 'lookup', parameters: plain } }] }), { accountRef })
  assert.deepEqual(other.body.provider_request.tools[0].functionDeclarations[0].parameters, plain)
})
test("Zed model list keeps the account's last read when a later read fails, and a never-read account keeps no list (#1642)", async () => {
  const h = harness(); await h.login(); const methods = h.host.services.read.methods
  const first = await methods['models.list']({}, h.context)
  h.tick(); h.stale(503)
  const again = await methods['models.list']({}, h.context)
  assert.deepEqual(again.map(row => row.upstreamId), first.map(row => row.upstreamId)); assert.equal(h.refreshes.length, 0)
  const fresh = harness(); await fresh.login(); fresh.stale(503)
  await assert.rejects(fresh.host.services.read.methods['models.list']({}, fresh.context), error => error.status === 503)
})
