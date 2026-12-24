import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { validateContract } from '../../../../dsh-our-free-model/packages/plugin-sdk/src/index.mjs'
const ref = { packageId: 'copilot', providerId: 'github-copilot', accountId: 'one' }
const credentialRef = { id: 'cred', revision: 1 }
const ctx = { packageId: 'copilot', artifactDigest: 'b'.repeat(64), accountRef: ref, credentialRef, expectedRevision: 1, signal: new AbortController().signal }
const auth = (input = {}) => ({ transactionId: 'transaction', nonce: 'n'.repeat(24), method: { id: 'device-code' }, input, signal: ctx.signal })
const p = () => import('../protocol.mjs')
const h = () => import('../host.mjs')
const catalog = { data: [{ id: 'server-model', name: 'Server model', model_picker_enabled: true, capabilities: { type: 'chat', supports: { tool_calls: true, vision: true }, limits: { max_context_window_tokens: 32000, max_output_tokens: 4000 } }, supported_endpoints: ['/chat/completions', '/responses'] }, { id: 'disabled', model_picker_enabled: false }] }

test('Copilot catalog maps only service-supplied capabilities and capacities', async () => {
  const rows = (await p()).parseModels(catalog, ref)
  assert.equal(rows.length, 3); assert.equal(rows[0].contextWindow, 32000)
  assert.deepEqual(rows[0].operationKinds, ['chat', 'responses']); assert.equal(rows[0].tools, true)
  assert.equal(validateContract('ModelDescriptor', rows[0]).ok, true)
  assert.deepEqual(rows.slice(1).map(row => row.upstreamId), ['microsoft-decision-1-1', 'gpt-6-luna-decisions'])
  for (const row of rows.slice(1)) { assert.equal(validateContract('ModelDescriptor', row).ok, true); assert.deepEqual(row.operationKinds, ['decision']); assert.equal(row.extensions.decides, true); assert.equal(row.tools, false) }
  const unknown = (await p()).parseModels({ data: [{ id: 'new', capabilities: { type: 'chat' } }] }, ref)[0]
  assert.equal(unknown.contextWindow, null); assert.equal(unknown.maxOutput, null); assert.equal(unknown.tools, null)
})

test('Copilot device authorization persists private polling state and exchanges inference token', async () => {
  const { createCopilotHostServices } = await h(); const calls = []; let now = 1000000
  const host = createCopilotHostServices({ clock: () => now, authPorts: { bootstrapJson: async (plan, options) => {
    calls.push({ plan, options })
    if (plan.url.endsWith('/device/code')) return { device_code: 'private-device', user_code: 'SHOW-ME', verification_uri: 'https://github.com/login/device', expires_in: 900, interval: 5 }
    if (plan.url.endsWith('/access_token')) return { access_token: 'github-oauth' }
    return { token: 'inference-token', expires_at: 5000 }
  } } })
  for (const [id, path, method] of [['device', '/login/device/code', 'POST'], ['oauth', '/login/oauth/access_token', 'POST'], ['exchange', '/copilot_internal/v2/token', 'GET']]) {
    assert.equal(host.requestProfiles[id]?.path, path); assert.equal(host.requestProfiles[id]?.method, method)
  }
  const waiting = await host.adapter.begin(auth())
  assert.equal(waiting.state, 'waiting'); assert.equal(waiting.presentation.userCode, 'SHOW-ME')
  assert.equal(JSON.stringify(waiting.presentation).includes('private-device'), false)
  assert.equal(waiting.privateState.nonce, 'n'.repeat(24))
  now += 5000
  const result = await host.adapter.step({ ...auth(), input: null, privateState: waiting.privateState })
  assert.equal(result.credential.secrets.githubToken, 'github-oauth')
  assert.equal(result.credential.secrets.copilotToken, 'inference-token'); assert.equal(result.credential.expiresAt, 5000000)
  assert.equal(calls[2].options.credentialBindings[0].secret, 'githubToken')
  await assert.rejects(host.adapter.step({ ...auth(), privateState: { ...waiting.privateState, nonce: 'wrong' } }), /CORRELATION/)
})

