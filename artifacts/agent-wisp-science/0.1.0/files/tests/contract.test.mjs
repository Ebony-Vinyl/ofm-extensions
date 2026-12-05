import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { spawnSync } from 'node:child_process'
import { assertContract, assessManifestAdmission } from '../../../sdk/index.mjs'

const root = new URL('../', import.meta.url)
const read = name => { assert.ok(fs.existsSync(new URL(name, root)), name); return JSON.parse(fs.readFileSync(new URL(name, root), 'utf8')) }
const load = async name => { let result; await assert.doesNotReject(async () => { result = await import(new URL(name, root)) }); return result }
const identity = { packageId: 'agent-wisp-science', version: '0.1.0', contract: 'ofm-native-mechanism/1' }
const accountRef = { packageId: 'gateway-owner', providerId: 'gateway', accountId: 'science-1' }
const gateway = { baseUrl: 'http://localhost:4321/v1', credentialRef: 'vault:gateway' }
const context = () => ({ accountRef: structuredClone(accountRef), gateway: structuredClone(gateway) })
const connect = { requestId: 'connect-1', action: 'connect', model: { id: 'science/model', context: 128000, output: 8192, efforts: ['minimal', 'high', 'medium'] } }
const envelope = (type = 'session-start', input = connect) => ({ type, sessionId: 'session-1', accountRef, payload: { input } })
const code = expected => error => error.code === expected && error.message === expected
const finish = { type: 'finish', action: 'connect', revision: 'rev-3' }
const collect = value => Array.fromAsync(value)
function portSet() {
  const commits = []
  return { commits, authorize: async () => true, configuration: { gateway: async () => structuredClone(gateway), apply: async (request, options) => { commits.push({ request, options }); return { action: request.body.action, revision: 'rev-3' } } } }
}

test('Wisp Science manifest and strict agent schema match the runtime contribution', async () => {
  const manifest = read('ofm-plugin.json'), p = await load('protocol.mjs')
  assertContract('ManifestV3', manifest); assertContract('AgentDescriptor', p.descriptor)
  assert.equal(manifest.id, identity.packageId); assert.equal(manifest.version, '0.1.0'); assert.equal(manifest.kind, 'agent'); assert.deepEqual(manifest.contributes.agents, [p.descriptor])
  assert.deepEqual(p.descriptor.tools, []); assert.deepEqual(p.descriptor.hooks, []); assert.equal(p.descriptor.sessionEvents, true); assert.deepEqual(p.modelsOf(), []); assert.equal(assessManifestAdmission(manifest, 'install').decision, 'ALLOW')
})

test('createPlugin rejects package, version and contract mismatch and uses wisp-science id', async () => {
  const { createPlugin } = await load('main.mjs')
  for (const value of [undefined, { ...identity, packageId: 'wrong' }, { ...identity, version: '1.0.0' }, { ...identity, contract: 'wrong' }]) await assert.rejects(createPlugin(value), code('WISP_SCIENCE_FACTORY_SCOPE'))
  const plugin = await createPlugin(identity); assert.deepEqual(Object.keys(plugin.agents), ['wisp-science']); assert.deepEqual(plugin.agents['wisp-science'].describe(), read('ofm-plugin.json').contributes.agents[0])
})

test('session-start returns a concrete configuration and per-conversation policy preview', async () => {
  const { createPlugin } = await load('main.mjs'), result = await (await createPlugin(identity)).agents['wisp-science'].onEvent(envelope(), context())
  assert.equal(result.status, 'host-required'); assert.equal(result.applied, false); assert.equal(result.agentId, 'wisp-science'); assert.equal(result.target, '~/.config/wisp-science/magpie.json')
  assert.equal(result.restartRequired, true); assert.equal(result.requiredPort, 'wisp-science-configuration/1'); assert.deepEqual(result.modelInfo, connect.model)
  assert.equal(result.conversation.effort, 'medium'); assert.equal(result.conversation.contextCapacity, 128000); assert.equal(result.conversation.selectionScope, 'conversation')
})

test('onEvent handles empty input, session-end, unrelated events, malformed envelopes and abort', async () => {
  const p = await load('protocol.mjs')
  assert.equal((await p.onSessionEvent(envelope('session-start', null), context())).status, 'needs-input')
  assert.deepEqual(await p.onSessionEvent(envelope('session-end'), context()), { agentId: 'wisp-science', status: 'observed', disconnect: false })
  assert.deepEqual(await p.onSessionEvent(envelope('messages', { secret: 'no-echo' }), context()), { agentId: 'wisp-science', status: 'ignored', event: 'messages' })
  await assert.rejects(p.onSessionEvent({}, context()), code('WISP_SCIENCE_EVENT_INVALID')); await assert.rejects(p.onSessionEvent(envelope(), { ...context(), signal: AbortSignal.abort() }), code('CANCELLED'))
})

