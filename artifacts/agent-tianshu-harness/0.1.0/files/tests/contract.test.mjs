import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { assertContract } from '../../../sdk/index.mjs'

const root = new URL('../', import.meta.url)
const load = name => import(new URL(name, root))
const read = name => JSON.parse(fs.readFileSync(new URL(name, root), 'utf8'))
const identity = { packageId: 'agent-tianshu-harness', version: '0.1.0', contract: 'ofm-native-mechanism/1' }
const gateway = { baseUrl: 'http://127.0.0.1:4321/v1', credentialRef: 'vault:ofm-gateway' }
const models = [
  { id: 'qoder/pro', context: 1000, output: 2000, images: true, efforts: ['minimal', 'high', 'xhigh', 'high'], pricing: { prompt: '0.000001', completion: 0.000002, input_cache_read: 0, input_cache_write: '0.0000005' } },
  { id: 'auto/default' }, { id: 'plain' }, { id: 'other/fast', status: 'deprecated', deprecationNote: 'Use new model' },
]
const connect = { requestId: 'request-1', action: 'connect', selectedModel: 'qoder/pro', models }
function target(id = 'desktop') {
  return { id, config: { provider: { default: 'custom', providers: { custom: { name: 'custom' }, magpie: { name: 'magpie' }, 'preset-x': null } }, agent: { defaultModel: 'custom:existing', temperature: 0.4 }, ui: { theme: 'dark' } }, providerKeys: { providers: { custom: [{ keyRef: 'custom' }] } }, ledger: null }
}
const snapshot = () => ({ revision: 'rev-1', targets: [target(), target('cli')] })
function ports(overrides = {}) {
  let current = snapshot(), committed = []
  return {
    authorize: async () => true,
    configuration: {
      snapshot: async () => structuredClone(current), gateway: async () => structuredClone(gateway),
      commit: async (request, options) => {
        assert.equal(request.body.expectedRevision, current.revision)
        assert.equal(options.credentialBindings[0].secret, 'gatewayKey')
        committed.push(structuredClone(request))
        current = { revision: 'rev-2', targets: request.body.targets.map(({ id, config, providerKeys, ledger }) => ({ id, config, providerKeys, ledger })) }
        return { state: request.body.action === 'restore' ? 'disconnected' : 'connected', revision: current.revision, targets: request.body.targets.map(row => ({ id: row.id, status: row.changed ? (request.body.action === 'restore' ? 'restored' : 'synced') : 'up_to_date' })) }
      },
    },
    get commits() { return committed }, get current() { return current }, ...overrides,
  }
}
const event = (type, payload = {}) => ({ eventId: 'event-1', sessionId: 'session-1', type, timestamp: 1000, payload })
const code = expected => error => error?.code === expected && error.message === expected

test('manifest and AgentDescriptor satisfy SDK with no invented tools or hooks', async () => {
  const manifest = read('ofm-plugin.json'), p = await load('protocol.mjs')
  assertContract('ManifestV3', manifest)
  assertContract('AgentDescriptor', manifest.contributes.agents[0])
  assert.equal(manifest.id, identity.packageId)
  assert.equal(manifest.version, identity.version)
  assert.equal(manifest.kind, 'agent')
  assert.deepEqual(manifest.contributes.agents, [p.descriptor])
  assert.deepEqual(p.descriptor.tools, [])
  assert.deepEqual(p.descriptor.hooks, [])
  assert.deepEqual(p.descriptor.permissions, ['tianshu.configure'])
  assert.equal(p.descriptor.sessionEvents, true)
  assert.deepEqual(p.modelsOf(), [])
})

test('createPlugin validates package, version and contract and preserves agent id', async () => {
  const { createPlugin } = await load('main.mjs')
  for (const bad of [undefined, { ...identity, packageId: 'other' }, { ...identity, version: '2.5.1' }, { ...identity, contract: 'unknown' }]) await assert.rejects(createPlugin(bad), code('TIANSHU_FACTORY_SCOPE'))
  const plugin = await createPlugin(identity)
  assert.deepEqual(Object.keys(plugin.agents), ['tianshu'])
  assert.deepEqual(plugin.agents.tianshu.describe(), read('ofm-plugin.json').contributes.agents[0])
})

