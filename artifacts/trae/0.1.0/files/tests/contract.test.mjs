import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { spawnSync } from 'node:child_process'
import { assertContract, normalizeManifestV3 } from '../../../sdk/index.mjs'
import { descriptor, parseModels, prepare, selectOrigins, usageFromPages } from '../protocol.mjs'
import { transformSoloStream } from '../stream.mjs'
import { createTraeHostServices, generateTraeDevice } from '../host.mjs'

const accountRef = { packageId: 'trae', providerId: 'trae-global', accountId: 'fixture-account' }, credentialRef = { id: 'opaque', revision: 1 }
const selected = selectOrigins('trae-global', { region: 'US' })
const catalog = { function_configs: [{ function: 'solo_coder', config_info_list: [{ config_name: 'visible', display_name: 'Visible', multimodal: true, model_detail_list: [{ model_name: 'visible__dev', max_tokens: 4096 }], context_window_tokens: { dev: 128000 } }, { config_name: 'hidden', is_invisible_to_user: true }, { config_name: 'custom_model_local', is_custom_model: true }, { config_name: 'summary', usage: 'summary' }] }] }
const bytes = async function* (text) { const buffer = new TextEncoder().encode(text); for (let i = 0; i < buffer.length; i += 7) yield buffer.slice(i, i + 7) }
async function output(text) { let result = ''; for await (const chunk of transformSoloStream(bytes(text), { requestId: 'request-1' })) result += new TextDecoder().decode(chunk); return result }

test('both region factories and declaration validate with the shared SDK', async () => {
  normalizeManifestV3(JSON.parse(fs.readFileSync(new URL('../ofm-plugin.json', import.meta.url))))
  const { createPlugin } = await import('../main.mjs')
  for (const contract of ['ofm-native-mechanism/1', 'ofm-provider-api/3']) {
    const plugin = await createPlugin({ packageId: 'trae', version: '0.1.0', contract })
    for (const id of ['trae-cn', 'trae-global']) assertContract('DescribeResult', plugin.providers[id].describe())
  }
  assert.equal(descriptor('trae-cn').actions[0].id, 'checkin')
  assert.equal(descriptor('trae-global').actions.length, 0)
})

test('live model catalog keeps per-model function, region, custom enterprise twins and visibility', () => {
  const models = parseModels(catalog, accountRef, selected, 1000)
  assert.equal(models.length, 1); assert.equal(models[0].extensions.functionName, 'solo_coder'); assert.equal(models[0].extensions.apiOrigin, 'https://coreva-normal.trae.ai')
  assertContract('ModelDescriptor', models[0])
  const twins = parseModels({ function_configs: [{ function: 'chat_v3', config_info_list: [{ config_name: 'same' }, { config_name: 'same', config_source: 2, is_custom_model: true, model_detail_list: [{ provider: 'ali', model_name: 'same' }] }] }] }, accountRef, selected, 1000)
  assert.deepEqual(twins.map(m => m.id), ['same', 'ali//same'])
})

test('SOLO prepare uses metadata for the actual account route and never exposes credentials', () => {
  const model = parseModels(catalog, accountRef, selected, 1000)[0]
  const prepared = prepare({ requestId: 'req-1', kind: 'chat', modelId: model.id, accountRef, sessionId: 'conversation', input: { max_tokens: 9000, messages: [{ role: 'user', content: [{ type: 'image_url', image_url: { url: 'data:image/png;base64,eA==' } }] }, { role: 'assistant', content: null, tool_calls: [{ id: 'call-1', function: { name: 'lookup', arguments: '{}' } }] }, { role: 'tool', tool_call_id: 'call-1', content: '' }], tools: [{ type: 'function', function: { name: 'lookup', parameters: { type: 'object' } } }] }, extensions: { ofmCredentialRef: credentialRef, ofmModelMetadata: model.extensions } })
  assertContract('PreparedRequest', prepared)
  assert.equal(new URL(prepared.url).origin, selected.api)
  assert.equal(prepared.body.function, 'solo_coder'); assert.equal(prepared.body.model_name, 'visible__dev'); assert.equal(prepared.body.max_tokens, 4096)
  assert.equal(prepared.body.messages[1].tool_calls[0].function_call.name, 'lookup')
  assert.equal(typeof prepared.body.tools[0].function.parameters, 'string')
  assert.equal(JSON.stringify(prepared).includes('Cloud-IDE-JWT'), false)
  assert.throws(() => prepare({ ...prepared, accountRef, modelId: 'x', kind: 'chat', extensions: { ofmCredentialRef: credentialRef, ofmModelMetadata: { apiOrigin: 'https://example.com' } } }), { code: 'TRAE_ORIGIN_DENIED' })
})

