import test from 'node:test'
import assert from 'node:assert/strict'
import { assertContract } from '../../../sdk/index.mjs'
import { ID, PROVIDER, API, BASE, VERSION, descriptor, modelsOf, usageOf, subscriptionOf, normalizeChat, responsesInput, responsesBody, prepareRequest } from '../protocol.mjs'
import { createCommandCodeHostServices } from '../host.mjs'
import { breakRefLoops, googleSchema } from '../compatibility.mjs'

const accountRef = { packageId: ID, providerId: PROVIDER, accountId: 'c13-fixture' }
const credentialRef = { id: 'c13-private', revision: 1 }
const credential = { secrets: { apiKey: 'c13-secret-key', accountData: '{}' } }
const at = 1800000000000
const request = (modelId, kind = 'chat', input = { messages: [{ role: 'user', content: 'hello' }] }, extra = {}) => ({ requestId: 'c13-request', accountRef, kind, modelId: `${PROVIDER}/${modelId}`, input, ...extra })

test('commandcode 0.1.1 reports magpie evidence 0.1.36', () => {
  assert.equal(VERSION, '0.1.1')
  assert.equal(descriptor.evidence.version, '0.1.36')
  assert.equal(descriptor.evidence.source, 'npm:@magpie-community/opencode-commandcode-auth@0.1.36')
})

test('a model served on chat and Responses lists both kinds, also and servedWires (magpie 0.1.34)', () => {
  const catalog = { data: [
    { id: 'dual/model', supported_endpoints: ['/chat/completions', '/responses'], context_length: 1000 },
    { id: 'responses/only', supported_endpoints: ['/responses'] },
    { id: 'claude-sonnet-5', supported_endpoints: ['/messages'] },
  ] }
  const rows = modelsOf(catalog, accountRef, 'Pro', false, at)
  for (const row of rows) assertContract('ModelDescriptor', row)
  const dual = rows.find(row => row.upstreamId === 'dual/model')
  assert.equal(dual.wire, 'openai-chat')
  assert.deepEqual(dual.operationKinds, ['chat', 'responses'])
  assert.deepEqual(dual.extensions.servedWires, ['openai-chat', 'openai-responses'])
  assert.deepEqual(dual.extensions.also, ['openai-responses'])
  assert.equal(dual.source.version, '0.1.36')
  const only = rows.find(row => row.upstreamId === 'responses/only')
  assert.equal(only.wire, 'openai-responses')
  assert.deepEqual(only.extensions.servedWires, ['openai-responses'])
  assert.equal('also' in only.extensions, false)
  const claude = rows.find(row => row.upstreamId === 'claude-sonnet-5')
  assert.equal(claude.wire, 'anthropic-messages')
  assert.deepEqual(claude.operationKinds, ['chat', 'messages'])
  const go = modelsOf(catalog, accountRef, 'Go', false, at).find(row => row.upstreamId === 'dual/model')
  assert.equal(go.wire, 'commandcode-go')
  assert.deepEqual(go.extensions.servedWires, ['commandcode-go'])
  assert.equal('also' in go.extensions, false)
})

test('the monthly Credits window carries startsAt when the subscription says when its period began (magpie 0.1.36)', () => {
  const sub = subscriptionOf({ data: { planId: 'individual-pro', currentPeriodStart: 1799000000, currentPeriodEnd: 1900000000, cancelAtPeriodEnd: false } })
  assert.equal(sub.since, 1799000000000)
  const out = usageOf({ credits: { monthlyCredits: 20, purchasedCredits: 2, freeCredits: 3 } }, sub, accountRef, at)
  assertContract('UsageSnapshot', out)
  const monthly = out.windows.find(row => row.id === 'monthly')
  assert.equal(monthly.startsAt, 1799000000000)
  assert.equal(monthly.resetsAt, 1900000000000)
  const noStart = usageOf({ credits: { monthlyCredits: 20 } }, subscriptionOf({ data: { planId: 'individual-pro', currentPeriodEnd: 1900000000 } }), accountRef, at)
  assert.equal('startsAt' in noStart.windows.find(row => row.id === 'monthly'), false)
})

