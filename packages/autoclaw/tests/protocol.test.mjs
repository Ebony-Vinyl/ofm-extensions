import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { assertContract, normalizeManifestV3 } from '../../../sdk/index.mjs'
import { createPlugin } from '../main.mjs'
import {
  FALLBACK_MODELS, PROVIDERS, bareToken, campaignBreakdown, catalogHeaders, expiresAt,
  expiringSoonest, gatedOut, jwtClaim, mergeCheckinResults, modelDescriptor, parseCatalog, parseCatalogEntry, parseCheckinResult,
  parseError, parseWallets, providerHosts, safeCode, safeReplyText, shapeChatBody, signInHeaders, tokenCredential, unflag,
} from '../protocol.mjs'

const account = providerId => ({ packageId: 'autoclaw', providerId, accountId: `fixture-${providerId}` })
const deterministic = { hash: value => `d${String(value).length}`.padEnd(32, '0').slice(0, 32), now: () => 1_800_000_000_000 }

test('manifest validates both distinct region/provider identities and all declared files', () => {
  const manifest = normalizeManifestV3(JSON.parse(fs.readFileSync(new URL('../ofm-plugin.json', import.meta.url))))
  const compatibilityManifest = normalizeManifestV3(JSON.parse(fs.readFileSync(new URL('../manifest.json', import.meta.url))))
  assert.deepEqual(manifest, compatibilityManifest)
  assert.equal(manifest.extensions.sourceVersion, '0.2.46')
  assert.equal(manifest.extensions.sourceCommit, '545c080afdd20d38bc42181e1708f13b64064b82')
  assert.equal(manifest.extensions.npmIntegrity, null)
  assert.deepEqual(manifest.contributes.providers.map(row => row.id), ['autoclaw', 'autoclaw-cn'])
  assert.deepEqual(manifest.contributes.providers.map(row => row.authMethods.map(method => method.id)), [['google-oauth', 'zai-oauth'], ['sms']])
  assert.ok(manifest.files.includes('host.mjs'))
  assert.equal(manifest.permissions.network.length, 3)
})

test('region maps preserve separate auth and managed chat/catalog origins', () => {
  assert.equal(PROVIDERS.autoclaw.origin, 'https://autoglm-api.autoglm.ai')
  assert.equal(PROVIDERS['autoclaw-cn'].origin, 'https://autoglm-acceleration-api.zhipuai.cn')
  assert.equal(PROVIDERS['autoclaw-cn'].authOrigin, 'https://autoglm-api.zhipuai.cn')
  assert.deepEqual(providerHosts('autoclaw'), ['https://autoglm-api.autoglm.ai', 'https://autoglm-api.zhipuai.cn'])
  assert.deepEqual(providerHosts('autoclaw-cn'), ['https://autoglm-api.zhipuai.cn', 'https://autoglm-api.autoglm.ai'])
  assert.throws(() => providerHosts('other'), { code: 'AUTOCLOW_PROVIDER_UNKNOWN' })
})

test('token fields are private, bearer normalization is stable, JWT expiry wins over estimates', () => {
  const encode = value => Buffer.from(JSON.stringify(value)).toString('base64url')
  const access = `x.${encode({ exp: 2_000_000_000, sub: 'subject-1', device_id: 'device-1' })}.x`
  const refresh = `x.${encode({ source_id: 'agent-sms', device_id: 'device-1' })}.x`
  assert.equal(bareToken(`Bearer bearer ${access}`), access)
  assert.equal(jwtClaim(access, 'sub'), 'subject-1')
  assert.equal(expiresAt(access, 10, 500), 2_000_000_000_000 - 600_000)
  assert.deepEqual(tokenCredential({ access_token: `Bearer ${access}`, refresh_token: refresh }, null, 10), {
    secrets: { accessToken: access, refreshToken: refresh, deviceId: 'device-1', subject: 'subject-1' },
    expiresAt: 2_000_000_000_000 - 600_000,
  })
  assert.throws(() => tokenCredential({ access_token: 'access' }, null), { code: 'AUTOCLOW_TOKEN_RESPONSE_INVALID' })
  assert.equal(safeCode('001234'), 1234)
  assert.equal(safeCode('12a4'), '12a4')
})