test('Copilot slow_down, expiry and cancellation obey server device flow', async () => {
  let now = 10000
  const { createCopilotHostServices } = await h()
  const host = createCopilotHostServices({ clock: () => now, authPorts: { bootstrapJson: async plan => plan.url.endsWith('/device/code') ? { device_code: 'd', user_code: 'u', verification_uri: 'https://github.com/login/device', expires_in: 20, interval: 1 } : { error: 'slow_down' } } })
  const w = await host.adapter.begin(auth()); now += 1000
  const slow = await host.adapter.step({ ...auth(), privateState: w.privateState })
  assert.equal(slow.privateState.intervalMs, 6000)
  now += 21000; await assert.rejects(host.adapter.step({ ...auth(), privateState: slow.privateState }), /EXPIRED/)
  const aborted = new AbortController(); aborted.abort()
  await assert.rejects(host.adapter.begin({ ...auth(), signal: aborted.signal }), /CANCELLED/)
})

test('Copilot chat and responses compute initiator and vision without trusting supplied headers', async () => {
  const { prepareRequest } = await p()
  const request = { requestId: 'request', accountRef: ref, modelId: 'github-copilot/server-model', extensions: { ofmCredentialRef: credentialRef }, kind: 'chat', input: { messages: [{ role: 'user', content: [{ type: 'image_url', image_url: { url: 'https://example.invalid/a' } }] }, { role: 'tool', content: 'done', tool_call_id: 'call' }], stream: true } }
  const chat = prepareRequest(request, ctx)
  assert.equal(chat.headers['x-initiator'], 'agent'); assert.equal(chat.headers['copilot-vision-request'], 'true')
  assert.equal(chat.url, 'https://api.githubcopilot.com/chat/completions')
  const responses = prepareRequest({ ...request, kind: 'responses', input: { input: [{ type: 'function_call_output', call_id: 'call', output: 'done' }], stream: true } }, ctx)
  assert.equal(responses.url, 'https://api.githubcopilot.com/responses'); assert.equal(responses.responseProtocol, 'openai-responses')
  assert.equal(responses.headers['x-initiator'], 'agent'); assert.equal(validateContract('PreparedRequest', responses).ok, true)
  assert.throws(() => prepareRequest({ ...request, input: { ...request.input, headers: { authorization: 'bad' } } }, ctx), /PARAMETER/)
})

test('Copilot quotas preserve fractional credits, unlimited and managed exhaustion semantics', async () => {
  const { parseUsage } = await p()
  const usage = parseUsage({ copilot_plan: 'business', quota_snapshots: { premium_interactions: { entitlement: '300', remaining: 12, quota_remaining: '12.75', token_based_billing: true }, chat: { unlimited: true, has_quota: false } } }, ref, 100)
  assert.equal(usage.windows[0].remaining, 12.75); assert.equal(usage.windows[0].used, 287.25)
  assert.equal(usage.windows[1].limit, null); assert.equal(usage.windows[1].state, 'known')
  assert.equal(validateContract('UsageSnapshot', usage).ok, true)
  const exhausted = parseUsage({ quota_snapshots: { premium_interactions: { unlimited: true, has_quota: false } } }, ref, 100)
  assert.equal(exhausted.windows[0].remaining, 0)
})

test('Copilot deployment is strictly configured and refresh failure distinguishes OAuth expiry', async () => {
  const { createCopilotHostServices } = await h(); const { endpoints } = await p()
  assert.equal(endpoints('acme.ghe.com').inference, 'https://copilot-api.acme.ghe.com')
  assert.throws(() => endpoints('http://evil.invalid'), /DOMAIN/)
  assert.throws(() => endpoints('https://github.com.evil.invalid/path'), /DOMAIN/)
  const host = createCopilotHostServices({ authPorts: { bootstrapJson: async () => ({ status: 403 }) } })
  await assert.rejects(host.adapter.refresh({ credential: { secrets: { githubToken: 'github', githubDomain: 'github.com' } }, signal: ctx.signal }), { code: 'COPILOT_SEAT_OR_UPSTREAM_REFUSED' })
  const refused = createCopilotHostServices({ authPorts: { bootstrapJson: async () => ({ status: 401 }) } })
  await assert.rejects(refused.adapter.refresh({ credential: { secrets: { githubToken: 'github', githubDomain: 'github.com' } }, signal: ctx.signal }), { code: 'COPILOT_GITHUB_OAUTH_EXPIRED' })
  await assert.rejects(host.adapter.begin(auth({ enterpriseUrl: 'acme.ghe.com' })), /DEPLOYMENT/)
})

