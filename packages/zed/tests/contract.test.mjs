import test, { after } from 'node:test'
import strictAssert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { assertContract } from '../../../../dsh-our-free-model/packages/plugin-sdk/src/index.mjs'
import { decodeJsonl } from '../../../../dsh-our-free-model/src/plugin-platform/adapters/sse.mjs'
import { mapAdapterError } from '../../../../dsh-our-free-model/src/plugin-platform/adapters/errors.mjs'
import { createPlugin } from '../main.mjs'
import { createZedHostServices } from '../host.mjs'
import { ID, VERSION, modelsOf, prepareRequest } from '../protocol.mjs'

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
const credentialRef = { id: 'fixture-credential', revision: 1 }
const signal = new AbortController().signal
const callContext = { accountRef, credentialRef, expectedRevision: 1, signal }
let sharedDecodeCalls = 0
const sharedErrorStatuses = []
const sharedErrorContexts = []
const adapters = {
  sse: { decodeJsonl(...args) { sharedDecodeCalls++; return decodeJsonl(...args) } },
  errors: { map(error, context) { sharedErrorStatuses.push(context.status); sharedErrorContexts.push(context); return mapAdapterError(error, context) } },
}
const streamHost = createZedHostServices({ adapters })
after(() => streamHost.close())
const me = { user: { legacy_user_id: 42 }, organizations: [{ id: 'paid' }], default_organization_id: 'paid', plans_by_organization: { paid: 'zed_business' }, plan: { subscription_period: { ended_at: '2026-12-01T00:00:00Z' }, has_overdue_invoices: true } }
const catalog = { models: [
  { id: 'claude-fixture', provider: 'anthropic', max_token_count: 200000 },
  { id: 'gpt-fixture', provider: 'open_ai' },
  { id: 'grok-fixture', provider: 'x_ai' },
  { id: 'gemini-fixture', provider: 'google', supports_images: true },
  { id: 'disabled', provider: 'open_ai', is_disabled: true },
] }
const request = (provider = 'x_ai', input = { messages: [{ role: 'user', content: 'hello' }] }) => ({
  requestId: 'fixture-request', accountRef, kind: 'chat', sessionId: 'fixture-session',
  modelId: { anthropic: 'claude-fixture', open_ai: 'gpt-fixture', x_ai: 'grok-fixture', google: 'gemini-fixture' }[provider],
  input, extensions: { ofmCredentialRef: credentialRef, ofmModelMetadata: { zedProvider: provider } },
})
function harness(t) {
  const calls = [], credential = { secrets: { accessToken: 'fixture-access', userId: '42', organizationId: 'paid', plan: 'zed_business', modelToken: 'fixture-model' }, expiresAt: 9999999999999 }
  const host = createZedHostServices({ adapters, clock: () => 1000, authPorts: {
    async withCredential(ref, operation, options) {
      assert.deepEqual(ref, accountRef); assert.equal(options.expectedRevision, 1)
      return operation({ credential, signal: options.signal })
    },
    async bootstrapJson(plan, options) {
      calls.push({ plan, options })
      if (plan.endpointId === 'zed.models') return structuredClone(catalog)
      if (plan.endpointId === 'zed.me') return structuredClone(me)
      throw new Error('Unexpected fixture endpoint: ' + plan.endpointId)
    },
  } })
  t.after(() => host.close())
  return { host, calls, credential }
}
async function* chunks(rows) {
  const bytes = Buffer.from(rows.map(row => JSON.stringify(row)).join('\n') + '\n')
  for (let i = 0; i < bytes.length; i += 7) yield bytes.subarray(i, i + 7)
}
async function stream(rows, options = {}) {
  let text = ''
  for await (const chunk of streamHost.responseTransforms['zed-ndjson'](chunks(rows), { responseProtocol: 'anthropic-messages', signal, ...options })) text += Buffer.from(chunk)
  return text
}
async function streamText(input, options = {}) {
  const source = async function* () { const bytes = Buffer.from(input); for (let i = 0; i < bytes.length; i++) yield bytes.subarray(i, i + 1) }
  let text = ''
  for await (const chunk of streamHost.responseTransforms['zed-ndjson'](source(), { responseProtocol: 'anthropic-messages', signal, ...options })) text += Buffer.from(chunk)
  return text
}
async function streamParts(parts, options = {}) {
  const source = async function* () { for (const part of parts) yield Buffer.from(part) }
  let text = ''
  try {
    for await (const chunk of streamHost.responseTransforms['zed-ndjson'](source(), { responseProtocol: 'anthropic-messages', signal, ...options })) text += Buffer.from(chunk)
    return { text, error: null }
  } catch (error) { return { text, error } }
}
const jsonlLimit = 4 * 1024 * 1024
function exactLimitTextRecord(size = jsonlLimit) {
  const prefix = '{"event":{"type":"content_block_delta","delta":{"text":"', suffix = '"}}}'
  const payloadSize = size - Buffer.byteLength(prefix) - Buffer.byteLength(suffix), start = 'begin-', end = '-tailmarker'
  const row = prefix + start + 'x'.repeat(payloadSize - start.length - end.length) + end + suffix
  assert.equal(Buffer.byteLength(row), size)
  return row
}
const withEndStatus = row => row + '\n' + JSON.stringify({ status: 'stream_ended' }) + '\n'

