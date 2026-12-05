import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { spawnSync } from 'node:child_process'
import { assertContract } from '../../../sdk/index.mjs'

const root = fileURLToPath(new URL('../', import.meta.url))
const id = path.basename(root.replace(/[\\/]$/, ''))
const aider = id === 'agent-aider'
const agentId = aider ? 'aider' : 'type4me'
const prefix = aider ? 'AIDER' : 'TYPE4ME'
const factoryName = aider ? 'createAiderHostServices' : 'createType4MeHostServices'
const identity = { packageId: id, version: '0.1.0', contract: 'ofm-native-mechanism/1' }
const accountRef = { packageId: 'gateway', providerId: 'gateway', accountId: 'account-1' }
const context = { accountRef, gateway: { baseUrl: 'http://127.0.0.1:4321/v1', credentialRef: 'vault:gateway' } }
const input = { requestId: 'request-1', action: 'connect', selectedModel: 'provider/model', accountRef }
const read = name => JSON.parse(fs.readFileSync(path.join(root, name), 'utf8'))
const load = name => import(new URL('../' + name, import.meta.url))
const code = name => error => error?.code === name && error.message === name
const receipt = (action = 'connect') => ({ action, state: action === 'restore' ? 'disconnected' : 'connected', revision: 'revision-1', changed: action !== 'status' })
const event = (type = 'session-start', payload = { input }) => ({ eventId: 'event-1', sessionId: 'session-1', type, occurredAt: 1795910400000, accountRef, payload })
const collect = async source => { const result = []; for await (const item of source) result.push(item); return result }
function ports(overrides = {}) {
  const calls = []
  return {
    authorize: async () => true,
    configuration: { execute: async (request, options) => { calls.push({ request, options }); return receipt(request.body.action) } },
    calls, ...overrides,
  }
}

test('manifest exists and validates ManifestV3 and AgentDescriptor', async () => {
  assert.ok(fs.existsSync(path.join(root, 'ofm-plugin.json')), 'agent manifest must exist')
  const manifest = read('ofm-plugin.json')
  assertContract('ManifestV3', manifest)
  assertContract('AgentDescriptor', manifest.contributes.agents[0])
  assert.equal(manifest.id, id)
  assert.equal(manifest.version, identity.version)
  assert.equal(manifest.kind, 'agent')
})

test('factory rejects incorrect package, version and contract', async () => {
  const { createPlugin } = await load('main.mjs')
  for (const bad of [undefined, { ...identity, packageId: 'other' }, { ...identity, version: '9.0.0' }, { ...identity, contract: 'invalid' }]) {
    await assert.rejects(createPlugin(bad), code(prefix + '_FACTORY_SCOPE'))
  }
})

test('factory agent id and descriptor match manifest without invented tools or models', async () => {
  const { createPlugin } = await load('main.mjs'), p = await load('protocol.mjs')
  const plugin = await createPlugin(identity)
  assert.deepEqual(Object.keys(plugin.agents), [agentId])
  assert.deepEqual(plugin.agents[agentId].describe(), read('ofm-plugin.json').contributes.agents[0])
  assert.deepEqual(p.descriptor.tools, [])
  assert.deepEqual(p.descriptor.hooks, [])
  assert.equal(p.descriptor.sessionEvents, true)
  assert.deepEqual(p.modelsOf(), [])
  const copy = plugin.agents[agentId].describe(); copy.permissions.push('evil')
  assert.deepEqual(plugin.agents[agentId].describe().permissions, [agentId + '.configure'])
})

test('onEvent produces an actual model configuration plan and honestly requires a host', async () => {
  const { createPlugin } = await load('main.mjs'), agent = (await createPlugin(identity)).agents[agentId]
  assertContract('HostEvent', event())
  const result = await agent.onEvent(event(), context)
  assert.equal(result.agentId, agentId)
  assert.equal(result.status, 'host-required')
  assert.equal(result.applied, false)
  assert.equal(result.requiredPort, 'ofm-' + agentId + '-configuration/1')
  assert.equal(result.plan.set.model, aider ? 'openai/provider/model' : 'provider/model')
  assert.equal(result.activation, aider ? 'restart-required' : 'next-dictation')
  assert.equal(JSON.stringify(result).includes('vault:gateway'), false)
})

