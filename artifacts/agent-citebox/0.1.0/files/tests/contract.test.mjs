import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { spawnSync } from 'node:child_process'
import { assertContract, assessManifestAdmission } from '../../../sdk/index.mjs'

const root = new URL('../', import.meta.url)
const read = name => { assert.ok(fs.existsSync(new URL(name, root)), name); return JSON.parse(fs.readFileSync(new URL(name, root), 'utf8')) }
async function load(name) { let module; await assert.doesNotReject(async () => { module = await import(new URL(name, root)) }); return module }
const identity = { packageId: 'agent-citebox', version: '0.1.0', contract: 'ofm-native-mechanism/1' }
const accountRef = { packageId: 'gateway-owner', providerId: 'gateway', accountId: 'a1' }
const context = () => ({ accountRef: structuredClone(accountRef), gateway: { baseUrl: 'https://gateway.example/v1', credentialRef: 'vault:gateway' } })
const connect = { action: 'connect', requestId: 'request-1', model: { id: 'provider/文献', output: 16000, efforts: ['low', 'high', 'medium'] } }
const session = (type, input = connect) => ({ sessionId: 'session-1', type, accountRef, payload: { input } })
const fault = expected => error => error.code === expected && error.message === expected
const finish = { type: 'finish', action: 'connect', revision: 'rev-1' }
const events = source => Array.fromAsync(source)
function native() {
  const writes = []
  return { writes, authorize: async () => true, configuration: {
    gateway: async () => context().gateway,
    apply: async (request, options) => { writes.push({ request, options }); return { action: request.body.action, revision: 'rev-1' } },
  } }
}

test('CiteBox manifest and strict AgentDescriptor advertise no tools, hooks or provider models', async () => {
  const manifest = read('ofm-plugin.json'), p = await load('protocol.mjs')
  assertContract('ManifestV3', manifest); assertContract('AgentDescriptor', p.descriptor)
  assert.deepEqual(manifest.contributes.agents, [p.descriptor]); assert.equal(manifest.id, identity.packageId); assert.equal(manifest.version, '0.1.0'); assert.equal(manifest.kind, 'agent')
  assert.deepEqual(p.descriptor.tools, []); assert.deepEqual(p.descriptor.hooks, []); assert.equal(p.descriptor.sessionEvents, true); assert.deepEqual(p.modelsOf(), [])
  assert.equal(assessManifestAdmission(manifest, 'install').decision, 'ALLOW')
})

test('factory enforces package/version/contract and keeps contribution id citebox', async () => {
  const { createPlugin } = await load('main.mjs')
  for (const bad of [null, { ...identity, packageId: 'wrong' }, { ...identity, version: '0.2.0' }, { ...identity, contract: 'bad' }]) await assert.rejects(createPlugin(bad), fault('CITEBOX_FACTORY_SCOPE'))
  const plugin = await createPlugin(identity); assert.deepEqual(Object.keys(plugin.agents), ['citebox']); assert.deepEqual(plugin.agents.citebox.describe(), read('ofm-plugin.json').contributes.agents[0])
})

test('onEvent previews next-operation activation and real snapshot, not terminal restart or a write', async () => {
  const { createPlugin } = await load('main.mjs'), result = await (await createPlugin(identity)).agents.citebox.onEvent(session('session-start'), context())
  assert.equal(result.agentId, 'citebox'); assert.equal(result.status, 'host-required'); assert.equal(result.applied, false); assert.equal(result.takesEffect, 'next-operation')
  assert.equal(result.target, '~/.config/citebox/magpie.json'); assert.equal(result.requiredPort, 'citebox-configuration/1'); assert.deepEqual(result.modelInfo, connect.model)
  assert.equal(result.preferences.selectedEffort, 'medium'); assert.equal(result.preferences.outputLimit, 16000)
})

test('notifications do not disconnect and cancellation/invalid envelopes are rejected', async () => {
  const p = await load('protocol.mjs')
  assert.equal((await p.onSessionEvent(session('session-start', null), context())).status, 'needs-input')
  assert.deepEqual(await p.onSessionEvent(session('session-end'), context()), { agentId: 'citebox', status: 'observed', disconnect: false })
  assert.deepEqual(await p.onSessionEvent(session('tool-after', { private: 'do-not-echo' }), context()), { agentId: 'citebox', status: 'ignored', event: 'tool-after' })
  await assert.rejects(p.onSessionEvent({}, context()), fault('CITEBOX_EVENT_INVALID')); await assert.rejects(p.onSessionEvent(session('session-start'), { ...context(), signal: AbortSignal.abort() }), fault('CANCELLED'))
})