test('session-start onEvent produces actual grouped metadata without claiming configuration was written', async () => {
  const { createPlugin } = await load('main.mjs'), agent = (await createPlugin(identity)).agents.tianshu
  const result = await agent.onEvent(event('session-start', { input: connect }))
  assert.equal(result.agentId, 'tianshu')
  assert.equal(result.status, 'host-required')
  assert.equal(result.applied, false)
  assert.equal(result.catalog.defaultProvider, 'qoder-ofm')
  assert.equal(result.catalog.defaultModel, 'qoder-ofm:qoder/pro')
  assert.equal(result.catalog.providers['qoder-ofm'].models[0].maxTokens, 1000)
  assert.equal(result.requiredPort, 'tianshu-configuration/1')
})

test('session-end and tool-after are truthful notifications, not global disconnect or tool execution', async () => {
  const { createPlugin } = await load('main.mjs'), agent = (await createPlugin(identity)).agents.tianshu
  assert.deepEqual(await agent.onEvent(event('session-end', { turns: 2 })), { agentId: 'tianshu', status: 'observed', event: 'session-end', disconnect: false })
  assert.deepEqual(await agent.onEvent(event('tool-after', { name: 'x', result: { ok: true } })), { agentId: 'tianshu', status: 'ignored', event: 'tool-after' })
  assert.equal((await agent.onEvent(event('session-start', { input: null }))).status, 'needs-input')
})

test('onEvent honors AbortSignal and does not echo arbitrary event payloads', async () => {
  const { createPlugin } = await load('main.mjs'), agent = (await createPlugin(identity)).agents.tianshu
  await assert.rejects(agent.onEvent(event('session-start', { input: connect }), { signal: AbortSignal.abort() }), code('CANCELLED'))
  await assert.rejects(agent.onEvent({ type: 'session-start' }), code('TIANSHU_EVENT_INVALID'))
  const result = await agent.onEvent(event('response', { arbitrary: 'not-replayed' }))
  assert.equal(JSON.stringify(result).includes('not-replayed'), false)
})

test('model conversion handles clamping, vision, reasoning aliases, prices and deprecation', async () => {
  const p = await load('protocol.mjs'), catalog = p.catalogOf(connect)
  assert.deepEqual(catalog.channelKeys, ['qoder-ofm', 'auto-ofm', 'other-ofm'])
  const model = catalog.providers['qoder-ofm'].models[0]
  assert.equal(model.contextWindow, 1000)
  assert.equal(model.maxTokens, 1000)
  assert.equal(model.supportsVision, true)
  assert.deepEqual(model.capabilities, { effortFormat: 'reasoning_effort', effortLevels: ['minimal', 'high', 'xhigh'], reasoningSplit: true, effortCap: { low: 'minimal', max: 'xhigh' } })
  assert.deepEqual(model.pricing, { input: 1, output: 2, cacheRead: 0, cacheWrite: 0.5 })
  assert.deepEqual(catalog.providers['auto-ofm'].models, [{ id: 'auto/default' }, { id: 'plain' }])
  assert.equal(catalog.providers['other-ofm'].models[0].deprecated, true)
  assert.deepEqual(p.usageOf(), { requests: null, inputTokens: null, outputTokens: null, source: 'not-provided' })
})

test('unknown metadata is omitted, duplicates deduplicated and selected model never borrows another model limits', async () => {
  const p = await load('protocol.mjs')
  const catalog = p.catalogOf({ models: [{ id: 'a/x', context: 0, output: -1, pricing: { prompt: true, completion: ' ', input_cache_read: -1 } }, { id: 'a/x', context: 999 }], selectedModel: 'b/new' })
  assert.deepEqual(catalog.providers['a-ofm'].models, [{ id: 'a/x' }])
  assert.deepEqual(catalog.providers['b-ofm'].models, [{ id: 'b/new' }])
  assert.deepEqual(p.catalogOf({ models: [] }).providers['auto-ofm'].models, [])
  assert.equal(p.channelFor('A___B/model'), 'a-b-ofm')
  assert.equal(p.channelFor('auto/x'), 'auto-ofm')
  assert.equal(p.channelFor('bare'), 'auto-ofm')
})

