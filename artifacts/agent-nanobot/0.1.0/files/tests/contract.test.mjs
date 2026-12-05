import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { spawnSync } from 'node:child_process'
import { assertContract } from '../../../sdk/index.mjs'

const root = fileURLToPath(new URL('../', import.meta.url))
const id = path.basename(root.replace(/[\\/]$/, ''))
const agentId = id.slice(6)
const prefix = agentId.replaceAll('-', '_').toUpperCase()
const factories = { nanobot: 'createNanobotHostServices', 'reasonix-desktop': 'createReasonixDesktopHostServices', pig: 'createPigHostServices' }
const identity = { packageId: id, version: '0.1.0', contract: 'ofm-native-mechanism/1' }
const accountRef = { packageId: 'gateway', providerId: 'gateway', accountId: 'a-1' }
const model = { id: 'vendor/model:variant', name: 'Selected model', context: 8192, output: 32768, images: true, efforts: ['none', 'high'] }
const input = { action: 'connect', requestId: 'r-1', selectedModel: model.id, accountRef }
const context = { accountRef, gateway: { baseUrl: 'http://127.0.0.1:4321/v1', credentialRef: 'vault:gateway' }, models: [model] }
const read = file => JSON.parse(fs.readFileSync(path.join(root, file), 'utf8'))
const load = file => import(new URL('../' + file, import.meta.url))
const errorIs = value => error => error?.code === value && error.message === value
const failure = suffix => errorIs(prefix + '_' + suffix)
const receipt = (action = 'connect') => ({ action, state: action === 'restore' ? 'disconnected' : 'connected', revision: 'rev-1', changed: action !== 'status' })
const event = (type = 'session-start', payload = { input }) => ({ eventId: 'e-1', sessionId: 's-1', type, occurredAt: 1795910400000, accountRef, payload })
const collect = async source => { const result = []; for await (const row of source) result.push(row); return result }
const change = (plan, key) => plan.changes.find(row => row.path?.join('.') === key)?.value
function ports(overrides = {}) {
  const calls = []
  return { authorize: async request => { calls.push({ authorize: request }); return true }, configuration: { execute: async (request, options) => { calls.push({ request, options }); return receipt(request.body.action) } }, calls, ...overrides }
}
const factory = async () => (await load('host.mjs'))[factories[agentId]]

test('manifest and AgentDescriptor satisfy exact SDK contracts', () => {
  assert.ok(fs.existsSync(path.join(root, 'ofm-plugin.json')), 'agent manifest must exist')
  const manifest = read('ofm-plugin.json')
  assertContract('ManifestV3', manifest)
  assertContract('AgentDescriptor', manifest.contributes.agents[0])
  assert.equal(manifest.id, id)
  assert.equal(manifest.version, '0.1.0')
  assert.equal(manifest.kind, 'agent')
  assert.equal(manifest.main, 'main.mjs')
  assert.throws(() => assertContract('AgentDescriptor', { ...manifest.contributes.agents[0], invented: true }))
})

test('factory validates package, version and mechanism contract', async () => {
  const { createPlugin } = await load('main.mjs')
  for (const bad of [undefined, { ...identity, packageId: 'other' }, { ...identity, version: '9' }, { ...identity, contract: 'other' }]) await assert.rejects(createPlugin(bad), failure('FACTORY_SCOPE'))
})

test('agent identity and descriptor match manifest without invented tools or model engine', async () => {
  const p = await load('protocol.mjs'), plugin = await (await load('main.mjs')).createPlugin(identity)
  assert.deepEqual(Object.keys(plugin.agents), [agentId])
  assert.deepEqual(plugin.agents[agentId].describe(), read('ofm-plugin.json').contributes.agents[0])
  assert.deepEqual(p.modelsOf(), [])
  assert.deepEqual(p.descriptor.tools, [])
  assert.deepEqual(p.descriptor.hooks, [])
  assert.equal(p.descriptor.sessionEvents, true)
  const descriptor = plugin.agents[agentId].describe(); descriptor.permissions.push('evil')
  assert.deepEqual(plugin.agents[agentId].describe().permissions, [agentId + '.configure'])
})