test('prepareRequest picks the wire a request needs from servedWires (magpie 0.1.34)', () => {
  const meta = { commandcodePlan: 'Pro', wire: 'openai-chat', servedWires: ['openai-chat', 'openai-responses'] }
  const ctx = { accountRef }
  const chat = prepareRequest({ ...request('dual/model', 'chat'), extensions: { ofmModelMetadata: meta, ofmCredentialRef: credentialRef } }, ctx)
  assert.equal(chat.url, BASE + '/chat/completions')
  assert.equal(chat.responseProtocol, 'openai-chat')
  const responses = prepareRequest({ ...request('dual/model', 'responses', { model: 'dual/model', input: [{ role: 'user', content: 'hi' }] }), extensions: { ofmModelMetadata: meta, ofmCredentialRef: credentialRef } }, ctx)
  assert.equal(responses.url, BASE + '/responses')
  assert.equal(responses.responseProtocol, 'openai-responses')
  assert.deepEqual(responses.body.input, [{ role: 'user', content: 'hi' }])
  assert.equal(responses.body.stream, true)
  const translated = prepareRequest({ ...request('responses/only', 'chat'), extensions: { ofmModelMetadata: { commandcodePlan: 'Pro', wire: 'openai-responses', servedWires: ['openai-responses'] } } }, ctx)
  assert.equal(translated.url, BASE + '/responses')
  assert.equal(translated.responseProtocol, 'openai-responses')
  assert.equal(translated.body.input[0].role, 'user')
  assert.throws(() => prepareRequest({ ...request('dual/model', 'messages', { messages: [{ role: 'user', content: 'hi' }] }), extensions: { ofmModelMetadata: meta } }, ctx), /COMMANDCODE_MODEL_PROTOCOL_UNSUPPORTED/)
})

test('Go chat goes to /v1/generate and the session hint rides on prepared headers', () => {
  const go = prepareRequest({ ...request('deepseek/deepseek-v4-pro', 'chat', { messages: [{ role: 'user', content: 'hi' }] }, { sessionId: 'conversation-one' }), extensions: { ofmModelMetadata: { commandcodePlan: 'Go' } } }, { accountRef })
  assert.equal(go.url, API + '/v1/generate')
  assert.equal(go.headers['x-ofm-commandcode-session'], 'conversation-one')
  const plain = prepareRequest({ ...request('dual/model', 'chat'), extensions: { ofmModelMetadata: { commandcodePlan: 'Pro', wire: 'openai-chat', servedWires: ['openai-chat'] } } }, { accountRef })
  assert.equal(plain.headers, undefined)
})

test('Responses effort off reaches THINK_OFF models and MUSE drops tools when tool_choice is none (magpie 0.1.32/0.1.34)', () => {
  const tools = [{ type: 'function', function: { name: 'lookup', parameters: { type: 'object' } } }]
  const chat = normalizeChat({ messages: [{ role: 'user', content: 'hi' }], tools, tool_choice: 'none', reasoning_effort: 'none' }, 'deepseek/deepseek-v4-pro')
  assert.deepEqual(responsesInput(chat).reasoning, { effort: 'off' })
  const other = normalizeChat({ messages: [{ role: 'user', content: 'hi' }], tools, tool_choice: 'none', reasoning_effort: 'none' }, 'gpt-5.4')
  assert.equal('reasoning' in responsesInput(other), false)
  const muse = responsesInput(normalizeChat({ messages: [{ role: 'user', content: 'hi' }], tools, tool_choice: 'none' }, 'meta/muse-spark-1.2-contributor'))
  assert.equal('tools' in muse, false)
  assert.equal(muse.tool_choice, 'none')
  assert.equal(muse.input.length, 1)
  const kept = responsesInput(normalizeChat({ messages: [{ role: 'user', content: 'hi' }], tools, tool_choice: 'auto' }, 'meta/muse-spark-1.2-contributor'))
  assert.equal(kept.tools.length, 1)
  const native = responsesBody({ model: 'meta/muse-spark-1.2-contributor', tool_choice: 'none', tools, input: [{ role: 'user', content: 'hi' }], reasoning: { effort: 'none' } })
  assert.equal('tools' in native, false)
  assert.equal('effort' in native.reasoning, false)
  assert.deepEqual(native.input, [{ role: 'user', content: 'hi' }])
  const nativeThink = responsesBody({ model: 'deepseek/deepseek-v4-pro', reasoning: { effort: 'none', summary: 'auto' } })
  assert.deepEqual(nativeThink.reasoning, { effort: 'off', summary: 'auto' })
})