test('gateway validation and local/private endpoint policies do not grant arbitrary network access', async () => {
  const p = await load('protocol.mjs')
  for (const baseUrl of ['http://localhost:4321/v1', 'http://10.0.0.1/v1', 'http://172.16.1.2/v1', 'http://192.168.1.2/v1', 'http://100.64.0.1/v1', 'http://[::1]/v1', 'http://[::ffff:7f00:1]/v1', 'http://[fd00::1]/v1', 'http://host.local/v1']) assert.equal(p.gatewayOf({ baseUrl, credentialRef: 'vault:x' }).endpointNetworkPolicy.allowPrivateNetwork, true)
  assert.equal(p.gatewayOf({ baseUrl: 'https://gateway.example/v1/', credentialRef: 'vault:x' }).endpointNetworkPolicy, undefined)
  for (const baseUrl of ['file:///tmp/config', 'https://user:pass@host/v1', 'https://host/v1?key=secret', 'https://host/v1#x', 'https://host/other', 'http://host/v1\r\nx']) assert.throws(() => p.gatewayOf({ baseUrl, credentialRef: 'vault:x' }), code('TIANSHU_GATEWAY_INVALID'))
})

test('prepareRequest has fixed host URL, method, revision and private credential binding, never an upstream HTTP request', async () => {
  const p = await load('protocol.mjs'), before = snapshot(), input = structuredClone(connect)
  const request = p.prepareRequest(input, { gateway, snapshot: before })
  assert.equal(request.requestId, 'request-1')
  assert.equal(request.transport, 'host')
  assert.equal(request.url, 'ofm-host://tianshu/configuration')
  assert.equal(request.method, 'PATCH')
  assert.equal(request.responseProtocol, 'tianshu-configuration/1')
  assert.equal(request.credentialRef, gateway.credentialRef)
  assert.equal(request.body.expectedRevision, 'rev-1')
  assert.equal(request.body.targets.length, 2)
  const provider = request.body.targets[0].config.provider.providers['qoder-ofm']
  assert.equal(provider.baseUrl, gateway.baseUrl)
  assert.equal(provider.name, 'qoder-ofm')
  assert.equal(provider.protocol, 'openai')
  assert.equal(provider.apiKey, undefined)
  assert.equal(provider.keyRef, 'qoder-ofm')
  assert.deepEqual(provider.endpointNetworkPolicy, { origin: 'http://127.0.0.1:4321', allowPrivateNetwork: true })
  assert.deepEqual(p.credentialBindings, [{ target: 'configuration', name: 'managed-provider-key', secret: 'gatewayKey', prefix: '' }])
  assert.deepEqual(input, connect)
  assert.deepEqual(before, snapshot())
})

test('reconciliation retains unrelated providers, tombstones, agent options and provider key entries', async () => {
  const p = await load('protocol.mjs'), item = target()
  item.providerKeys.providers['qoder-ofm'] = [{ keyRef: 'old', models: [{ id: 'obsolete' }] }]
  const result = p.prepareRequest(connect, { gateway, snapshot: { revision: 'r', targets: [item] } }).body.targets[0]
  assert.deepEqual(result.config.ui, item.config.ui)
  assert.equal(result.config.provider.providers['preset-x'], null)
  assert.deepEqual(result.config.provider.providers.magpie, item.config.provider.providers.magpie)
  assert.equal(result.config.agent.temperature, 0.4)
  assert.deepEqual(result.providerKeys.providers.custom, item.providerKeys.providers.custom)
  assert.equal(Object.hasOwn(result.providerKeys.providers, 'qoder-ofm'), false)
  assert.equal(result.ledger.providers['qoder-ofm'].exists, false)
  assert.equal(result.ledger.cache['qoder-ofm'].exists, true)
})

test('catalog-only refresh preserves a manual Tianshu model change; explicit selection change updates defaults', async () => {
  const p = await load('protocol.mjs')
  let first = p.prepareRequest(connect, { gateway, snapshot: snapshot() }).body.targets[0]
  first.config.provider.default = 'custom'; first.config.agent.defaultModel = 'custom:manual'
  const refreshed = p.prepareRequest({ ...connect, models: [...models, { id: 'new/model' }] }, { gateway, snapshot: { revision: 'r2', targets: [first] } }).body.targets[0]
  assert.equal(refreshed.config.provider.default, 'custom')
  assert.equal(refreshed.config.agent.defaultModel, 'custom:manual')
  const selected = p.prepareRequest({ ...connect, selectedModel: 'other/fast' }, { gateway, snapshot: { revision: 'r3', targets: [refreshed] } }).body.targets[0]
  assert.equal(selected.config.agent.defaultModel, 'other-ofm:other/fast')
})