test('protocol headers use provider-specific versions and separate access header placement', () => {
  const intl = signInHeaders('autoclaw', 'access', { ...deterministic, traceId: 'trace', hash: value => value })
  const cn = catalogHeaders('autoclaw-cn', 'access', { ...deterministic, traceId: 'trace', hash: value => value })
  assert.equal(intl['x-channel'], 'official')
  assert.equal(intl['x-version'], '2.0.3')
  assert.equal(intl.authorization, 'Bearer access')
  assert.equal(cn['x-channel'], 'AutoClaw26')
  assert.equal(cn['x-version'], '2.1.0')
  assert.equal(cn['user-agent'], 'AutoClaw/2.1.0')
})

test('catalog parser enforces the live list bound and rejects malformed rows as a unit', () => {
  assert.equal(parseCatalog('autoclaw', {}, account('autoclaw')), null)
  assert.equal(parseCatalog('autoclaw', { models: [null] }, account('autoclaw')), null)
  assert.equal(parseCatalog('autoclaw', { models: Array(129).fill('model') }, account('autoclaw')), null)
  assert.equal(parseCatalog('autoclaw', { models: [{ id: 'a' }, { id: 'a' }] }, account('autoclaw')), null)
})

test('dynamic catalogs retain supported models, metadata, gates, and account scope', () => {
  const rows = parseCatalog('autoclaw', { models: [
    { id: 'glm-new', name: 'GLM New', api: 'openai-completions', contextWindow: 131072, maxTokens: 32768, input: ['text', 'image'], reasoningLevels: ['low', 'high', 'bogus'], creditCostFactor: 2.25, metadata: { forbiddenNotice: { desc: 'Free quota resets in 24 hours' } } },
    { id: 'anthropic-only', api: 'anthropic-messages' },
    { id: 'entitled', metadata: { gates: [{ effect: 'hidden', dimension: 'entitlement', in: ['plan'] }] } },
  ] }, account('autoclaw'), 1000)
  // Entitlement is account-private and unavailable to a catalog parser; keep
  // the row while exposing its gate metadata for host/UI decisions.
  assert.equal(rows.length, 2)
  assert.equal(rows[0].upstreamId, 'glm-new')
  assert.deepEqual(rows[0].inputModalities, ['text', 'image'])
  assert.equal(rows[0].contextWindow, 131072)
  assert.equal(rows[0].pricing.creditFactor, 2.25)
  assert.equal(rows[0].extensions.resetHours, 24)
  assert.deepEqual(rows[0].extensions.reasoningLevels, ['low', 'high'])
  assert.deepEqual(rows[0].accountRef, account('autoclaw'))
  assert.deepEqual(rows[1].extensions.gates, [{ effect: 'hidden', dimension: 'entitlement', in: ['plan'] }])
  assert.equal(parseCatalogEntry('zai_auto').bare, true)
  assert.equal(gatedOut([{ effect: 'hidden', dimension: 'entitlement', in: ['subscribed'] }], { version: '2.0.3', channel: 'overseas' }), false)
  assert.equal(gatedOut([{ effect: 'hidden', dimension: 'channel', in: ['domestic'] }], { version: '2.0.3', channel: 'overseas' }), false)
})

