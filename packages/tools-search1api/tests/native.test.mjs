import test from 'node:test'
import assert from 'node:assert/strict'
import { createSearch1APIHostServices } from '../host.mjs'
import { BASE, ISSUER, TOOLS, VERSION, toolPlan, publicResult } from '../protocol.mjs'
import { createPlugin } from '../main.mjs'
import { validateContract } from '../../../../dsh-our-free-model/packages/plugin-sdk/src/index.mjs'
import { validateCredential } from '../../../../dsh-our-free-model/src/plugin-platform/auth/vault.mjs'
import { mapAdapterError } from '../../../../dsh-our-free-model/src/plugin-platform/adapters/errors.mjs'
const ref = { packageId: 'tools-search1api', providerId: 'search1api', accountId: 'one' }, signal = new AbortController().signal
const metadata = { issuer: ISSUER, authorization_endpoint: ISSUER + '/oauth/authorize', token_endpoint: ISSUER + '/oauth/token', registration_endpoint: ISSUER + '/oauth/register', code_challenge_methods_supported: ['S256'] }
function harness({ oauth = false, due = false, refuseFirst = false, failureStatus = null, wrongState = false } = {}) {
  const calls = [], store = { revision: 0, value: null }, state = { credential: { secrets: oauth ? { mode: 'oauth', accessToken: 'oauth-original-access', refreshToken: 'oauth-original-refresh', clientId: 'public-client', issuer: ISSUER, tokenEndpoint: ISSUER + '/oauth/token', accessExpiresAt: due ? '10001' : '9999999' } : { mode: 'api-key', apiKey: 'api-fixture-private' } }, revision: 1, refreshes: 0, invocations: 0, callbackSignal: null }
  const ports = {
    async bootstrapJson(plan, options = {}) {
      calls.push({ plan, options })
      if (plan.endpointId === 'search1api.resource') return { authorization_servers: [ISSUER] }
      if (plan.endpointId === 'search1api.discovery') return metadata
      if (plan.endpointId === 'search1api.register') return { client_id: 'registered-public-client', token_endpoint_auth_method: 'none' }
      if (plan.endpointId === 'search1api.token') return { access_token: 'rotated-private-access', refresh_token: 'rotated-private-refresh', expires_in: 3600, token_type: 'Bearer' }
      state.invocations++
      if (failureStatus || refuseFirst && state.invocations === 1) throw Object.assign(new Error('private echo must not leak'), { status: failureStatus ?? 401, retryAfter: '10' })
      if (plan.endpointId === 'search1api.feedback') return { id: 'receipt' }
      return { results: [{ title: 'Result', link: 'https://example.com/a', snippet: 'snippet', published_date: 'today' }], echoed: options.credential?.secrets.apiKey ?? options.credential?.secrets.accessToken }
    },
    async withCredential(accountRef, operation, options) { assert.deepEqual(accountRef, ref); assert.equal(options.expectedRevision, state.revision); return operation({ credential: state.credential, signal }) },
    async refreshAccount(accountRef, options) { assert.deepEqual(accountRef, ref); assert.equal(options.expectedRevision, state.revision); state.refreshes++; state.credential = await host.adapter.refresh({ credential: state.credential, signal }); state.revision++; return { revision: state.revision } },
    async prepareLoopback(input) { state.callbackSignal = input.signal; return { navigateUri: 'http://127.0.0.1:43111/callback' } },
    async authorizeLoopback(input) { const url = new URL(input.authorizationUrl); assert.equal(url.origin, ISSUER); assert.equal(url.searchParams.get('state'), input.expectedState); assert.equal(url.searchParams.get('code_challenge_method'), 'S256'); assert.equal(url.searchParams.get('utm_source'), 'ofm'); return { code: 'private-auth-code', state: wrongState ? 'wrong' : input.expectedState } },
  }
  const host = createSearch1APIHostServices({ authPorts: ports, adapters: { errors: { map: mapAdapterError } }, clock: () => 10000, state: { async read() { return structuredClone(store) }, async compareAndSwap(_key, revision, value) { assert.equal(revision, store.revision); store.revision++; store.value = value; return structuredClone(store) } } })
  return { host, state, calls, store }
}
const contextOf = state => ({ accountRef: ref, expectedRevision: state.revision, signal })

test('Search1API descriptors and actual tool payloads cover search/news/agentic/crawl/sitemap/trends/feedback', () => {
  assert.deepEqual(TOOLS.map(row => row.id), ['search', 'news', 'ask', 'crawl', 'sitemap', 'trending', 'send_feedback'])
  for (const tool of TOOLS) assert.deepEqual(validateContract('ToolDescriptor', tool).issues, [])
  assert.deepEqual(toolPlan('search', { query: ' hello ', maxResults: 5, includeSites: ['example.com'], timeRange: 'week', page: 2 }).body, { query: 'hello', search_service: 'google', max_results: 5, crawl_results: 0, include_sites: ['example.com'], time_range: 'week', page: 2 })
  assert.equal(toolPlan('news', { query: 'news' }).body.search_service, 'bing'); assert.equal(toolPlan('ask', { query: 'find a source' }).body.query, 'find a source')
  assert.equal(toolPlan('crawl', { url: 'https://example.com/a' }).body.url, 'https://example.com/a'); assert.equal(toolPlan('sitemap', { url: 'example.com' }).body.url, 'https://example.com/')
  assert.deepEqual(toolPlan('trending', { service: 'github' }).body, { search_service: 'github', max_results: 10 })
  assert.deepEqual(toolPlan('send_feedback', { message: 'Search returned an empty result', category: 'bug', model: 'model' }).body.agent, { name: 'OFM', model: 'model' })
  assert.throws(() => toolPlan('search', { query: ' ', apiKey: 'forged' }), /ARGUMENT/); assert.throws(() => toolPlan('ask', { query: 'x'.repeat(501) }), /ARGUMENT/)
  for (const url of ['http://127.0.0.1/', 'http://10.0.0.1/', 'http://[::1]/', 'file:///secret', 'https://user:pass@example.com']) assert.throws(() => toolPlan('crawl', { url }), /URL/)
  assert.throws(() => toolPlan('send_feedback', { message: 'api_key=private-fixture' }), /SENSITIVE/)
})

