import test from 'node:test'
import assert from 'node:assert/strict'
import { createPlugin } from '../main.mjs'
import { createKimiWorkHostServices, kimiSpawnSpec } from '../host.mjs'
import { BASE, MENU, REFRESH, VERSION, parseModels, parseUsage, prepareRequest, normalizeToolSchema } from '../protocol.mjs'
import { validateContract } from '../../../../dsh-our-free-model/packages/plugin-sdk/src/index.mjs'
import { validateCredential } from '../../../../dsh-our-free-model/src/plugin-platform/auth/vault.mjs'
const ref = { packageId: 'kimi-work', providerId: 'kimi-work', accountId: 'one' }, signal = new AbortController().signal
const jwt = (sub, exp) => 'x.' + Buffer.from(JSON.stringify({ sub, exp })).toString('base64url') + '.fixture'
const gateway = { data: [{ id: 'work-live', context_length: 1000000, supports_image_in: true, reasoningEffortOptions: [{ effort: 'REASONING_EFFORT_STANDARD' }, { unknown: 'shape' }] }] }
const menu = { models: [{ requestParams: { modelId: 'work-live', maxTokens: 8192, reasoningEffortOptions: [{ reasoningEffort: 'MAX' }] }, display: { displayName: 'Live Work' }, daimonModelConfig: { maxContextSize: 1000000 }, speedOptions: [{ speedValue: 'fast', available: true }] }], moreModels: [{ requestParams: { modelId: 'menu-only' }, display: { displayName: 'Menu only' }, daimonModelConfig: { capabilities: ['image_in'] } }] }
const bundle = () => ({ config: { credentials: { kimiCode: { baseUrl: BASE, apiKey: 'work-one' }, kimiWeb: { userId: 'user-one', accessToken: jwt('user-one', 5), refreshToken: 'member-refresh' } } }, deviceId: 'device-one' })
const makeHost = ({ source = bundle(), renewalFails = false } = {}) => {
  const calls = [], state = { source, refreshes: 0, credential: null }
  const ports = {
    desktopImport: { async readSelected({ selection }) { assert.equal(selection, 'selected-json'); if (!state.source) throw new Error('source unavailable'); return structuredClone(state.source) } },
    async bootstrapJson(plan, options) { calls.push({ plan, options }); if (plan.endpointId === 'kimi.models') return gateway; if (plan.endpointId === 'kimi.menu') return menu; if (plan.endpointId === 'kimi.usage') return { subscriptionBalance: { amountUsedRatio: 0.25, kimiCodeUsedRatio: 0.1, expireTime: 'not a reset' } }; if (plan.endpointId === 'kimi.refresh') { if (renewalFails) throw Object.assign(new Error('refused'), { status: 401 }); return { access_token: jwt('user-one', 1000), refresh_token: 'rotated-refresh' } }; throw new Error('unexpected endpoint') },
    async withCredential(_ref, operation) { return operation({ credential: state.credential, signal }) },
    async refreshAccount(accountRef) { state.refreshes++; state.credential = await host.adapter.refresh({ accountRef, credential: state.credential, signal }) },
  }
  const host = createKimiWorkHostServices({ authPorts: ports, clock: () => 10000, configuration: { platform: 'win32', timezone: 'Asia/Shanghai' } })
  return { host, calls, state }
}

test('Kimi Work live gateway/menu catalog preserves account Fast eligibility and unknown values', () => {
  const models = parseModels(gateway, menu, ref)
  assert.deepEqual(models.map(row => row.upstreamId), ['work-live', 'menu-only', 'work-live-fast'])
  assert.equal(models[0].contextWindow, 262144); assert.equal(models[0].maxOutput, 8192); assert.deepEqual(models[0].extensions.reasoningEfforts, ['standard'])
  assert.equal(models[1].maxOutput, null); assert.equal(models[1].contextWindow, null); assert.equal(models[2].extensions.fastOf, 'work-live')
  for (const row of models) assert.deepEqual(validateContract('ModelDescriptor', row).issues, [])
  assert.equal(parseModels(gateway, { models: [{ ...menu.models[0], speedOptions: [{ speedValue: 'fast' }] }] }, ref).length, 1)
  assert.throws(() => parseModels({ data: [], has_more: true }, menu, ref), /CATALOG/)
  assert.throws(() => parseModels({ data: [] }, {}, ref), /EMPTY/)
})