test('Copilot private beforeRequest requests single-flight host refresh near inference expiry', async () => {
  const { createCopilotHostServices } = await h(); let refreshed = false
  const host = createCopilotHostServices({ clock: () => 1000, authPorts: { withCredential: async (ref, fn) => fn({ credential: { expiresAt: 1001, secrets: { githubDomain: 'github.com' } } }), refreshAccount: async (ref, opts) => { assert.equal(opts.expectedRevision, 1); refreshed = true; return { revision: 2 } } } })
  const result = await host.services.beforeRequest({ accountRef: ref }, ctx)
  assert.equal(refreshed, true); assert.equal(result.revision, 2)
  await assert.rejects(host.services.read.methods['usage.read']({ accountRef: { ...ref, accountId: 'other' } }, ctx), /SCOPE/)
})

test('Copilot native worker prepares Responses without host globals', async t => {
  const { NativeRuntime } = await import('../../../../dsh-our-free-model/src/plugin-platform/runtime.mjs')
  const { preparePackage, runtimeBinding } = await import('../../../scripts/artifact-lib/index.mjs')
  const { fileURLToPath } = await import('node:url')
  const root = fileURLToPath(new URL('../', import.meta.url)), pkg = preparePackage(root)
  const raw = JSON.parse(readFileSync(new URL('../ofm-plugin.json', import.meta.url), 'utf8'))
  const runtime = new NativeRuntime({ host: { manifestVersions: [3], providerApis: [3], providerApiVersion: '3.0.0', hostVersion: '2.9.1', platform: 'win32-x64', contributionKinds: ['providers'], operationKinds: ['chat', 'responses', 'decision'], capabilities: ['private-provider-services'], runtimeDependencies: [] } })
  t.after(() => runtime.shutdown())
  await runtime.install({ root, ...runtimeBinding(raw, pkg.resources), artifactDigest: pkg.descriptor.digest })
  const describe = await runtime.invoke({ packageId: 'copilot', kind: 'providers', id: 'github-copilot', method: 'describe' })
  assert.equal(describe.packageId, 'copilot')
  const request = { requestId: 'native', kind: 'responses', modelId: 'github-copilot/live', accountRef: ref, input: { input: 'test', stream: true }, extensions: { ofmCredentialRef: credentialRef } }
  const prepared = await runtime.invoke({ packageId: 'copilot', kind: 'providers', id: 'github-copilot', method: 'request.prepare', input: request, accountRef: ref })
  assert.equal(prepared.responseProtocol, 'openai-responses')
})

test('Copilot SDK manifest, describe and native loader identities match', async () => {
  const manifest = JSON.parse(readFileSync(new URL('../ofm-plugin.json', import.meta.url), 'utf8'))
  assert.deepEqual(validateContract('ManifestV3', manifest).issues, [])
  const { createPlugin } = await import('../main.mjs')
  const plugin = await createPlugin({ contract: 'ofm-native-mechanism/1', packageId: 'copilot', version: manifest.version })
  assert.deepEqual(validateContract('DescribeResult', plugin.providers['github-copilot'].describe()).issues, [])
})

test('Copilot decision models route to their own endpoint and wire', async () => {
  const { decisionRoute, prepareDecision } = await p()
  assert.deepEqual(decisionRoute('microsoft-decision-1-1'), { model: 'microsoft-decision-1-1', path: '/v1/systemone', wire: 'systemone' })
  assert.deepEqual(decisionRoute('github-copilot/gpt-6-luna-decisions'), { model: 'gpt-6-luna-decisions', path: '/v1/decisions', wire: 'openai' })
  assert.equal(decisionRoute('gpt-5'), null)
  assert.throws(() => prepareDecision('gpt-5', { model: 'gpt-5', state: 'x', questions: { q: { type: 'noul' } } }), { code: 'COPILOT_DECISION_MODEL_UNKNOWN' })
  assert.throws(() => prepareDecision('github-copilot/microsoft-decision-1-1', { model: 'gpt-6-luna-decisions', state: 'x', questions: { q: { type: 'noul' } } }), { code: 'COPILOT_DECISION_MODEL_MISMATCH' })
})