test('onEvent emits a real application-specific plan without applying configuration', async () => {
  const plugin = await (await load('main.mjs')).createPlugin(identity)
  assertContract('HostEvent', event())
  const output = await plugin.agents[agentId].onEvent(event(), { accountRef })
  assert.equal(output.agentId, agentId)
  assert.equal(output.status, 'host-required')
  assert.equal(output.applied, false)
  assert.equal(output.requiredPort, 'ofm-' + agentId + '-configuration/1')
  assert.equal(output.plan.action, 'connect')
  assert.equal(output.plan.targetId, agentId)
  assert.ok(output.plan.changes.length > 0)
  assert.equal(JSON.stringify(output).includes('vault:'), false)
  if (agentId === 'nanobot') assert.equal(change(output.plan, 'modelPresets.ofm').model, model.id)
  if (agentId === 'reasonix-desktop') assert.equal(change(output.plan, 'default_model'), 'ofm-agent/' + model.id)
  if (agentId === 'pig') assert.equal(change(output.plan, 'defaultModel'), model.id)
})

test('session lifecycle never restores implicitly or echoes payloads', async () => {
  const { onSessionEvent } = await load('protocol.mjs')
  assert.equal((await onSessionEvent(event('session-start', { input: null }), context)).status, 'needs-input')
  assert.deepEqual(await onSessionEvent(event('session-end', { private: 'PRIVATE' }), context), { agentId, status: 'observed', disconnect: false })
  assert.deepEqual(await onSessionEvent(event('messages', [{ private: 'PRIVATE' }]), context), { agentId, status: 'ignored', event: 'messages' })
  await assert.rejects(onSessionEvent({ type: 'session-start' }, context), failure('EVENT_INVALID'))
})

test('event handler checks both envelope and nested account scope and cancellation', async () => {
  const { onSessionEvent } = await load('protocol.mjs')
  await assert.rejects(onSessionEvent(event(), { ...context, signal: AbortSignal.abort() }), errorIs('CANCELLED'))
  await assert.rejects(onSessionEvent(event(), { accountRef: { ...accountRef, accountId: 'other' } }), failure('ACCOUNT_SCOPE'))
  await assert.rejects(onSessionEvent(event(), {}), failure('ACCOUNT_SCOPE'))
  await assert.rejects(onSessionEvent(event('session-start', { input: { ...input, accountRef: { ...accountRef, providerId: 'other' } } }), context), failure('ACCOUNT_SCOPE'))
})

test('request preparation uses fixed host URL method protocol and private binding', async () => {
  const p = await load('protocol.mjs'), before = structuredClone({ input, context }), request = p.prepareRequest(input, context)
  assert.equal(request.url, 'ofm-host://' + agentId + '/configuration')
  assert.equal(request.requestId, input.requestId)
  assert.equal(request.transport, 'host')
  assert.equal(request.method, 'PATCH')
  assert.equal(request.responseProtocol, 'ofm-' + agentId + '-configuration/1')
  assert.equal(request.credentialRef, 'vault:gateway')
  assert.equal(request.body.restorePolicy, 'restore-original-managed-values')
  assert.equal(p.credentialBindings[0].secret, 'gatewayKey')
  assert.equal(JSON.stringify(request.body).includes('vault:'), false)
  assert.deepEqual({ input, context }, before)
})