test('session notifications never implicitly restore or echo arbitrary payloads', async () => {
  const { onSessionEvent } = await load('protocol.mjs')
  assert.equal((await onSessionEvent(event('session-start', { input: null }), context)).status, 'needs-input')
  const end = await onSessionEvent(event('session-end', { private: 'not-replayed' }), context)
  assert.equal(end.status, 'observed')
  assert.equal(end.disconnect, false)
  assert.equal(JSON.stringify(end).includes('not-replayed'), false)
  assert.equal((await onSessionEvent(event('turn-start', {}), context)).status, 'ignored')
  await assert.rejects(onSessionEvent({ type: 'session-start' }, context), code(prefix + '_EVENT_INVALID'))
})

test('session handler checks cancellation and AccountRef boundaries', async () => {
  const { onSessionEvent } = await load('protocol.mjs')
  await assert.rejects(onSessionEvent(event(), { ...context, signal: AbortSignal.abort() }), code('CANCELLED'))
  await assert.rejects(onSessionEvent(event(), { ...context, accountRef: { ...accountRef, accountId: 'other' } }), code(prefix + '_ACCOUNT_SCOPE'))
  await assert.rejects(onSessionEvent(event(), {}), code(prefix + '_ACCOUNT_SCOPE'))
})

test('prepareRequest uses fixed host URL and secret-free app-specific mapping', async () => {
  const p = await load('protocol.mjs'), before = structuredClone(input), request = p.prepareRequest(input, context)
  assert.equal(request.requestId, input.requestId)
  assert.equal(request.transport, 'host')
  assert.equal(request.url, 'ofm-host://' + agentId + '/configuration')
  assert.equal(request.method, 'PATCH')
  assert.equal(request.responseProtocol, 'ofm-' + agentId + '-configuration/1')
  assert.equal(request.credentialRef, context.gateway.credentialRef)
  assert.equal(request.body.set.model, aider ? 'openai/provider/model' : 'provider/model')
  assert.equal(request.body.set[aider ? 'openai-api-base' : 'baseURL'], context.gateway.baseUrl)
  assert.equal(request.body.set[aider ? 'openai-api-key' : 'apiKey'], undefined)
  assert.equal(request.body.format, aider ? 'yaml' : 'json')
  assert.equal(request.body.targetId, agentId)
  assert.deepEqual(p.credentialBindings, [{ target: 'configuration', name: aider ? 'openai-api-key' : 'apiKey', secret: 'gatewayKey', prefix: '' }])
  assert.deepEqual(input, before)
})

test('application-specific restore policy and fixed path are explicit', async () => {
  const p = await load('protocol.mjs'), request = p.prepareRequest({ requestId: 'restore-1', action: 'restore' }, { accountRef })
  assert.equal(request.body.restorePolicy, aider ? 'restore-original-values' : 'remove-managed-keys')
  assert.equal(request.body.configLocation, aider ? '~/.aider.conf.yml' : '~/Library/Application Support/Type4Me/magpie-agent.json')
  assert.equal(request.credentialRef, null)
  assert.deepEqual(request.body.set, {})
  assert.deepEqual(request.body.managedKeys, aider ? ['model', 'openai-api-base', 'openai-api-key', 'show-model-warnings'] : ['model', 'baseURL', 'apiKey'])
  if (aider) assert.equal(p.prepareRequest(input, context).body.set['show-model-warnings'], false)
})

test('status requests are read-only and do not require gateway credentials', async () => {
  const p = await load('protocol.mjs'), request = p.prepareRequest({ requestId: 'status-1', action: 'status' }, {})
  assert.equal(request.method, 'GET')
  assert.equal(request.credentialRef, null)
  assert.deepEqual(request.body.set, {})
})

test('input rejects endpoint, path, header, credential and prototype injection', async () => {
  const p = await load('protocol.mjs')
  for (const key of ['url', 'headers', 'apiKey', 'path', 'gateway', 'permissions', 'credentialRef']) {
    assert.throws(() => p.prepareRequest({ ...input, [key]: 'injected' }, context), code(prefix + '_INPUT_INVALID'))
  }
  const poisoned = JSON.parse('{"requestId":"r","action":"status","__proto__":{"polluted":true}}')
  assert.throws(() => p.prepareRequest(poisoned, {}), code(prefix + '_INPUT_INVALID'))
  assert.equal({}.polluted, undefined)
})

