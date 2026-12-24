import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { assertContract } from '../../../../dsh-our-free-model/packages/plugin-sdk/src/index.mjs'
import { validateOutput } from '../../../../dsh-our-free-model/src/plugin-platform/operations/validation.mjs'
import { createPlugin } from '../main.mjs'
import { createCopilotHostServices } from '../host.mjs'
import { PACKAGE_ID, PROVIDER_ID, VERSION, HEADERS, prepareRequest } from '../protocol.mjs'

const manifest = JSON.parse(readFileSync(new URL('../ofm-plugin.json', import.meta.url), 'utf8'))
const accountRef = { packageId: 'copilot', providerId: 'github-copilot', accountId: 'fixture' }
const credentialRef = { id: 'fixture-credential', revision: 1 }
const identity = { contract: 'ofm-native-mechanism/1', packageId: 'copilot', version: '0.1.1' }
const context = () => ({ packageId: 'copilot', artifactDigest: 'b'.repeat(64), accountRef, credentialRef, expectedRevision: 1, signal: new AbortController().signal })
const request = (kind = 'chat', input = {}) => ({ requestId: 'fixture-request', kind, modelId: 'github-copilot/live-model', accountRef, input: { ...(kind === 'responses' ? { input: 'hello' } : { messages: [{ role: 'user', content: 'hello' }] }), ...input }, extensions: { ofmCredentialRef: credentialRef } })
const binding = [{ target: 'header', name: 'authorization', secret: 'copilotToken', prefix: 'Bearer ' }]
const decisionBody = (model = 'microsoft-decision-1-1') => ({
  model,
  state: 'Customer support ticket: my card was charged twice.',
  questions: {
    department: { type: 'choice', instructions: 'Which department?', criteria: { billing: 'Payments', technical: 'Bugs' } },
    urgent: { type: 'noul', instructions: 'Is this blocking the customer right now?' },
    severity: { type: 'score', instructions: 'How severe?', criteria: ['Cosmetic', 'Workaround exists', 'Fully blocked'] },
  },
})
const decisionRequest = (model = 'microsoft-decision-1-1', input = decisionBody(model)) => ({ requestId: 'fixture-decision', kind: 'decision', modelId: `github-copilot/${model}`, accountRef, input, extensions: { ofmCredentialRef: credentialRef } })
const LUNA = {
  model: 'gpt-6-luna',
  answers: [
    { type: 'choice', name: 'department', choice: 'billing', probabilities: [{ value: 'billing', probability: 0.99 }, { value: 'technical', probability: 0.01 }], confidence: 0.98 },
    { type: 'predicate', name: 'urgent', probability: 0.52 },
    { type: 'score', name: 'severity', score: 1.92, probabilities: [{ value: 0, label: '0', probability: 0.01 }, { value: 1, label: '1', probability: 0.06 }, { value: 2, label: '2', probability: 0.93 }], confidence: 0.88 },
  ],
  usage: { input_tokens: 404, output_tokens: 0, total_tokens: 404 },
}
function decisionPorts({ onDecision, onRefresh } = {}) {
  const calls = { bootstrap: [], refresh: 0, withCredential: 0 }
  let current = { secrets: { githubToken: 'mock-github-oauth', copilotToken: 'mock-copilot-token', githubDomain: 'github.com' } }
  return {
    calls,
    authPorts: {
      async withCredential(_ref, callback) { calls.withCredential++; return callback({ credential: current }) },
      async refreshAccount() {
        calls.refresh++
        if (onRefresh) return onRefresh()
        current = { secrets: { ...current.secrets, copilotToken: 'mock-new-token' } }
        return { revision: 2, credential: { id: credentialRef.id, revision: 2 } }
      },
      async bootstrapJson(raw, options) { calls.bootstrap.push({ raw, options }); return onDecision(raw, options, calls.bootstrap.length) },
    },
  }
}

test('Copilot manifest satisfies ManifestV3 with its distinct extension provider identity', () => {
  assert.doesNotThrow(() => assertContract('ManifestV3', manifest))
  assert.deepEqual([manifest.id, manifest.version, manifest.kind], ['copilot', '0.1.1', 'provider'])
  assert.deepEqual([PACKAGE_ID, PROVIDER_ID, VERSION], [manifest.id, manifest.contributes.providers[0].id, manifest.version])
  assert.deepEqual(manifest.contributes.providers[0].operationKinds, ['chat', 'responses', 'decision'])
  assert.equal(manifest.contributes.providers[0].evidence.version, '0.2.0')
})