test('Copilot System One request translates to OpenAI Decisions and back', async () => {
  const { toOpenAIRequest, fromOpenAIResponse } = await p()
  const body = {
    state: 'Customer support ticket: my card was charged twice.',
    questions: {
      department: { type: 'choice', instructions: 'Which department?', criteria: { billing: 'Payments', technical: 'Bugs' } },
      urgent: { type: 'noul', instructions: 'Is this blocking the customer right now?' },
      severity: { type: 'score', instructions: 'How severe?', criteria: ['Cosmetic', 'Workaround exists', 'Fully blocked'] },
    },
  }
  const request = toOpenAIRequest({ ...body, ignored: 'dropped' }, 'gpt-6-luna-decisions')
  assert.deepEqual(request, {
    model: 'gpt-6-luna-decisions',
    input: body.state,
    questions: [
      { name: 'department', type: 'choice', instructions: 'Which department?', choices: [{ value: 'billing', description: 'Payments' }, { value: 'technical', description: 'Bugs' }] },
      { name: 'urgent', type: 'predicate', instructions: 'Is this blocking the customer right now?' },
      { name: 'severity', type: 'score', instructions: 'How severe?', levels: [{ label: '0', description: 'Cosmetic' }, { label: '1', description: 'Workaround exists' }, { label: '2', description: 'Fully blocked' }] },
    ],
  })
  const luna = {
    model: 'gpt-6-luna',
    answers: [
      { type: 'choice', name: 'department', choice: 'billing', probabilities: [{ value: 'billing', probability: 0.99 }, { value: 'technical', probability: 0.01 }], confidence: 0.98 },
      { type: 'predicate', name: 'urgent', probability: 0.52 },
      { type: 'score', name: 'severity', score: 1.92, probabilities: [{ value: 0, label: '0', probability: 0.01 }, { value: 1, label: '1', probability: 0.06 }, { value: 2, label: '2', probability: 0.93 }], confidence: 0.88 },
    ],
  }
  const out = fromOpenAIResponse(luna, request)
  assert.deepEqual(Object.keys(out.answers), ['department', 'urgent', 'severity'])
  assert.deepEqual(out.answers.department, { type: 'choice', choice: 'billing', probabilities: { billing: 0.99, technical: 0.01 }, confidence: 0.98 })
  assert.deepEqual(out.answers.urgent, { type: 'noul', noul: 0.52 })
  assert.equal(out.answers.severity.score, 1.92)
  assert.deepEqual(out.answers.severity.legend, { 0: 'Cosmetic', 1: 'Workaround exists', 2: 'Fully blocked' })
  const refused = fromOpenAIResponse({ ...luna, answers: [luna.answers[0], { type: 'refusal', name: 'urgent' }, luna.answers[2]] }, request)
  assert.deepEqual(Object.keys(refused.answers), ['department', 'severity'])
  assert.throws(() => fromOpenAIResponse({ ...luna, answers: luna.answers.slice(1) }, request), { code: 'COPILOT_DECISION_RESPONSE_INVALID' })
  assert.throws(() => fromOpenAIResponse({ ...luna, answers: [luna.answers[0], luna.answers[1], { ...luna.answers[2], probabilities: [{ value: 0, label: '0', probability: 0.5 }] }] }, request), { code: 'COPILOT_DECISION_DISTRIBUTION_INVALID' })
  assert.throws(() => toOpenAIRequest({ ...body, questions: { q: { type: 'box' } } }, 'gpt-6-luna-decisions'), { code: 'COPILOT_DECISION_BODY_INVALID' })
  assert.throws(() => toOpenAIRequest({ ...body, questions: {} }, 'gpt-6-luna-decisions'), { code: 'COPILOT_DECISION_BODY_INVALID' })
})