test('Kimi Work requests preserve tools, images and tool results while adapting only the Moonshot schema dialect', async () => {
  const schema = { type: 'object', $defs: { number: { type: 'number' } }, properties: { count: { type: 'integer', $ref: '#/$defs/number', minimum: 1 }, mode: { enum: ['fast', 'normal', null] }, choice: { type: 'string', anyOf: [{ type: 'string' }, { type: 'null' }] } } }
  const converted = normalizeToolSchema(schema); assert.equal(converted.properties.count.$ref, undefined); assert.equal(converted.properties.count.type, 'integer'); assert.deepEqual(converted.properties.mode.type, ['string', 'null']); assert.equal(converted.properties.choice.type, undefined); assert.ok(schema.properties.count.$ref)
  const input = { messages: [{ role: 'user', content: [{ type: 'image_url', image_url: { url: 'data:image/png;base64,AA==' } }] }, { role: 'tool', tool_call_id: 'call', content: 'result' }], tools: [{ type: 'function', function: { name: 'lookup', parameters: schema } }], stream: true }
  const request = { requestId: 'req', accountRef: ref, kind: 'chat', modelId: 'kimi-work/work-live', input, extensions: { ofmCredentialRef: { id: 'credential', revision: 1 } } }, context = { accountRef: ref, signal }
  const plan = prepareRequest(request, context); assert.deepEqual(validateContract('PreparedRequest', plan).issues, []); assert.deepEqual(plan.body.messages, input.messages); assert.equal(plan.body.model, 'work-live'); assert.equal(plan.headers.authorization, undefined)
  assert.throws(() => prepareRequest({ ...request, input: { ...input, baseURL: 'https://evil.invalid' } }, context), /PARAMETER/)
  assert.throws(() => prepareRequest({ ...request, accountRef: { ...ref, accountId: 'two' } }, context), /SCOPE/)
  // The host always passes the manifest version; a call without one is refused with the scope error.
  await assert.rejects(createPlugin({ contract: 'ofm-native-mechanism/1', packageId: 'kimi-work' }), { message: 'KIMI_WORK_FACTORY_SCOPE' })
  const plugin = await createPlugin({ contract: 'ofm-native-mechanism/1', packageId: 'kimi-work', version: VERSION })
  assert.equal(typeof plugin.providers['kimi-work']['request.prepare'], 'function')
})

test('Kimi Work quota has one shared monthly window and never relabels expiry as reset or Code share as quota', () => {
  const usage = parseUsage({ subscriptionBalance: { amountUsedRatio: 0.3, kimiCodeUsedRatio: 0.1, expireTime: '2027-01-01' } }, ref, 10)
  assert.equal(usage.windows.length, 1); assert.equal(usage.windows[0].used, 30); assert.equal(usage.windows[0].resetsAt, null); assert.equal(usage.extensions.codeShareOfTotalPercent, 10); assert.equal(usage.credits, null)
  assert.deepEqual(validateContract('UsageSnapshot', usage).issues, []); assert.equal(parseUsage({}, ref).state, 'unknown'); assert.equal(parseUsage({ subscription_balance: {} }, ref).windows[0].used, 0)
})

test('Kimi Work explicit selected imports validate the actual Work origin and keep account identity across source switches', async () => {
  const { host, state } = makeHost()
  const result = await host.adapter.step({ method: { id: 'desktop-import' }, input: { selection: 'selected-json' }, signal }); state.credential = result.credential; validateCredential(state.credential)
  assert.equal(result.state, 'completed'); assert.equal(state.credential.secrets.workKey, 'work-one'); assert.equal(state.credential.expiresAt, undefined)
  state.source.config.credentials.kimiWeb.userId = 'user-two'; state.source.config.credentials.kimiCode.apiKey = 'work-two'
  await assert.rejects(host.services.beforeRequest({ accountRef: ref }, { accountRef: ref, expectedRevision: 1, operation: 'request.execute', signal }), /ACCOUNT_NOT_HERE/)
  state.source.keys = { v: 2, keys: [{ userId: 'user-one', apiKey: 'retained-one' }] }
  await host.services.beforeRequest({ accountRef: ref }, { accountRef: ref, expectedRevision: 1, operation: 'request.execute', signal })
  assert.equal(state.credential.secrets.workKey, 'retained-one'); assert.equal(state.credential.secrets.userId, 'user-one'); assert.equal(state.credential.secrets.webAccess, jwt('user-one', 1000))
  state.source.config.credentials.kimiCode.baseUrl = 'https://api.kimi.com/v1'
  await assert.rejects(host.adapter.step({ method: { id: 'desktop-import' }, input: { selection: 'selected-json' }, signal }), /ORIGIN/)
  await assert.rejects(host.adapter.step({ method: { id: 'desktop-import' }, input: { selection: 'D:\\private.json' }, signal }), /SELECTION/)
})

