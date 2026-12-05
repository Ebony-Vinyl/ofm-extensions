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
const identity = { packageId: 'agent-wispterm', version: '0.1.0', contract: 'ofm-native-mechanism/1' }
const accountRef = { packageId: 'gateway-owner', providerId: 'gateway', accountId: 'account-1' }
const scope = () => ({ accountRef: structuredClone(accountRef) })
const gateway = { baseUrl: 'http://127.0.0.1:4321/v1', credentialRef: 'vault:gateway' }
const input = { requestId: 'r1', action: 'connect', model: { id: 'opaque/model', context: 200000, output: 12000, efforts: ['low', 'high'] } }
const event = (type, value = input) => ({ type, sessionId: 's1', accountRef, payload: { input: value } })
const code = expected => error => error.code === expected && error.message === expected
const collect = async source => Array.fromAsync(source)
const terminal = (action = 'connect') => ({ type: 'finish', action, revision: 'rev-2' })
function ports() {
  const calls = []
  return { calls, authorize: async () => true, configuration: {
    gateway: async () => structuredClone(gateway),
    apply: async (request, options) => { calls.push({ request, options }); return { action: request.body.action, revision: 'rev-2' } },
  } }
}

test('manifest, descriptor, identity and admission agree without invented tools or hooks', async () => {
  const manifest = read('ofm-plugin.json'), p = await load('protocol.mjs')
  assertContract('ManifestV3', manifest); assertContract('AgentDescriptor', p.descriptor)
  assert.equal(manifest.id, identity.packageId); assert.equal(manifest.version, '0.1.0'); assert.equal(manifest.kind, 'agent')
  assert.deepEqual(manifest.contributes.agents, [p.descriptor]); assert.deepEqual(p.descriptor.tools, []); assert.deepEqual(p.descriptor.hooks, [])
  assert.equal(p.descriptor.sessionEvents, true); assert.equal(assessManifestAdmission(manifest, 'install').decision, 'ALLOW')
  assert.deepEqual(p.modelsOf(), [])
})

test('factory rejects wrong package, version and contract; describe returns a detached descriptor', async () => {
  const { createPlugin } = await load('main.mjs')
  for (const bad of [undefined, { ...identity, packageId: 'foreign' }, { ...identity, version: '9.0.0' }, { ...identity, contract: 'wrong' }]) await assert.rejects(createPlugin(bad), code('WISPTERM_FACTORY_SCOPE'))
  const agent = (await createPlugin(identity)).agents.wispterm
  assert.deepEqual(Object.keys((await createPlugin(identity)).agents), ['wispterm'])
  const d = agent.describe(); d.tools.push('invented'); assert.deepEqual(agent.describe().tools, [])
})

test('session-start returns real WispTerm configuration preview, never claims a disk write', async () => {
  const { createPlugin } = await load('main.mjs'), agent = (await createPlugin(identity)).agents.wispterm
  const result = await agent.onEvent(event('session-start'), scope())
  assert.equal(result.agentId, 'wispterm'); assert.equal(result.status, 'host-required'); assert.equal(result.applied, false)
  assert.equal(result.target, '~/.config/wispterm/magpie.json'); assert.equal(result.restartRequired, true)
  assert.deepEqual(result.modelInfo, { id: 'opaque/model', context: 200000, output: 12000, efforts: ['low', 'high'] })
  assert.equal(result.requiredPort, 'wispterm-configuration/1')
})

test('end and other session events neither disconnect nor replay untrusted payloads', async () => {
  const { createPlugin } = await load('main.mjs'), agent = (await createPlugin(identity)).agents.wispterm
  assert.equal((await agent.onEvent(event('session-start', null), scope())).status, 'needs-input')
  assert.deepEqual(await agent.onEvent(event('session-end'), scope()), { agentId: 'wispterm', status: 'observed', disconnect: false })
  assert.deepEqual(await agent.onEvent(event('response', { secret: 'not-replayed' }), scope()), { agentId: 'wispterm', status: 'ignored', event: 'response' })
  await assert.rejects(agent.onEvent({ type: 'session-start' }, scope()), code('WISPTERM_EVENT_INVALID'))
  await assert.rejects(agent.onEvent(event('session-start'), { ...scope(), signal: AbortSignal.abort() }), code('CANCELLED'))
})