test('maps the exact native configuration shape without Magpie state dependency', async () => {
  const p = await load('protocol.mjs'), plan = p.prepareRequest(input, context).body
  if (agentId === 'nanobot') {
    assert.deepEqual(plan.targets, [{ id: 'config', location: '~/.nanobot/config.json', format: 'json' }])
    assert.deepEqual(change(plan, 'providers.ofm'), { apiBase: context.gateway.baseUrl, api: { supportedApis: ['chat_completions'], preferredApi: 'chat_completions' } })
    assert.deepEqual(change(plan, 'modelPresets.ofm'), { provider: 'ofm', model: model.id, contextWindowTokens: 8192, maxTokens: 8192 })
    assert.equal(change(plan, 'agents.defaults.modelPreset'), 'ofm')
    assert.equal(p.credentialBindings[0].name, 'providers.ofm.apiKey')
  } else if (agentId === 'reasonix-desktop') {
    assert.deepEqual(plan.targets.map(row => row.location), ['~/.reasonix/config.toml', '~/.reasonix/.env'])
    const provider = plan.changes.find(row => row.op === 'upsert-named')
    assert.equal(provider.name, 'ofm-agent')
    assert.deepEqual(provider.path, ['providers'])
    assert.equal(provider.value.kind, 'openai')
    assert.equal(provider.value.base_url, context.gateway.baseUrl)
    assert.equal(provider.value.api_key_env, 'OFM_REASONIX_DESKTOP_API_KEY')
    assert.equal(provider.value.context_window, 8192)
    assert.equal(provider.value.max_output_tokens, 8192)
    assert.deepEqual(provider.value.model_overrides, { [model.id]: { vision: true } })
    assert.equal(plan.changes.find(row => row.op === 'append-if-present').value, 'ofm-agent')
    assert.equal(p.credentialBindings[0].name, 'OFM_REASONIX_DESKTOP_API_KEY')
  } else {
    assert.deepEqual(plan.targets.map(row => row.location), ['~/.pig/agent/models.json', '~/.pig/agent/settings.json'])
    const provider = change(plan, 'providers.ofm')
    assert.equal(provider.baseUrl, context.gateway.baseUrl)
    assert.equal(provider.api, 'openai-responses')
    assert.deepEqual(provider.models, [{ id: model.id, name: model.name, input: ['text', 'image'], reasoning: true, contextWindow: 8192, maxTokens: 8192, thinkingLevelMap: { off: 'none', minimal: null, low: null, medium: null, high: 'high', xhigh: null, max: null } }])
    assert.equal(change(plan, 'defaultProvider'), 'ofm')
    assert.equal(change(plan, 'defaultModel'), model.id)
    assert.equal(p.credentialBindings[0].name, 'providers.ofm.apiKey')
  }
  assert.equal(JSON.stringify(plan).includes('magpie'), false)
})

test('unknown model limits are omitted and no provider capacity or usage is fabricated', async () => {
  const p = await load('protocol.mjs')
  const plan = p.prepareRequest(input, { ...context, models: undefined }).body
  const text = JSON.stringify(plan)
  assert.doesNotMatch(text, /contextWindowTokens|context_window|max_output_tokens|contextWindow|maxTokens/)
  assert.deepEqual(p.usageOf(), { state: 'unknown', used: null, limit: null, remaining: null, source: 'not-provided' })
})

test('trusted catalog validation rejects duplicate models injected metadata and missing selection', async () => {
  const p = await load('protocol.mjs')
  for (const models of [[model, model], [{ ...model, apiKey: 'PRIVATE' }], [{ ...model, id: 'other' }], [{ ...model, context: -1 }], [{ ...model, images: 'yes' }], [{ ...model, efforts: ['made-up'] }]]) assert.throws(() => p.prepareRequest(input, { ...context, models }), failure('MODELS_INVALID'))
})

test('PiG receives the full trusted catalog while other apps select a single model', async () => {
  const p = await load('protocol.mjs'), extra = { id: 'another/model', output: 100, efforts: ['high'] }
  const plan = p.prepareRequest(input, { ...context, models: [model, extra] }).body
  assert.deepEqual(p.modelsOf({ models: [extra] }), [extra])
  if (agentId === 'pig') {
    const rows = change(plan, 'providers.ofm').models
    assert.equal(rows.length, 2)
    assert.equal(rows[1].maxTokens, 100)
    assert.equal(rows[1].thinkingLevelMap.off, null)
    assert.equal(rows[1].contextWindow, undefined)
  } else assert.equal(plan.changes.some(row => JSON.stringify(row).includes(extra.id)), false)
})

test('restore and status have no changes or credentials and use fixed targets', async () => {
  const p = await load('protocol.mjs')
  for (const action of ['restore', 'status']) {
    const request = p.prepareRequest({ action, requestId: 'r' }, {})
    assert.equal(request.method, action === 'status' ? 'GET' : 'PATCH')
    assert.equal(request.credentialRef, null)
    assert.deepEqual(request.body.changes, [])
    assert.ok(request.body.targets.length > 0)
    assert.ok(request.body.managed.length > 0)
  }
})

test('input rejects URLs headers credentials paths permissions and prototype injection', async () => {
  const p = await load('protocol.mjs')
  for (const key of ['url', 'headers', 'apiKey', 'path', 'gateway', 'permissions', 'models', 'credentialRef', 'mcp']) assert.throws(() => p.prepareRequest({ ...input, [key]: 'injected' }, context), failure('INPUT_INVALID'))
  assert.throws(() => p.prepareRequest(JSON.parse('{"requestId":"r","action":"status","__proto__":{"polluted":true}}'), {}), failure('INPUT_INVALID'))
  assert.equal({}.polluted, undefined)
})