test('prepare creates a fixed scoped patch with private credential binding and no settings overwrite', async () => {
  const p = await load('protocol.mjs'), request = p.prepareRequest(connect, context())
  assert.equal(request.requestId, 'request-1'); assert.equal(request.transport, 'host'); assert.equal(request.method, 'PATCH'); assert.equal(request.url, 'ofm-host://citebox/configuration'); assert.equal(request.responseProtocol, 'citebox-configuration/1')
  assert.equal(request.credentialRef, 'vault:gateway'); assert.deepEqual(request.body.set, { baseURL: 'https://gateway.example/v1', model: connect.model.id, modelInfo: connect.model })
  assert.deepEqual(request.body.managedKeys, ['baseURL', 'apiKey', 'model', 'modelInfo']); assert.deepEqual(request.body.remove, []); assert.equal(request.body.takesEffect, 'next-operation')
  assert.deepEqual(p.credentialBindings, [{ target: 'configuration', name: 'apiKey', secret: 'gatewayKey', prefix: '' }]); assert.equal(Object.hasOwn(request.body.set, 'apiKey'), false)
  assert.equal(Object.hasOwn(request.body.set, 'reasoningEffort'), false)
})

test('CiteBox settings preference is medium, high, first and leaves unknown to provider', async () => {
  const { citationPreferences } = await load('protocol.mjs')
  assert.deepEqual(citationPreferences('m', { id: 'm', output: 8000, efforts: ['low', 'high', 'medium'] }, 'low'), { outputLimit: 8000, efforts: ['low', 'high', 'medium'], selectedEffort: 'low', selectionScope: 'application-settings' })
  assert.equal(citationPreferences('m', { id: 'm', efforts: ['low', 'high', 'medium'] }, 'max').selectedEffort, 'medium')
  assert.equal(citationPreferences('m', { id: 'm', efforts: ['low', 'high'] }).selectedEffort, 'high')
  assert.equal(citationPreferences('m', { id: 'm', efforts: ['minimal'] }).selectedEffort, 'minimal')
  assert.equal(citationPreferences('new', { id: 'old', output: 9999, efforts: ['high'] }, 'high').selectedEffort, null)
  assert.equal(citationPreferences('new', { id: 'old', output: 9999 }).outputLimit, null)
})

test('facts are bounded and missing facts remove stale modelInfo instead of inventing defaults', async () => {
  const p = await load('protocol.mjs')
  const invalid = p.prepareRequest({ ...connect, model: { id: 'm', context: -1, output: 4294967296, efforts: ['LOW', 'high', 'bad level', 2] } }, context())
  assert.deepEqual(invalid.body.set.modelInfo, { id: 'm', efforts: ['high'] })
  const unknown = p.prepareRequest({ ...connect, model: { id: 'opaque-1m' } }, context())
  assert.equal(Object.hasOwn(unknown.body.set, 'modelInfo'), false); assert.deepEqual(unknown.body.remove, ['modelInfo'])
  assert.equal(p.prepareRequest({ ...connect, model: { id: 'm', context: 4294967295, output: 1 } }, context()).body.set.modelInfo.context, 4294967295)
})

test('disconnect uses native backup restoration without a gateway credential', async () => {
  const p = await load('protocol.mjs'), request = p.prepareRequest({ action: 'disconnect', requestId: 'd1' }, { accountRef })
  assert.equal(request.credentialRef, null); assert.equal(request.body.restore, true); assert.deepEqual(request.body.set, {}); assert.deepEqual(request.body.remove, [])
  assert.equal(request.body.takesEffect, 'next-operation')
})

test('request rejects destination and secret injection, malformed ids and prototype pollution', async () => {
  const p = await load('protocol.mjs')
  for (const key of ['url', 'headers', 'apiKey', 'path', 'gateway', 'settings']) assert.throws(() => p.prepareRequest({ ...connect, [key]: 'evil' }, context()), fault('CITEBOX_INPUT_INVALID'))
  for (const model of [{ id: '' }, { id: 'bad\nvalue' }, { id: 'm', apiKey: 'secret' }, JSON.parse('{"id":"m","__proto__":{}}')]) assert.throws(() => p.prepareRequest({ ...connect, model }, context()), fault('CITEBOX_INPUT_INVALID'))
  assert.throws(() => p.prepareRequest({ ...connect, action: 'execute' }, context()), fault('CITEBOX_INPUT_INVALID'))
})

