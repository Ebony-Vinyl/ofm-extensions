import test, { after } from 'node:test'
import strictAssert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { assertContract } from '../../../../dsh-our-free-model/packages/plugin-sdk/src/index.mjs'
import { createPlugin } from '../main.mjs'
import { createFactoryHostServices } from '../host.mjs'
import { ID, VERSION, API, EU, modelsOf, prepareRequest } from '../protocol.mjs'

let assertionCalls = 0
const assert = new Proxy(strictAssert, { get(target, key) {
  const value = target[key]
  return typeof value === 'function' ? (...args) => { assertionCalls++; return value(...args) } : value
} })
after(() => console.log(`contractAssertions ${assertionCalls}`))
const contract = (name, value) => assert.doesNotThrow(() => assertContract(name, value))
const manifest = JSON.parse(readFileSync(new URL('../ofm-plugin.json', import.meta.url), 'utf8'))
const factoryContext = { contract: 'ofm-native-mechanism/1', packageId: ID, version: VERSION }
const accountRef = { packageId: ID, providerId: ID, accountId: 'fixture' }
const credentialRef = { id: 'fixture-credential', revision: 1 }, signal = new AbortController().signal
const callContext = { accountRef, credentialRef, expectedRevision: 1, signal }
const now = Date.UTC(2026, 10, 28)
const billing = { limits: { standard: { fiveHour: { usedPercent: 25, windowEnd: '2026-12-01T00:00:00Z' }, monthly: {} }, core: { weekly: { usedPercent: 50 } } }, extraUsageAllowed: true, extraUsageBalanceCents: 1234 }
const request = (modelId = 'claude-sonnet-5', input = { messages: [{ role: 'user', content: 'hello' }] }, requestId = 'fixture-request') => ({
  requestId, accountRef, kind: 'chat', modelId, sessionId: 'fixture-session', input,
  extensions: { ofmCredentialRef: credentialRef, ofmModelMetadata: { factoryOrigin: API } },
})
function harness(t) {
  const calls = [], credential = { secrets: { authKind: 'api-key', accessToken: 'fk-fixture-private', apiOrigin: API, inferenceOrigin: API }, expiresAt: now + 3600000 }
  let host
  host = createFactoryHostServices({ clock: () => now, authPorts: {
    async withCredential(ref, operation, options) {
      assert.deepEqual(ref, accountRef); assert.equal(options.expectedRevision, 1)
      return operation({ credential, signal: options.signal })
    },
    async bootstrapJson(plan, options) {
      calls.push({ plan, options })
      if (host.requestProfiles[plan.endpointId]?.path === '/api/billing/limits') return structuredClone(billing)
      throw new Error('Unexpected fixture endpoint: ' + plan.endpointId)
    },
  } })
  t.after(() => host.close())
  return { host, calls, credential, sign(input) {
    const plan = prepareRequest(input, callContext)
    return host.signers['factory-api']({ url: plan.url, method: plan.method, body: Buffer.from(JSON.stringify(plan.body)) }, { credential, signal })
  } }
}
async function* chunks(text) {
  const bytes = Buffer.from(text)
  for (let i = 0; i < bytes.length; i += 13) yield bytes.subarray(i, i + 13)
}
async function transform(host, text, options = {}) {
  let output = ''
  for await (const chunk of host.responseTransforms['factory-compat'](chunks(text), { requestId: 'fixture-request', responseProtocol: 'anthropic-messages', signal, ...options })) output += Buffer.from(chunk)
  return output
}