for (const [field, value] of [['packageId', 'other-package'], ['version', '0.0.0'], ['contract', 'invalid-contract']]) {
  test(`Copilot factory rejects an incorrect ${field} with an explicit code`, async () => {
    await assert.rejects(createPlugin({ ...identity, [field]: value }), { code: 'COPILOT_FACTORY_IDENTITY_MISMATCH' })
  })
}

test('Copilot describe and host descriptor match manifest providers and dynamic models', async t => {
  const plugin = await createPlugin(identity), host = createCopilotHostServices()
  t.after(() => host.close())
  const result = plugin.providers['github-copilot'].describe()
  assert.doesNotThrow(() => assertContract('DescribeResult', result))
  assert.deepEqual([result.packageId, result.version], [manifest.id, manifest.version])
  assert.deepEqual(result.providers, manifest.contributes.providers)
  assert.deepEqual(result.contributes.providers, manifest.contributes.providers)
  assert.deepEqual(host.providerDescriptor, manifest.contributes.providers[0])
  assert.deepEqual(result.providers[0].models, [])
  assert.deepEqual(host.operations.kinds, ['decision'])
})

for (const kind of ['chat', 'responses']) {
  test(`Copilot ${kind} request.prepare fixes endpoint, body and private token bindings`, async t => {
    const plugin = await createPlugin(identity), host = createCopilotHostServices()
    t.after(() => host.close())
    const input = request(kind, { stream: true })
    const prepared = plugin.providers['github-copilot']['request.prepare'](input, context())
    assert.doesNotThrow(() => assertContract('PreparedRequest', prepared))
    assert.deepEqual(prepared, { requestId: 'fixture-request', transport: 'sse', url: `https://api.githubcopilot.com/${kind === 'responses' ? 'responses' : 'chat/completions'}`, method: 'POST', headers: { ...HEADERS, 'content-type': 'application/json', accept: 'text/event-stream', 'openai-intent': 'conversation-edits', 'x-initiator': 'user' }, body: { ...input.input, model: 'live-model' }, credentialRef, responseProtocol: kind === 'responses' ? 'openai-responses' : 'openai-chat' })
    assert.deepEqual(host.credentialBindings, binding)
    assert.deepEqual(host.requestProfiles[kind].credentialBindings, binding)
    assert.equal(host.requestProfiles[kind].origin + host.requestProfiles[kind].path, prepared.url)
    assert.equal(host.requestProfiles[kind].method, prepared.method)
    assert.equal(prepared.headers.authorization, undefined)
    assert.equal(input.input.model, undefined)
  })
}

test('Copilot non-stream chat retains the shared JSON response protocol', () => {
  const prepared = prepareRequest(request('chat', { stream: false }), context())
  assert.equal(prepared.transport, 'http')
  assert.equal(prepared.headers.accept, 'application/json')
  assert.equal(prepared.responseProtocol, 'openai-chat')
})

for (const [field, value] of [['url', 'https://evil.invalid'], ['headers', { authorization: 'forged' }], ['apiKey', 'forged']]) {
  test(`Copilot rejects ${field} parameter injection for both declared operations`, () => {
    for (const kind of ['chat', 'responses']) assert.throws(() => prepareRequest(request(kind, { [field]: value }), context()), { code: 'COPILOT_PARAMETER_UNVERIFIED' })
  })
}

test('Copilot rejects invalid model identifiers', () => {
  assert.throws(() => prepareRequest({ ...request(), modelId: 'bad model' }, context()), { code: 'COPILOT_MODEL_REQUIRED' })
})