test('invalid actions, missing models and control characters fail closed', async () => {
  const p = await load('protocol.mjs')
  for (const invalid of [{ ...input, action: 'execute' }, { ...input, selectedModel: '' }, { ...input, selectedModel: 'model\napiKey: injected' }, { ...input, requestId: '' }, { action: 'connect', selectedModel: 'x' }, { ...input, action: 'status' }, { ...input, selectedModel: 'x;rm -rf /' }]) {
    assert.throws(() => p.prepareRequest(invalid, context), code(prefix + '_INPUT_INVALID'))
  }
})

test('gateway validation only accepts clean v1 URLs and opaque credential references', async () => {
  const p = await load('protocol.mjs')
  assert.equal(p.prepareRequest(input, { ...context, gateway: { ...context.gateway, baseUrl: 'https://gateway.example/v1/' } }).body.set[aider ? 'openai-api-base' : 'baseURL'], 'https://gateway.example/v1')
  for (const baseUrl of ['file:///tmp/config', 'https://user:secret@gateway.example/v1', 'https://gateway.example/v1?key=secret', 'https://gateway.example/v1#x', 'https://gateway.example/other', 'http://gateway.example/v1']) {
    assert.throws(() => p.prepareRequest(input, { ...context, gateway: { ...context.gateway, baseUrl } }), code(prefix + '_GATEWAY_INVALID'))
  }
  assert.throws(() => p.prepareRequest(input, { ...context, gateway: { ...context.gateway, apiKey: 'private' } }), code(prefix + '_GATEWAY_INVALID'))
})

test('input AccountRef cannot exceed or manufacture host scope', async () => {
  const p = await load('protocol.mjs')
  for (const key of ['packageId', 'providerId', 'accountId']) {
    assert.throws(() => p.prepareRequest({ ...input, accountRef: { ...accountRef, [key]: 'other' } }, context), code(prefix + '_ACCOUNT_SCOPE'))
  }
  assert.throws(() => p.prepareRequest(input, { gateway: context.gateway }), code(prefix + '_ACCOUNT_SCOPE'))
  assert.throws(() => p.prepareRequest({ ...input, accountRef: { ...accountRef, apiKey: 'private' } }, context), code(prefix + '_ACCOUNT_SCOPE'))
  assert.equal(p.prepareRequest({ requestId: 'r', action: 'status' }, { accountRef }).method, 'GET')
})

test('unknown quota and token usage are null rather than zero', async () => {
  const p = await load('protocol.mjs'), usage = p.usageOf()
  assert.equal(usage.state, 'unknown')
  assert.equal(usage.used, null)
  assert.equal(usage.limit, null)
  assert.equal(usage.remaining, null)
})

test('host factory requires authorization and configuration ports', async () => {
  const factory = (await load('host.mjs'))[factoryName]
  assert.throws(() => factory(), code(prefix + '_AUTHORIZATION_PORT_REQUIRED'))
  assert.throws(() => factory({ authorize() {} }), code(prefix + '_CONFIGURATION_PORT_REQUIRED'))
  const host = factory(ports())
  assert.equal(host.providerDescriptor, null)
  assert.deepEqual(host.requestProfiles, {})
  assert.equal(host.integrationStatus.production, 'NOT_CONNECTED')
  assert.equal(host.integrationStatus.realUpstream, 'NOT_RUN')
  await host.close()
})

test('host authorizes and delegates real plans with private credential bindings', async () => {
  const factory = (await load('host.mjs'))[factoryName], p = ports(), host = factory(p)
  const result = await host.services.run(input, context)
  assert.deepEqual(result, receipt())
  assert.equal(p.calls.length, 1)
  assert.equal(p.calls[0].request.body.set.model, aider ? 'openai/provider/model' : 'provider/model')
  assert.equal(p.calls[0].options.credentialBindings[0].secret, 'gatewayKey')
  assert.deepEqual(p.calls[0].options.accountRef, accountRef)
  assert.equal(p.calls[0].options.signal.aborted, false)
  assert.equal(JSON.stringify(result).includes('vault:'), false)
  await host.close()
})

test('denied authorization and account mismatch cause no configuration call', async () => {
  const factory = (await load('host.mjs'))[factoryName], p = ports({ authorize: async () => false }), host = factory(p)
  await assert.rejects(host.services.run(input, context), code(prefix + '_PERMISSION_DENIED'))
  assert.equal(p.calls.length, 0)
  const allowed = ports(), second = factory(allowed)
  await assert.rejects(second.services.run({ ...input, accountRef: { ...accountRef, accountId: 'other' } }, context), code(prefix + '_ACCOUNT_SCOPE'))
  assert.equal(allowed.calls.length, 0)
  await host.close(); await second.close()
})