test('manifest satisfies ManifestV3 and the exact package identity', () => {
  contract('ManifestV3', manifest)
  assert.equal(manifest.id, 'factory'); assert.equal(manifest.version, '0.1.0'); assert.equal(manifest.kind, 'provider')
  assert.equal(ID, manifest.id); assert.equal(VERSION, manifest.version)
})
test('createPlugin registers exactly the manifest providers and settings page', async () => {
  const plugin = await createPlugin(factoryContext)
  assert.deepEqual(Object.keys(plugin.providers), manifest.contributes.providers.map(row => row.id))
  assert.deepEqual(Object.keys(plugin.pages), manifest.contributes.pages.map(row => row.id))
  assert.equal(typeof plugin.providers.factory['request.prepare'], 'function')
})
test('createPlugin rejects an incorrect packageId with FACTORY_FACTORY_SCOPE', async () => {
  await assert.rejects(createPlugin({ ...factoryContext, packageId: 'other' }), { message: 'FACTORY_FACTORY_SCOPE' })
})
test('createPlugin rejects an incorrect version with FACTORY_FACTORY_SCOPE', async () => {
  await assert.rejects(createPlugin({ ...factoryContext, version: '9.9.9' }), { message: 'FACTORY_FACTORY_SCOPE' })
})
test('createPlugin rejects an incorrect contract with FACTORY_FACTORY_SCOPE', async () => {
  await assert.rejects(createPlugin({ ...factoryContext, contract: 'invalid' }), { message: 'FACTORY_FACTORY_SCOPE' })
})
test('provider registrations match the manifest and optional describe results satisfy DescribeResult', async () => {
  const plugin = await createPlugin(factoryContext)
  assert.deepEqual(Object.keys(plugin.providers), manifest.contributes.providers.map(row => row.id))
  for (const provider of manifest.contributes.providers) {
    const registration = plugin.providers[provider.id]
    if (typeof registration.describe === 'function') {
      contract('DescribeResult', await registration.describe({}, callContext))
    }
  }
})
test('request.prepare preserves native body and fixes URL, method and credential reference', async () => {
  const plugin = await createPlugin(factoryContext)
  const input = { ...request(), kind: 'messages', input: { messages: [{ role: 'user', content: [{ type: 'text', text: 'hello' }] }], max_tokens: 123 } }, before = structuredClone(input)
  const plan = await plugin.providers.factory['request.prepare'](input, callContext)
  contract('PreparedRequest', plan); assert.equal(plan.url, API + '/api/llm/a/v1/messages'); assert.equal(plan.method, 'POST')
  assert.equal(plan.transport, 'sse'); assert.equal(plan.responseProtocol, 'anthropic-messages'); assert.deepEqual(plan.credentialRef, credentialRef)
  assert.deepEqual(plan.body, { ofmRequestId: 'fixture-request', ofmSessionId: 'fixture-session', ofmSubagentId: '', request: { ...input.input, model: 'claude-sonnet-5', stream: true } })
  assert.deepEqual(input, before)
})
test('four model families and regional metadata select the exact native routes', () => {
  for (const [model, wire, path] of [
    ['claude-sonnet-5', 'anthropic-messages', '/api/llm/a/v1/messages'],
    ['gpt-6.2-astra', 'openai-responses', '/api/llm/o/v1/responses'],
    ['glm-5.3', 'openai-chat', '/api/llm/o/v1/chat/completions'],
    ['gemini-4-neon', 'gemini', '/api/llm/g/v1/generate'],
  ]) {
    const input = request(model); input.extensions.ofmModelMetadata.factoryOrigin = EU
    const plan = prepareRequest(input, callContext)
    contract('PreparedRequest', plan); assert.equal(plan.url, EU + path); assert.equal(plan.responseProtocol, wire); assert.equal(plan.body.request.model, model)
  }
})
test('injection, unknown models, protocol mismatches and foreign accounts are refused', () => {
  for (const key of ['url', 'headers', 'apiKey', 'accessToken', 'ofmRequestId']) assert.throws(() => prepareRequest(request('claude-sonnet-5', { messages: [], [key]: 'injected' }), callContext), { code: 'FACTORY_PARAMETER_DENIED' })
  assert.throws(() => prepareRequest(request('not-in-registry'), callContext), { code: 'FACTORY_REQUEST_INVALID' })
  assert.throws(() => prepareRequest({ ...request('glm-5.3'), kind: 'messages' }, callContext), { code: 'FACTORY_NATIVE_PROTOCOL_MISMATCH' })
  assert.throws(() => prepareRequest(request(), { ...callContext, accountRef: { ...accountRef, accountId: 'other' } }), { code: 'FACTORY_ACCOUNT_SCOPE_MISMATCH' })
})
test('credential bindings defer to a trusted signer that refuses other account origins', t => {
  const h = harness(t), signed = h.sign(request('glm-5.3'))
  assert.deepEqual(h.host.credentialBindings, []); assert.equal(h.host.requestProfiles['factory.inference.0.2'].signerId, 'factory-api')
  assert.equal(signed.headers.authorization, 'Bearer fk-fixture-private'); assert.equal(signed.headers['x-factory-org-id'], undefined)
  assert.doesNotMatch(String(signed.body), /fk-fixture-private|ofmRequestId|ofmSessionId/)
  assert.throws(() => h.host.signers['factory-api']({ url: EU + '/api/llm/a/v1/messages', method: 'POST' }, { credential: h.credential }), { code: 'FACTORY_SIGNER_SCOPE_DENIED' })
})
test('models.list is account scoped and preserves the compiled catalog with no entitlement claims', async t => {
  const { host } = harness(t), rows = await host.services.read.methods['models.list']({}, callContext)
  assert.ok(rows.length > 50); assert.deepEqual(rows, modelsOf(accountRef, API, now))
  const provider = manifest.contributes.providers[0]
  for (const row of rows) {
    contract('ModelDescriptor', row); assert.equal(row.providerId, provider.id); assert.deepEqual(row.accountRef, accountRef)
    assert.ok(row.operationKinds.every(kind => provider.operationKinds.includes(kind)))
    assert.match(row.extensions.catalogSource, /not live entitlement/)
  }
})
test('usage.read maps observed billing percentages, USD and unknown counts', async t => {
  const { host, calls } = harness(t), usage = await host.services.read.methods['usage.read']({}, callContext)
  contract('UsageSnapshot', usage)
  assert.equal(usage.windows.find(row => row.id === 'standard-fiveHour').remaining, 75)
  assert.equal(usage.windows.find(row => row.id === 'standard-monthly').state, 'unknown')
  assert.equal(usage.windows.find(row => row.id === 'extra-usage').remaining, 12.34)
  assert.equal(usage.calls, null); assert.equal(calls.length, 1)
})
test('fragmented native SSE restores aliased tool names and wrapped arguments', async t => {
  const h = harness(t), input = request('claude-sonnet-5', { messages: [{ role: 'user', content: 'use tool' }], tools: [{ type: 'function', function: { name: 'bash', parameters: { oneOf: [{ type: 'object', properties: { cmd: { type: 'string' } } }] } } }] })
  const signed = h.sign(input), tool = JSON.parse(signed.body).tools[0]
  assert.notEqual(tool.name, 'bash'); assert.ok(tool.input_schema.properties.arguments.oneOf)
  const frames = [
    { type: 'content_block_start', index: 0, content_block: { type: 'tool_use', id: 'call', name: tool.name, input: {} } },
    { type: 'content_block_delta', index: 0, delta: { type: 'input_json_delta', partial_json: JSON.stringify({ arguments: { cmd: 'pwd' } }) } },
    { type: 'content_block_stop', index: 0 },
  ].map(value => `event: ${value.type}\ndata: ${JSON.stringify(value)}\n\n`).join('')
  const output = await transform(h.host, frames)
  assert.match(output, /"name":"bash"/); assert.match(output, /pwd/); assert.doesNotMatch(output, /\"arguments\"/)
  assert.doesNotThrow(() => h.sign(input))
})
test('native error events and trusted HTTP failure classification remain visible', async t => {
  const { host } = harness(t), error = { type: 'error', error: { type: 'overloaded_error', message: 'retry' } }
  const output = await transform(host, `event: error\ndata: ${JSON.stringify(error)}\n\n`)
  assert.match(output, /overloaded_error/)
  const failure = host.onHttpFailure({ status: 403, diagnostic: { code: 'content_policy_rejected' } })
  assert.equal(failure.code, 'FACTORY_CONTENT_POLICY'); assert.equal(failure.details.status, 403)
})
test('AbortSignal cancels preparation and native stream consumption', async t => {
  const { host } = harness(t), controller = new AbortController(); controller.abort()
  assert.throws(() => prepareRequest(request(), { ...callContext, signal: controller.signal }), { code: 'CANCELLED' })
  await assert.rejects(transform(host, 'data: {}\n\n', { signal: controller.signal }), { code: 'CANCELLED' })
})
test('missing lazy host ports report specific private-credential and transport errors', async t => {
  const host = createFactoryHostServices(); t.after(() => host.close())
  await assert.rejects(async () => host.services.read.methods['models.list']({}, callContext), { code: 'FACTORY_PRIVATE_CREDENTIAL_PORT_REQUIRED' })
  await assert.rejects(host.adapter.begin({ method: { id: 'device-code' }, transactionId: 'fixture-transaction', nonce: 'fixture-nonce-123456', signal }), { code: 'FACTORY_AUTH_TRANSPORT_REQUIRED' })
})