test('Kimi Work private signer uses committed key, advertises Fast only from account menu and separates refresh headers', async () => {
  const { host, state } = makeHost(); state.credential = (await host.adapter.step({ method: { id: 'desktop-import' }, input: { selection: 'selected-json' }, signal })).credential
  await host.services.read.methods['models.list']({}, { accountRef: ref, expectedRevision: 1, signal })
  const draft = { url: BASE + '/chat/completions', method: 'POST', headers: { authorization: 'forged', cookie: 'forged' }, body: Buffer.from(JSON.stringify({ model: 'work-live-fast', messages: [], stream: true })) }
  const signed = await host.signers['kimi-work-auth'](draft, { accountRef: ref, credential: state.credential, signal })
  assert.equal(signed.headers.authorization, 'Bearer work-one'); assert.equal(signed.headers.cookie, undefined); assert.equal(signed.headers['x-kimi-model-speed'], 'fast'); assert.equal(JSON.parse(signed.body).model, 'work-live')
  const renewed = await host.signers['kimi-work-auth']({ url: REFRESH, method: 'POST', headers: { authorization: 'forged' } }, { credential: state.credential, signal })
  assert.equal(renewed.headers.authorization, undefined); assert.equal(renewed.headers.cookie, undefined); assert.equal(JSON.parse(renewed.body).refresh_token, 'member-refresh'); assert.match(renewed.headers['user-agent'], /kimi-desktop\/3.2.17/)
  await assert.rejects(host.signers['kimi-work-auth']({ ...draft, url: 'https://api.kimi.com/chat/completions' }, { credential: state.credential, accountRef: ref, signal }), /SCOPE/)
  assert.equal(host.onHttpFailure({ endpointId: 'kimi.chat', status: 403, diagnostic: { error: { message: 'insufficient balance' } } }).code, 'KIMI_WORK_QUOTA_EXHAUSTED')
  assert.equal(host.onHttpFailure({ endpointId: 'kimi.chat', status: 403, diagnostic: { error: { message: 'permission denied' } } }), null)
})

test('Kimi Work membership failures preserve Work and paired quota survives a missing desktop selection', async () => {
  const { host, state, calls } = makeHost({ renewalFails: true }); state.credential = (await host.adapter.step({ method: { id: 'desktop-import' }, input: { selection: 'selected-json' }, signal })).credential
  state.source = null
  await host.services.beforeRequest({ accountRef: ref }, { accountRef: ref, expectedRevision: 1, operation: 'usage.read', signal })
  validateCredential(state.credential); assert.equal(state.credential.secrets.workKey, 'work-one'); assert.equal(state.credential.secrets.membershipProblem, 'renewal-failed'); assert.equal(state.credential.expiresAt, undefined)
  const usage = await host.services.read.methods['usage.read']({}, { accountRef: ref, expectedRevision: 2, signal }); assert.equal(usage.state, 'known'); assert.equal(usage.windows.length, 1)
  assert.equal(calls.filter(row => row.plan.endpointId === 'kimi.refresh').length, 1)
  await host.services.beforeRequest({ accountRef: ref }, { accountRef: ref, expectedRevision: 2, operation: 'usage.read', signal }); assert.equal(calls.filter(row => row.plan.endpointId === 'kimi.refresh').length, 1)
})

test('Kimi Work offers an Extra Long row only when the account lists it and asks for it with the window header', async () => {
  const xlGateway = { data: [{ id: 'work-long', context_length: 300000, contextLengthOptions: [{ contextLength: 'CONTEXT_LENGTH_L', available: true }, { contextLength: 'CONTEXT_LENGTH_XL', available: true }] }] }
  const rows = parseModels(xlGateway, { models: [] }, ref)
  const xl = rows.find(row => row.upstreamId === 'work-long-xl'), plain = rows.find(row => row.upstreamId === 'work-long')
  assert.equal(plain.contextWindow, 262144); assert.equal(plain.extensions.contextMode, 'standard'); assert.equal(plain.extensions.xlContext, undefined)
  assert.equal(xl.contextWindow, 300000); assert.equal(xl.extensions.contextMode, 'extended'); assert.equal(xl.extensions.xlOf, 'work-long'); assert.equal(xl.extensions.xlContext, 300000)
  assert.equal(parseModels({ data: [{ id: 'work-long', context_length: 300000, contextLengthOptions: [{ contextLength: 'CONTEXT_LENGTH_XL', available: false }] }] }, { models: [] }, ref).length, 1)
})