test('prepare constructs a fixed per-key patch and binds apiKey privately', async () => {
  const p = await load('protocol.mjs'), original = structuredClone(input), request = p.prepareRequest(input, { ...scope(), gateway })
  assert.deepEqual(Object.keys(request).sort(), ['requestId', 'transport', 'url', 'method', 'body', 'responseProtocol', 'credentialRef'].sort())
  assert.equal(request.url, 'ofm-host://wispterm/configuration'); assert.equal(request.method, 'PATCH'); assert.equal(request.transport, 'host')
  assert.equal(request.responseProtocol, 'wispterm-configuration/1'); assert.equal(request.credentialRef, 'vault:gateway')
  assert.equal(request.body.target, '~/.config/wispterm/magpie.json'); assert.deepEqual(request.body.managedKeys, ['baseURL', 'apiKey', 'model', 'modelInfo'])
  assert.deepEqual(request.body.set, { baseURL: gateway.baseUrl, model: input.model.id, modelInfo: input.model })
  assert.deepEqual(request.body.remove, []); assert.equal(request.body.restartRequired, true)
  assert.deepEqual(p.credentialBindings, [{ target: 'configuration', name: 'apiKey', secret: 'gatewayKey', prefix: '' }])
  assert.equal(JSON.stringify(request).includes('gatewayKey'), false); assert.deepEqual(input, original)
})

test('model facts use uint32 bounds and validated effort names, never infer opaque capacities', async () => {
  const p = await load('protocol.mjs')
  const request = p.prepareRequest({ ...input, model: { id: 'opaque-200k', context: 0, output: 4294967296, efforts: ['High', 'high', 'a-b_2', 'x'.repeat(33), 2] } }, { ...scope(), gateway })
  assert.deepEqual(request.body.set.modelInfo, { id: 'opaque-200k', efforts: ['high', 'a-b_2'] })
  const unknown = p.prepareRequest({ ...input, model: { id: 'opaque-200k' } }, { ...scope(), gateway })
  assert.equal(Object.hasOwn(unknown.body.set, 'modelInfo'), false); assert.deepEqual(unknown.body.remove, ['modelInfo'])
  const bounded = p.prepareRequest({ ...input, model: { id: 'x', context: 4294967295, output: 1 } }, { ...scope(), gateway })
  assert.equal(bounded.body.set.modelInfo.context, 4294967295)
})

test('WispTerm defaults respect matching facts and user-owned terminal settings', async () => {
  const { terminalSettings } = await load('protocol.mjs')
  const settings = { model: 'm', modelInfo: { id: 'm', context: 10000, output: 4000, efforts: ['high'] }, maxTokens: 2000, reasoningEffort: 'high', vision: false, protocol: 'responses', thinking: true, agent: 'local', stream: false, systemPrompt: 'user instruction' }
  const before = structuredClone(settings), view = terminalSettings(settings)
  assert.equal(view.contextCapacity, 10000); assert.equal(view.outputLimit, 2000); assert.equal(view.reasoningEffort, 'high'); assert.equal(view.visionRequested, false)
  assert.equal(view.overrides.protocol, 'responses'); assert.equal(view.overrides.systemPrompt, 'user instruction'); assert.deepEqual(settings, before)
  assert.deepEqual(terminalSettings({ model: 'new', modelInfo: settings.modelInfo }), { contextCapacity: null, outputLimit: 8192, reasoningEffort: 'auto', visionRequested: true, overrides: {} })
})

test('disconnect restores only managed keys through the host without fetching credentials', async () => {
  const p = await load('protocol.mjs'), request = p.prepareRequest({ requestId: 'd1', action: 'disconnect' }, scope())
  assert.equal(request.credentialRef, null); assert.deepEqual(request.body.set, {}); assert.deepEqual(request.body.remove, [])
  assert.equal(request.body.restore, true); assert.equal(request.body.restartRequired, true)
  assert.throws(() => p.prepareRequest({ requestId: 'd1', action: 'disconnect', model: input.model }, scope()), code('WISPTERM_INPUT_INVALID'))
})

test('rejects caller-controlled destinations, credentials, prototype keys and invalid input', async () => {
  const p = await load('protocol.mjs')
  for (const key of ['url', 'headers', 'apiKey', 'path', 'gateway', 'permissions']) assert.throws(() => p.prepareRequest({ ...input, [key]: 'injected' }, { ...scope(), gateway }), code('WISPTERM_INPUT_INVALID'))
  for (const model of [{ id: '' }, { id: 'x\nkey' }, { id: 'm', apiKey: 'secret' }, JSON.parse('{"id":"m","__proto__":{}}')]) assert.throws(() => p.prepareRequest({ ...input, model }, { ...scope(), gateway }), code('WISPTERM_INPUT_INVALID'))
  assert.throws(() => p.prepareRequest({ ...input, requestId: '' }, { ...scope(), gateway }), code('WISPTERM_INPUT_INVALID'))
})