test('per-account chat shaping preserves tool/multimodal data and changes only rejected body fields', () => {
  const original = { model: 'glm-new', max_tokens: 100, max_completion_tokens: 100, stream: true,
    messages: [{ role: 'system', content: [{ type: 'text', text: 'You are Codex.' }, { type: 'image_url', image_url: { url: 'https://fixture.invalid/image.png' } }] },
      { role: 'assistant', content: null, reasoning_content: 'private reasoning', tool_calls: [{ id: 'call-1', function: { name: 'search', arguments: { query: 'x' } } }] },
      { role: 'tool', tool_call_id: 'call-1', name: 'search', content: '{"ok":true}' }, { role: 'user', content: '中文' }],
    tools: [{ type: 'function', function: { name: 'search' } }], tool_choice: 'auto', temperature: 0.2 }
  const body = shapeChatBody(original)
  assert.equal(original.max_tokens, 100)
  assert.equal(body.max_tokens, undefined)
  assert.equal(body.max_completion_tokens, undefined)
  assert.equal(body.temperature, 0.2)
  assert.equal(body.stream, true)
  assert.match(body.messages[0].content[0].text, /^You are AutoClaw\./)
  assert.match(body.messages[0].content[1].text, /You are the Codex agent\./)
  assert.deepEqual(body.messages[0].content.find(part => part.type === 'image_url'), original.messages[0].content[1])
  assert.equal(body.messages[1].content, '')
  assert.equal(body.messages[1].reasoning_content, undefined)
  assert.equal(body.messages[1].tool_calls[0].function.arguments, '{"query":"x"}')
  assert.equal(body.messages[2].tool_call_id, 'call-1')
  assert.equal(body.messages[3].content, '中文')
  assert.equal(body.tools[0].function.name, 'search')
  assert.equal(shapeChatBody({ messages: [{ role: 'user', content: 'x' }], tools: [], tool_choice: 'none' }).tool_choice, undefined)
})

test('empty wallet balances remain unknown; real zero remains a known zero', () => {
  const unknown = parseWallets('autoclaw', account('autoclaw'), { total_balance: '' }, 10)
  assert.equal(unknown.state, 'unknown')
  assert.equal(unknown.credits, null)
  const zero = parseWallets('autoclaw', account('autoclaw'), { total_balance: '0', wallets: [] }, 11)
  assert.equal(zero.state, 'known')
  assert.equal(zero.credits, 0)
  assert.equal(zero.windows[0].remaining, 0)
  assertContract('UsageSnapshot', zero)
})

test('campaign ledger is filtered and reconciled by wallet instance and expiry', () => {
  const value = campaignBreakdown([
    { wallet_scope: 'other', mutation_type: 'credit', wallet_id: 'ignored', amount: 99 },
    { wallet_scope: 'campaign', mutation_type: 'credit', wallet_id: 'one', amount: 5000, description: 'Weekly +5000 credits', wallet_expires_at: 200 },
    { wallet_scope: 'campaign', mutation_type: 'debit', wallet_id: 'one', amount: -1250, wallet_expires_at: 200 },
    { wallet_scope: 'campaign', mutation_type: 'expire', wallet_id: 'two', amount: -800 },
  ], 100000)
  assert.deepEqual(value, { claimed: 5000, expired: 800, remaining: 3750, labels: ['Weekly'], expiresAt: 200000, expiresCredits: 3750 })
  assert.equal(campaignBreakdown([]), null)
})

test('check-in remains unknown unless the upstream confirms claim or prior completion', () => {
  assert.equal(parseCheckinResult({ success: true, reward_points: 0 }).outcome, 'claimed')
  assert.equal(parseCheckinResult({ already_completed: true, reward_points: 30 }).outcome, 'already-done')
  assert.equal(parseCheckinResult({ success: false }).outcome, 'unconfirmed')
  assert.equal(parseCheckinResult(null).credit, null)
})