test('prepare supplies fixed configuration patch, exact known facts and private gateway key binding', async () => {
  const p = await load('protocol.mjs'), before = structuredClone(connect), request = p.prepareRequest(connect, context())
  assert.equal(request.requestId, 'connect-1'); assert.equal(request.transport, 'host'); assert.equal(request.method, 'PATCH'); assert.equal(request.url, 'ofm-host://wisp-science/configuration'); assert.equal(request.responseProtocol, 'wisp-science-configuration/1'); assert.equal(request.credentialRef, gateway.credentialRef)
  assert.deepEqual(request.body.set, { baseURL: gateway.baseUrl, model: connect.model.id, modelInfo: connect.model }); assert.equal(request.body.target, '~/.config/wisp-science/magpie.json')
  assert.deepEqual(request.body.managedKeys, ['baseURL', 'apiKey', 'model', 'modelInfo']); assert.deepEqual(request.body.remove, []); assert.equal(request.body.restartRequired, true)
  assert.deepEqual(p.credentialBindings, [{ target: 'configuration', name: 'apiKey', secret: 'gatewayKey', prefix: '' }]); assert.equal(Object.hasOwn(request.body.set, 'apiKey'), false); assert.deepEqual(connect, before)
})

test('Science conversation effort falls back medium/high/first independently per conversation', async () => {
  const { conversationSettings } = await load('protocol.mjs'), info = connect.model
  assert.deepEqual(conversationSettings(info.id, info, 'high'), { contextCapacity: 128000, outputLimit: 8192, availableEfforts: ['minimal', 'high', 'medium'], effort: 'high', selectionScope: 'conversation' })
  assert.equal(conversationSettings(info.id, info, 'unsupported').effort, 'medium')
  assert.equal(conversationSettings('m', { id: 'm', efforts: ['minimal', 'high'] }).effort, 'high')
  assert.equal(conversationSettings('m', { id: 'm', efforts: ['minimal'] }).effort, 'minimal')
  assert.equal(conversationSettings(info.id, info, 'minimal').effort, 'minimal'); assert.equal(conversationSettings(info.id, info).effort, 'medium')
})

test('stale snapshot never supplies limits or reasoning to a different model', async () => {
  const { conversationSettings } = await load('protocol.mjs')
  assert.deepEqual(conversationSettings('new', connect.model, 'high'), { contextCapacity: null, outputLimit: null, availableEfforts: [], effort: null, selectionScope: 'conversation' })
})

test('model snapshot bounds and effort filtering follow the actual upstream declaration', async () => {
  const p = await load('protocol.mjs')
  const request = p.prepareRequest({ ...connect, model: { id: 'm', context: 1.5, output: 4294967296, efforts: ['HIGH', 'high', 'a_b-1', 1, 'bad level'] } }, context())
  assert.deepEqual(request.body.set.modelInfo, { id: 'm', efforts: ['high', 'a_b-1'] })
  const unknown = p.prepareRequest({ ...connect, model: { id: 'model-1m' } }, context()); assert.equal(Object.hasOwn(unknown.body.set, 'modelInfo'), false); assert.deepEqual(unknown.body.remove, ['modelInfo'])
  assert.equal(p.prepareRequest({ ...connect, model: { id: 'm', context: 4294967295, output: 1 } }, context()).body.set.modelInfo.context, 4294967295)
})

test('disconnect requests restoration of four managed keys only and still requires restart', async () => {
  const p = await load('protocol.mjs'), request = p.prepareRequest({ requestId: 'd', action: 'disconnect' }, { accountRef })
  assert.equal(request.body.restore, true); assert.equal(request.credentialRef, null); assert.deepEqual(request.body.set, {}); assert.deepEqual(request.body.remove, []); assert.equal(request.body.restartRequired, true)
})

test('caller cannot change destination, install path, secrets, schemas or model metadata keys', async () => {
  const p = await load('protocol.mjs')
  for (const key of ['url', 'headers', 'apiKey', 'path', 'gateway', 'bin', 'tools']) assert.throws(() => p.prepareRequest({ ...connect, [key]: 'inject' }, context()), code('WISP_SCIENCE_INPUT_INVALID'))
  for (const model of [{ id: '' }, { id: 'm\nsecret' }, { id: 'm', apiKey: 'secret' }, JSON.parse('{"id":"m","__proto__":{}}')]) assert.throws(() => p.prepareRequest({ ...connect, model }, context()), code('WISP_SCIENCE_INPUT_INVALID'))
  assert.throws(() => p.prepareRequest({ action: 'connect', model: connect.model }, context()), code('WISP_SCIENCE_INPUT_INVALID'))
})