test('Copilot models.list exposes service-supplied models compatible with manifest operations', async t => {
  const host = createCopilotHostServices()
  t.after(() => host.close())
  const ctx = context(), calls = []
  ctx.transport = { async requestJson(plan, options) { calls.push({ plan, options }); return { status: 200, data: { data: [{ id: 'live-model', supported_endpoints: ['/chat/completions', '/responses'], capabilities: { supports: { tool_calls: true }, limits: { max_context_window_tokens: 32000, max_output_tokens: 4000 } } }, { id: 'hidden', model_picker_enabled: false }] } } } }
  const rows = await host.services.read.methods['models.list']({ accountRef }, ctx)
  assert.equal(calls.length, 1)
  assert.deepEqual([calls[0].plan.url, calls[0].plan.method], ['https://api.githubcopilot.com/models', 'GET'])
  assert.deepEqual(calls[0].plan.credentialRef, credentialRef)
  assert.equal(calls[0].options.signal, ctx.signal)
  assert.deepEqual(rows.map(row => row.id), ['github-copilot/live-model', 'github-copilot/microsoft-decision-1-1', 'github-copilot/gpt-6-luna-decisions'])
  assert.doesNotThrow(() => assertContract('ModelDescriptor', rows[0]))
  for (const row of rows) assert.doesNotThrow(() => assertContract('ModelDescriptor', row))
  assert.equal(rows[0].providerId, manifest.contributes.providers[0].id)
  assert.deepEqual(rows[0].operationKinds, ['chat', 'responses'])
  assert.deepEqual(manifest.contributes.providers[0].operationKinds, ['chat', 'responses', 'decision'])
  assert.deepEqual(rows[0].accountRef, accountRef)
  assert.deepEqual([rows[0].contextWindow, rows[0].maxOutput], [32000, 4000])
  assert.deepEqual(rows.slice(1).map(row => row.operationKinds), [['decision'], ['decision']])
  assert.deepEqual(rows.slice(1).map(row => row.extensions.decides), [true, true])
  assert.deepEqual(rows.slice(1).map(row => row.extensions.copilotDecisionWire), ['systemone', 'openai'])
})

test('Copilot usage.read retains fractional credit quotas and uses the GitHub OAuth binding', async t => {
  const host = createCopilotHostServices({ clock: () => 100 })
  t.after(() => host.close())
  const ctx = context()
  ctx.transport = { async requestJson(plan, options) {
    assert.deepEqual([plan.url, plan.method], ['https://api.github.com/copilot_internal/user', 'GET'])
    assert.deepEqual(plan.credentialRef, credentialRef)
    assert.equal(options.signal, ctx.signal)
    return { copilot_plan: 'business', quota_snapshots: { premium_interactions: { entitlement: '300', quota_remaining: '12.75', token_based_billing: true } } }
  } }
  const usage = await host.services.read.methods['usage.read']({ accountRef }, ctx)
  assert.doesNotThrow(() => assertContract('UsageSnapshot', usage))
  assert.deepEqual([usage.state, usage.fetchedAt, usage.plan], ['known', 100, 'business'])
  assert.deepEqual(usage.accountRef, accountRef)
  assert.deepEqual([usage.windows[0].used, usage.windows[0].remaining, usage.credits], [287.25, 12.75, 12.75])
  assert.deepEqual(host.requestProfiles.usage.credentialBindings, [{ target: 'header', name: 'authorization', secret: 'githubToken', prefix: 'token ' }])
})

test('Copilot upstream 401 becomes a non-retryable typed usage error', async t => {
  const host = createCopilotHostServices({ clock: () => 100 })
  t.after(() => host.close())
  const usage = await host.services.read.methods['usage.read']({ accountRef }, { ...context(), transport: { requestJson: async () => ({ status: 401 }) } })
  assert.equal(usage.state, 'error')
  assert.equal(usage.error.code, 'COPILOT_GITHUB_OAUTH_EXPIRED')
  assert.equal(usage.error.retryable, false)
})

test('Copilot missing host ports fail explicitly at the corresponding operation', async t => {
  const host = createCopilotHostServices()
  t.after(() => host.close())
  await assert.rejects(host.adapter.begin({ method: { id: 'device-code' }, transactionId: 'fixture-auth', nonce: 'fixture-nonce-123456', input: {}, signal: context().signal }), { code: 'COPILOT_BOOTSTRAP_PORT_REQUIRED' })
  await assert.rejects(host.services.read.methods['models.list']({ accountRef }, context()), { code: 'COPILOT_TRANSPORT_REQUIRED' })
  await assert.rejects(host.services.read.methods['usage.read']({ accountRef }, context()), { code: 'COPILOT_TRANSPORT_REQUIRED' })
  await assert.rejects(host.services.beforeRequest({ accountRef }, context()), { code: 'COPILOT_REFRESH_PORT_REQUIRED' })
})