test('adapter invokes the declared agent and refuses other ids, packages and methods', async () => {
  const factory = (await load('host.mjs'))[factoryName], host = factory(ports())
  const invocation = { packageId: id, kind: 'agents', id: agentId, method: 'onEvent', input: event(), accountRef }
  assert.equal((await host.adapter.invoke(invocation)).plan.set.model, aider ? 'openai/provider/model' : 'provider/model')
  for (const bad of [{ ...invocation, kind: 'tools' }, { ...invocation, id: 'other' }, { ...invocation, packageId: 'other' }, { ...invocation, method: 'run' }]) {
    await assert.rejects(host.adapter.invoke(bad), code(prefix + '_INVOCATION_SCOPE'))
  }
  await host.close()
})

test('receipt stream emits one validated result and exactly one finish', async () => {
  const { responseEvents } = await load('protocol.mjs')
  const events = await collect(responseEvents([{ type: 'receipt', receipt: receipt() }, { type: 'finish' }]))
  assert.deepEqual(events, [{ type: 'start' }, { type: 'configuration', receipt: receipt() }, { type: 'finish' }])
})

test('stream error is sanitized and cannot be followed by a successful finish', async () => {
  const { responseEvents } = await load('protocol.mjs')
  const events = await collect(responseEvents([{ type: 'error', code: prefix + '_PERMISSION_DENIED', message: 'PRIVATE' }, { type: 'finish' }]))
  assert.equal(events.at(-1).type, 'error')
  assert.equal(events.at(-1).error.code, prefix + '_PERMISSION_DENIED')
  assert.equal(events.some(item => item.type === 'finish'), false)
  assert.equal(JSON.stringify(events).includes('PRIVATE'), false)
})

test('duplicate finish and receipt are rejected without publishing success', async () => {
  const { responseEvents } = await load('protocol.mjs')
  for (const packets of [[{ type: 'receipt', receipt: receipt() }, { type: 'finish' }, { type: 'finish' }], [{ type: 'receipt', receipt: receipt() }, { type: 'receipt', receipt: receipt() }, { type: 'finish' }]]) {
    const result = await collect(responseEvents(packets))
    assert.equal(result.at(-1).error.code, prefix + '_RESPONSE_INVALID')
    assert.equal(result.some(row => row.type === 'finish'), false)
  }
})

test('empty stream and silent EOF are failures, never success', async () => {
  const { responseEvents } = await load('protocol.mjs')
  for (const packets of [[], [{ type: 'receipt', receipt: receipt() }], [{ type: 'finish' }]]) {
    const events = await collect(responseEvents(packets))
    assert.equal(events.at(-1).error.code, prefix + '_RESPONSE_INCOMPLETE')
    assert.equal(events.some(row => row.type === 'finish'), false)
  }
})

test('malformed receipts and arbitrary transport failures are not echoed', async () => {
  const p = await load('protocol.mjs')
  for (const invalid of [undefined, { ...receipt(), changed: 'yes' }, { ...receipt(), apiKey: 'PRIVATE' }, { ...receipt(), state: 'unknown' }, { ...receipt('restore'), state: 'connected' }, { ...receipt('status'), changed: true }]) {
    assert.throws(() => p.receiptOf(invalid), code(prefix + '_RESPONSE_INVALID'))
  }
  const source = { async *[Symbol.asyncIterator]() { throw new Error('PRIVATE') } }
  const events = await collect(p.responseEvents(source))
  assert.equal(events.at(-1).error.code, prefix + '_HOST_FAILED')
  assert.equal(JSON.stringify(events).includes('PRIVATE'), false)
})

test('pending stream cancellation exits promptly without finish', async () => {
  const { responseEvents } = await load('protocol.mjs'), controller = new AbortController()
  const source = { [Symbol.asyncIterator]() { return { next: () => new Promise(() => {}), return: async () => ({ done: true }) } } }
  const iterator = responseEvents(source, { signal: controller.signal })
  assert.deepEqual((await iterator.next()).value, { type: 'start' })
  const pending = iterator.next(); controller.abort()
  assert.deepEqual((await pending).value, { type: 'cancelled', code: 'CANCELLED' })
  assert.equal((await iterator.next()).done, true)
})