test('SOLO bytes convert named reasoning, tool calls, usage and completion; cut streams fail', async () => {
  const stream = 'event: output\r\ndata: {"reasoning_content":"think","response":"hello <tool_"}\r\n\r\nevent: output\ndata: {"response":"call>{\\"name\\":\\"lookup\\",\\"arguments\\":{\\"q\\":\\"x\\"}}</tool_call>"}\n\nevent: token_usage\ndata: {"prompt_tokens":12,"completion_tokens":3}\n\nevent: done\ndata: {"finish_reason":"stop"}\n\n'
  const converted = await output(stream)
  assert.match(converted, /reasoning_content/); assert.match(converted, /lookup/); assert.match(converted, /prompt_tokens/); assert.match(converted, /\[DONE\]/)
  await assert.rejects(output('event: output\ndata: {"response":"part"}\n\n'), { code: 'TRAE_STREAM_TRUNCATED' })
  await assert.rejects(output('event: error\ndata: {"code":4008,"message":"quota"}\n\n'), { code: 'TRAE_QUOTA' })
})

test('usage preserves missing counters as unknown and identifies seat currency', () => {
  const cn = { ...accountRef, providerId: 'trae-cn' }
  const unknown = usageFromPages(cn, selectOrigins('trae-cn'), { usage: { user_entitlement_pack_list: [{ entitlement_base_info: { quota: { credits_limit: 100 } }, usage: {} }] } }, 1000)
  assert.equal(unknown.state, 'unknown'); assert.equal(unknown.windows[0].used, null); assert.equal(unknown.credits, null)
  const seat = usageFromPages(cn, selectOrigins('trae-cn', { enterprise: true }), { quota: { user_model_quota: { user_id: 'mine', seat_pool_currency_quota: 10 } }, spent: { user_usage_list: [{ user_id: 'mine', in_seat_detail: { chat_usage_details: [{ total_cost_currency: 2 }] } }, { user_id: 'another', in_seat_detail: { chat_usage_details: [{ total_cost_currency: 9 }] } }] }, core: { Data: { ResetTime: 1900000000000 } } }, 1000)
  assert.equal(seat.windows[0].used, 2); assert.equal(seat.windows[0].remaining, 8); assert.equal(seat.windows[0].currency, 'CNY'); assertContract('UsageSnapshot', seat)
})

test('trusted host binds device headers, separates accounts, persists claim attempt and renews expired credentials', async t => {
  const cn = { ...accountRef, providerId: 'trae-cn' }, secrets = { providerId: 'trae-cn', accessToken: 'fixture-token', refreshToken: 'fixture-refresh', userId: 'fixture-user', deviceId: '1234567890123456', machineId: 'abcdef', region: 'CN' }
  const packed = { accessToken: secrets.accessToken, refreshToken: secrets.refreshToken, userId: secrets.userId, deviceId: secrets.deviceId, machineId: secrets.machineId, accountData: JSON.stringify({ providerId: 'trae-cn', region: 'CN' }) }
  let refreshed = 0, unavailable = false
  const services = createTraeHostServices({ clock: () => 1000, authPorts: { async withCredential(_ref, operation) { if (unavailable) throw Object.assign(new Error('expired'), { code: 'AUTH_ACCOUNT_UNAVAILABLE' }); return operation({ credential: { secrets: packed, expiresAt: 500000 } }) }, async refreshAccount() { refreshed++ } } }); t.after(() => services.close())
  const draft = await services.signers['trae-ide']({ url: 'https://trae-api-cn.mchost.guru/api/agent/v3/llm_utils_chat', method: 'POST', headers: {}, body: Buffer.from('{"session_id":"conversation"}') }, { accountRef: cn, credential: { secrets: packed } })
  assert.equal(draft.headers.authorization, 'Cloud-IDE-JWT fixture-token'); assert.match(draft.headers['x-device-id'], /^\d{15}$/); assert.match(draft.headers['x-machine-id'], /^[0-9a-f]{64}$/)
  assert.notEqual(JSON.parse(draft.body).session_id, 'conversation')
  let value = null, revision = 0, claims = 0
  const context = { accountRef: cn, providerId: cn.providerId, expectedRevision: 1, credentialRef, artifactDigest: 'a'.repeat(64), state: { async withActionLease(_key, op) { return op() }, async read() { return { value, revision } }, async compareAndSwap(_key, expected, next) { assert.equal(expected, revision); value = next; revision++ } }, transport: { async requestJson(plan) { if (plan.url.endsWith('/claim')) { claims++; return { code: 0 } }; return { code: 0, enable: true, checked_in: false } } } }
  const action = { accountRef: cn, actionId: 'checkin', requestId: 'r1', idempotencyKey: 'k1', input: {}, state: 'pending' }
  const first = await services.services.actions.invoke(action, context), second = await services.services.actions.invoke(action, context)
  assert.equal(first.result.outcome, 'unknown'); assert.equal(second.result.outcome, 'unknown'); assert.equal(claims, 1)
  unavailable = true; await services.beforeRequest({ accountRef: cn }, context); assert.equal(refreshed, 1)
  await assert.rejects(services.services.read.methods['models.list']({ accountRef }, context), { code: 'TRAE_ACCOUNT_SCOPE' })
})

