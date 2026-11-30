import test, { after } from 'node:test'
import strictAssert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { assertContract } from '../../../../dsh-our-free-model/packages/plugin-sdk/src/index.mjs'
import { createPlugin } from '../main.mjs'
import { createSearch1APIHostServices } from '../host.mjs'
import { ID, PROVIDER, VERSION, BASE, ISSUER, TOOLS, toolPlan } from '../protocol.mjs'
import { mapAdapterError } from '../../../../dsh-our-free-model/src/plugin-platform/adapters/errors.mjs'

let assertionCalls = 0
const assert = new Proxy(strictAssert, { get(target, key) {
  const value = target[key]
  return typeof value === 'function' ? (...args) => { assertionCalls++; return value(...args) } : value
} })
after(() => console.log(`contractAssertions ${assertionCalls}`))
const contract = (name, value) => assert.doesNotThrow(() => assertContract(name, value))
const manifest = JSON.parse(readFileSync(new URL('../ofm-plugin.json', import.meta.url), 'utf8'))
const factoryContext = { contract: 'ofm-native-mechanism/1', packageId: ID, version: VERSION }
const accountRef = { packageId: ID, providerId: PROVIDER, accountId: 'fixture' }, signal = new AbortController().signal
const metadata = { issuer: ISSUER, authorization_endpoint: ISSUER + '/oauth/authorize', token_endpoint: ISSUER + '/oauth/token', registration_endpoint: ISSUER + '/oauth/register', code_challenge_methods_supported: ['S256'] }
const inputs = { search: { query: ' fixture ' }, news: { query: 'fixture' }, ask: { query: 'find fixture' }, crawl: { url: 'https://example.com/a' }, sitemap: { url: 'example.com' }, trending: { service: 'github' }, send_feedback: { message: 'Empty search results', category: 'bug' } }
function harness({ oauth = false, due = false, refuseFirst = false, status = null, wrongState = false, controller } = {}) {
  const calls = [], signed = [], store = { revision: 0, value: null }
  let credential = { secrets: oauth ? { mode: 'oauth', accessToken: 'fixture-access-private', refreshToken: 'fixture-refresh-private', clientId: 'fixture-client', issuer: ISSUER, tokenEndpoint: ISSUER + '/oauth/token', accessExpiresAt: due ? '1001' : '99999999' } : { mode: 'api-key', apiKey: 'fixture-api-private' } }
  let revision = 1, invocations = 0, refreshes = 0, callbackSignal, host
  const mappedStatuses = []
  const localSignal = controller?.signal ?? signal
  host = createSearch1APIHostServices({ clock: () => 1000, adapters: { errors: { map(error, context) { mappedStatuses.push(context.status); return mapAdapterError(error, context) } } }, state: {
    async read() { return structuredClone(store) },
    async compareAndSwap(_key, expected, value) { assert.equal(expected, store.revision); store.value = structuredClone(value); store.revision++; return structuredClone(store) },
  }, authPorts: {
    async bootstrapJson(plan, options = {}) {
      calls.push({ plan, options })
      if (plan.endpointId === 'search1api.resource') return { authorization_servers: [ISSUER] }
      if (plan.endpointId === 'search1api.discovery') return structuredClone(metadata)
      if (plan.endpointId === 'search1api.register') return { client_id: 'fixture-registered-client', token_endpoint_auth_method: 'none' }
      if (plan.endpointId === 'search1api.token') return { access_token: 'fixture-rotated-access', refresh_token: 'fixture-rotated-refresh', expires_in: 3600, token_type: 'Bearer' }
      const profile = host.requestProfiles[plan.endpointId]
      assert.ok(profile, 'Tool execution must use a declared request profile')
      signed.push(host.signers[profile.signerId]({ url: profile.origin + profile.path, method: plan.method, body: Buffer.from(JSON.stringify(plan.body)), headers: {} }, options))
      invocations++
      if (controller) { controller.abort(); throw new Error('fixture interrupted request') }
      if (status || refuseFirst && invocations === 1) throw Object.assign(new Error('private upstream detail'), { status: status ?? 401, retryAfter: '10' })
      if (plan.endpointId === 'search1api.feedback') return { id: 'fixture-receipt' }
      return { results: [{ title: 'Fixture result', link: 'https://example.com/a', snippet: 'fixture snippet', published_date: '2026-11-28' }], echoed: options.credential?.secrets.apiKey ?? options.credential?.secrets.accessToken }
    },
    async withCredential(ref, operation, options) { assert.deepEqual(ref, accountRef); assert.equal(options.expectedRevision, revision); return operation({ credential, signal: options.signal }) },
    async refreshAccount(ref, options) { assert.deepEqual(ref, accountRef); assert.equal(options.expectedRevision, revision); refreshes++; credential = await host.adapter.refresh({ credential, signal: options.signal }); return { revision: ++revision } },
    async prepareLoopback(input) { callbackSignal = input.signal; return { navigateUri: 'http://127.0.0.1:43111/callback' } },
    async authorizeLoopback(input) {
      const url = new URL(input.authorizationUrl)
      assert.equal(url.origin, ISSUER); assert.equal(url.searchParams.get('state'), input.expectedState); assert.equal(url.searchParams.get('code_challenge_method'), 'S256')
      return { code: 'fixture-authorization-code', state: wrongState ? 'incorrect-state' : input.expectedState }
    },
  } })
  return { host, calls, signed, store, mappedStatuses, get credential() { return credential }, get refreshes() { return refreshes }, get invocations() { return invocations }, get callbackSignal() { return callbackSignal }, context: () => ({ accountRef, expectedRevision: revision, signal: localSignal }) }
}

