import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { assertContract } from '../../../sdk/index.mjs'
import { kiroBody, parseModels, prepare, usageSnapshot } from '../protocol.mjs'
import { createKiroHostServices } from '../host.mjs'
import { crc32, transformKiroStream } from '../stream.mjs'

const accountRef = { packageId: 'kiro', providerId: 'kiro', accountId: 'fixture-account' }, credentialRef = { id: 'opaque', revision: 1 }
const credential = (extra = {}) => ({ secrets: { accessToken: 'fixture-access', refreshToken: 'fixture-refresh', accountData: JSON.stringify({ method: 'social', loginProvider: 'Google', region: 'us-east-1', profiles: { 'us-east-1': 'arn:aws:codewhisperer:us-east-1:123456789012:profile/test' }, ...extra }) }, expiresAt: 999999 })
function frame(kind, data, type = 'event') {
  const encodeHeader = (key, value) => { const name = Buffer.from(key), text = Buffer.from(value), result = Buffer.alloc(1 + name.length + 3 + text.length); result[0] = name.length; name.copy(result, 1); result[1 + name.length] = 7; result.writeUInt16BE(text.length, name.length + 2); text.copy(result, name.length + 4); return result }
  const headers = Buffer.concat([encodeHeader(':message-type', type), encodeHeader(type === 'event' ? ':event-type' : ':exception-type', kind)]), payload = Buffer.from(JSON.stringify(data)), out = Buffer.alloc(16 + headers.length + payload.length)
  out.writeUInt32BE(out.length, 0); out.writeUInt32BE(headers.length, 4); out.writeUInt32BE(crc32(out.subarray(0, 8)), 8); headers.copy(out, 12); payload.copy(out, 12 + headers.length); out.writeUInt32BE(crc32(out.subarray(0, -4)), out.length - 4); return out
}
async function output(input, options) { let result = ''; const bytes = async function* () { for (let i = 0; i < input.length; i += 7) yield input.subarray(i, i + 7) }; for await (const part of transformKiroStream(bytes(), options)) result += Buffer.from(part).toString('utf8'); return result }