test('complete account scope is enforced for prepare, nested session input and host writes', async () => {
  const p = await load('protocol.mjs'), { createWispScienceHostServices: factory } = await load('host.mjs'), ports = portSet(), host = factory(ports)
  for (const key of ['packageId', 'providerId', 'accountId']) {
    const foreign = { ...accountRef, [key]: 'foreign' }
    assert.throws(() => p.prepareRequest({ ...connect, accountRef: foreign }, context()), code('WISP_SCIENCE_ACCOUNT_SCOPE'))
    await assert.rejects(p.onSessionEvent(envelope('session-start', { ...connect, accountRef: foreign }), context()), code('WISP_SCIENCE_ACCOUNT_SCOPE'))
    await assert.rejects(host.services.run({ ...connect, accountRef: foreign }, context()), code('WISP_SCIENCE_ACCOUNT_SCOPE'))
  }
  assert.throws(() => p.prepareRequest(connect, { gateway }), code('WISP_SCIENCE_ACCOUNT_SCOPE')); assert.equal(ports.commits.length, 0); await host.close()
})

test('host gateway is validated without obtaining key material or permitting arbitrary endpoint paths', async () => {
  const p = await load('protocol.mjs')
  for (const baseUrl of ['file:///x', 'https://u:pass@host/v1', 'https://host/v1?key=x', 'https://host/v1#x', 'https://host/other']) assert.throws(() => p.prepareRequest(connect, { ...context(), gateway: { baseUrl, credentialRef: 'vault:x' } }), code('WISP_SCIENCE_GATEWAY_INVALID'))
  assert.throws(() => p.prepareRequest(connect, { ...context(), gateway: { ...gateway, apiKey: 'secret' } }), code('WISP_SCIENCE_GATEWAY_INVALID'))
})

test('response decoder accepts fragmented bytes and emits exactly one restart-required finish', async () => {
  const p = await load('protocol.mjs'), bytes = new TextEncoder().encode(JSON.stringify(finish) + '\n')
  assert.deepEqual(await collect(p.responseEvents([bytes.slice(0, 7), bytes.slice(7)])), [{ type: 'start' }, { ...finish, restartRequired: true }])
})

test('error is terminal, redacted and never followed by finish', async () => {
  const p = await load('protocol.mjs'), result = await collect(p.responseEvents([{ type: 'error', code: 'WISP_SCIENCE_CONCURRENT_EDIT', message: 'SECRET' }, finish]))
  assert.equal(result.at(-1).error.code, 'WISP_SCIENCE_CONCURRENT_EDIT'); assert.equal(result.some(e => e.type === 'finish'), false); assert.equal(JSON.stringify(result).includes('SECRET'), false)
})

test('empty EOF, duplicate finish, malformed JSON and late errors cannot be reported as success', async () => {
  const p = await load('protocol.mjs')
  for (const source of [[], [finish, finish], ['{'], [{ type: 'finish', action: 'connect' }], [finish, { type: 'error', code: 'WISP_SCIENCE_HOST_FAILED' }]]) {
    const result = await collect(p.responseEvents(source)); assert.equal(result.some(e => e.type === 'finish'), false); assert.equal(result.at(-1).type, 'error')
  }
})

test('AbortSignal interrupts stalled receipt reads and calls iterator return', async () => {
  const p = await load('protocol.mjs'), controller = new AbortController(); let returned = false
  const stream = { [Symbol.asyncIterator]: () => ({ next: () => new Promise(() => {}), return: async () => { returned = true; return { done: true } } }) }
  const iterator = p.responseEvents(stream, { signal: controller.signal }); await iterator.next(); const pending = iterator.next(); controller.abort()
  assert.deepEqual((await pending).value, { type: 'cancelled', code: 'CANCELLED' }); assert.equal((await iterator.next()).done, true); assert.equal(returned, true)
})

test('factory reports missing native ports and explicit integration limits', async () => {
  const { createWispScienceHostServices: factory } = await load('host.mjs')
  assert.throws(() => factory(), code('WISP_SCIENCE_AUTHORIZATION_PORT_REQUIRED')); assert.throws(() => factory({ authorize() {} }), code('WISP_SCIENCE_CONFIGURATION_PORT_REQUIRED'))
  const host = factory(portSet()); assert.equal(host.providerDescriptor, null); assert.equal(host.integrationStatus.production, 'NOT_CONNECTED'); assert.equal(host.integrationStatus.realUpstream, 'NOT_RUN'); await host.close()
})