test('invalid requests and model identifier control characters fail closed', async () => {
  const p = await load('protocol.mjs')
  for (const invalid of [{ ...input, action: 'chat' }, { ...input, selectedModel: '' }, { ...input, selectedModel: 'x\nkey=injected' }, { ...input, requestId: '' }, { action: 'connect', selectedModel: 'x' }, { ...input, action: 'status' }, { ...input, selectedModel: 'x;exit' }]) assert.throws(() => p.prepareRequest(invalid, context), failure('INPUT_INVALID'))
})

test('gateway validation accepts normalized v1 only and refuses cleartext remote endpoints', async () => {
  const p = await load('protocol.mjs')
  const request = p.prepareRequest(input, { ...context, gateway: { ...context.gateway, baseUrl: 'https://gateway.example/v1/' } })
  assert.equal(JSON.stringify(request.body).includes('https://gateway.example/v1'), true)
  assert.equal(JSON.stringify(request.body).includes('v1/"'), false)
  for (const baseUrl of ['file:///tmp/x', 'https://user:private@gateway.example/v1', 'https://gateway.example/v1?key=private', 'https://gateway.example/v1#x', 'https://gateway.example/other', 'http://gateway.example/v1']) assert.throws(() => p.prepareRequest(input, { ...context, gateway: { ...context.gateway, baseUrl } }), failure('GATEWAY_INVALID'))
  assert.throws(() => p.prepareRequest(input, { ...context, gateway: { ...context.gateway, apiKey: 'PRIVATE' } }), failure('GATEWAY_INVALID'))
})

test('request scope rejects every AccountRef dimension and untrusted owner extensions', async () => {
  const p = await load('protocol.mjs')
  for (const key of ['packageId', 'providerId', 'accountId']) assert.throws(() => p.prepareRequest({ ...input, accountRef: { ...accountRef, [key]: 'other' } }, context), failure('ACCOUNT_SCOPE'))
  assert.throws(() => p.prepareRequest(input, { gateway: context.gateway }), failure('ACCOUNT_SCOPE'))
  assert.throws(() => p.prepareRequest({ ...input, accountRef: { ...accountRef, private: 'PRIVATE' } }, context), failure('ACCOUNT_SCOPE'))
})

test('host requires authorization and native configuration ports explicitly', async () => {
  const create = await factory()
  assert.throws(() => create(), failure('AUTHORIZATION_PORT_REQUIRED'))
  assert.throws(() => create({ authorize() {} }), failure('CONFIGURATION_PORT_REQUIRED'))
  const host = create(ports())
  assert.equal(host.providerDescriptor, null)
  assert.deepEqual(host.requestProfiles, {})
  assert.equal(host.integrationStatus.production, 'NOT_CONNECTED')
  assert.equal(host.integrationStatus.realUpstream, 'NOT_RUN')
  await host.close()
})

test('host authorizes package action and account before delegating private binding', async () => {
  const p = ports(), host = (await factory())(p)
  assert.deepEqual(await host.services.run(input, context), receipt())
  assert.deepEqual(p.calls[0].authorize, { packageId: id, permission: agentId + '.configure', action: 'connect', accountRef })
  assert.equal(p.calls[1].request.url, 'ofm-host://' + agentId + '/configuration')
  assert.equal(p.calls[1].options.credentialBindings[0].secret, 'gatewayKey')
  assert.deepEqual(p.calls[1].options.accountRef, accountRef)
  assert.equal(p.calls[1].options.signal.aborted, false)
  await host.close()
})

test('denied or missing scope never reaches native execution', async () => {
  const p = ports({ authorize: async () => false }), host = (await factory())(p)
  await assert.rejects(host.services.run(input, context), failure('PERMISSION_DENIED'))
  assert.equal(p.calls.length, 0)
  await assert.rejects(host.services.run({ requestId: 'r', action: 'status' }, {}), failure('ACCOUNT_SCOPE'))
  assert.equal(p.calls.length, 0)
  await host.close()
})