test('all three account identity fields are enforced at request, event and host boundaries', async () => {
  const p = await load('protocol.mjs'), { createCiteboxHostServices } = await load('host.mjs'), ports = native(), host = createCiteboxHostServices(ports)
  for (const key of ['packageId', 'providerId', 'accountId']) {
    const foreign = { ...accountRef, [key]: 'other' }
    assert.throws(() => p.prepareRequest({ ...connect, accountRef: foreign }, context()), fault('CITEBOX_ACCOUNT_SCOPE'))
    await assert.rejects(p.onSessionEvent({ ...session('session-start'), accountRef: foreign }, context()), fault('CITEBOX_ACCOUNT_SCOPE'))
    await assert.rejects(host.services.run({ ...connect, accountRef: foreign }, context()), fault('CITEBOX_ACCOUNT_SCOPE'))
  }
  assert.equal(ports.writes.length, 0); assert.throws(() => p.prepareRequest(connect, {}), fault('CITEBOX_ACCOUNT_SCOPE')); await host.close()
})

test('host-owned gateway v1 URL excludes credentials, query/hash and arbitrary paths', async () => {
  const p = await load('protocol.mjs')
  for (const baseUrl of ['file:///tmp', 'https://u:pass@host/v1', 'https://host/v1?apiKey=x', 'https://host/v1#x', 'https://host/no']) assert.throws(() => p.prepareRequest(connect, { ...context(), gateway: { baseUrl, credentialRef: 'vault:x' } }), fault('CITEBOX_GATEWAY_INVALID'))
  assert.throws(() => p.prepareRequest(connect, { ...context(), gateway: { ...context().gateway, apiKey: 'secret' } }), fault('CITEBOX_GATEWAY_INVALID'))
})

test('host receipt decoding supports split UTF-8 bytes and reports next-operation completion', async () => {
  const p = await load('protocol.mjs'), bytes = new TextEncoder().encode(JSON.stringify(finish) + '\n')
  assert.deepEqual(await events(p.responseEvents([bytes.subarray(0, 3), bytes.subarray(3)])), [{ type: 'start' }, { ...finish, takesEffect: 'next-operation' }])
})

test('error events cannot be followed by success or leak private error text', async () => {
  const p = await load('protocol.mjs'), result = await events(p.responseEvents([{ type: 'error', code: 'CITEBOX_RECOVERY_CONFLICT', message: 'SECRET' }, finish]))
  assert.equal(result.at(-1).error.code, 'CITEBOX_RECOVERY_CONFLICT'); assert.equal(result.some(e => e.type === 'finish'), false); assert.equal(JSON.stringify(result).includes('SECRET'), false)
})

test('silent EOF, duplicate finish, invalid JSON and finish then error are not successful', async () => {
  const p = await load('protocol.mjs')
  for (const source of [[], [finish, finish], ['{'], [{ type: 'finish', revision: 'x' }], [finish, { type: 'error', code: 'CITEBOX_HOST_FAILED' }]]) {
    const result = await events(p.responseEvents(source)); assert.equal(result.some(e => e.type === 'finish'), false); assert.equal(result.at(-1).type, 'error')
  }
})

test('abort interrupts a nonsettling iterator and releases it', async () => {
  const p = await load('protocol.mjs'), abort = new AbortController(); let released = false
  const source = { [Symbol.asyncIterator]: () => ({ next: () => new Promise(() => {}), return: async () => { released = true; return { done: true } } }) }
  const iterator = p.responseEvents(source, { signal: abort.signal }); await iterator.next(); const pending = iterator.next(); abort.abort()
  assert.deepEqual((await pending).value, { type: 'cancelled', code: 'CANCELLED' }); assert.equal((await iterator.next()).done, true); assert.equal(released, true)
})

test('native host factory is explicit about missing ports and disconnected product integration', async () => {
  const { createCiteboxHostServices: factory } = await load('host.mjs')
  assert.throws(() => factory(), fault('CITEBOX_AUTHORIZATION_PORT_REQUIRED')); assert.throws(() => factory({ authorize() {} }), fault('CITEBOX_CONFIGURATION_PORT_REQUIRED'))
  const host = factory(native()); assert.equal(host.integrationStatus.realUpstream, 'NOT_RUN'); assert.equal(host.integrationStatus.production, 'NOT_CONNECTED'); assert.equal(host.providerDescriptor, null); await host.close()
})

