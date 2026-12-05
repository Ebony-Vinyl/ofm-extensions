import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { assertContract } from '../../../sdk/index.mjs'
import { CPA_CLIENT, CPA_SCOPE, objectRoot, parseModels, prepare, rewriteResponses, usageSnapshot } from '../protocol.mjs'
import { createGrokHostServices, importAuth } from '../host.mjs'

const accountRef = { packageId: 'grok', providerId: 'grok', accountId: 'fixture-account' }, credentialRef = { id: 'opaque', revision: 1 }
const row = { key: 'fixture-access', email: null, user_id: 'fixture-user', oidc_issuer: 'https://auth.x.ai', expires_at: '2030-01-01T00:00:00Z', refresh_token: 'fixture-refresh' }, authFile = { [CPA_SCOPE]: row }
const credential = { secrets: { accessToken: row.key, authFile: JSON.stringify(authFile), accountData: JSON.stringify({ homeId: 'fixture-home' }) }, expiresAt: Date.parse(row.expires_at) }
const catalog = { data: [{ id: 'grok-model', name: 'Grok Model', api_backend: 'responses', context_window: 128000, context_windows: [128000, 500000, 131072], reasoning_efforts: [{ value: 'high' }, { value: 'low' }] }, { id: 'other', api_backend: 'chat' }] }
const context = () => ({ accountRef, providerId: 'grok', credentialRef, expectedRevision: 1, artifactDigest: 'a'.repeat(64) })