test('Kimi Work asks Kimi for the base model with the XL window header and refuses an XL id the account lacks', async () => {
  const xlGateway = { data: [{ id: 'work-long', context_length: 300000, contextLengthOptions: [{ contextLength: 'CONTEXT_LENGTH_XL', available: true }] }] }
  const calls = [], state = { credential: null }
  const ports = {
    desktopImport: { async readSelected() { return { config: { credentials: { kimiCode: { baseUrl: BASE, apiKey: 'work-one' }, kimiWeb: { userId: 'user-one', accessToken: jwt('user-one', 1000), refreshToken: 'member-refresh' } } }, deviceId: 'device-one' } } },
    async bootstrapJson(plan) { calls.push(plan); if (plan.endpointId === 'kimi.models') return xlGateway; if (plan.endpointId === 'kimi.menu') return { models: [] }; throw new Error('unexpected endpoint') },
    async withCredential(_ref, operation) { return operation({ credential: state.credential, signal }) },
    async refreshAccount() {},
  }
  const host = createKimiWorkHostServices({ authPorts: ports, clock: () => 10000, configuration: { platform: 'win32', timezone: 'Asia/Shanghai' } })
  state.credential = (await host.adapter.step({ method: { id: 'desktop-import' }, input: { selection: 'selected-json' }, signal })).credential
  await host.services.read.methods['models.list']({}, { accountRef: ref, expectedRevision: 1, signal })
  const signed = await host.signers['kimi-work-auth']({ url: BASE + '/chat/completions', method: 'POST', headers: {}, body: Buffer.from(JSON.stringify({ model: 'work-long-xl', messages: [] })) }, { accountRef: ref, credential: state.credential, signal })
  assert.equal(JSON.parse(signed.body).model, 'work-long'); assert.equal(signed.headers['x-kimi-context-length'], '300000')
  await assert.rejects(host.signers['kimi-work-auth']({ url: BASE + '/chat/completions', method: 'POST', headers: {}, body: Buffer.from(JSON.stringify({ model: 'absent-xl', messages: [] })) }, { accountRef: ref, credential: state.credential, signal }), /XL_NOT_AVAILABLE/)
})

test('Kimi Work starts a Windows .cmd through cmd.exe and a plain executable directly', async () => {
  const spec = kimiSpawnSpec('C:\\Users\\me\\Kimi\\Kimi.cmd', ['--user-data-dir=C:\\tmp\\a b'], 'win32', { ComSpec: 'C:\\Windows\\cmd.exe' })
  assert.equal(spec.file, 'C:\\Windows\\cmd.exe'); assert.deepEqual(spec.args.slice(0, 4), ['/d', '/v:off', '/s', '/c'])
  assert.match(spec.args[4], /Kimi\.cmd/); assert.equal(spec.options.windowsVerbatimArguments, true); assert.equal(spec.options.windowsHide, true)
  assert.equal(kimiSpawnSpec('C:\\Users\\me\\Kimi\\Kimi.cmd', ['a&b'], 'win32', {}).file, 'cmd.exe')
  assert.equal(kimiSpawnSpec('C:\\Users\\me\\Kimi\\Kimi.cmd', ['100%'], 'win32', {}).args[4].includes('100^%'), true)
  assert.deepEqual(kimiSpawnSpec('C:\\Kimi\\Kimi.exe', ['--x'], 'win32', {}), { file: 'C:\\Kimi\\Kimi.exe', args: ['--x'], options: {} })
  assert.deepEqual(kimiSpawnSpec('/opt/kimi', ['--x'], 'linux', {}), { file: '/opt/kimi', args: ['--x'], options: {} })
  assert.throws(() => kimiSpawnSpec('C:\\Kimi\\Kimi.cmd', ['a\nb'], 'win32', {}), /SPAWN_ARGUMENT_INVALID/)
})