test('host writes only a configuration patch, sends private bindings and never writes app reasoning preference', async () => {
  const { createCiteboxHostServices: factory } = await load('host.mjs'), ports = native(), host = factory(ports)
  const result = await host.services.run(connect, context()); assert.equal(result.takesEffect, 'next-operation'); assert.equal(ports.writes.length, 1)
  assert.deepEqual(ports.writes[0].options.accountRef, accountRef); assert.equal(ports.writes[0].options.credentialBindings[0].secret, 'gatewayKey')
  ports.configuration.gateway = () => { throw Error('not needed') }; await host.services.run({ requestId: 'd', action: 'disconnect' }, { accountRef }); assert.deepEqual(ports.writes[1].options.credentialBindings, [])
  await assert.rejects(host.adapter.invoke({ kind: 'providers', id: 'citebox', method: 'onEvent' }), fault('CITEBOX_INVOCATION_SCOPE'))
  assert.equal((await host.adapter.invoke({ kind: 'agents', id: 'citebox', method: 'onEvent', input: session('session-start'), accountRef })).status, 'host-required'); await host.close()
})

test('denial and permission revocation prevent side effects', async () => {
  const { createCiteboxHostServices: factory } = await load('host.mjs')
  for (const authorize of [async () => false, (() => { let n = 0; return async () => ++n === 1 })()]) {
    const ports = native(); ports.authorize = authorize; const host = factory(ports)
    await assert.rejects(host.services.run(connect, context()), fault('CITEBOX_PERMISSION_DENIED')); assert.equal(ports.writes.length, 0); await host.close()
  }
})

test('close cancels pending writes, serializes requests and rejects later work', async () => {
  const { createCiteboxHostServices: factory } = await load('host.mjs'), ports = native(); let started
  const entered = new Promise(resolve => { started = resolve }); ports.configuration.apply = (_request, { signal }) => { started(signal); return new Promise(() => {}) }
  const host = factory(ports), pending = host.services.run(connect, context()), signal = await entered
  await assert.rejects(host.services.run(connect, context()), fault('CITEBOX_BUSY')); await host.close(); await assert.rejects(pending, fault('CANCELLED')); assert.equal(signal.aborted, true)
  await assert.rejects(host.services.run(connect, context()), fault('CITEBOX_CLOSED'))
})

test('host rejects action-mismatched receipts and sanitizes raw port errors', async () => {
  const { createCiteboxHostServices: factory } = await load('host.mjs')
  for (const [apply, expected] of [[async () => ({ action: 'disconnect', revision: 'r' }), 'CITEBOX_RESPONSE_INVALID'], [async () => { throw Error('SECRET') }, 'CITEBOX_HOST_FAILED']]) {
    const ports = native(); ports.configuration.apply = apply; const host = factory(ports); await assert.rejects(host.services.run(connect, context()), fault(expected)); await host.close()
  }
})

test('usage is unknown instead of fabricated zero', async () => {
  const p = await load('protocol.mjs'), usage = p.usageOf(); assert.equal(usage.state, 'unknown'); assert.equal(usage.used, null); assert.equal(usage.limit, null); assert.equal(usage.remaining, null)
})

test('build file set is exact and provenance records verified hashes and no live acceptance', async () => {
  const manifest = read('ofm-plugin.json'), build = read('ofm-build.json'), source = read('source.json')
  const actual = fs.readdirSync(root, { recursive: true, withFileTypes: true }).filter(e => e.isFile()).map(e => path.relative(fileURLToPath(root), path.join(e.parentPath ?? e.path, e.name)).replaceAll('\\', '/')).sort()
  assert.deepEqual([...manifest.files].sort(), actual); assert.deepEqual([...build.files].sort(), actual); assert.ok(actual.includes('tests/contract.test.mjs')); assert.deepEqual(build.licenseFiles, ['LICENSE']); assert.deepEqual(build.noticeFiles, ['NOTICE.md'])
  assert.equal(source.upstream.package, '@hoptoper/magpie-agent-citebox'); assert.equal(source.upstream.version, '0.1.0'); assert.equal(source.upstream.shasum, '20cc15f29a04d4ed1f69dc87cd94c52342688ee1'); assert.equal(source.upstream.verification.sha512, true); assert.equal(source.upstream.verification.shasum, true); assert.equal(source.acceptance.realUpstream, 'NOT_RUN')
  for (const name of ['main.mjs', 'protocol.mjs', 'host.mjs']) assert.doesNotMatch(fs.readFileSync(new URL(name, root), 'utf8'), /node:|\b(?:Buffer|process|fetch|crypto|setInterval|atob|btoa)\b|import\s*\(/)
})

test('factory, preparation, bytes response and abort execute with only actual VM globals', () => {
  const child = spawnSync(process.execPath, ['--experimental-vm-modules', fileURLToPath(new URL('tests/sandbox-runner.mjs', root))], { encoding: 'utf8', timeout: 15000 })
  assert.equal(child.status, 0, child.stdout + child.stderr); assert.match(child.stdout, /SANDBOX_PASS/)
})