test('manifest and pure worker validate with the shared SDK in a VM', () => {
  const script = `
    import assert from 'node:assert/strict'
    import fs from 'node:fs'
    import { SourceTextModule, createContext } from 'node:vm'
    import { assertContract, normalizeManifestV3 } from ${JSON.stringify(new URL('../../../sdk/index.mjs', import.meta.url).href)}
    const root = new URL(${JSON.stringify(new URL('../', import.meta.url).href)})
    const manifest = JSON.parse(fs.readFileSync(new URL('ofm-plugin.json', root)))
    normalizeManifestV3(manifest)
    const modules = new Map(), context = createContext({ structuredClone })
    async function load(url) { if (modules.has(url.href)) return modules.get(url.href); const module = new SourceTextModule(fs.readFileSync(url, 'utf8'), { context, identifier: url.href }); modules.set(url.href, module); await module.link(specifier => { assert.ok(specifier.startsWith('./')); return load(new URL(specifier, url)) }); return module }
    const module = await load(new URL(manifest.main, root)); await module.evaluate()
    const plugin = await module.namespace.createPlugin({ contract: 'ofm-native-mechanism/1', packageId: 'grok', version: '0.1.0' }); assertContract('DescribeResult', JSON.parse(JSON.stringify(plugin.providers.grok.describe())))
  `
  const result = spawnSync(process.execPath, ['--experimental-vm-modules', '--input-type=module', '-e', script], { encoding: 'utf8', timeout: 15000, windowsHide: true })
  assert.equal(result.status, 0, result.stderr || result.stdout)
})
test('live Responses models preserve independent context sizes and reject empty fallback catalogs', () => {
  const models = parseModels(catalog, accountRef, 1000)
  assert.deepEqual(models.map(model => model.id), ['grok-model', 'grok-model@500k', 'grok-model@131072']); assert.deepEqual(models[0].extensions.efforts, ['low', 'high']); models.forEach(model => assertContract('ModelDescriptor', model))
  assert.throws(() => parseModels({ data: [] }, accountRef, 1), { code: 'GROK_EMPTY_MODEL_CATALOG' })
})
test('Responses rewriting preserves supported native tools and encrypted reasoning while folding root unions', () => {
  const original = { tools: [{ type: 'custom', name: 'unsupported' }, { type: 'web_search', external_web_access: true }, { type: 'function', name: 'f', parameters: { $defs: { a: { type: 'object', properties: { requiredA: { type: 'string' } }, required: ['requiredA'] } }, anyOf: [{ $ref: '#/$defs/a' }, { type: 'object', properties: { requiredA: { type: 'number' }, b: { type: 'string' } }, required: ['requiredA'] }] } }], tool_choice: 'auto', include: ['output.encrypted_content', 'reasoning.encrypted_content'], input: [{ type: 'reasoning', content: null, encrypted_content: 'sealed' }] }
  const body = rewriteResponses(original, { xSearch: true })
  assert.equal(body.tools.length, 3); assert.equal(body.tools.at(-1).type, 'x_search'); assert.equal(body.tools[0].external_web_access, undefined)
  assert.equal(body.tools[1].parameters.type, 'object'); assert.deepEqual(body.tools[1].parameters.required, ['requiredA']); assert.ok(body.tools[1].parameters.properties.requiredA.anyOf)
  assert.deepEqual(body.include, ['reasoning.encrypted_content']); assert.equal(body.input[0].content, undefined); assert.equal(original.input[0].content, null)
  assert.equal(rewriteResponses({ tools: [], tool_choice: 'none' }).tool_choice, undefined)
  assert.equal(objectRoot({ type: 'object', properties: { a: { type: 'string' } } }).properties.a.type, 'string')
})
test('chat preparation maps structured functions, images, results and output format without tokens', () => {
  const plan = prepare({ requestId: 'request1', kind: 'chat', accountRef, sessionId: 'conversation', modelId: 'grok-model@500k', extensions: { ofmCredentialRef: credentialRef }, input: { messages: [{ role: 'user', content: [{ type: 'image_url', image_url: { url: 'data:image/png;base64,eA==' } }] }, { role: 'assistant', content: 'calling', tool_calls: [{ id: 'call1', type: 'function', function: { name: 'lookup', arguments: '{}' } }] }, { role: 'tool', tool_call_id: 'call1', content: 'result' }], tools: [{ type: 'function', function: { name: 'lookup', parameters: { type: 'object' } } }], response_format: { type: 'json_object' }, reasoning_effort: 'high' } })
  assertContract('PreparedRequest', plan); assert.equal(plan.responseProtocol, 'openai-responses'); assert.equal(plan.body.model, 'grok-model'); assert.equal(plan.body.input[0].content[0].type, 'input_image'); assert.equal(plan.body.input[2].type, 'function_call'); assert.equal(plan.body.input[3].type, 'function_call_output'); assert.equal(plan.body.text.format.type, 'json_object'); assert.equal(JSON.stringify(plan).includes('fixture-access'), false)
  assert.throws(() => prepare({ accountRef: { ...accountRef, packageId: 'other' } }), { code: 'GROK_ACCOUNT_SCOPE' })
})
test('billing keeps missing counters unknown and on-demand amounts separate from allowance percent', () => {
  const unknown = usageSnapshot(accountRef, {}, 1000); assert.equal(unknown.state, 'unknown'); assert.equal(unknown.windows[0].used, null); assertContract('UsageSnapshot', unknown)
  const value = usageSnapshot(accountRef, { config: { creditUsagePercent: 25, currentPeriod: { type: 'USAGE_PERIOD_TYPE_WEEKLY', end: '2030-01-01T00:00:00Z' }, onDemandUsed: { val: 2 }, onDemandCap: { val: 10 } } }, 1000)
  assert.equal(value.windows[0].remaining, 75); assert.equal(value.windows[1].remaining, 8); assert.equal(value.credits, null); assertContract('UsageSnapshot', value)
})
test('trusted signer binds CLI headers, context override and an account-scoped conversation ID', async t => {
  const host = createGrokHostServices({ configuration: { xSearch: true } }); t.after(() => host.close())
  const draft = { url: 'https://cli-chat-proxy.grok.com/v1/responses', method: 'POST', headers: {}, body: Buffer.from(JSON.stringify({ model: 'grok-model', _ofm: { modelId: 'grok-model@500k', sessionId: 'same' }, tools: [{ type: 'function', name: 'lookup', parameters: {} }], tool_choice: 'auto' })) }
  const one = await host.signers['grok-cli'](draft, { credential, accountRef }), two = await host.signers['grok-cli'](draft, { credential, accountRef: { ...accountRef, accountId: 'another' } })
  assert.equal(one.headers.authorization, 'Bearer fixture-access'); assert.equal(one.headers['x-grok-context-window'], '500000'); assert.equal(one.headers['x-grok-doom-loop-check'], '1024'); assert.notEqual(one.headers['x-grok-conv-id'], two.headers['x-grok-conv-id']); assert.equal(JSON.parse(one.body)._ofm, undefined); assert.equal(JSON.parse(one.body).tools.at(-1).type, 'x_search')
  await assert.rejects(host.signers['grok-cli']({ ...draft, url: 'https://outside.example/v1/responses' }, { credential, accountRef }), { code: 'GROK_ENDPOINT_DENIED' })
})
test('explicit fresh imports validate against live model endpoint; expired imports need the locked CLI', async t => {
  const inputs = [], host = createGrokHostServices({ clock: () => 1000, authPorts: { async bootstrapJson(plan, options) { inputs.push(plan); assert.equal(options.credential.secrets.accessToken, 'fixture-access'); return catalog } } }); t.after(() => host.close())
  const result = await host.adapter.begin({ method: { id: 'session-json' }, transactionId: 'transaction1', input: { session: JSON.stringify(authFile) } })
  assert.equal(result.state, 'completed'); assert.equal(result.label, 'fixture-user'); assert.equal(inputs[0].endpointId, 'grok.models')
  const expired = { [CPA_SCOPE]: { ...row, expires_at: '1970-01-01T00:00:00.001Z' } }
  await assert.rejects(host.adapter.begin({ method: { id: 'session-json' }, transactionId: 'transaction2', input: { session: JSON.stringify(expired) } }), { code: 'NATIVE_PROCESS_PROFILE_NOT_READY' })
  await assert.rejects(host.adapter.begin({ method: { id: 'selected-import' }, input: { selection: 'C:/private/auth.json' } }), { code: 'GROK_EXPLICIT_SELECTION_REQUIRED' })
})
test('CPA import requires the original xAI OAuth client, issuer and enabled identity', () => {
  const jwt = value => `header.${Buffer.from(JSON.stringify(value)).toString('base64url')}.signature`
  const value = { type: 'xai', auth_kind: 'oauth', disabled: false, access_token: jwt({ iss: 'https://auth.x.ai', aud: [CPA_CLIENT], sub: 'user' }), refresh_token: 'refresh', sub: 'user', email: 'fixture@example.invalid', expired: '2030-01-01T00:00:00Z', last_refresh: '2026-11-01T00:00:00Z' }
  assert.equal(importAuth(value)[CPA_SCOPE].user_id, 'user'); assert.throws(() => importAuth({ ...value, access_token: jwt({ iss: 'https://other', aud: CPA_CLIENT }) }), { code: 'GROK_CPA_ACCOUNT_INVALID' })
})
test('device login polls the locked CLI, keeps its URL private, and renews inside the same home', async t => {
  const calls = []; let completeLogin
  const host = createGrokHostServices({ authPorts: { async bootstrapJson() { return catalog } }, processPorts: { async open(input) {
    calls.push(input)
    const exit = input.profileId === 'login' ? new Promise(resolve => { completeLogin = resolve }) : Promise.resolve({ code: 0 })
    return { output: (async function* () { if (input.profileId === 'login') { yield Buffer.from('Approve https://auth.x.ai/device?user_code=fixture\n'); await exit } })(), exit, async readPrivateFile() { return JSON.stringify({ [CPA_SCOPE]: { ...row, key: input.profileId === 'renew' ? 'renewed-access' : row.key } }) }, async close() { if (input.profileId === 'login') completeLogin({ code: 0 }) } }
  } } }); t.after(() => host.close())
  const input = { method: { id: 'cli-device' }, transactionId: 'device1', nonce: 'nonce-1234567890123456', input: {} }, waiting = await host.adapter.begin(input)
  assert.equal(waiting.state, 'waiting'); assert.match(waiting.presentation.url, /^https:\/\/auth.x.ai\//)
  const polled = await host.adapter.step({ ...input, privateState: waiting.privateState }); assert.equal(polled.state, 'waiting')
  completeLogin({ code: 0 }); await Promise.resolve()
  const completed = await host.adapter.step({ ...input, privateState: waiting.privateState }); assert.equal(completed.state, 'completed')
  const renewed = await host.adapter.refresh({ accountRef, credential: completed.credential, expectedRevision: 1 })
  assert.equal(renewed.secrets.accessToken, 'renewed-access'); assert.equal(JSON.parse(renewed.secrets.accountData).homeId, JSON.parse(completed.credential.secrets.accountData).homeId)
  assert.equal(calls[1].profileId, 'renew'); assert.equal(calls[1].expectedRevision, 1); assert.equal(calls[1].privateFiles[0].path, 'auth.json'); assert.equal(calls[1].environment, undefined)
})
test('transcription uses true multipart and persists a result once per idempotency key', async t => {
  const host = createGrokHostServices(); t.after(() => host.close())
  let value = null, revision = 0, requests = 0, signed
  const state = { async withActionLease(_key, operation) { return operation() }, async read() { return { value, revision } }, async compareAndSwap(_key, expected, next) { assert.equal(expected, revision); revision++; value = next } }
  const ctx = { ...context(), state, transport: { async requestJson(plan) { requests++; signed = await host.signers['grok-cli']({ url: plan.url, method: 'POST', headers: { 'content-type': 'application/json' }, body: Buffer.from(JSON.stringify(plan.body)) }, { accountRef, credential }); return { text: 'spoken words', language: 'en', duration: 1, words: [{ text: 'spoken', start: 0, end: 1 }] } } } }
  const input = { requestId: 'action1', actionId: 'transcribe', accountRef, idempotencyKey: 'same-key', state: 'pending', input: { audio: Buffer.from('audio fixture').toString('base64'), mimeType: 'audio/wav', format: 'verbose_json' } }
  const first = await host.services.actions.invoke(input, ctx), again = await host.services.actions.invoke(input, ctx)
  assertContract('ActionInvocation', first); assert.equal(first.result.words[0].word, 'spoken'); assert.deepEqual(first.result, again.result); assert.equal(requests, 1); assert.match(signed.headers['content-type'], /^multipart\/form-data; boundary=/); assert.match(signed.body.toString(), /audio fixture/); assert.doesNotMatch(signed.body.toString(), /fixture-access/)
  await assert.rejects(host.services.actions.invoke({ ...input, input: { ...input.input, language: 'fr' } }, ctx), { code: 'GROK_ACTION_KEY_REUSED' })
})
test('an uncertain transcription response never causes a second upstream charge on retry', async t => {
  const host = createGrokHostServices(); t.after(() => host.close()); let value = null, revision = 0, calls = 0
  const ctx = { ...context(), state: { async withActionLease(_key, operation) { return operation() }, async read() { return { value, revision } }, async compareAndSwap(_key, expected, next) { assert.equal(expected, revision); revision++; value = next } }, transport: { async requestJson() { calls++; throw Object.assign(new Error('fixture lost response'), { code: 'CONNECTION_CLOSED' }) } } }
  const input = { accountRef, requestId: 'action1', actionId: 'transcribe', state: 'pending', idempotencyKey: 'once', input: { audio: 'eA==', mimeType: 'audio/wav' } }
  await assert.rejects(host.services.actions.invoke(input, ctx), { code: 'CONNECTION_CLOSED' }); await assert.rejects(host.services.actions.invoke(input, ctx), { code: 'GROK_TRANSCRIPTION_RESULT_UNKNOWN' }); assert.equal(calls, 1)
})