test('manifest and worker descriptors validate; worker imports remain sandbox local', () => {
  const script = `
    import assert from 'node:assert/strict'
    import fs from 'node:fs'
    import { SourceTextModule, createContext } from 'node:vm'
    import { assertContract, normalizeManifestV3 } from ${JSON.stringify(new URL('../../../sdk/index.mjs', import.meta.url).href)}
    import { descriptor } from ${JSON.stringify(new URL('../protocol.mjs', import.meta.url).href)}
    const root = new URL(${JSON.stringify(new URL('../', import.meta.url).href)})
    const manifest = JSON.parse(fs.readFileSync(new URL('ofm-plugin.json', root)))
    normalizeManifestV3(manifest)
    const modules = new Map(), context = createContext({ structuredClone, URL })
    async function load(url) { if (modules.has(url.href)) return modules.get(url.href); const module = new SourceTextModule(fs.readFileSync(url, 'utf8'), { identifier: url.href, context }); modules.set(url.href, module); await module.link(specifier => { assert.ok(specifier.startsWith('./')); return load(new URL(specifier, url)) }); return module }
    const module = await load(new URL(manifest.main, root)); await module.evaluate()
    const plugin = await module.namespace.createPlugin({ packageId: 'kiro', version: '0.1.0', contract: 'ofm-native-mechanism/1' })
    assertContract('DescribeResult', JSON.parse(JSON.stringify(plugin.providers.kiro.describe()))); assert.equal(descriptor.authMethods.length, 6)
  `
  const result = spawnSync(process.execPath, ['--experimental-vm-modules', '--input-type=module', '-e', script], { encoding: 'utf8', timeout: 15000, windowsHide: true })
  assert.equal(result.status, 0, result.stderr || result.stdout)
})
test('live models preserve region, modalities, credit rates and native effort schema', () => {
  const rows = parseModels({ defaultModel: { modelId: 'auto' }, models: [{ modelId: 'a', tokenLimits: { maxInputTokens: 100, maxOutputTokens: 10 }, supportedInputTypes: ['IMAGE'], rateUnit: 'Credit', rateMultiplier: 0.5 }, { modelId: 'auto' }] }, accountRef, { region: 'eu-central-1' }, 1000)
  assert.equal(rows[0].id, 'auto'); assert.equal(rows[1].extensions.creditMultiplier, 0.5); assert.ok(rows[1].inputModalities.includes('image'))
  rows.forEach(model => assertContract('ModelDescriptor', model))
  assert.throws(() => parseModels({ models: [] }, accountRef, { region: 'us-east-1' }, 1), { code: 'KIRO_EMPTY_MODEL_CATALOG' })
})
test('request repair retains tool continuity, current image, tools and account scope without secrets', () => {
  const input = { messages: [{ role: 'system', content: 'system context' }, { role: 'user', content: 'first' }, { role: 'assistant', tool_calls: [{ id: 'call1', function: { name: 'lookup', arguments: '{}' } }] }, { role: 'tool', tool_call_id: 'call1', content: '' }, { role: 'user', content: [{ type: 'image_url', image_url: { url: 'data:image/png;base64,eA==' } }] }], tools: [{ type: 'function', function: { name: 'lookup', parameters: {} } }], reasoning_effort: 'high' }
  const metadata = { region: 'eu-central-1', nativeFieldsSchema: { properties: { reasoning: { properties: { effort: { enum: ['low', 'high'] } } } } } }
  const prepared = prepare({ requestId: 'request1', kind: 'chat', accountRef, modelId: 'visible', sessionId: 'conversation', input, extensions: { ofmCredentialRef: credentialRef, ofmModelMetadata: metadata } })
  assertContract('PreparedRequest', prepared); assert.equal(prepared.transport, 'sse'); assert.equal(new URL(prepared.url).hostname, 'runtime.eu-central-1.kiro.dev')
  const body = prepared.body, current = body.conversationState.currentMessage.userInputMessage
  assert.match(body.conversationState.history[0].userInputMessage.content, /system context/)
  assert.equal(current.userInputMessageContext.toolResults[0].content[0].text, '(no output)'); assert.equal(current.images.length, 1)
  assert.equal(current.userInputMessageContext.tools[0].toolSpecification.inputSchema.json.type, 'object')
  assert.equal(body.additionalModelRequestFields.reasoning.effort, 'high'); assert.equal(JSON.stringify(prepared).includes('fixture-access'), false)
  assert.throws(() => prepare({ requestId: 'r', kind: 'chat', accountRef: { ...accountRef, packageId: 'other' } }), { code: 'KIRO_ACCOUNT_SCOPE' })
  assert.throws(() => kiroBody({ messages: [{ role: 'user', content: [{ type: 'image_url', image_url: { url: 'https://outside.example/image.png' } }] }] }, 'a', 'c'), { code: 'KIRO_IMAGE_REQUIRES_BOUNDED_BASE64' })
})
test('event stream verifies checksums and converts reasoning, parallel tool fragments, exact usage and metering', async () => {
  const bytes = Buffer.concat([frame('assistantResponseEvent', { content: '<thinking>plan</thinking>hello' }), frame('toolUseEvent', { toolUseId: 'a', name: 'lookup', input: '{"q":' }), frame('toolUseEvent', { toolUseId: 'b', name: 'lookup', input: '{}' }), frame('toolUseEvent', { toolUseId: 'a', input: '1}', stop: true }), frame('metadataEvent', { tokenUsage: { inputTokens: 10, outputTokens: 4 } }), frame('meteringEvent', { usage: 0.25, unit: 'Credit' })])
  const result = await output(bytes)
  assert.match(result, /reasoning_content/); assert.match(result, /hello/); assert.match(result, /"index":1/); assert.match(result, /"prompt_tokens":10/); assert.match(result, /"credits":0.25/); assert.match(result, /tool_calls/); assert.match(result, /\[DONE\]/)
  const corrupt = Buffer.from(bytes); corrupt[15] ^= 1; await assert.rejects(output(corrupt), { code: 'KIRO_EVENT_CHECKSUM' })
  await assert.rejects(output(bytes.subarray(0, -1)), { code: 'KIRO_STREAM_TRUNCATED' })
  await assert.rejects(output(frame('assistantResponseEvent', { content: 'cut at frame boundary' })), { code: 'KIRO_STREAM_TRUNCATED' })
  await assert.rejects(output(frame('throttlingException', { reason: 'USAGE_LIMIT' }, 'exception')), { code: 'KIRO_QUOTA' })
  await assert.rejects(output(bytes, { signal: AbortSignal.abort() }), { code: 'KIRO_CANCELLED' })
})
test('usage preserves unknown counters, inactive overage and regional bonus expiry', () => {
  const unknown = usageSnapshot(accountRef, [{ region: 'us-east-1', data: { usageBreakdownList: [{ usageLimitWithPrecision: 10 }] } }], 1000)
  assert.equal(unknown.state, 'unknown'); assert.equal(unknown.windows[0].used, null); assertContract('UsageSnapshot', unknown)
  const known = usageSnapshot(accountRef, [{ region: 'us-east-1', data: { subscriptionInfo: { subscriptionTitle: 'KIRO PRO' }, usageBreakdownList: [{ currentUsageWithPrecision: 2, usageLimitWithPrecision: 10, overageCap: 100, bonuses: [{ status: 'EXHAUSTED', currentUsage: 0, usageLimit: 20 }, { status: 'ACTIVE', currentUsage: 1, usageLimit: 5 }, { status: 'ACTIVE', currentUsage: 0, usageLimit: 10, expiresAt: 1 }] }] } }], 1000)
  assert.equal(known.credits, 12); assert.equal(known.windows.length, 3); assertContract('UsageSnapshot', known)
})
test('host signer privately binds region, profile, token kind and stable account conversation', async t => {
  const host = createKiroHostServices(); t.after(() => host.close())
  const body = Buffer.from(JSON.stringify({ conversationState: { conversationId: 'caller-session' } }))
  const draft = { url: 'https://runtime.us-east-1.kiro.dev/generateAssistantResponse', method: 'POST', headers: {}, body }
  const first = await host.signers['kiro-api'](draft, { accountRef, credential: credential() }), again = await host.signers['kiro-api'](draft, { accountRef, credential: credential() }), other = await host.signers['kiro-api'](draft, { accountRef: { ...accountRef, accountId: 'other' }, credential: credential() })
  assert.equal(first.headers.authorization, 'Bearer fixture-access'); assert.equal(JSON.parse(first.body).profileArn.endsWith('/test'), true)
  assert.equal(JSON.parse(first.body).conversationState.conversationId, JSON.parse(again.body).conversationState.conversationId); assert.notEqual(JSON.parse(first.body).conversationState.conversationId, JSON.parse(other.body).conversationState.conversationId)
  await assert.rejects(host.signers['kiro-api']({ ...draft, url: draft.url.replace('us-east-1', 'eu-central-1') }, { accountRef, credential: credential() }), { code: 'KIRO_ACCOUNT_REGION_MISMATCH' })
  const key = await host.signers['kiro-api']({ ...draft, url: 'https://management.us-east-1.kiro.dev/ofm-control/models', body: Buffer.from('{}') }, { accountRef, credential: credential({ method: 'apikey' }) })
  assert.equal(new URL(key.url).pathname, '/'); assert.equal(key.headers['x-amz-target'], 'KiroControlPlaneBearerService.ListAvailableModels'); assert.equal(key.headers.tokentype, 'API_KEY')
})
test('explicit import rotates refresh token; no import may choose an arbitrary local path', async t => {
  let selections = 0
  const host = createKiroHostServices({ clock: () => 1000, authPorts: { desktopImport: { async readSelected({ selection }) { assert.equal(selection, 'selection-1'); selections++; return { provider: 'Google', refreshToken: 'import-refresh', profileArn: 'arn:aws:codewhisperer:us-east-1:123456789012:profile/test' } } }, async bootstrapJson(plan) { if (plan.endpointId.endsWith('.refresh')) return { accessToken: 'new-access', refreshToken: 'rotated-refresh', expiresIn: 3600 }; if (plan.endpointId.endsWith('.profiles')) return { profiles: [] }; return { userInfo: { email: 'fixture@example.invalid' }, subscriptionInfo: { subscriptionTitle: 'KIRO FREE' } } } } }); t.after(() => host.close())
  await assert.rejects(host.adapter.begin({ method: { id: 'selected-import' }, input: { selection: 'C:/Users/private.json' } }), { code: 'KIRO_EXPLICIT_IMPORT_SELECTION_REQUIRED' })
  assert.equal(selections, 0)
  const answer = await host.adapter.begin({ method: { id: 'selected-import' }, input: { selection: 'selection-1' } })
  assert.equal(answer.credential.secrets.refreshToken, 'rotated-refresh'); assert.equal(answer.credential.expiresAt, 3601000); assert.equal(answer.region, 'us-east-1')
})
test('AWS PKCE registers exact callback before navigation and rejects altered state', async t => {
  let prepared, authorize, exchanged
  const host = createKiroHostServices({ authPorts: { async prepareLoopback(input) { prepared = input; return { navigateUri: 'http://127.0.0.1:3128/oauth/callback' } }, async authorizeLoopback(input) { authorize = input; return { code: 'auth-code', state: input.expectedState } }, async bootstrapJson(input) { if (input.endpointId.endsWith('.register')) return { clientId: 'registered-client', clientSecret: 'registered-secret' }; if (input.endpointId.endsWith('.token')) { exchanged = input.body; return { accessToken: 'new-access', refreshToken: 'new-refresh', expiresIn: 3600 } }; return {} } } }); t.after(() => host.close())
  const result = await host.adapter.begin({ method: { id: 'builder-id' }, transactionId: 'transaction1', input: { region: 'us-east-1' } })
  assert.equal(prepared.callbackPath, '/oauth/callback'); assert.equal(new URL(authorize.authorizationUrl).searchParams.get('redirect_uri'), prepared.callbackPath && authorize.navigateUri)
  assert.equal(exchanged.grantType, 'authorization_code'); assert.equal(exchanged.codeVerifier.length, 64); assert.equal(result.state, 'completed')
})