test('adapter only exposes declared describe and onEvent methods', async () => {
  const host = (await factory())(ports()), invocation = { packageId: id, kind: 'agents', id: agentId, method: 'onEvent', input: event(), accountRef }
  assert.equal((await host.adapter.invoke(invocation)).plan.targetId, agentId)
  assert.deepEqual(await host.adapter.invoke({ ...invocation, method: 'describe' }), read('ofm-plugin.json').contributes.agents[0])
  for (const bad of [{ ...invocation, id: 'other' }, { ...invocation, packageId: 'other' }, { ...invocation, kind: 'tools' }, { ...invocation, method: 'chat' }]) await assert.rejects(host.adapter.invoke(bad), failure('INVOCATION_SCOPE'))
  await host.close()
})

test('normal receipt stream yields real output and exactly one final success', async () => {
  const p = await load('protocol.mjs')
  assert.deepEqual(await collect(p.responseEvents([{ type: 'receipt', receipt: receipt() }, { type: 'finish' }])), [{ type: 'start' }, { type: 'configuration', receipt: receipt() }, { type: 'finish' }])
})

test('error packets are sanitized and cannot be followed by finish', async () => {
  const p = await load('protocol.mjs'), rows = await collect(p.responseEvents([{ type: 'error', code: prefix + '_PERMISSION_DENIED', message: 'PRIVATE' }, { type: 'finish' }]))
  assert.equal(rows.at(-1).error.code, prefix + '_PERMISSION_DENIED')
  assert.equal(rows.some(row => row.type === 'finish'), false)
  assert.equal(JSON.stringify(rows).includes('PRIVATE'), false)
})

test('duplicate receipt finish and post-finish data fail without success', async () => {
  const p = await load('protocol.mjs'), r = { type: 'receipt', receipt: receipt() }, f = { type: 'finish' }
  for (const packets of [[r, r, f], [r, f, f], [f, r]]) {
    const rows = await collect(p.responseEvents(packets))
    assert.equal(rows.at(-1).error.code, prefix + '_RESPONSE_INVALID')
    assert.equal(rows.some(row => row.type === 'finish'), false)
  }
})

test('empty or incomplete EOF is never successful', async () => {
  const p = await load('protocol.mjs')
  for (const packets of [[], [{ type: 'receipt', receipt: receipt() }], [{ type: 'finish' }]]) {
    const rows = await collect(p.responseEvents(packets))
    assert.equal(rows.at(-1).error.code, prefix + '_RESPONSE_INCOMPLETE')
    assert.equal(rows.some(row => row.type === 'finish'), false)
  }
})

test('malformed receipts and raw transport exceptions never leak private content', async () => {
  const p = await load('protocol.mjs')
  for (const value of [null, { ...receipt(), changed: 'yes' }, { ...receipt(), apiKey: 'PRIVATE' }, { ...receipt('restore'), state: 'connected' }, { ...receipt('status'), changed: true }]) assert.throws(() => p.receiptOf(value), failure('RESPONSE_INVALID'))
  const source = { async *[Symbol.asyncIterator]() { throw new Error('PRIVATE') } }
  const rows = await collect(p.responseEvents(source))
  assert.equal(rows.at(-1).error.code, prefix + '_HOST_FAILED')
  assert.equal(JSON.stringify(rows).includes('PRIVATE'), false)
})

test('pending stream cancellation promptly terminates and closes iterator', async () => {
  const p = await load('protocol.mjs'), controller = new AbortController(); let returned = false
  const source = { [Symbol.asyncIterator]() { return { next: () => new Promise(() => {}), return: () => { returned = true; return { done: true } } } } }
  const it = p.responseEvents(source, { signal: controller.signal })
  assert.deepEqual((await it.next()).value, { type: 'start' })
  const pending = it.next(); controller.abort()
  assert.deepEqual((await pending).value, { type: 'cancelled', code: 'CANCELLED' })
  assert.equal((await it.next()).done, true)
  assert.equal(returned, true)
  assert.throws(() => p.prepareRequest(input, { ...context, signal: AbortSignal.abort() }), errorIs('CANCELLED'))
})

test('host propagates cancellation and close prevents later operations', async () => {
  let entered; const ready = new Promise(resolve => { entered = resolve })
  const host = (await factory())(ports({ configuration: { execute: (_request, { signal }) => { entered(signal); return new Promise(() => {}) } } }))
  const pending = host.services.run(input, context), signal = await ready
  await host.close()
  await assert.rejects(pending, errorIs('CANCELLED'))
  assert.equal(signal.aborted, true)
  await assert.rejects(host.services.run(input, context), failure('CLOSED'))
})