test('quota, account ban, expired sign-in and ordinary errors have distinct classes', () => {
  assert.equal(parseError(403, { code: 810000, message: '额度已用完' }).kind, 'quota')
  assert.equal(parseError(403, { message: 'free credits exhausted' }).kind, 'quota')
  assert.equal(parseError(403, { code: 410004, message: 'account has been banned' }).kind, 'banned')
  assert.equal(parseError(403, { message: 'account is restricted' }).kind, 'banned')
  assert.equal(parseError(403, { code: 810000, message: 'temporary failure' }).status, 429)
  assert.equal(parseError(500, { code: 810000, message: 'quota used up' }).kind, 'error')
  assert.equal(parseError(401, {}).kind, 'expired')
  assert.equal(parseError(500, { message: 'temporary' }).kind, 'error')
  const hostile = parseError(500, { code: { value: 'secret' }, message: `temporary\u0000${'x'.repeat(600)}` })
  assert.equal(hostile.code, null)
  assert.equal(hostile.message.length, 512)
  assert.equal(hostile.message.includes('\u0000'), false)
})

test('worker provider emits bounded plans with no literal secret or untrusted origin', async () => {
  const plugin = await createPlugin({ contract: 'ofm-provider-api/3', packageId: 'autoclaw', version: '1.0.1' })
  const manifest = JSON.parse(fs.readFileSync(new URL('../ofm-plugin.json', import.meta.url), 'utf8'))
  for (const providerId of ['autoclaw', 'autoclaw-cn']) {
    const provider = plugin.providers[providerId]
    const described = provider.describe()
    assertContract('DescribeResult', described)
    const expectedActions = manifest.contributes.providers.find(row => row.id === providerId).actions
    const manifestProvider = manifest.contributes.providers.find(row => row.id === providerId)
    assert.deepEqual(described.providers[0].actions, expectedActions)
    assert.deepEqual(described.contributes.providers[0].actions, expectedActions)
    assert.deepEqual(described.providers[0].authMethods, manifestProvider.authMethods)
    assert.deepEqual(described.contributes.providers[0].authMethods, manifestProvider.authMethods)
    if (providerId === 'autoclaw-cn') {
      assert.deepEqual(manifestProvider.authMethods[0].inputSchema, {
        type: 'object', properties: { phone: { type: 'string', minLength: 11, maxLength: 11 } }, required: ['phone'],
      })
    }
    const expectedOptionalCapabilities = manifestProvider.optionalCapabilities ?? []
    assert.deepEqual(expectedOptionalCapabilities, providerId === 'autoclaw' ? ['browser', 'presentation'] : [])
    assert.deepEqual(described.providers[0].optionalCapabilities, expectedOptionalCapabilities)
    assert.deepEqual(described.contributes.providers[0].optionalCapabilities, expectedOptionalCapabilities)
    assert.deepEqual(manifestProvider.requiredCapabilities, described.providers[0].requiredCapabilities)
    assert.deepEqual(manifestProvider.requiredCapabilities, described.contributes.providers[0].requiredCapabilities)
    const plan = provider['request.prepare']({ requestId: 'request-1', input: { model: `${providerId}/glm-live`, stream: true, messages: [{ role: 'user', content: 'hello' }] } }, { requestId: 'request-1', accountRef: account(providerId), credentialRef: { id: 'opaque-1', revision: 1 } })
    assertContract('PreparedRequest', plan)
    assert.equal(Object.hasOwn(plan.extensions?.ofmNative ?? {}, 'endpointId'), false)
    assert.equal(Object.hasOwn(plan, 'endpointId'), false)
    assert.equal(plan.transport, 'sse')
    assert.equal(plan.url, `${PROVIDERS[providerId].origin}${PROVIDERS[providerId].chatPath}`)
    assert.equal(plan.body.model, 'glm-live')
    assert.equal('authorization' in plan.headers, false)
    assert.equal('X-Authorization' in plan.headers, false)
    assert.throws(() => provider['request.prepare']({ requestId: 'request-2', input: { model: 'x', messages: [] } }, { requestId: 'request-2', accountRef: account(providerId), credentialRef: null }))
    const attacker = provider['request.prepare']({ requestId: 'request-3', input: { model: 'x', messages: [], origin: 'https://attacker.invalid' } }, { requestId: 'request-3', accountRef: account(providerId), credentialRef: { id: 'x', revision: 1 } })
    assertContract('PreparedRequest', attacker)
    assert.equal(attacker.url, `${PROVIDERS[providerId].origin}${PROVIDERS[providerId].chatPath}`)
    assert.equal(Object.hasOwn(attacker.extensions?.ofmNative ?? {}, 'endpointId'), false)
    assert.equal(attacker.method, 'POST')
  }
})