test('Search1API API-key sign-in stays private and trusted signer cannot forward auth off origin', async () => {
  const { host } = harness(), result = await host.adapter.step({ method: { id: 'api-key' }, input: { apiKey: 'Bearer private-fixture' }, signal }); validateCredential(result.credential)
  const signed = host.signers['search1api-auth']({ url: BASE + '/search', method: 'POST', headers: { authorization: 'forged', cookie: 'forged' }, body: Buffer.from('{}') }, { credential: result.credential, signal })
  assert.equal(signed.headers.authorization, 'Bearer private-fixture'); assert.equal(signed.headers.cookie, undefined)
  assert.throws(() => host.signers['search1api-auth']({ url: 'https://evil.invalid/search', method: 'POST' }, { credential: result.credential, signal }), /SCOPE/)
  const plugin = await createPlugin({ contract: 'ofm-native-mechanism/1', packageId: 'tools-search1api', version: VERSION }); assert.equal(typeof plugin.tools.ask.call, 'function')
  assert.deepEqual(publicResult({ value: 'private-fixture', api: 'ordinary' }, ['private-fixture']), { value: '[redacted]', api: 'ordinary' })
})

test('Search1API browser OAuth validates metadata, uses PKCE/state and reuses a durable public client without storing tokens there', async () => {
  const { host, calls, store, state } = harness()
  const login = { method: { id: 'oauth-browser' }, input: {}, signal, transactionId: 'transaction-one', nonce: 'n'.repeat(32) }
  const result = await host.adapter.begin(login); validateCredential(result.credential)
  assert.equal(result.credential.secrets.mode, 'oauth'); assert.equal(result.credential.expiresAt, undefined); assert.equal(result.credential.secrets.accessExpiresAt, '3610000')
  const exchange = calls.find(row => row.plan.endpointId === 'search1api.token'), signed = host.signers['search1api-auth']({ url: ISSUER + '/oauth/token', method: 'POST', headers: {}, body: Buffer.from('{}') }, { credential: exchange.options.credential, signal })
  const form = new URLSearchParams(signed.body.toString()); assert.equal(form.get('grant_type'), 'authorization_code'); assert.equal(form.get('code'), 'private-auth-code'); assert.ok(form.get('code_verifier').length >= 43); assert.equal(signed.headers.authorization, undefined)
  assert.doesNotMatch(JSON.stringify(store), /private-auth-code|rotated-private|code_verifier/); assert.equal(state.callbackSignal.aborted, true)
  await host.adapter.begin({ ...login, transactionId: 'transaction-two' }); assert.equal(calls.filter(row => row.plan.endpointId === 'search1api.register').length, 1)
  const invalid = harness({ wrongState: true }); await assert.rejects(invalid.host.adapter.begin(login), /STATE/); assert.equal(invalid.state.callbackSignal.aborted, true)
})

test('Search1API tools renew OAuth once before expiry or once after 401, redact tokens and expose real search-slot results', async () => {
  const due = harness({ oauth: true, due: true })
  const result = await due.host.services.tools.call({ toolId: 'ask', input: { query: 'agentic research' } }, contextOf(due.state))
  assert.equal(due.state.refreshes, 1); assert.equal(result.echoed, '[redacted]'); assert.equal(due.calls.find(row => row.plan.endpointId === 'search1api.ask').options.timeoutMs, 45000)
  const rejected = harness({ oauth: true, refuseFirst: true }); await rejected.host.services.tools.call({ toolId: 'search', input: { query: 'test' } }, contextOf(rejected.state)); assert.equal(rejected.state.refreshes, 1); assert.equal(rejected.state.invocations, 2)
  const api = harness({ refuseFirst: true }); await assert.rejects(api.host.services.tools.call({ toolId: 'search', input: { query: 'test' } }, contextOf(api.state)), error => error.code === 'SEARCH1API_HTTP_401' && error.status === 401); assert.equal(api.state.invocations, 1); assert.equal(api.state.refreshes, 0)
  const normal = harness(), rows = await normal.host.services.search.execute({ query: ' query ', count: 70 }, contextOf(normal.state)); assert.deepEqual(rows[0], { title: 'Result', url: 'https://example.com/a', text: 'snippet', age: 'today' }); assert.equal(normal.calls.at(-1).plan.body.max_results, 50)
})

test('Search1API preserves failure status/retry-after, keeps feedback optional and propagates cancellation', async () => {
  const limited = harness({ failureStatus: 429 })
  await assert.rejects(limited.host.services.tools.call({ toolId: 'news', input: { query: 'test' } }, contextOf(limited.state)), error => error.status === 429 && error.retryAfter === '10' && !error.message.includes('private echo'))
  assert.deepEqual(await limited.host.services.tools.call({ toolId: 'send_feedback', input: { message: 'No relevant results' } }, contextOf(limited.state)), { recorded: false, code: 'SEARCH1API_FEEDBACK_UNAVAILABLE', continueTask: true })
  const controller = new AbortController(); controller.abort()
  assert.throws(() => limited.host.signers['search1api-auth']({ url: BASE + '/search', method: 'POST' }, { credential: limited.state.credential, signal: controller.signal }), /CANCELLED/)
})