test('host sends scoped private binding and never writes the per-conversation effort selection', async () => {
  const { createWispScienceHostServices: factory } = await load('host.mjs'), ports = portSet(), host = factory(ports)
  const receipt = await host.services.run(connect, context()); assert.equal(receipt.restartRequired, true); assert.deepEqual(ports.commits[0].options.accountRef, accountRef); assert.equal(ports.commits[0].options.credentialBindings[0].secret, 'gatewayKey')
  assert.equal(Object.hasOwn(ports.commits[0].request.body.set, 'effort'), false)
  ports.configuration.gateway = () => { throw Error('must not be called') }; await host.services.run({ action: 'disconnect', requestId: 'd' }, { accountRef }); assert.deepEqual(ports.commits[1].options.credentialBindings, [])
  await assert.rejects(host.adapter.invoke({ kind: 'agents', id: 'wispterm', method: 'onEvent' }), code('WISP_SCIENCE_INVOCATION_SCOPE'))
  assert.equal((await host.adapter.invoke({ kind: 'agents', id: 'wisp-science', method: 'onEvent', input: envelope(), accountRef })).status, 'host-required'); await host.close()
})

test('authorization denial and revocation cannot commit a patch', async () => {
  const { createWispScienceHostServices: factory } = await load('host.mjs')
  for (const authorize of [async () => false, (() => { let n = 0; return async () => ++n === 1 })()]) {
    const ports = portSet(); ports.authorize = authorize; const host = factory(ports)
    await assert.rejects(host.services.run(connect, context()), code('WISP_SCIENCE_PERMISSION_DENIED')); assert.equal(ports.commits.length, 0); await host.close()
  }
})

test('busy and closed host reject writes; close aborts pending native work', async () => {
  const { createWispScienceHostServices: factory } = await load('host.mjs'), ports = portSet(); let enter
  const started = new Promise(resolve => { enter = resolve }); ports.configuration.apply = (_request, { signal }) => { enter(signal); return new Promise(() => {}) }
  const host = factory(ports), pending = host.services.run(connect, context()), activeSignal = await started
  await assert.rejects(host.services.run(connect, context()), code('WISP_SCIENCE_BUSY')); await host.close(); await assert.rejects(pending, code('CANCELLED')); assert.equal(activeSignal.aborted, true)
  await assert.rejects(host.services.run(connect, context()), code('WISP_SCIENCE_CLOSED'))
})

test('unexpected host error text and wrong-action receipts are never successful', async () => {
  const { createWispScienceHostServices: factory } = await load('host.mjs')
  for (const [apply, expected] of [[async () => { throw Error('SECRET') }, 'WISP_SCIENCE_HOST_FAILED'], [async () => ({ action: 'disconnect', revision: 'r' }), 'WISP_SCIENCE_RESPONSE_INVALID']]) {
    const ports = portSet(); ports.configuration.apply = apply; const host = factory(ports); await assert.rejects(host.services.run(connect, context()), code(expected)); await host.close()
  }
})

test('unknown usage has null used/remaining/limit and does not fabricate a model catalog', async () => {
  const p = await load('protocol.mjs'), usage = p.usageOf(); assert.equal(usage.state, 'unknown'); assert.equal(usage.used, null); assert.equal(usage.remaining, null); assert.equal(usage.limit, null); assert.deepEqual(p.modelsOf(), [])
})

test('exact packaged files include tests and verified upstream attribution without runtime imports', async () => {
  const manifest = read('ofm-plugin.json'), build = read('ofm-build.json'), source = read('source.json')
  const actual = fs.readdirSync(root, { recursive: true, withFileTypes: true }).filter(e => e.isFile()).map(e => path.relative(fileURLToPath(root), path.join(e.parentPath ?? e.path, e.name)).replaceAll('\\', '/')).sort()
  assert.deepEqual([...build.files].sort(), actual); assert.deepEqual([...manifest.files].sort(), actual); assert.ok(actual.includes('tests/contract.test.mjs')); assert.deepEqual(build.licenseFiles, ['LICENSE']); assert.deepEqual(build.noticeFiles, ['NOTICE.md'])
  assert.equal(source.upstream.package, '@hoptoper/magpie-agent-wisp-science'); assert.equal(source.upstream.version, '0.1.0'); assert.equal(source.upstream.shasum, 'e381fbe37fade119c724da76bf44a68aca129b0f'); assert.equal(source.upstream.verification.sha512, true); assert.equal(source.upstream.verification.shasum, true); assert.equal(source.acceptance.realUpstream, 'NOT_RUN')
  for (const name of ['main.mjs', 'protocol.mjs', 'host.mjs']) assert.doesNotMatch(fs.readFileSync(new URL(name, root), 'utf8'), /node:|\b(?:Buffer|process|fetch|crypto|setInterval|atob|btoa)\b|import\s*\(/)
})

test('host VM executes factory, pure preparation, byte parsing and cancellation with allowed globals', () => {
  const child = spawnSync(process.execPath, ['--experimental-vm-modules', fileURLToPath(new URL('tests/sandbox-runner.mjs', root))], { encoding: 'utf8', timeout: 15000 })
  assert.equal(child.status, 0, child.stdout + child.stderr); assert.match(child.stdout, /SANDBOX_PASS/)
})
