import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import vm from 'node:vm'
import { MessageChannel } from 'node:worker_threads'
import { assertContract } from '../../../../dsh-our-free-model/packages/plugin-sdk/src/index.mjs'
import { createFactoryHostServices } from '../host.mjs'
import { API, EU, WORKOS, CLIENT_ID, modelsOf, prepareRequest, usageOf } from '../protocol.mjs'
const signal = new AbortController().signal, accountRef = { packageId: 'factory', providerId: 'factory', accountId: 'account' }, owner = { owner: true, signal }, nonce = 'fixture-transaction-nonce'
const time = Date.UTC(2026, 10, 28), jwt = (extra = {}) => Buffer.from('{}').toString('base64url') + '.' + Buffer.from(JSON.stringify({ sub: 'user', email: 'fixture@example.invalid', org_id: 'workos-org', exp: Math.floor(time / 1000) + 3600, ...extra })).toString('base64url') + '.fixture'
const billing = { limits: { standard: { fiveHour: { usedPercent: 25, windowEnd: '2026-11-28T06:00:00Z' }, weekly: { usedPercent: 100 }, monthly: {} }, core: { fiveHour: { usedPercent: 50 } } }, extraUsageAllowed: true, extraUsageBalanceCents: 1234 }
function harness({ who = {}, grants = [], configuration = {}, savedValue = null } = {}) {
  let host, credential, revision = 1, now = time, pollIndex = 0, deviceResults = [{ status: 400, body: { error: 'authorization_pending' } }, { status: 400, body: { error: 'slow_down' } }, { status: 200, body: { access_token: jwt(), refresh_token: 'device-refresh', user: { email: 'fixture@example.invalid', id: 'user' } } }], refreshError = null
  const calls = [], saved = { revision: 0, value: savedValue }, refreshes = []
  const authPorts = { async bootstrapJson(plan, options) {
    calls.push({ plan, options }); const profile = host.requestProfiles[plan.endpointId]
    if (!profile) throw new Error('unexpected profile')
    if (profile.origin === WORKOS) {
      assert.deepEqual(profile.acceptedStatuses, [200, 400]); assert.equal(profile.responseEnvelope, true)
      if (profile.path.endsWith('/authorize/device')) return { status: 200, body: { device_code: 'private-device-code', user_code: 'ABCD-EFGH', verification_uri_complete: 'https://auth.factory.ai/device?user_code=ABCD-EFGH', interval: 1, expires_in: 600 } }
      if (plan.body.grant_type === 'refresh_token') return refreshError ?? { status: 200, body: { access_token: jwt({ generation: calls.length }), refresh_token: 'rotated-' + calls.length } }
      return deviceResults[Math.min(pollIndex++, deviceResults.length - 1)]
    }
    if (profile.path === '/api/cli/whoami') return { orgId: 'factory-org', userId: 'user', email: 'fixture@example.invalid', region: 'us', ...who }
    if (profile.path === '/api/cli/org') return { workosOrgIds: ['workos-first'] }
    if (profile.path === '/api/billing/limits') return billing
    throw new Error('unexpected request ' + profile.path)
  }, async withCredential(ref, operation, options) { assert.deepEqual(ref, accountRef); if (options.expectedRevision !== undefined && options.expectedRevision !== revision) throw Object.assign(new Error('conflict'), { code: 'AUTH_REVISION_CONFLICT' }); return operation({ credential, signal }) }, async refreshAccount(ref) { refreshes.push(ref); const next = await host.adapter.refresh({ credential, accountRef, signal }); credential = next.credential; revision++; return { revision } } }
  const settings = { async read() { return structuredClone(saved) }, async compareAndSwap(expected, value) { if (expected !== saved.revision) throw new Error('REVISION_CONFLICT'); saved.value = structuredClone(value); return { revision: ++saved.revision, value } } }
  host = createFactoryHostServices({ authPorts, settings, approvedOrigins: [API, EU, WORKOS, ...grants], configuration, clock: () => now })
  return { host, calls, saved, refreshes, get credential() { return credential }, get context() { return { accountRef, expectedRevision: revision, credentialRef: { id: 'credential', revision }, signal } }, set credential(value) { credential = value }, tick(milliseconds = 1000) { now += milliseconds }, results(value) { deviceResults = value; pollIndex = 0 }, refreshFailure(value) { refreshError = value }, async login(kind = 'manual-import', input) { const result = await host.adapter.begin({ method: { id: kind }, input: input ?? (kind === 'api-key' ? { apiKey: 'fk-fixture-key' } : { accessToken: jwt(), refreshToken: 'fixture-refresh' }), transactionId: 'transaction', nonce, signal }); credential = result.credential; return result }, saveResult(result) { credential = result.credential }, rpc(method, input) { return host.services.pages.rpc({ pageId: 'settings', method, input }, owner) }, sign(request) { const plan = prepareRequest(request, { accountRef, signal }); return host.signers['factory-api']({ url: plan.url, method: plan.method, body: Buffer.from(JSON.stringify(plan.body)), headers: {} }, { credential, signal }) } }
}
const envelope = (model = 'claude-sonnet-5', input = { messages: [{ role: 'system', content: 'Keep the user task intact.' }, { role: 'user', content: 'Question' }] }, id = 'request') => ({ requestId: id, accountRef, kind: 'chat', modelId: model, sessionId: 'session', input, extensions: { ofmCredentialRef: { id: 'credential', revision: 1 }, ofmModelMetadata: { factoryOrigin: API } } })
test('Factory device flow distinguishes private HTTP400 pending, slowdown, denial/expiry and transaction binding', async () => {
  const h = harness(); let progress = await h.host.adapter.begin({ method: { id: 'device-code' }, transactionId: 'transaction', nonce, input: {}, signal })
  assert.equal(progress.state, 'waiting'); assert.equal(progress.presentation.userCode, 'ABCD-EFGH'); assert.doesNotMatch(JSON.stringify(progress.presentation), /private-device-code/)
  const step = state => h.host.adapter.step({ method: { id: 'device-code' }, transactionId: 'transaction', nonce, privateState: state, input: {}, signal })
  const count = h.calls.length; await step(progress.privateState); assert.equal(h.calls.length, count)
  h.tick(); progress = await step(progress.privateState); assert.equal(progress.state, 'waiting'); assert.equal(progress.privateState.intervalMs, 1000)
  h.tick(); progress = await step(progress.privateState); assert.equal(progress.privateState.intervalMs, 2000)
  h.tick(2000); progress = await step(progress.privateState); assert.equal(progress.state, 'completed'); h.saveResult(progress); assert.equal(h.credential.secrets.activeOrganizationId, 'factory-org')
  await assert.rejects(h.host.adapter.step({ method: { id: 'device-code' }, transactionId: 'other', nonce, privateState: { transactionId: 'transaction', nonce, method: 'device-code' }, signal }), /MISMATCH/)
  const denied = harness(); denied.results([{ status: 400, body: { error: 'access_denied' } }]); const pending = await denied.host.adapter.begin({ method: { id: 'device-code' }, transactionId: 'transaction', nonce, input: {}, signal }); denied.tick(); await assert.rejects(denied.host.adapter.step({ method: { id: 'device-code' }, transactionId: 'transaction', nonce, privateState: pending.privateState, signal }), /DENIED/)
})
test('Factory imports/API keys verify whoami, respect region/on-prem grants and omit empty vault secrets', async () => {
  const h = harness({ who: { region: 'eu' } }); await h.login('api-key'); assert.equal(h.credential.secrets.apiOrigin, EU); assert.equal(h.credential.secrets.inferenceOrigin, EU); assert.equal(h.credential.secrets.activeOrganizationId, undefined); assert.equal(h.credential.expiresAt, undefined); assert.ok(Object.values(h.credential.secrets).every(value => typeof value === 'string' && value.length > 0))
  const onprem = harness({ who: { premBaseHostV2: 'prem.fixture.invalid' }, grants: ['https://prem.fixture.invalid'] }); await onprem.login(); assert.equal(onprem.credential.secrets.inferenceOrigin, 'https://prem.fixture.invalid')
  const denied = harness({ who: { premBaseHostV2: 'unapproved.fixture.invalid' } }); await assert.rejects(denied.login(), error => error.code === 'FACTORY_NETWORK_GRANT_REQUIRED' && error.requiredNetworkOrigins[0] === 'https://unapproved.fixture.invalid')
  await assert.rejects(h.login('api-key', { apiKey: 'wrong-key' }), /API_KEY_INVALID/)
})
test('Factory rotating refresh is shared and cached, refuses permanent grants and refreshes near token expiry', async () => {
  const h = harness(); await h.login(); const context = { credential: h.credential, accountRef, signal }
  const results = await Promise.all([h.host.adapter.refresh(context), h.host.adapter.refresh(context)])
  assert.equal(h.calls.filter(row => row.plan.body?.grant_type === 'refresh_token').length, 1); assert.equal(results[0].credential.secrets.accessToken, results[1].credential.secrets.accessToken)
  await h.host.adapter.refresh(context); assert.equal(h.calls.filter(row => row.plan.body?.grant_type === 'refresh_token').length, 1)
  h.credential = { ...results[0].credential, expiresAt: time + 10000 }; await h.host.beforeRequest({}, h.context); assert.equal(h.refreshes.length, 1)
  const expired = harness(); await expired.login(); expired.refreshFailure({ status: 400, body: { error: 'invalid_grant' } }); await assert.rejects(expired.host.adapter.refresh({ credential: expired.credential, signal }), /REAUTH_REQUIRED/)
})
test('Factory periodically reconciles long-lived API-key region/org without spending OAuth refresh tokens', async () => {
  const who = { region: 'us' }, h = harness({ who }); await h.login('api-key')
  const reads = () => h.calls.filter(row => h.host.requestProfiles[row.plan.endpointId]?.path === '/api/cli/whoami').length
  await h.host.beforeRequest({}, h.context); assert.equal(reads(), 1)
  h.tick(600000); await h.host.beforeRequest({}, h.context); assert.equal(reads(), 2); assert.equal(h.refreshes.length, 0)
  who.region = 'eu'; h.tick(600000); await h.host.beforeRequest({}, h.context); assert.equal(h.refreshes.length, 1); assert.equal(h.credential.secrets.inferenceOrigin, EU)
  assert.equal(h.calls.some(row => row.plan.body?.grant_type === 'refresh_token'), false)
})
test('Factory compiled registry preserves model families, limits, Fast variants, promotions and explicit entitlement uncertainty', async () => {
  const h = harness(); await h.login(); const rows = await h.host.services.read.methods['models.list']({}, h.context)
  assert.ok(rows.length > 50); for (const row of rows) assertContract('ModelDescriptor', row)
  assert.equal(rows.find(row => row.upstreamId === 'gemini-4-neon').wire, 'gemini'); assert.equal(rows.find(row => row.upstreamId === 'gpt-6.2-astra').wire, 'openai-responses'); assert.ok(rows.every(row => row.extensions.catalogSource.includes('not live entitlement')))
  assert.equal(rows.some(row => /ultra-fast|ultrafast/.test(row.upstreamId)), false)
  const active = modelsOf(accountRef, API, time).find(row => row.upstreamId === 'gemini-4-argon'), ended = modelsOf(accountRef, API, Date.UTC(2027, 0, 2)).find(row => row.upstreamId === 'gemini-4-argon'); assert.ok(active.extensions.rate < ended.extensions.rate)
})
test('Factory native preparation/signing preserves four wires, source Droid compatibility, provider headers and Fast Mode routing', async () => {
  const h = harness(); await h.login()
  for (const [index, model] of ['claude-sonnet-5', 'gpt-6.2-astra', 'glm-5.3', 'gemini-4-neon'].entries()) { const request = envelope(model, undefined, 'wire-' + index), plan = prepareRequest(request, { accountRef }); assertContract('PreparedRequest', plan); const signed = h.sign(request), body = JSON.parse(signed.body); assert.equal(signed.headers.authorization.startsWith('Bearer '), true); assert.doesNotMatch(JSON.stringify(body), /ofmRequestId|ofmSessionId/); if (model === 'gemini-4-neon') assert.equal(Object.keys(body)[0], 'model') }
  const fast = h.sign(envelope('claude-opus-5-5', { messages: [{ role: 'user', content: 'Question' }], speed: 'fast' }, 'fast')); assert.equal(JSON.parse(fast.body).model, 'claude-opus-5-5-fast'); assert.match(fast.headers['anthropic-beta'], /fast-mode/)
  const sampled = h.sign(envelope('gpt-6.2-astra', { messages: [{ role: 'user', content: 'Question' }], temperature: 0.4, top_p: 0.5 }, 'sampled')); const body = JSON.parse(sampled.body); assert.equal(body.temperature, undefined); assert.equal(body.top_p, undefined); assert.match(body.instructions, /You are Droid/); assert.equal(sampled.headers['x-api-provider'], 'openai')
  assert.throws(() => h.sign(envelope('claude-sonnet-5', undefined, 'wire-0')), /REQUEST_ID_IN_USE/)
  assert.throws(() => prepareRequest(envelope('not-in-source'), { accountRef }), /REQUEST_INVALID/)
})
test('Factory aliases refused tools, wraps root composition schemas and incrementally restores the original name/arguments', async () => {
  const h = harness(); await h.login(); const request = envelope('claude-sonnet-5', { messages: [{ role: 'user', content: 'Use the tool' }], tools: [{ type: 'function', function: { name: 'bash', parameters: { oneOf: [{ type: 'object', properties: { cmd: { type: 'string' } }, required: ['cmd'] }] } } }] }, 'tools')
  const signed = h.sign(request), body = JSON.parse(signed.body), alias = body.tools[0].name; assert.notEqual(alias, 'bash'); assert.ok(body.tools[0].input_schema.properties.arguments.oneOf)
  const frames = [{ type: 'content_block_start', index: 0, content_block: { type: 'tool_use', id: 'call', name: alias, input: {} } }, { type: 'content_block_delta', index: 0, delta: { type: 'input_json_delta', partial_json: JSON.stringify({ arguments: { cmd: 'echo hi' } }) } }, { type: 'content_block_stop', index: 0 }]
  const source = async function* () { const bytes = Buffer.from(frames.map(value => `event: ${value.type}\ndata: ${JSON.stringify(value)}\n\n`).join('')); for (let index = 0; index < bytes.length; index += 13) yield bytes.subarray(index, index + 13) }
  let output = ''; for await (const chunk of h.host.responseTransforms['factory-compat'](source(), { requestId: request.requestId, responseProtocol: 'anthropic-messages', signal })) output += Buffer.from(chunk)
  assert.match(output, /"name":"bash"/); assert.match(output, /echo hi/); assert.doesNotMatch(output, /\\"arguments\\"/)
  assert.doesNotThrow(() => h.sign(request))
})
test('Factory private refusal recovery only proposes one bounded reprepare and preserves original text/remaining attachment', async () => {
  const h = harness(); await h.login(); const request = envelope('gpt-6.2-astra', { messages: [{ role: 'user', content: [{ type: 'text', text: 'Keep my task' }, { type: 'image_url', image_url: { url: 'data:image/png;base64,AAA' } }, { type: 'image_url', image_url: { url: 'data:image/png;base64,BBB' } }] }] }, 'size')
  h.sign(request); const result = await h.host.onRequestFailure({ request, status: 413 }, h.context); assert.equal(result.retry, true); assert.equal(result.input.messages[0].content[0].text, 'Keep my task'); assert.equal(result.input.messages[0].content.filter(part => part.type === 'image_url').length, 1); assert.equal(request.input.messages[0].content.filter(part => part.type === 'image_url').length, 2)
  const policy = envelope('glm-5.3', { messages: [{ role: 'user', content: 'Question' }], tools: [{ type: 'function', function: { name: 'unknownClientTool', parameters: { type: 'object' } } }] }, 'policy'); h.sign(policy); assert.deepEqual(await h.host.onRequestFailure({ request: policy, status: 403, diagnostic: { code: 'content_policy_rejected' } }, h.context), { retry: true }); const retry = JSON.parse(h.sign(policy).body); assert.notEqual(retry.tools[0].function.name, 'unknownClientTool')
  assert.deepEqual(await h.host.onRequestFailure({ request: envelope(), status: 403, diagnostic: { message: 'Requested active organization is not accessible by this user' } }, h.context), { retry: true }); assert.equal(h.refreshes.length, 1)
  assert.deepEqual(await h.host.onRequestFailure({ request: envelope(), status: 429 }, h.context), { retry: false })
})
test('Factory WorkOS form signer cannot widen scope and factory signer cannot forward credentials across account origins', async () => {
  const h = harness(); await h.login(); const signed = h.host.signers['factory-workos']({ url: WORKOS + '/user_management/authenticate', method: 'POST', body: Buffer.from(JSON.stringify({ client_id: CLIENT_ID, grant_type: 'refresh_token', refresh_token: 'private-refresh' })) }); assert.equal(signed.headers['content-type'], 'application/x-www-form-urlencoded'); assert.match(String(signed.body), /refresh_token=private-refresh/)
  assert.throws(() => h.host.signers['factory-workos']({ url: WORKOS + '/other', method: 'POST', body: Buffer.from('{}') }), /SCOPE/)
  assert.throws(() => h.host.signers['factory-api']({ url: EU + '/api/llm/o/v1/responses', method: 'POST', body: Buffer.from('{}') }, { credential: h.credential }), /SCOPE/)
  const key = harness(); await key.login('api-key'); const request = key.sign(envelope('glm-5.3')); assert.equal(request.headers['x-factory-org-id'], undefined)
})
test('Factory usage keeps observed Standard/Core applicability, USD balance and missing counts unknown', () => {
  const usage = usageOf(billing, accountRef, time); assertContract('UsageSnapshot', usage); assert.equal(usage.windows.find(row => row.id === 'standard-fiveHour').remaining, 75); assert.ok(usage.extensions.windowApplicability['core-fiveHour'].models.includes('glm-5.3')); assert.equal(usage.windows.find(row => row.id === 'extra-usage').remaining, 12.34); assert.equal(usage.windows.find(row => row.id === 'standard-monthly').state, 'unknown'); assert.equal(usage.extensions.windowApplicability['standard-fiveHour'].aside, true)
  const strict = usageOf(billing, accountRef, time, true); assert.equal(strict.extensions.windowApplicability['standard-weekly'].appliesToAllModels, true); assert.equal(strict.extensions.windowApplicability['standard-weekly'].aside, false)
})
test('Factory owner options restore at initialization, use CAS and connect through a parent-owned MessagePort', async () => {
  const h = harness({ savedValue: { standardOnly: true, groupModels: true } }); await h.host.initialize(); assert.equal((await h.rpc('settings.load')).options.standardOnly, true)
  await assert.rejects(h.host.services.pages.rpc({ pageId: 'settings', method: 'settings.load' }, {}), /SCOPE/)
  await h.rpc('settings.save', { expectedRevision: 0, options: { standardOnly: false, groupModels: true } }); await assert.rejects(h.rpc('settings.save', { expectedRevision: 0, options: { standardOnly: true, groupModels: false } }), /REVISION/)
  const handlers = {}, fields = { standardOnly: { checked: true }, groupModels: { checked: false } }, nodes = new Map(), status = {}; let complete; const loaded = new Promise(resolve => { complete = resolve })
  Object.defineProperty(status, 'textContent', { get() { return this.value }, set(value) { this.value = value; if (value.startsWith('Connected to the host.')) complete() } })
  nodes.set('#settings', { elements: fields, addEventListener(type, fn) { handlers['form:' + type] = fn } }); nodes.set('#status', status); nodes.set('#save', {})
  const parent = { postMessage(value) { assert.equal(value.packageId, 'factory') } }, window = { parent, addEventListener(type, fn) { handlers[type] = fn } }
  vm.runInNewContext(fs.readFileSync(new URL('../page/page.mjs', import.meta.url), 'utf8'), { window, document: { querySelector(selector) { return nodes.get(selector) } }, setTimeout, clearTimeout, Map, Promise, Error })
  const { port1, port2 } = new MessageChannel(); port1.on('message', async message => { try { port1.postMessage({ id: message.id, result: await h.rpc(message.method, message.input) }) } catch { port1.postMessage({ id: message.id, error: true }) } }); handlers.message({ source: parent, data: { type: 'ofm:page:connect' }, ports: [port2] }); await loaded
  assert.equal(fields.standardOnly.checked, false); assert.equal(fields.groupModels.checked, true); assert.equal(nodes.get('#save').disabled, false); port1.close(); port2.close(); await h.host.close()
})