test('account boundaries compare the complete AccountRef at prepare and event entry points', async () => {
  const p = await load('protocol.mjs')
  for (const key of ['packageId', 'providerId', 'accountId']) {
    const foreign = { ...accountRef, [key]: 'other' }
    assert.throws(() => p.prepareRequest({ ...input, accountRef: foreign }, { ...scope(), gateway }), code('WISPTERM_ACCOUNT_SCOPE'))
    await assert.rejects(p.onSessionEvent({ ...event('session-start'), accountRef: foreign }, scope()), code('WISPTERM_ACCOUNT_SCOPE'))
  }
  assert.throws(() => p.prepareRequest(input, { gateway }), code('WISPTERM_ACCOUNT_SCOPE'))
  assert.equal(p.prepareRequest({ ...input, accountRef }, { ...scope(), gateway }).body.action, 'connect')
})

test('gateway is host-owned and must be a credential-free v1 URL and opaque reference', async () => {
  const p = await load('protocol.mjs')
  for (const baseUrl of ['file:///tmp/x', 'https://user:pass@host/v1', 'https://host/v1?key=x', 'https://host/v1#x', 'https://host/other']) assert.throws(() => p.prepareRequest(input, { ...scope(), gateway: { ...gateway, baseUrl } }), code('WISPTERM_GATEWAY_INVALID'))
  assert.throws(() => p.prepareRequest(input, { ...scope(), gateway: { ...gateway, apiKey: 'secret' } }), code('WISPTERM_GATEWAY_INVALID'))
})

test('receipt parser decodes chunked UTF-8 and emits one honest completion', async () => {
  const p = await load('protocol.mjs'), bytes = new TextEncoder().encode(JSON.stringify(terminal()) + '\n')
  const frames = await collect(p.responseEvents([bytes.slice(0, 9), bytes.slice(9)]))
  assert.deepEqual(frames, [{ type: 'start' }, { ...terminal(), restartRequired: true }])
})

test('error suppresses finish and sanitizes private host messages', async () => {
  const p = await load('protocol.mjs'), frames = await collect(p.responseEvents([{ type: 'error', code: 'WISPTERM_CONCURRENT_EDIT', message: 'SECRET' }, terminal()]))
  assert.equal(frames.at(-1).error.code, 'WISPTERM_CONCURRENT_EDIT'); assert.equal(frames.some(e => e.type === 'finish'), false)
  assert.equal(JSON.stringify(frames).includes('SECRET'), false)
})

test('duplicate finish, malformed receipt, unfinished bytes and silent EOF fail closed', async () => {
  const p = await load('protocol.mjs')
  for (const source of [[terminal(), terminal()], [], ['{'], [{ type: 'finish', action: 'connect' }], [terminal(), { type: 'error', code: 'WISPTERM_CONCURRENT_EDIT' }]]) {
    const frames = await collect(p.responseEvents(source)); assert.equal(frames.some(e => e.type === 'finish'), false); assert.equal(frames.at(-1).type, 'error')
  }
})

test('cancellation interrupts a pending receipt iterator and closes it without finish', async () => {
  const p = await load('protocol.mjs'), controller = new AbortController(); let released = false
  const source = { [Symbol.asyncIterator]() { return { next: () => new Promise(() => {}), return: async () => { released = true; return { done: true } } } } }
  const iterator = p.responseEvents(source, { signal: controller.signal }); await iterator.next()
  const pending = iterator.next(); controller.abort(); assert.deepEqual((await pending).value, { type: 'cancelled', code: 'CANCELLED' })
  assert.equal((await iterator.next()).done, true); assert.equal(released, true)
})

test('host requires real authorization and native configuration ports', async () => {
  const { createWisptermHostServices: factory } = await load('host.mjs')
  assert.throws(() => factory(), code('WISPTERM_AUTHORIZATION_PORT_REQUIRED')); assert.throws(() => factory({ authorize() {} }), code('WISPTERM_CONFIGURATION_PORT_REQUIRED'))
  const host = factory(ports()); assert.equal(host.providerDescriptor, null); assert.deepEqual(host.requestProfiles, {}); assert.equal(host.integrationStatus.production, 'NOT_CONNECTED'); await host.close()
})

test('host applies a scoped patch and disconnect, supplies only credential bindings, and gates invocation', async () => {
  const { createWisptermHostServices: factory } = await load('host.mjs'), p = ports(), host = factory(p)
  const receipt = await host.services.run(input, scope()); assert.equal(receipt.restartRequired, true); assert.equal(p.calls.length, 1)
  assert.deepEqual(p.calls[0].options.accountRef, accountRef); assert.equal(p.calls[0].options.credentialBindings[0].secret, 'gatewayKey')
  p.configuration.gateway = () => { throw Error('must not read gateway on disconnect') }
  await host.services.run({ requestId: 'd1', action: 'disconnect' }, scope()); assert.deepEqual(p.calls[1].options.credentialBindings, [])
  await assert.rejects(host.adapter.invoke({ kind: 'agents', id: 'other', method: 'onEvent' }), code('WISPTERM_INVOCATION_SCOPE'))
  assert.equal((await host.adapter.invoke({ kind: 'agents', id: 'wispterm', method: 'onEvent', input: event('session-start'), accountRef })).status, 'host-required')
  await host.close(); await assert.rejects(host.services.run(input, scope()), code('WISPTERM_CLOSED'))
})