test('host cancellation propagates and close aborts active work and prevents reuse', async () => {
  const factory = (await load('host.mjs'))[factoryName], controller = new AbortController()
  let entered
  const ready = new Promise(resolve => { entered = resolve })
  const host = factory(ports({ configuration: { execute: (_request, { signal }) => { entered(signal); return new Promise(() => {}) } } }))
  const pending = host.services.run(input, { ...context, signal: controller.signal })
  const active = await ready; controller.abort()
  await assert.rejects(pending, code('CANCELLED'))
  assert.equal(active.aborted, true)
  const secondReady = new Promise(resolve => { entered = resolve })
  const second = host.services.run(input, context)
  const secondSignal = await secondReady; await host.close()
  await assert.rejects(second, code('CANCELLED'))
  assert.equal(secondSignal.aborted, true)
  await assert.rejects(host.services.run(input, context), code(prefix + '_CLOSED'))
})

test('host serializes mutations and refuses concurrent configuration work', async () => {
  const factory = (await load('host.mjs'))[factoryName]
  let entered, finish
  const ready = new Promise(resolve => { entered = resolve })
  const host = factory(ports({ configuration: { execute: () => { entered(); return new Promise(resolve => { finish = resolve }) } } }))
  const pending = host.services.run(input, context); await ready
  await assert.rejects(host.services.run(input, context), code(prefix + '_BUSY'))
  finish(receipt()); assert.deepEqual(await pending, receipt())
  await host.close()
})

test('host checks receipt action and sanitizes unexpected port exceptions', async () => {
  const factory = (await load('host.mjs'))[factoryName]
  for (const execute of [async () => receipt('restore'), async () => { throw new Error('PRIVATE') }]) {
    const host = factory(ports({ configuration: { execute } }))
    await assert.rejects(host.services.run(input, context), code(execute.toString().includes('PRIVATE') ? prefix + '_HOST_FAILED' : prefix + '_RESPONSE_INVALID'))
    await host.close()
  }
})

test('host execute adapts a real receipt into the same validated response events', async () => {
  const factory = (await load('host.mjs'))[factoryName], host = factory(ports())
  const events = await collect(host.services.execute(input, context))
  assert.equal(events.filter(row => row.type === 'finish').length, 1)
  assert.deepEqual(events.find(row => row.type === 'configuration').receipt, receipt())
  await host.close()
})

test('build file inventory, upstream locks and runtime import graph are exact', async () => {
  const manifest = read('ofm-plugin.json'), build = read('ofm-build.json'), source = read('source.json')
  const actual = fs.readdirSync(root, { recursive: true, withFileTypes: true }).filter(row => row.isFile()).map(row => path.relative(root, path.join(row.parentPath ?? row.path, row.name)).replaceAll('\\', '/')).sort()
  assert.deepEqual([...build.files].sort(), actual)
  assert.deepEqual([...manifest.files].sort(), actual)
  assert.ok(build.files.includes('tests/contract.test.mjs'))
  assert.deepEqual(build.licenseFiles, ['LICENSE'])
  assert.deepEqual(build.noticeFiles, ['NOTICE.md'])
  assert.equal(source.upstream.package, '@magpie-community/' + id)
  assert.equal(source.upstream.version, aider ? '0.1.1' : '0.1.0')
  assert.equal(source.upstream.shasum, aider ? '64433e53d242072b5d1a33215d8a4af1268df925' : 'e057d56d92468f9d64318654046b20b0e180cd22')
  assert.equal(source.upstream.verification.sha512, true)
  assert.equal(source.upstream.verification.shasum, true)
  assert.equal(source.acceptance.realUpstream, 'NOT_RUN')
  for (const name of ['main.mjs', 'protocol.mjs', 'host.mjs']) {
    const text = fs.readFileSync(path.join(root, name), 'utf8')
    assert.doesNotMatch(text, /\b(?:Buffer|process|fetch|crypto|setInterval|atob|btoa|globalThis|require|eval|Function)\b/)
    assert.doesNotMatch(text, /(?:from\s*|import\s*\()['"](?:node:|https?:|@magpie)/)
  }
})

test('realistic VM globals execute factory, request plan, response parser and cancellation', () => {
  const child = spawnSync(process.execPath, ['--experimental-vm-modules', path.join(root, 'tests/sandbox-runner.mjs')], { encoding: 'utf8', timeout: 15000 })
  assert.equal(child.status, 0, child.stdout + child.stderr)
  assert.match(child.stdout, /SANDBOX_EXECUTION_OK/)
})