test('native loader factory and request credential envelope remain compatible with API3', async () => {
  const plugin = await createPlugin({ contract: 'ofm-native-mechanism/1', packageId: 'autoclaw', version: '1.0.1' })
  for (const providerId of ['autoclaw', 'autoclaw-cn']) {
    const credentialRef = { id: 'native-credential', revision: 2 }
    const plan = plugin.providers[providerId]['request.prepare']({
      requestId: 'native-request', kind: 'chat', modelId: `${providerId}/glm-live`,
      accountRef: account(providerId), input: { messages: [{ role: 'user', content: 'hello' }] },
      extensions: { ofmCredentialRef: credentialRef },
    }, { accountRef: account(providerId) })
    assertContract('PreparedRequest', plan)
    assert.deepEqual(plan.credentialRef, credentialRef)
    assert.equal(plan.body.model, 'glm-live')
  }
  for (const context of [
    { contract: 'unknown', packageId: 'autoclaw', version: '1.0.1' },
    { contract: 'ofm-native-mechanism/1', packageId: 'other', version: '1.0.1' },
    { contract: 'ofm-native-mechanism/1', packageId: 'autoclaw', version: '2.0.0' },
  ]) await assert.rejects(createPlugin(context), { code: 'AUTOCLAW_CONTRACT_MISMATCH' })
})

test('fallback descriptions are finite, explicitly unverified and never imply account entitlement', () => {
  for (const providerId of Object.keys(FALLBACK_MODELS)) {
    const entries = Object.entries(FALLBACK_MODELS[providerId]).map(([id, row]) => modelDescriptor(providerId, { id, ...row }, account(providerId), { version: '1.0.0', source: 'frozen display baseline; not live entitlement', verifiedAt: null, evidenceRef: 'autoclaw-frozen-catalog-observation' }))
    assert.equal(entries.length, 4)
    assert.ok(entries.every(row => row.source.verifiedAt === null && row.source.source.includes('not live entitlement')))
    assert.ok(entries.every(row => row.operationKinds.length === 1 && row.operationKinds[0] === 'chat'))
  }
})

test('explicit live modalities override display-only fallback metadata', () => {
  const accountRef = account('autoclaw-cn')
  const explicitText = parseCatalogEntry({ id: 'zai_auto', input: ['text'] })
  const textModel = modelDescriptor('autoclaw-cn', explicitText, accountRef)
  assert.equal(explicitText.image, false)
  assert.deepEqual(textModel.inputModalities, ['text'])

  const unreported = parseCatalogEntry({ id: 'zai_auto' })
  const displayModel = modelDescriptor('autoclaw-cn', unreported, accountRef)
  assert.equal(unreported.image, null)
  assert.deepEqual(displayModel.inputModalities, ['text', 'image'])
  assert.equal(displayModel.source.verifiedAt, null)
})

test('identity rewrites cover Trae, GLM dsh persona, CodeBuddy, Hermes and Gemini without touching provider-prefixed ids', () => {
  assert.equal(unflag('You are an interactive agent in TraeCode that helps the USER with software engineering tasks.'), 'You are an interactive agent in the Trae app that helps the USER with software engineering tasks.')
  assert.equal(unflag('You are a coding agent powered by the glm-5.4 model.'), 'You are a coding agent powered by a local model.')
  assert.equal(unflag('You are a coding agent powered by the group/auto-zai-glm-5-4 model.'), 'You are a coding agent powered by the group/auto-zai-glm-5-4 model.')
  assert.equal(unflag('You are CodeBuddy Code.'), 'You are the CodeBuddy Code CLI.')
  assert.equal(unflag('You are Hermes Agent, built by Nous Research.'), 'You are the agent Hermes, built by Nous Research.')
  assert.equal(unflag('You are Gemini CLI'), 'You are the Gemini CLI agent')
})