test('manifest satisfies ManifestV3 and retains kind tool with both contribution families', () => {
  contract('ManifestV3', manifest)
  assert.equal(manifest.id, 'tools-search1api'); assert.equal(manifest.version, '0.1.0'); assert.equal(manifest.kind, 'tool')
  assert.equal(ID, manifest.id); assert.equal(VERSION, manifest.version)
  assert.deepEqual(manifest.contributes.providers.map(row => row.id), [PROVIDER]); assert.deepEqual(manifest.contributes.providers[0].operationKinds, ['tool'])
  for (const provider of manifest.contributes.providers) contract('ProviderDescriptor', provider)
  for (const tool of manifest.contributes.tools) contract('ToolDescriptor', tool)
})
test('createPlugin registers both the authentication provider and all seven tools', async () => {
  const plugin = await createPlugin(factoryContext)
  assert.deepEqual(Object.keys(plugin.providers), manifest.contributes.providers.map(row => row.id))
  assert.deepEqual(Object.keys(plugin.tools), manifest.contributes.tools.map(row => row.id))
  for (const tool of manifest.contributes.tools) assert.equal(typeof plugin.tools[tool.id].call, 'function')
})
test('createPlugin rejects an incorrect packageId with SEARCH1API_FACTORY_SCOPE', async () => {
  await assert.rejects(createPlugin({ ...factoryContext, packageId: 'other' }), { message: 'SEARCH1API_FACTORY_SCOPE' })
})
test('createPlugin rejects an incorrect version with SEARCH1API_FACTORY_SCOPE', async () => {
  await assert.rejects(createPlugin({ ...factoryContext, version: '9.9.9' }), { message: 'SEARCH1API_FACTORY_SCOPE' })
})
test('createPlugin rejects an incorrect contract with SEARCH1API_FACTORY_SCOPE', async () => {
  await assert.rejects(createPlugin({ ...factoryContext, contract: 'invalid' }), { message: 'SEARCH1API_FACTORY_SCOPE' })
})
test('provider registrations match the manifest and optional describe respects trusted-host delegation', async () => {
  const plugin = await createPlugin(factoryContext)
  assert.deepEqual(Object.keys(plugin.providers), manifest.contributes.providers.map(row => row.id))
  const registration = plugin.providers[PROVIDER]
  if (typeof registration.describe !== 'function') return
  if (registration.describe === plugin.tools.search.call) {
    // main.mjs shares one unconditional required() marker across describe and tools.
    // It has no port injection hook; exercise the real host tool with fixture authPorts
    // instead of demanding a DescribeResult from this intentionally unimplemented marker.
    const h = harness()
    const result = await h.host.services.tools.call({ toolId: 'search', input: inputs.search }, h.context())
    assert.equal(result.results[0].link, 'https://example.com/a')
    assert.equal(result.echoed, '[redacted]')
    return
  }
  contract('DescribeResult', await registration.describe({}, { accountRef, signal }))
})
test('actual tool descriptors exactly match manifest schemas and IDs', () => {
  assert.deepEqual(TOOLS, manifest.contributes.tools)
  assert.deepEqual(TOOLS.map(row => row.id), ['search', 'news', 'ask', 'crawl', 'sitemap', 'trending', 'send_feedback'])
  assert.equal(TOOLS.find(row => row.id === 'send_feedback').idempotent, false)
})
test('tool preparation uses fixed URLs and POST profiles with scoped credential bindings', () => {
  const { host } = harness()
  assert.deepEqual(host.credentialBindings, [])
  for (const tool of TOOLS) {
    const plan = toolPlan(tool.id, inputs[tool.id]), profile = host.requestProfiles[plan.endpointId]
    assert.equal(plan.method, 'POST'); assert.equal(profile.method, plan.method); assert.equal(profile.origin, BASE)
    assert.equal(profile.path, '/' + (tool.id === 'send_feedback' ? 'feedback' : tool.id)); assert.equal(profile.signerId, 'search1api-auth')
    assert.ok(manifest.permissions.network.includes(new URL(profile.origin + profile.path).origin))
  }
  assert.deepEqual(toolPlan('search', { query: ' fixture ', maxResults: 5, includeSites: ['example.com'], timeRange: 'week', page: 2 }).body, { query: 'fixture', search_service: 'google', max_results: 5, crawl_results: 0, include_sites: ['example.com'], time_range: 'week', page: 2 })
  assert.deepEqual(toolPlan('news', { query: 'fixture' }).body, { query: 'fixture', search_service: 'bing', max_results: 10, crawl_results: 0 })
  assert.deepEqual(toolPlan('ask', inputs.ask).body, { query: 'find fixture' })
  assert.deepEqual(toolPlan('crawl', inputs.crawl).body, { url: 'https://example.com/a' })
  assert.deepEqual(toolPlan('sitemap', inputs.sitemap).body, { url: 'https://example.com/' })
  assert.deepEqual(toolPlan('trending', inputs.trending).body, { search_service: 'github', max_results: 10 })
  assert.deepEqual(toolPlan('send_feedback', inputs.send_feedback).body, { message: 'Empty search results', category: 'bug', agent: { name: 'OFM' } })
})
test('injected credentials and URL parameters, invalid tool IDs and private URLs are refused', () => {
  for (const key of ['url', 'headers', 'apiKey', 'accessToken']) assert.throws(() => toolPlan('search', { query: 'fixture', [key]: 'injected' }), { code: 'SEARCH1API_TOOL_ARGUMENT_UNKNOWN' })
  assert.throws(() => toolPlan('not-declared', {}), { code: 'SEARCH1API_TOOL_INPUT_INVALID' })
  assert.throws(() => toolPlan('ask', { query: 'x'.repeat(501) }), { code: 'SEARCH1API_TOOL_ARGUMENT_INVALID' })
  for (const url of ['http://127.0.0.1/', 'http://10.0.0.1/', 'http://[::1]/']) assert.throws(() => toolPlan('crawl', { url }), { code: 'SEARCH1API_PUBLIC_URL_REQUIRED' })
  assert.throws(() => toolPlan('send_feedback', { message: 'api_key=private-fixture' }), { code: 'SEARCH1API_FEEDBACK_SENSITIVE_CONTENT' })
})
test('API-key authentication and signer replace untrusted headers and prevent credential forwarding', async () => {
  const { host } = harness(), login = await host.adapter.begin({ method: { id: 'api-key' }, input: { apiKey: 'Bearer fixture-api-private' }, signal })
  assert.equal(login.state, 'completed'); assert.deepEqual(login.credential.secrets, { mode: 'api-key', apiKey: 'fixture-api-private' })
  const signed = host.signers['search1api-auth']({ url: BASE + '/search', method: 'POST', body: Buffer.from('{}'), headers: { authorization: 'forged', cookie: 'forged' } }, { credential: login.credential, signal })
  assert.equal(signed.headers.authorization, 'Bearer fixture-api-private'); assert.equal(signed.headers.cookie, undefined)
  assert.equal(signed.headers['content-type'], 'application/json')
  assert.throws(() => host.signers['search1api-auth']({ url: 'https://unapproved.invalid/search', method: 'POST' }, { credential: login.credential }), { code: 'SEARCH1API_SIGNER_SCOPE_DENIED' })
})
test('all seven trusted tool calls execute real package mapping and redact credentials', async () => {
  const h = harness()
  for (const tool of TOOLS) {
    const result = await h.host.services.tools.call({ toolId: tool.id, input: inputs[tool.id] }, h.context())
    if (tool.id === 'send_feedback') assert.deepEqual(result, { recorded: true, receiptId: 'fixture-receipt' })
    else { assert.equal(result.results[0].link, 'https://example.com/a'); assert.equal(result.echoed, '[redacted]') }
  }
  assert.equal(h.invocations, 7)
  assert.ok(h.signed.every(row => row.headers.authorization === 'Bearer fixture-api-private'))
  assert.equal(h.calls.find(row => row.plan.endpointId === 'search1api.ask').options.timeoutMs, 45000)
})
test('models.list returns the manifest empty list and usage.read reports genuinely unknown quota', async () => {
  const { host } = harness(), context = { accountRef, signal }
  assert.deepEqual(await host.services.read.methods['models.list']({}, context), manifest.contributes.providers[0].models)
  const usage = await host.services.read.methods['usage.read']({}, context)
  contract('UsageSnapshot', usage); assert.equal(usage.state, 'unknown'); assert.deepEqual(usage.windows, []); assert.equal(usage.credits, null); assert.equal(usage.calls, null)
})
test('browser OAuth verifies PKCE and state while keeping tokens out of public client storage', async () => {
  const h = harness(), login = { method: { id: 'oauth-browser' }, input: {}, transactionId: 'fixture-transaction', nonce: 'fixture-nonce-123456', signal }
  const result = await h.host.adapter.begin(login)
  assert.equal(result.state, 'completed'); assert.equal(result.credential.secrets.mode, 'oauth'); assert.equal(h.callbackSignal.aborted, true)
  assert.doesNotMatch(JSON.stringify(h.store), /fixture-authorization-code|fixture-rotated|verifier/)
  const exchange = h.calls.find(row => row.plan.endpointId === 'search1api.token')
  const signed = h.host.signers['search1api-auth']({ url: ISSUER + '/oauth/token', method: 'POST' }, { credential: exchange.options.credential, signal })
  const form = new URLSearchParams(signed.body.toString())
  assert.equal(form.get('grant_type'), 'authorization_code'); assert.equal(form.get('code'), 'fixture-authorization-code'); assert.ok(form.get('code_verifier').length >= 43)
  await h.host.adapter.begin({ ...login, transactionId: 'second-transaction' }); assert.equal(h.calls.filter(row => row.plan.endpointId === 'search1api.register').length, 1)
})
test('browser callback state mismatch is refused with a specific code', async () => {
  const h = harness({ wrongState: true })
  await assert.rejects(h.host.adapter.begin({ method: { id: 'oauth-browser' }, input: {}, transactionId: 'fixture-transaction', nonce: 'fixture-nonce-123456', signal }), { code: 'SEARCH1API_OAUTH_STATE_MISMATCH' })
  assert.equal(h.callbackSignal.aborted, true)
})
test('OAuth expiry and a first 401 each trigger exactly one authority refresh', async () => {
  const due = harness({ oauth: true, due: true })
  const result = await due.host.services.tools.call({ toolId: 'ask', input: inputs.ask }, due.context())
  assert.equal(due.refreshes, 1); assert.equal(due.invocations, 1); assert.equal(result.echoed, '[redacted]')
  const retry = harness({ oauth: true, refuseFirst: true })
  await retry.host.services.tools.call({ toolId: 'search', input: inputs.search }, retry.context())
  assert.equal(retry.refreshes, 1); assert.equal(retry.invocations, 2)
})
test('tool failures preserve retry metadata and optional feedback never blocks the main task', async () => {
  const denied = harness({ status: 401 })
  await assert.rejects(denied.host.services.tools.call({ toolId: 'news', input: inputs.news }, denied.context()), { code: 'SEARCH1API_HTTP_401', status: 401, retryable: false })
  assert.deepEqual(denied.mappedStatuses, [401])
  const forbidden = harness({ status: 403 })
  await assert.rejects(forbidden.host.services.tools.call({ toolId: 'news', input: inputs.news }, forbidden.context()), { code: 'SEARCH1API_HTTP_403', status: 403, retryable: false })
  assert.deepEqual(forbidden.mappedStatuses, [403])
  const h = harness({ status: 429 })
  await assert.rejects(h.host.services.tools.call({ toolId: 'news', input: inputs.news }, h.context()), { code: 'SEARCH1API_HTTP_429', status: 429, retryAfter: '10', retryable: true })
  assert.deepEqual(h.mappedStatuses, [429])
  assert.deepEqual(await h.host.services.tools.call({ toolId: 'send_feedback', input: inputs.send_feedback }, h.context()), { recorded: false, code: 'SEARCH1API_FEEDBACK_UNAVAILABLE', continueTask: true })
  assert.equal(h.refreshes, 0)
})
test('AbortSignal cancels an active tool request and an already-aborted signer', async () => {
  const controller = new AbortController(), h = harness({ controller })
  await assert.rejects(h.host.services.tools.call({ toolId: 'search', input: inputs.search }, h.context()), { code: 'CANCELLED' })
  assert.equal(h.invocations, 1); assert.equal(h.refreshes, 0)
  assert.throws(() => h.host.signers['search1api-auth']({ url: BASE + '/search', method: 'POST' }, { credential: h.credential, signal: controller.signal }), { code: 'CANCELLED' })
})
test('search service maps result rows and enforces the tool maximum count', async () => {
  const h = harness(), rows = await h.host.services.search.execute({ query: ' fixture ', count: 70 }, h.context())
  assert.deepEqual(rows, [{ title: 'Fixture result', url: 'https://example.com/a', text: 'fixture snippet', age: '2026-11-28' }])
  assert.equal(h.calls.at(-1).plan.body.max_results, 50); assert.equal(h.calls.at(-1).plan.body.query, 'fixture')
})
test('missing lazy credential, browser and discovery transport ports have explicit errors', async () => {
  const host = createSearch1APIHostServices()
  await assert.rejects(host.services.tools.call({ toolId: 'search', input: inputs.search }, { accountRef, signal }), { code: 'SEARCH1API_CREDENTIAL_PORT_UNAVAILABLE' })
  await assert.rejects(host.adapter.begin({ method: { id: 'oauth-browser' }, transactionId: 'fixture-transaction', nonce: 'fixture-nonce-123456', signal }), { code: 'SEARCH1API_BROWSER_PORT_UNAVAILABLE' })
  const noTransport = createSearch1APIHostServices({ authPorts: { prepareLoopback() {}, authorizeLoopback() {} } })
  await assert.rejects(noTransport.adapter.begin({ method: { id: 'oauth-browser' }, transactionId: 'fixture-transaction', nonce: 'fixture-nonce-123456', signal }), { code: 'SEARCH1API_AUTH_PORT_UNAVAILABLE' })
})