test('manifest satisfies ManifestV3 and the exact package identity', () => {
  contract('ManifestV3', manifest)
  assert.equal(manifest.id, 'zed'); assert.equal(manifest.version, '0.1.0'); assert.equal(manifest.kind, 'provider')
  assert.equal(ID, manifest.id); assert.equal(VERSION, manifest.version)
})
test('createPlugin registers exactly the manifest providers', async () => {
  const plugin = await createPlugin(factoryContext)
  assert.deepEqual(Object.keys(plugin.providers), manifest.contributes.providers.map(row => row.id))
  assert.equal(typeof plugin.providers.zed['request.prepare'], 'function')
})
test('createPlugin rejects an incorrect packageId with ZED_FACTORY_SCOPE', async () => {
  await assert.rejects(createPlugin({ ...factoryContext, packageId: 'other' }), { message: 'ZED_FACTORY_SCOPE' })
})
test('createPlugin rejects an incorrect version with ZED_FACTORY_SCOPE', async () => {
  await assert.rejects(createPlugin({ ...factoryContext, version: '9.9.9' }), { message: 'ZED_FACTORY_SCOPE' })
})
test('createPlugin rejects an incorrect contract with ZED_FACTORY_SCOPE', async () => {
  await assert.rejects(createPlugin({ ...factoryContext, contract: 'invalid' }), { message: 'ZED_FACTORY_SCOPE' })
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
test('request.prepare fixes URL, method, body, credential reference and does not mutate input', async () => {
  const plugin = await createPlugin(factoryContext), input = request(), before = structuredClone(input)
  const plan = await plugin.providers.zed['request.prepare'](input, callContext)
  contract('PreparedRequest', plan)
  assert.equal(plan.url, 'https://cloud.zed.dev/completions'); assert.equal(plan.method, 'POST'); assert.equal(plan.transport, 'sse')
  assert.deepEqual(plan.body, { provider: 'x_ai', model: 'grok-fixture', provider_request: { messages: [{ role: 'user', content: 'hello' }], model: 'grok-fixture', stream: true }, ofmSessionId: 'fixture-session' })
  assert.deepEqual(plan.credentialRef, credentialRef); assert.equal(plan.responseProtocol, 'openai-chat'); assert.deepEqual(input, before)
})
test('all four native vendor preparations use the declared operation kinds', () => {
  for (const [provider, wire] of Object.entries({ anthropic: 'anthropic-messages', open_ai: 'openai-responses', x_ai: 'openai-chat', google: 'gemini' })) {
    const plan = prepareRequest(request(provider), callContext)
    contract('PreparedRequest', plan); assert.equal(plan.responseProtocol, wire); assert.equal(plan.body.provider, provider)
  }
})
test('parameter injection, malformed model and foreign account are refused with exact codes', () => {
  for (const key of ['url', 'headers', 'accessToken', 'provider_request']) assert.throws(() => prepareRequest(request('x_ai', { messages: [], [key]: 'injected' }), callContext), { code: 'ZED_PARAMETER_DENIED' })
  assert.throws(() => prepareRequest({ ...request(), modelId: '../bad model' }, callContext), { code: 'ZED_MODEL_INVALID' })
  assert.throws(() => prepareRequest(request(), { ...callContext, accountRef: { ...accountRef, accountId: 'other' } }), { code: 'ZED_ACCOUNT_SCOPE_MISMATCH' })
})
test('credentials are bound only by the trusted scoped model signer', t => {
  const { host, credential } = harness(t), plan = prepareRequest(request(), callContext)
  assert.deepEqual(host.credentialBindings, []); assert.equal(host.requestProfiles['zed.completions'].signerId, 'zed-model')
  const signed = host.signers['zed-model']({ url: plan.url, method: plan.method, body: Buffer.from(JSON.stringify(plan.body)) }, { credential, signal })
  assert.equal(signed.headers.authorization, 'Bearer fixture-model')
  assert.doesNotMatch(String(signed.body), /fixture-access|fixture-model|ofmSessionId/)
  assert.throws(() => host.signers['zed-model']({ url: 'https://unapproved.invalid/completions', method: 'POST' }, { credential }), { code: 'ZED_SIGNER_SCOPE_DENIED' })
})
test('models.list yields valid account-scoped models consistent with manifest operations', async t => {
  const { host, calls } = harness(t), rows = await host.services.read.methods['models.list']({}, callContext)
  assert.deepEqual(rows.map(row => row.upstreamId), ['claude-fixture', 'gpt-fixture', 'grok-fixture', 'gemini-fixture'])
  for (const row of rows) {
    contract('ModelDescriptor', row); assert.equal(row.providerId, manifest.contributes.providers[0].id); assert.deepEqual(row.accountRef, accountRef)
    assert.ok(row.operationKinds.every(kind => manifest.contributes.providers[0].operationKinds.includes(kind)))
  }
  assert.deepEqual(rows, modelsOf(catalog, accountRef, 1000))
  await host.services.read.methods['models.list']({}, callContext); assert.equal(calls.length, 1)
})
test('usage.read preserves the real plan, period and unknown quota rather than inventing credits', async t => {
  const { host } = harness(t), usage = await host.services.read.methods['usage.read']({}, callContext)
  contract('UsageSnapshot', usage); assert.equal(usage.plan, 'Business'); assert.equal(usage.state, 'unknown')
  assert.deepEqual(usage.windows, []); assert.equal(usage.credits, null); assert.equal(usage.extensions.overdueInvoices, true)
  assert.equal(usage.extensions.billingPeriodEndsAt, Date.parse('2026-12-01T00:00:00Z'))
})
test('fragmented NDJSON normal response becomes native SSE without losing UTF-8', async () => {
  const output = await stream([{ status: 'started' }, { event: { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: '答案' } } }, { status: 'stream_ended' }])
  assert.match(output, /event: content_block_delta/); assert.match(output, /答案/)
})
test('response failures and truncated streams preserve explicit error codes', async () => {
  await assert.rejects(stream([{ status: { failed: { code: 'upstream_http_429', message: 'private detail' } } }]), { code: 'ZED_RATE_LIMIT', status: 429 })
  await assert.rejects(stream([{ event: { type: 'content_block_delta', delta: { text: 'partial' } } }]), { code: 'ZED_STREAM_TRUNCATED' })
  assert.ok(sharedDecodeCalls >= 2)
})

test('stream error mapping uses the package-derived status as the sole shared classification input', async () => {
  const start = sharedErrorContexts.length
  await assert.rejects(stream([{ status: { failed: { code: 'RATE_LIMIT', message: 'private detail' } } }]), { code: 'ZED_UPSTREAM_STREAM_FAILED', status: 502 })
  assert.deepEqual(sharedErrorContexts.slice(start), [{ status: 502 }])
})

test('strict Zed JSONL rejects nonempty colon, hash and double-slash comment lines', async () => {
  const validPrefix = JSON.stringify({ status: 'started' }) + '\n'
  const validSuffix = JSON.stringify({ event: { type: 'content_block_delta', delta: { text: 'partial' } } }) + '\n' + JSON.stringify({ status: 'stream_ended' }) + '\n'
  for (const badLine of [': comment', '# comment', '// comment']) {
    await assert.rejects(streamText(validPrefix + badLine + '\n' + validSuffix), { code: 'ZED_INVALID_STREAM_FRAME', status: 502 })
  }
})

test('strict Zed JSONL rejects non-JSON NBSP prefixes without losing earlier records', async () => {
  const prefix = JSON.stringify({ event: { type: 'content_block_delta', delta: { text: 'valid-before-nbsp' } } }) + '\n'
  const bad = JSON.stringify({ event: { type: 'content_block_delta', delta: { text: 'invalid-after-nbsp' } } }) + '\n' + JSON.stringify({ status: 'stream_ended' }) + '\n'
  const outcomes = [
    await streamParts([prefix + '\u00a0' + bad]),
    await streamParts([prefix, Buffer.from([0xc2]), Buffer.concat([Buffer.from([0xa0]), Buffer.from(bad)])]),
  ]
  for (const outcome of outcomes) {
    assert.match(outcome.text, /valid-before-nbsp/)
    assert.doesNotMatch(outcome.text, /invalid-after-nbsp/)
    assert.equal(outcome.error?.code, 'ZED_INVALID_STREAM_FRAME')
    assert.equal(outcome.error?.status, 502)
  }
})

test('strict Zed JSONL accepts a BOM only at the start of the stream', async () => {
  const prefix = JSON.stringify({ event: { type: 'content_block_delta', delta: { text: 'valid-before-bom' } } }) + '\n'
  const bad = JSON.stringify({ event: { type: 'content_block_delta', delta: { text: 'invalid-after-bom' } } }) + '\n' + JSON.stringify({ status: 'stream_ended' }) + '\n'
  const outcomes = [
    await streamParts([prefix + '\uFEFF' + bad]),
    await streamParts([prefix, Buffer.from([0xef]), Buffer.from([0xbb]), Buffer.from([0xbf]), bad]),
  ]
  for (const outcome of outcomes) {
    assert.match(outcome.text, /valid-before-bom/)
    assert.doesNotMatch(outcome.text, /invalid-after-bom/)
    assert.equal(outcome.error?.code, 'ZED_INVALID_STREAM_FRAME')
    assert.equal(outcome.error?.status, 502)
  }
})

test('a same-chunk bad line is reported after earlier complete text records', async () => {
  const row = JSON.stringify({ event: { type: 'content_block_delta', delta: { text: 'visible-before-bad-line' } } }) + '\n'
  for (const outcome of [await streamParts([row, '# bad\n']), await streamParts([row + '# bad\n'])]) {
    assert.match(outcome.text, /visible-before-bad-line/)
    assert.equal(outcome.error?.code, 'ZED_INVALID_STREAM_FRAME')
    assert.equal(outcome.error?.status, 502)
  }
})

test('a same-chunk HTTP 429 terminates before a later bad line, independent of chunking', async () => {
  const row = JSON.stringify({ event: { type: 'content_block_delta', delta: { text: 'visible-before-rate-limit' } } }) + '\n'
  const rate = JSON.stringify({ status: { failed: { code: 'http_429', message: 'private detail' } } }) + '\n'
  const bad = '// bad\n'
  for (const outcome of [await streamParts([row, rate, bad]), await streamParts([row + rate + bad])]) {
    assert.match(outcome.text, /visible-before-rate-limit/)
    assert.equal(outcome.error?.code, 'ZED_RATE_LIMIT')
    assert.equal(outcome.error?.status, 429)
  }
})

test('a JSONL row at the shared 4MiB byte limit is accepted without a BOM', async () => {
  const outcome = await streamParts([withEndStatus(exactLimitTextRecord())])
  assert.equal(outcome.error, null)
  assert.match(outcome.text, /tailmarker/)
})

test('a stream-leading BOM does not count against the 4MiB JSONL row limit in the same chunk', async () => {
  const outcome = await streamParts(['\uFEFF' + withEndStatus(exactLimitTextRecord())])
  assert.equal(outcome.error, null)
  assert.match(outcome.text, /tailmarker/)
})

test('a stream-leading BOM split across chunks does not count against the 4MiB JSONL row limit', async () => {
  const outcome = await streamParts([Buffer.from([0xef]), Buffer.from([0xbb]), Buffer.from([0xbf]), withEndStatus(exactLimitTextRecord())])
  assert.equal(outcome.error, null)
  assert.match(outcome.text, /tailmarker/)
})

test('strict Zed JSONL still rejects a row one byte above 4MiB', async () => {
  const outcome = await streamParts([withEndStatus(exactLimitTextRecord(jsonlLimit + 1))])
  assert.equal(outcome.error?.code, 'ZED_FRAME_TOO_LARGE')
  assert.equal(outcome.error?.status, 502)
})

test('an unframed oversized JSONL row is rejected before reading another upstream chunk', async () => {
  let reads = 0
  const source = {
    [Symbol.asyncIterator]() {
      return {
        async next() {
          reads++
          return reads === 1 ? { done: false, value: Buffer.alloc(jsonlLimit + 1, 0x20) } : { done: true }
        },
      }
    },
  }
  const output = streamHost.responseTransforms['zed-ndjson'](source, { responseProtocol: 'anthropic-messages', signal })
  await assert.rejects(output[Symbol.asyncIterator]().next(), { code: 'ZED_FRAME_TOO_LARGE', status: 502 })
  assert.equal(reads, 1)
})

test('Zed maps shared HTTP categories back to stable package error codes', () => {
  const start = sharedErrorStatuses.length
  assert.equal(streamHost.onHttpFailure({ status: 401 }).code, 'ZED_MODEL_TOKEN_EXPIRED')
  assert.equal(streamHost.onHttpFailure({ status: 402 }).code, 'ZED_QUOTA')
  assert.equal(streamHost.onHttpFailure({ status: 429 }).code, 'ZED_RATE_LIMIT')
  assert.equal(streamHost.onHttpFailure({ status: 502 }).code, 'ZED_UPSTREAM')
  assert.deepEqual(sharedErrorStatuses.slice(start), [401, 402, 429, 502])
})
test('AbortSignal cancels preparation and response parsing', async () => {
  const controller = new AbortController(); controller.abort()
  assert.throws(() => prepareRequest(request(), { ...callContext, signal: controller.signal }), { code: 'CANCELLED' })
  await assert.rejects(stream([{ status: 'started' }], { signal: controller.signal }), { code: 'CANCELLED' })
})
test('missing host ports fail explicitly when their lazy services are invoked', async t => {
  const host = createZedHostServices(); t.after(() => host.close())
  await assert.rejects(async () => host.services.read.methods['models.list']({}, callContext), { code: 'ZED_PRIVATE_CREDENTIAL_PORT_REQUIRED' })
  await assert.rejects(host.adapter.begin({ method: { id: 'manual-import' }, input: { userId: '42', accessToken: 'fixture-access' }, signal }), { code: 'ZED_AUTH_TRANSPORT_REQUIRED' })
})