test('CN device generation and real signers normalize legacy identities without changing stored login or growth identities', async t => {
  const generated = generateTraeDevice('trae-cn'), global = generateTraeDevice('trae-global')
  assert.match(generated.deviceId, /^[1-9]\d{14}$/); assert.match(generated.machineId, /^[0-9a-f]{64}$/)
  assert.match(global.deviceId, /^[1-9]\d{18}$/); assert.match(global.machineId, /^[0-9a-f]{32}$/)
  const services = createTraeHostServices(); t.after(() => services.close())
  const cn = { ...accountRef, providerId: 'trae-cn' }
  const base = { providerId: 'trae-cn', accessToken: 'fixture-token', refreshToken: 'fixture-refresh', userId: 'fixture-user' }
  const signed = async (secrets, ref = cn, path = '/api/agent/v3/llm_utils_chat', signer = 'trae-ide') => services.signers[signer]({ url: `https://trae-api-cn.mchost.guru${path}`, method: 'POST', headers: {}, body: Buffer.from('{"session_id":"conversation"}') }, { accountRef: ref, credential: { secrets } })
  const first = await signed({ ...base, deviceId: '', machineId: '' })
  for (const [deviceId, machineId] of [['', ''], ['1234567890123456', 'a'.repeat(32)], ['b'.repeat(32), 'legacy-machine'], ['7', null], [undefined, undefined]]) {
    const secrets = { ...base, deviceId, machineId }, before = structuredClone(secrets)
    for (const path of ['/api/agent/v3/llm_utils_chat', '/api/ide/v1/batch_get_detail_param', '/api/ide/v1/get_detail_param']) {
      const result = await signed(secrets, cn, path)
      assert.equal(result.headers['x-device-id'], first.headers['x-device-id'])
      assert.equal(result.headers['x-machine-id'], first.headers['x-machine-id'])
      assert.match(result.headers['x-device-id'], /^\d{15}$/); assert.match(result.headers['x-machine-id'], /^[0-9a-f]{64}$/)
    }
    assert.deepEqual(secrets, before)
  }
  const second = await signed({ ...base, userId: 'second-fixture-user', deviceId: '', machineId: '' }, { ...cn, accountId: 'second-account' })
  assert.notEqual(second.headers['x-device-id'], first.headers['x-device-id']); assert.notEqual(second.headers['x-machine-id'], first.headers['x-machine-id'])
  const fallback = await signed({ ...base, userId: '', deviceId: '', machineId: '' })
  const otherFallback = await signed({ ...base, userId: '', deviceId: '', machineId: '' }, { ...cn, accountId: 'other-account' })
  assert.notEqual(fallback.headers['x-machine-id'], otherFallback.headers['x-machine-id'])
  const renewed = await signed({ ...base, accessToken: 'renewed-token', refreshToken: 'renewed-refresh', deviceId: '', machineId: '' })
  assert.equal(renewed.headers['x-machine-id'], first.headers['x-machine-id'])
  const kept = await signed({ ...base, deviceId: '012345678901234', machineId: 'A'.repeat(64) })
  assert.equal(kept.headers['x-device-id'], '012345678901234'); assert.equal(kept.headers['x-machine-id'], 'a'.repeat(64))
  const growth = await signed({ ...base, deviceId: '1234567890123456', machineId: 'legacy-machine' }, cn, '/trae/api/v2/ug/checkin_credits/status', 'trae-growth')
  assert.equal(growth.headers['x-device-id'], '123456789012345'); assert.equal(growth.headers['x-machine-id'], 'legacy-machine')
  const usage = await signed({ ...base, deviceId: '1234567890123456', machineId: 'legacy-machine' }, cn, '/trae/api/v2/pay/ide_user_ent_usage')
  assert.equal(usage.headers['x-device-id'], '1234567890123456'); assert.equal(usage.headers['x-machine-id'], 'legacy-machine')
  const script = `import { createTraeHostServices } from ${JSON.stringify(new URL('../host.mjs', import.meta.url).href)}; const host = createTraeHostServices(); const signed = await host.signers['trae-ide']({ url: 'https://trae-api-cn.mchost.guru/api/agent/v3/llm_utils_chat', body: Buffer.from('{}') }, { accountRef: ${JSON.stringify(cn)}, credential: { secrets: ${JSON.stringify({ ...base, deviceId: '', machineId: '' })} } }); console.log(JSON.stringify([signed.headers['x-device-id'], signed.headers['x-machine-id']])); host.close()`
  const child = spawnSync(process.execPath, ['--input-type=module', '-e', script], { encoding: 'utf8', timeout: 15000, windowsHide: true })
  assert.equal(child.status, 0, child.stderr)
  assert.deepEqual(JSON.parse(child.stdout), [first.headers['x-device-id'], first.headers['x-machine-id']], 'separate processes use the same identity')
})