test('denial, permission revocation and foreign accounts cannot reach apply', async () => {
  const { createWisptermHostServices: factory } = await load('host.mjs')
  for (const authorize of [async () => false, (() => { let n = 0; return async () => ++n === 1 })()]) {
    const p = ports(); p.authorize = authorize; const host = factory(p)
    await assert.rejects(host.services.run(input, scope()), code('WISPTERM_PERMISSION_DENIED')); assert.equal(p.calls.length, 0); await host.close()
  }
  const p = ports(), host = factory(p)
  await assert.rejects(host.services.run({ ...input, accountRef: { ...accountRef, accountId: 'foreign' } }, scope()), code('WISPTERM_ACCOUNT_SCOPE')); assert.equal(p.calls.length, 0); await host.close()
})

test('host close cancels active work; failures and wrong-action receipts are not success', async () => {
  const { createWisptermHostServices: factory } = await load('host.mjs'), p = ports(); let enter
  const entered = new Promise(resolve => { enter = resolve }); p.configuration.apply = (_request, { signal }) => { enter(signal); return new Promise(() => {}) }
  const host = factory(p), pending = host.services.run(input, scope()), signal = await entered
  await assert.rejects(host.services.run(input, scope()), code('WISPTERM_BUSY')); await host.close(); await assert.rejects(pending, code('CANCELLED')); assert.equal(signal.aborted, true)
  const broken = ports(); broken.configuration.apply = () => { throw Error('SECRET') }; const other = factory(broken)
  await assert.rejects(other.services.run(input, scope()), code('WISPTERM_HOST_FAILED')); await other.close()
  const mismatched = ports(); mismatched.configuration.apply = async () => ({ action: 'disconnect', revision: 'r' }); const third = factory(mismatched)
  await assert.rejects(third.services.run(input, scope()), code('WISPTERM_RESPONSE_INVALID')); await third.close()
})

test('unavailable usage and model enumeration remain explicitly unknown, not zero', async () => {
  const p = await load('protocol.mjs'), usage = p.usageOf()
  assert.equal(usage.state, 'unknown'); assert.equal(usage.used, null); assert.equal(usage.limit, null); assert.equal(usage.remaining, null); assert.deepEqual(p.modelsOf(), [])
})

test('build ships exactly the real file set, locked provenance and no upstream runtime dependency', async () => {
  const manifest = read('ofm-plugin.json'), build = read('ofm-build.json'), source = read('source.json')
  const actual = fs.readdirSync(root, { recursive: true, withFileTypes: true }).filter(row => row.isFile()).map(row => path.relative(fileURLToPath(root), path.join(row.parentPath ?? row.path, row.name)).replaceAll('\\', '/')).sort()
  assert.deepEqual([...build.files].sort(), actual); assert.deepEqual([...manifest.files].sort(), actual); assert.ok(actual.includes('tests/contract.test.mjs'))
  assert.deepEqual(build.licenseFiles, ['LICENSE']); assert.deepEqual(build.noticeFiles, ['NOTICE.md'])
  assert.equal(source.upstream.package, '@hoptoper/magpie-agent-wispterm'); assert.equal(source.upstream.version, '0.1.0'); assert.equal(source.upstream.shasum, '95cd6e400a7a4e4fa75b55ef7f41447561fd2042')
  assert.equal(source.upstream.verification.sha512, true); assert.equal(source.upstream.verification.shasum, true); assert.equal(source.acceptance.realUpstream, 'NOT_RUN')
  for (const file of ['main.mjs', 'protocol.mjs', 'host.mjs']) assert.doesNotMatch(fs.readFileSync(new URL(file, root), 'utf8'), /node:|\b(?:Buffer|process|fetch|crypto|setInterval|atob|btoa)\b|import\s*\(/)
})

test('real host VM globals execute the factory, prepare, bytes parser and cancellation', () => {
  const child = spawnSync(process.execPath, ['--experimental-vm-modules', fileURLToPath(new URL('tests/sandbox-runner.mjs', root))], { encoding: 'utf8', timeout: 15000 })
  assert.equal(child.status, 0, child.stdout + child.stderr); assert.match(child.stdout, /SANDBOX_PASS/)
})