test('Copilot AbortSignal cancels prepare and usage reads before transport', async t => {
  const controller = new AbortController()
  controller.abort()
  const host = createCopilotHostServices()
  t.after(() => host.close())
  let calls = 0
  const ctx = { ...context(), signal: controller.signal, transport: { async requestJson() { calls++; return {} } } }
  assert.throws(() => prepareRequest(request(), ctx), { code: 'COPILOT_CANCELLED' })
  await assert.rejects(host.services.read.methods['usage.read']({ accountRef }, ctx), { code: 'COPILOT_CANCELLED' })
  assert.equal(calls, 0)
})

test('Copilot model list keeps the account last read on failure, never borrows another account, and still surfaces 401 (#1642)', async t => {
  const host = createCopilotHostServices(), ctx = context(), otherAccount = { ...accountRef, accountId: 'other' }, otherCtx = { ...context(), accountRef: otherAccount }
  t.after(() => host.close())
  let failStatus = 0, requests = 0
  const transport = { async requestJson() { requests++; if (failStatus) throw { status: failStatus }; return { data: [{ id: 'live-model', supported_endpoints: ['/chat/completions'] }] } } }
  ctx.transport = transport
  const first = await host.services.read.methods['models.list']({ accountRef }, ctx)
  failStatus = 503
  const stale = await host.services.read.methods['models.list']({ accountRef }, ctx)
  assert.deepEqual(stale, first)
  assert.equal(requests, 2)
  otherCtx.transport = transport
  await assert.rejects(host.services.read.methods['models.list']({ accountRef: otherAccount }, otherCtx), error => error.status === 503)
  failStatus = 401
  await assert.rejects(host.services.read.methods['models.list']({ accountRef }, ctx), error => error.status === 401)
})

test('Copilot microsoft-decision-1-1 passes System One through with client headers only and maps to OFM typed answers', async t => {
  const port = decisionPorts({ onDecision: async () => ({ model: 'microsoft-decision-1.1', answers: { urgent: { type: 'noul', noul: 0.93 } }, usage: { input_tokens: 100, output_tokens: 3 } }) })
  const host = createCopilotHostServices({ authPorts: port.authPorts })
  t.after(() => host.close())
  const input = decisionBody('microsoft-decision-1-1'), result = await host.operations.adapter.create(decisionRequest('microsoft-decision-1-1', input), context())
  assert.equal(result.state, 'succeeded')
  assert.equal(port.calls.bootstrap.length, 1)
  const call = port.calls.bootstrap[0]
  assert.equal(call.raw.url, 'https://api.githubcopilot.com/v1/systemone')
  assert.equal(call.raw.endpointId, 'systemone')
  assert.equal(call.raw.method, 'POST')
  assert.deepEqual(call.raw.headers, { ...HEADERS, 'content-type': 'application/json', accept: 'application/json' })
  assert.equal(call.raw.headers['x-initiator'], undefined)
  assert.equal(call.raw.headers['openai-intent'], undefined)
  assert.equal(call.raw.body.model, 'microsoft-decision-1-1')
  assert.deepEqual(call.raw.body.questions, input.questions)
  assert.equal(call.options.credential.secrets.copilotToken, 'mock-copilot-token')
  assert.deepEqual(call.options.credentialBindings, binding)
  assert.doesNotThrow(() => validateOutput('decision', result.output, input))
  assert.deepEqual(result.output.answers, [
    { id: 'department', type: 'choice', refusal: 'refused' },
    { id: 'urgent', type: 'boolean', value: true, probability: 0.93 },
    { id: 'severity', type: 'score', refusal: 'refused' },
  ])
})

test('Copilot gpt-6-luna-decisions translates System One to OpenAI Decisions and back into OFM typed answers', async t => {
  const port = decisionPorts({ onDecision: async () => LUNA })
  const host = createCopilotHostServices({ authPorts: port.authPorts })
  t.after(() => host.close())
  const input = decisionBody('gpt-6-luna-decisions'), result = await host.operations.adapter.create(decisionRequest('gpt-6-luna-decisions', input), context())
  const call = port.calls.bootstrap[0]
  assert.equal(call.raw.url, 'https://api.githubcopilot.com/v1/decisions')
  assert.equal(call.raw.endpointId, 'decisions')
  assert.equal(call.raw.body.model, 'gpt-6-luna-decisions')
  assert.equal(call.raw.body.input, input.state)
  assert.deepEqual(call.raw.body.questions.map(question => question.type), ['choice', 'predicate', 'score'])
  assert.equal(result.state, 'succeeded')
  assert.doesNotThrow(() => validateOutput('decision', result.output, input))
  assert.deepEqual(result.output.answers, [
    { id: 'department', type: 'choice', value: 'billing', probability: 0.98, probabilities: { billing: 0.99, technical: 0.01 } },
    { id: 'urgent', type: 'boolean', value: true, probability: 0.52 },
    { id: 'severity', type: 'score', value: 1.92, probability: 0.88, probabilities: { '0': 0.01, '1': 0.06, '2': 0.93 } },
  ])
  assert.deepEqual(result.output.usage, LUNA.usage)
})