test('native keyRef and schema-default model cache converge without repeated invalidation', async () => {
  const p = await load('protocol.mjs'), first = p.prepareRequest(connect, { gateway, snapshot: snapshot() }).body.targets[0]
  for (const [key, provider] of Object.entries(first.config.provider.providers)) if (key.endsWith('-ofm')) first.providerKeys.providers[key] = [{ keyRef: key, models: (provider.models ?? []).map(model => ({ contextWindow: 524288, maxTokens: 65536, ...model })) }]
  const again = p.prepareRequest(connect, { gateway, snapshot: { revision: 'r2', targets: [first] } }).body.targets[0]
  assert.equal(again.changed, false)
  assert.deepEqual(again.providerKeys, first.providerKeys)
})

test('credential reference rotation invalidates managed provider-keys even with unchanged catalog', async () => {
  const p = await load('protocol.mjs'), first = p.prepareRequest(connect, { gateway, snapshot: snapshot() }).body.targets[0]
  first.providerKeys.providers['qoder-ofm'] = [{ keyRef: 'qoder-ofm', models: first.config.provider.providers['qoder-ofm'].models }]
  const rotated = p.prepareRequest(connect, { gateway: { ...gateway, credentialRef: 'vault:rotated' }, snapshot: { revision: 'r2', targets: [first] } }).body.targets[0]
  assert.equal(rotated.changed, true)
  assert.equal(Object.hasOwn(rotated.providerKeys.providers, 'qoder-ofm'), false)
})

test('restore recovers original defaults and managed collisions without changing unrelated user edits', async () => {
  const p = await load('protocol.mjs'), original = target()
  original.config.provider.providers['qoder-ofm'] = null
  const first = p.prepareRequest(connect, { gateway, snapshot: { revision: 'r', targets: [original] } }).body.targets[0]
  first.config.ui.theme = 'light'
  const restored = p.prepareRequest({ requestId: 'restore-1', action: 'restore' }, { snapshot: { revision: 'r2', targets: [first] } }).body.targets[0]
  assert.equal(restored.config.provider.default, 'custom')
  assert.equal(restored.config.agent.defaultModel, 'custom:existing')
  assert.equal(restored.config.provider.providers['qoder-ofm'], null)
  assert.equal(restored.config.ui.theme, 'light')
  assert.equal(Object.hasOwn(restored.config.provider.providers, 'auto-ofm'), false)
  assert.equal(restored.ledger, null)
})

test('restore preserves manually selected nonmanaged defaults and removes only package-created empty sections', async () => {
  const p = await load('protocol.mjs'), original = { id: 'empty', config: {}, providerKeys: null, ledger: null }
  const first = p.prepareRequest(connect, { gateway, snapshot: { revision: 'r', targets: [original] } }).body.targets[0]
  const restored = p.prepareRequest({ requestId: 'r', action: 'restore' }, { snapshot: { revision: 'r2', targets: [first] } }).body.targets[0]
  assert.deepEqual(restored.config, {})
  first.config.provider.default = 'custom'; first.config.agent.defaultModel = 'custom:manual'
  const manual = p.prepareRequest({ requestId: 'r', action: 'restore' }, { snapshot: { revision: 'r2', targets: [first] } }).body.targets[0]
  assert.equal(manual.config.provider.default, 'custom')
  assert.equal(manual.config.agent.defaultModel, 'custom:manual')
})