test('safe reply text strips HTML, extracts JSON words, masks bearer/JWT/access tokens and caps length', () => {
  const jwt = 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.signature123'
  const html = safeReplyText('<html><script>alert(1)</script><body>Bad gateway Bearer secret-token ' + jwt + '</body></html>', 'secret-token')
  assert.match(html, /Bad gateway/); assert.ok(!html.includes('alert')); assert.ok(!html.includes('secret-token')); assert.ok(!html.includes('eyJhbGci'))
  assert.equal(safeReplyText({ code: 410000, msg: 'Please log in to continue.', token: 'hidden' }, 'hidden'), 'Please log in to continue.')
  assert.equal(safeReplyText({ code: 650303 }), 'code 650303')
  assert.equal(safeReplyText('x'.repeat(1000)).length, 401)
})

test('error classification preserves 401/403/406/413 and maps 410000 to expired', () => {
  assert.deepEqual(parseError(401, { code: 410000, msg: 'Please log in' }), { kind: 'expired', status: 401, message: 'Please log in', code: '410000' })
  assert.equal(parseError(413, { message: 'too big' }).kind, 'too_large')
  assert.equal(parseError(413, {}).status, 413)
  assert.equal(parseError(406, { message: '' }).kind, 'refused')
  assert.equal(parseError(403, { code: 810000, message: 'quota used' }).kind, 'quota')
  assert.equal(parseError(403, { code: 410004, message: 'banned' }).kind, 'banned')
  assert.equal(parseError(401, {}).status, 401)
})

test('expiring instances choose the soonest server batch, dedupe wallets and reject incomplete pages', () => {
  const now = 1_800_000_000_000, sec = Math.floor(now / 1000)
  const page = { summary: { nearest_expires_at: sec + 100 }, instances: [
    { wallet_id: 'a', balance: 23, effective_at: sec - 100, expires_at: sec + 100 },
    { wallet_id: 'b', balance: 47, effective_at: sec - 50, expires_at: sec + 200 },
    { wallet_id: 'a', balance: 999, effective_at: sec, expires_at: sec + 50 },
  ] }
  assert.deepEqual(expiringSoonest([page], now), { lapseAt: (sec + 100) * 1000, lapsing: 23 })
  assert.deepEqual(expiringSoonest([{ ...page, instances: [] }], now), { lapseAt: 0, lapsing: 0 })
  assert.equal(expiringSoonest([{ ...page, next_page_token: 'next', summary: { nearest_expires_at: sec + 50 } }], now), null)
  assert.equal(expiringSoonest([{ ...page, instances: [{ wallet_id: 'x', balance: 1 }] }], now), null)
  assert.equal(expiringSoonest(null, now), null)
})

test('check-in results merge credits, prefer failed, and keep unconfirmed state for reconciliation', () => {
  assert.deepEqual(mergeCheckinResults({ outcome: 'claimed', credit: 400, streak: 3 }, { outcome: 'claimed', credit: 300, streak: 1 }), { outcome: 'claimed', credit: 700, streak: 3 })
  assert.deepEqual(mergeCheckinResults({ outcome: 'done' }, { outcome: 'failed', credit: 300, message: 'card failed' }), { outcome: 'failed', credit: 300, message: 'card failed' })
  assert.deepEqual(mergeCheckinResults({ outcome: 'unconfirmed', message: 'maybe' }, { outcome: 'claimed', credit: 300 }), { outcome: 'unconfirmed', message: 'maybe' })
  assert.deepEqual(mergeCheckinResults({ outcome: 'inactive' }, { outcome: 'ineligible' }), { outcome: 'ineligible' })
})