test('authorization cancellation prevents subsequent native execution', async () => {
  let entered; const ready = new Promise(resolve => { entered = resolve }), p = ports({ authorize: () => { entered(); return new Promise(() => {}) } })
  const host = (await factory())(p), controller = new AbortController()
  const pending = host.services.run(input, { ...context, signal: controller.signal }); await ready; controller.abort()
  await assert.rejects(pending, errorIs('CANCELLED'))
  assert.equal(p.calls.length, 0)
  await host.close()
})

test('host refuses concurrent operations on the shared application target', async () => {
  let entered, finish; const ready = new Promise(resolve => { entered = resolve })
  const host = (await factory())(ports({ configuration: { execute: () => { entered(); return new Promise(resolve => { finish = resolve }) } } }))
  const pending = host.services.run(input, context); await ready
  await assert.rejects(host.services.run(input, { ...context, accountRef: { ...accountRef, accountId: 'a-2' } }), failure('ACCOUNT_SCOPE'))
  await assert.rejects(host.services.run(input, context), failure('BUSY'))
  finish(receipt()); assert.deepEqual(await pending, receipt())
  await host.close()
})

test('host rejects wrong-action receipts and sanitizes execution exceptions', async () => {
  for (const [execute, suffix] of [[async () => receipt('restore'), 'RESPONSE_INVALID'], [async () => { throw new Error('PRIVATE') }, 'HOST_FAILED']]) {
    const host = (await factory())(ports({ configuration: { execute } }))
    await assert.rejects(host.services.run(input, context), failure(suffix))
    await host.close()
  }
})

test('host execute adapts actual native output to validated receipt events', async () => {
  const host = (await factory())(ports()), rows = await collect(host.services.execute(input, context))
  assert.equal(rows.filter(row => row.type === 'finish').length, 1)
  assert.deepEqual(rows.find(row => row.type === 'configuration').receipt, receipt())
  await host.close()
})

test('build inventory provenance and forbidden runtime globals are verified', () => {
  const manifest = read('ofm-plugin.json'), build = read('ofm-build.json'), source = read('source.json')
  const files = fs.readdirSync(root, { recursive: true, withFileTypes: true }).filter(row => row.isFile()).map(row => path.relative(root, path.join(row.parentPath ?? row.path, row.name)).replaceAll('\\', '/')).sort()
  assert.deepEqual([...build.files].sort(), files)
  assert.deepEqual([...manifest.files].sort(), files)
  assert.ok(build.files.includes('tests/contract.test.mjs'))
  assert.deepEqual(build.licenseFiles, ['LICENSE'])
  assert.deepEqual(build.noticeFiles, ['NOTICE.md'])
  assert.equal(source.upstream.package, '@magpie-community/' + id)
  assert.equal(source.upstream.commit, 'd065859462647722214164d5112279815d70d0c5')
  assert.equal(source.upstream.license, agentId === 'reasonix-desktop' ? 'MIT AND BSD-2-Clause AND BSD-3-Clause' : 'MIT')
  assert.equal(source.upstream.verification.archiveSha256, true)
  assert.equal(source.upstream.files.length, { nanobot: 9, 'reasonix-desktop': 17, pig: 4 }[agentId])
  assert.equal(source.acceptance.realUpstream, 'NOT_RUN')
  assert.equal(source.classification, 'configuration-integration')
  for (const file of ['main.mjs', 'protocol.mjs', 'host.mjs', 'target.mjs']) {
    const text = fs.readFileSync(path.join(root, file), 'utf8')
    assert.doesNotMatch(text, /\b(?:Buffer|process|fetch|crypto|setInterval|atob|btoa|globalThis|require|eval|Function)\b/)
    assert.doesNotMatch(text, /(?:from\s*|import\s*\()['"](?:node:|https?:|@magpie)/)
  }
})

test('host VM actually executes factory prepare receipt parsing and cancellation', () => {
  const child = spawnSync(process.execPath, ['--experimental-vm-modules', path.join(root, 'tests/sandbox-runner.mjs')], { encoding: 'utf8', timeout: 15000 })
  assert.equal(child.status, 0, child.stdout + child.stderr)
  assert.match(child.stdout, /SANDBOX_EXECUTION_OK/)
})