test('unsafe model, request, snapshot, credential and prototype inputs fail closed', async () => {
  const p = await load('protocol.mjs')
  for (const key of ['url', 'headers', 'apiKey', 'path', 'gateway', 'permissions']) assert.throws(() => p.prepareRequest({ ...connect, [key]: 'injected' }, { gateway, snapshot: snapshot() }), code('TIANSHU_INPUT_INVALID'))
  for (const input of [{ ...connect, models: {} }, { ...connect, models: [{ id: 'x\nsecret' }] }, { ...connect, models: [{ id: 'x', apiKey: 'secret' }] }, { ...connect, action: 'arbitrary' }]) assert.throws(() => p.prepareRequest(input, { gateway, snapshot: snapshot() }), code('TIANSHU_INPUT_INVALID'))
  assert.throws(() => p.prepareRequest(connect, { gateway, snapshot: { revision: 'r', targets: [target(), target()] } }), code('TIANSHU_SNAPSHOT_INVALID'))
  const polluted = JSON.parse('{"id":"desktop","config":{"__proto__":{"polluted":true}},"providerKeys":null,"ledger":null}')
  assert.throws(() => p.prepareRequest(connect, { gateway, snapshot: { revision: 'r', targets: [polluted] } }), code('TIANSHU_SNAPSHOT_INVALID'))
  const secret = target(); secret.config.apiKey = 'private'
  assert.throws(() => p.prepareRequest(connect, { gateway, snapshot: { revision: 'r', targets: [secret] } }), code('TIANSHU_SNAPSHOT_INVALID'))
  assert.equal({}.polluted, undefined)
})

test('host factory requires explicit configuration and authorization ports', async () => {
  const { createTianshuHarnessHostServices: factory } = await load('host.mjs')
  assert.throws(() => factory(), code('TIANSHU_AUTHORIZATION_PORT_REQUIRED'))
  assert.throws(() => factory({ authorize() {} }), code('TIANSHU_CONFIGURATION_PORT_REQUIRED'))
  const host = factory(ports())
  assert.equal(host.providerDescriptor, null)
  assert.equal(host.integrationStatus.realUpstream, 'NOT_RUN')
  assert.equal(host.integrationStatus.production, 'NOT_CONNECTED')
  assert.deepEqual(host.requestProfiles, {})
  await host.close()
})

test('host applies multi-target transaction through one controlled port and returns a safe receipt', async () => {
  const { createTianshuHarnessHostServices: factory } = await load('host.mjs'), p = ports(), host = factory(p)
  const receipt = await host.services.run(connect)
  assert.equal(receipt.state, 'connected')
  assert.equal(receipt.targets.length, 2)
  assert.equal(p.commits.length, 1)
  assert.equal(p.commits[0].body.targets[0].config.provider.default, 'qoder-ofm')
  assert.equal(JSON.stringify(receipt).includes('credentialRef'), false)
  const restored = await host.services.run({ action: 'restore', requestId: 'restore-1' })
  assert.equal(restored.state, 'disconnected')
  assert.equal(p.current.targets[0].config.provider.default, 'custom')
  await host.close()
})

test('permission denial and revoked permission prevent any commit', async () => {
  const { createTianshuHarnessHostServices: factory } = await load('host.mjs'), denied = ports({ authorize: async () => false }), host = factory(denied)
  await assert.rejects(host.services.run(connect), code('TIANSHU_PERMISSION_DENIED'))
  assert.equal(denied.commits.length, 0)
  let count = 0
  const revoked = ports({ authorize: async () => ++count === 1 }), second = factory(revoked)
  await assert.rejects(second.services.run(connect), code('TIANSHU_PERMISSION_DENIED'))
  assert.equal(revoked.commits.length, 0)
  await host.close(); await second.close()
})

test('status is read-only, explicit host invoke scope is checked, and close rejects subsequent actions', async () => {
  const { createTianshuHarnessHostServices: factory } = await load('host.mjs'), p = ports(), host = factory(p)
  const result = await host.services.run({ action: 'status', requestId: 'status-1' })
  assert.equal(result.state, 'disconnected')
  assert.equal(result.targets.length, 2)
  assert.equal(p.commits.length, 0)
  await assert.rejects(host.adapter.invoke({ kind: 'agents', id: 'other', method: 'onEvent', input: event('session-end') }), code('TIANSHU_INVOCATION_SCOPE'))
  const notification = await host.adapter.invoke({ kind: 'agents', id: 'tianshu', method: 'onEvent', input: event('session-end') })
  assert.equal(notification.disconnect, false)
  await host.close()
  await assert.rejects(host.services.run(connect), code('TIANSHU_CLOSED'))
})