test('browser callback uses a private random path and retains token fields only inside the host', async t => {
  let prepared
  const host = createTraeHostServices({ authPorts: { async prepareLoopback(input) { prepared = input; return { navigateUri: `http://127.0.0.1:12345${input.callbackPath}` } }, async authorizeLoopback(input) { assert.equal(new URL(input.authorizationUrl).searchParams.get('auth_callback_url'), input.navigateUri); return { userJwt: JSON.stringify({ Token: 'fixture-token', RefreshToken: 'fixture-refresh' }), userInfo: JSON.stringify({ UserID: 'fixture-user', AIRegion: 'US' }) } } } }); t.after(() => host.close())
  const result = await host.adapter.begin({ method: { id: 'trae-global-browser' }, input: {}, nonce: 'nonce1234567890123456', transactionId: 'fixture-transaction' })
  assert.equal(prepared.correlation.pathNonce.length, 48)
  assert.ok(prepared.callbackPath.includes(prepared.correlation.pathNonce))
  assert.ok(prepared.responseFields.includes('userJwt'))
  assert.deepEqual(prepared.requiredFields, ['userJwt'])
  assert.equal(result.credential.secrets.accessToken, 'fixture-token')
  assert.equal(JSON.parse(result.credential.secrets.accountData).region, 'US')
  assert.equal(Object.values(result.credential.secrets).includes('false'), false)
})

test('worker modules load through the native VM local-import boundary', () => {
  const script = `
    import assert from 'node:assert/strict'
    import fs from 'node:fs'
    import { SourceTextModule, createContext } from 'node:vm'
    const root = new URL(${JSON.stringify(new URL('../', import.meta.url).href)})
    const manifest = JSON.parse(fs.readFileSync(new URL('ofm-plugin.json', root)))
    const modules = new Map(), context = createContext({ structuredClone, URL })
    async function load(url) { if (modules.has(url.href)) return modules.get(url.href); const module = new SourceTextModule(fs.readFileSync(url, 'utf8'), { identifier: url.href, context }); modules.set(url.href, module); await module.link(specifier => { assert.ok(specifier.startsWith('./')); return load(new URL(specifier, url)) }); return module }
    const module = await load(new URL(manifest.main, root)); await module.evaluate(); const plugin = await module.namespace.createPlugin({ contract: 'ofm-native-mechanism/1', packageId: 'trae', version: '0.1.0' }); assert.equal(Object.keys(plugin.providers).length, 2)
  `
  const result = spawnSync(process.execPath, ['--experimental-vm-modules', '--input-type=module', '-e', script], { encoding: 'utf8', timeout: 15000, windowsHide: true })
  assert.equal(result.status, 0, result.stderr || result.stdout)
})