test('Copilot decision 401 renews the short-lived token once and retries; a second 401 is not a sign-out', async t => {
  const port = decisionPorts({ onDecision: async (raw, options, attempt) => {
    assert.equal(options.credential.secrets.copilotToken, attempt === 1 ? 'mock-copilot-token' : 'mock-new-token')
    if (attempt === 1) throw { status: 401 }
    return { model: 'microsoft-decision-1.1', answers: { urgent: { type: 'noul', noul: 0.93 } } }
  } })
  const host = createCopilotHostServices({ authPorts: port.authPorts })
  t.after(() => host.close())
  const result = await host.operations.adapter.create(decisionRequest(), context())
  assert.equal(result.state, 'succeeded')
  assert.equal(port.calls.bootstrap.length, 2)
  assert.equal(port.calls.refresh, 1)

  const alwaysRefused = decisionPorts({ onDecision: async () => { throw { status: 401 } } })
  const host2 = createCopilotHostServices({ authPorts: alwaysRefused.authPorts })
  t.after(() => host2.close())
  await assert.rejects(host2.operations.adapter.create(decisionRequest(), context()), error => error.code === 'COPILOT_DECISION_UNAUTHORIZED' && error.status === 401 && error.code !== 'COPILOT_GITHUB_OAUTH_EXPIRED')
  assert.equal(alwaysRefused.calls.bootstrap.length, 2)
  assert.equal(alwaysRefused.calls.refresh, 1)
})

test('Copilot decision renewal failure from the token exchange keeps the sign-in expiry code', async t => {
  const port = decisionPorts({ onDecision: async () => { throw { status: 401 } }, onRefresh: async () => { throw { code: 'COPILOT_GITHUB_OAUTH_EXPIRED', status: 401 } } })
  const host = createCopilotHostServices({ authPorts: port.authPorts })
  t.after(() => host.close())
  await assert.rejects(host.operations.adapter.create(decisionRequest(), context()), { code: 'COPILOT_GITHUB_OAUTH_EXPIRED' })
  assert.equal(port.calls.bootstrap.length, 1)
  assert.equal(port.calls.refresh, 1)
})

test('Copilot decision rejects unknown models and malformed questions before asking GitHub', async t => {
  const port = decisionPorts({ onDecision: async () => { throw new Error('must not be called') } })
  const host = createCopilotHostServices({ authPorts: port.authPorts })
  t.after(() => host.close())
  await assert.rejects(host.operations.adapter.create({ ...decisionRequest(), modelId: 'github-copilot/gpt-5', input: { ...decisionBody(), model: 'gpt-5' } }, context()), { code: 'COPILOT_DECISION_MODEL_UNKNOWN' })
  await assert.rejects(host.operations.adapter.create({ ...decisionRequest(), input: { ...decisionBody(), questions: { q: { type: 'box' } } } }, context()), { code: 'COPILOT_DECISION_BODY_INVALID' })
  assert.equal(port.calls.bootstrap.length, 0)
})

test('Copilot decision can use the scoped requestJson port and renews with the returned credential revision', async t => {
  let refreshes = 0
  const host = createCopilotHostServices({ authPorts: { refreshAccount: async () => { refreshes++; return { revision: 2, credential: { id: credentialRef.id, revision: 2 } } } } })
  t.after(() => host.close())
  const plans = []
  const ctx = { ...context(), requestJson: async plan => {
    plans.push(plan)
    if (plans.length === 1) throw { status: 401 }
    return { model: 'microsoft-decision-1.1', answers: { urgent: { type: 'noul', noul: 0.93 } } }
  } }
  const result = await host.operations.adapter.create(decisionRequest(), ctx)
  assert.equal(result.state, 'succeeded')
  assert.equal(refreshes, 1)
  assert.equal(plans.length, 2)
  assert.deepEqual(plans[0].credentialRef, credentialRef)
  assert.deepEqual(plans[1].credentialRef, { id: credentialRef.id, revision: 2 })
})