test('receipt event parser emits real targets and finish; malformed or error responses do not claim success', async () => {
  const { responseEvents } = await load('protocol.mjs'), collect = async source => Array.fromAsync(responseEvents(source))
  const normal = await collect(Promise.resolve({ state: 'connected', revision: 'r2', targets: [{ id: 'desktop', status: 'synced' }] }))
  assert.deepEqual(normal, [{ type: 'start' }, { type: 'target', targetId: 'desktop', status: 'synced' }, { type: 'finish', state: 'connected', revision: 'r2' }])
  const failed = await collect(Promise.reject(Object.assign(new Error('SECRET key'), { code: 'TIANSHU_CONCURRENT_EDIT' })))
  assert.equal(failed.at(-1).type, 'error')
  assert.equal(failed.at(-1).error.code, 'TIANSHU_CONCURRENT_EDIT')
  assert.equal(JSON.stringify(failed).includes('SECRET'), false)
  assert.equal((await collect({ state: 'connected', targets: [{ id: 'x', status: 'made-up' }] })).at(-1).error.code, 'TIANSHU_RESPONSE_INVALID')
})

test('receipt stream cancellation interrupts pending host work and no finish is emitted', async () => {
  const { responseEvents } = await load('protocol.mjs'), controller = new AbortController()
  const iterator = responseEvents(new Promise(() => {}), { signal: controller.signal })
  assert.deepEqual((await iterator.next()).value, { type: 'start' })
  const pending = iterator.next(); controller.abort()
  assert.deepEqual((await pending).value, { type: 'cancelled', code: 'CANCELLED' })
  assert.equal((await iterator.next()).done, true)
})

test('host cancellation and close propagate to an active port; port failures are sanitized', async () => {
  const { createTianshuHarnessHostServices: factory } = await load('host.mjs'), controller = new AbortController(), p = ports()
  let entered; const ready = new Promise(resolve => { entered = resolve })
  p.configuration.snapshot = ({ signal }) => { entered(signal); return new Promise(() => {}) }
  const host = factory(p), pending = host.services.run(connect, { signal: controller.signal })
  const activeSignal = await ready; controller.abort()
  await assert.rejects(pending, code('CANCELLED'))
  assert.equal(activeSignal.aborted, true)
  await host.close()
  const broken = ports(); broken.configuration.commit = async () => { throw new Error('SECRET') }
  const second = factory(broken)
  await assert.rejects(second.services.run(connect), code('TIANSHU_HOST_FAILED'))
  await second.close()
})

test('build files exactly match disk, test is shipped, provenance locks upstream and runtime has no upstream dependency', async () => {
  const manifest = read('ofm-plugin.json'), build = read('ofm-build.json'), source = read('source.json')
  const actual = fs.readdirSync(root, { recursive: true, withFileTypes: true }).filter(row => row.isFile()).map(row => {
    const parent = row.parentPath ?? row.path
    return path.relative(fileURLToPath(root), path.join(parent, row.name)).replaceAll('\\', '/')
  }).sort()
  assert.deepEqual([...build.files].sort(), actual)
  assert.deepEqual([...manifest.files].sort(), actual)
  assert.ok(actual.includes('tests/contract.test.mjs'))
  assert.deepEqual(build.licenseFiles, ['LICENSE'])
  assert.deepEqual(build.noticeFiles, ['NOTICE.md'])
  assert.equal(source.upstream.version, '2.5.1')
  assert.equal(source.upstream.shasum, '90dce99a1f48eeaa0daf1a93042f73a4d1df1147')
  assert.equal(source.upstream.verification.sha512, true)
  assert.equal(source.upstream.verification.shasum, true)
  assert.equal(source.acceptance.realUpstream, 'NOT_RUN')
  for (const name of ['main.mjs', 'protocol.mjs', 'host.mjs']) {
    const text = fs.readFileSync(new URL(name, root), 'utf8')
    assert.doesNotMatch(text, /(?:from\s*|import\s*\()['"](?:node:|magpie|https?:|\/)/)
    assert.doesNotMatch(text, /\b(?:fetch|process|require)\s*[.(]/)
  }
})