test('the host signer derives a stable v4 CommandCode-Session-Id per account and conversation and strips the hint', async () => {
  const host = createCommandCodeHostServices({ clock: () => at })
  const sign = (draft, cred = credential) => host.signers['commandcode-key']({ method: 'POST', body: '{}', ...draft }, { credential: cred, accountRef })
  const paths = Object.fromEntries(Object.entries(host.requestProfiles).map(([id, row]) => [id, row.path]))
  assert.equal(paths['commandcode.whoami'], '/v1/whoami')
  assert.equal(paths['commandcode.subscription'], '/v1/billing/subscriptions')
  assert.equal(paths['commandcode.credits'], '/v1/billing/credits')
  assert.equal(paths['commandcode.go'], '/v1/generate')
  const hint = { 'x-ofm-commandcode-session': 'conversation-one' }
  const a = sign({ url: BASE + '/chat/completions', headers: hint })
  const b = sign({ url: BASE + '/chat/completions', headers: hint })
  const v4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/
  assert.match(a.headers['commandcode-session-id'], v4)
  assert.equal(a.headers['commandcode-session-id'], b.headers['commandcode-session-id'])
  assert.equal('x-ofm-commandcode-session' in a.headers, false)
  const other = sign({ url: BASE + '/chat/completions', headers: hint }, { secrets: { apiKey: 'other-account-key', accountData: '{}' } })
  assert.notEqual(other.headers['commandcode-session-id'], a.headers['commandcode-session-id'])
  const otherConv = sign({ url: BASE + '/chat/completions', headers: { 'x-ofm-commandcode-session': 'conversation-two' } })
  assert.notEqual(otherConv.headers['commandcode-session-id'], a.headers['commandcode-session-id'])
  const go = sign({ url: API + '/v1/generate', headers: hint })
  assert.equal(go.headers['x-session-id'], a.headers['commandcode-session-id'])
  assert.equal(go.headers['x-command-code-version'], '1.96.1')
  assert.equal(go.headers['x-cli-surface'], 'cli')
  assert.equal('x-ofm-commandcode-session' in go.headers, false)
  const noHint = sign({ url: BASE + '/responses', headers: {} })
  const noHintAgain = sign({ url: BASE + '/responses', headers: {} })
  assert.match(noHint.headers['commandcode-session-id'], v4)
  assert.equal(noHint.headers['commandcode-session-id'], noHintAgain.headers['commandcode-session-id'])
  const otherNoHint = sign({ url: BASE + '/responses', headers: {} }, { secrets: { apiKey: 'other-account-key', accountData: '{}' } })
  assert.notEqual(otherNoHint.headers['commandcode-session-id'], noHint.headers['commandcode-session-id'])
  const own = sign({ url: BASE + '/messages', headers: { 'commandcode-session-id': 'caller-session-123' } })
  assert.equal(own.headers['commandcode-session-id'], 'caller-session-123')
  const whoami = sign({ url: API + '/v1/whoami', method: 'GET', body: undefined, headers: hint })
  assert.equal('commandcode-session-id' in whoami.headers, false)
  assert.equal('x-ofm-commandcode-session' in whoami.headers, false)
  await host.close()
})

test('Google schemas break $ref loops through required fields without changing the caller schema (magpie 0.1.30)', () => {
  const schema = { type: 'object', $defs: { node: { type: 'object', required: ['next'], properties: { next: { $ref: '#/$defs/node' } } } }, properties: { root: { $ref: '#/$defs/node' } } }
  const out = googleSchema(schema)
  assert.notEqual(out, schema)
  assert.deepEqual(schema.$defs.node.required, ['next'])
  assert.equal(out.$defs.node.required, undefined)
  assert.equal(out.properties.root.$ref, '#/$defs/node')
  const plain = { type: 'object', properties: { a: { type: 'string' } } }
  assert.equal(breakRefLoops(plain).changed, false)
  assert.equal(breakRefLoops(plain).schema, plain)
})

test('host execute routes a Responses request natively for a model listed on chat and Responses', async t => {
  const calls = []
  const sub = { success: true, data: { planId: 'individual-pro', currentPeriodStart: 1799000000, currentPeriodEnd: 1900000000, cancelAtPeriodEnd: false } }
  const catalog = { data: [{ id: 'dual/model', supported_endpoints: ['/chat/completions', '/responses'], context_length: 1000 }] }
  const host = createCommandCodeHostServices({ clock: () => at, authPorts: { withCredential: async (_ref, op) => op({ credential }) } })
  t.after(() => host.close())
  const ctx = { accountRef, credentialRef, expectedRevision: 1, artifactDigest: 'a'.repeat(64), transport: {
    async requestJson(draft) { calls.push(draft); return draft.url.endsWith('/subscriptions') ? sub : draft.url.endsWith('/credits') ? { credits: { monthlyCredits: 20 } } : catalog },
    async requestStream(draft) { calls.push(draft); const body = (async function* () { yield Buffer.from('data: {"type":"response.output_text.delta","delta":"native"}\n\ndata: {"type":"response.completed","response":{"usage":{"input_tokens":1,"output_tokens":1}}}\n\n') })(); return { status: 200, headers: {}, body, completion: Promise.resolve(), async cancel() {} } },
  } }
  const events = await Array.fromAsync(host.services.execute({ requestId: 'r1', accountRef, kind: 'responses', modelId: `${PROVIDER}/dual/model`, input: { model: 'dual/model', input: [{ role: 'user', content: 'hi' }] }, sessionId: 'conv-native' }, ctx))
  assert.equal(events.at(-1).type, 'finish')
  const sent = calls.at(-1)
  assert.equal(sent.url, BASE + '/responses')
  assert.equal(sent.body.stream, true)
  assert.equal(sent.headers['x-ofm-commandcode-session'], 'conv-native')
})
