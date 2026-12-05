import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { spawnSync } from 'node:child_process'
import { assertContract, assessManifestAdmission } from '../../../sdk/index.mjs'

const root = fileURLToPath(new URL('../', import.meta.url))
const id = path.basename(path.resolve(root))
const kaku = id === 'agent-kaku', vetta = id === 'agent-vetta'
const agentId = kaku ? 'kaku' : vetta ? 'vetta' : 'pink'
const prefix = agentId.toUpperCase()
const factoryName = kaku ? 'createKakuHostServices' : vetta ? 'createVettaHostServices' : 'createPinkHostServices'
const identity = { packageId: id, version: '0.1.0', contract: 'ofm-native-mechanism/1' }
const accountRef = { packageId: 'gateway', providerId: 'gateway', accountId: 'account-1' }
const context = { accountRef, gateway: { baseUrl: 'http://127.0.0.1:4321/v1', credentialRef: 'vault:gateway' } }
const catalog = [{ id: 'provider/model', name: 'Model', context: 32768, output: 4096, images: true, tools: true, efforts: ['off', 'low', 'high'], pricing: { prompt: 0.000001, completion: 0.000002 } }]
const details = kaku ? { roles: { simple: 'provider/model', deep: 'group/deep', memory: 'group/memory' } } : vetta ? { models: catalog, decisionModels: [{ id: 'auto/route', name: 'Route', group: true }] } : { models: catalog, profileIds: ['default', 'work'], selectedModel: 'provider/model' }
const input = { requestId: 'request-1', action: 'connect', ...details, accountRef }
const read = name => JSON.parse(fs.readFileSync(path.join(root, name), 'utf8'))
const load = name => import(new URL('../' + name, import.meta.url))
const code = name => error => error?.code === name && error.message === name
const receipt = (action = 'connect') => ({ action, state: action === 'restore' ? 'disconnected' : 'connected', revision: 'revision-1', changed: action !== 'status' })
const event = (type = 'session-start', payload = { input }) => ({ eventId: 'event-1', sessionId: 'session-1', type, occurredAt: 1795910400000, accountRef, payload })
const collect = async source => { const result = []; for await (const row of source) result.push(row); return result }
function ports(overrides = {}) {
  const calls = [], authorizations = []
  return { calls, authorizations, authorize: async request => { authorizations.push(request); return true }, configuration: { execute: async (request, options) => { calls.push({ request, options }); return receipt(request.body.action) } }, ...overrides }
}
function checkMapping(plan, prepared = false) {
  assert.equal(plan.targetId, agentId)
  if (kaku) {
    assert.equal(plan.format, 'toml')
    assert.equal(plan.configLocation, '~/.config/kaku/assistant.toml')
    assert.deepEqual(plan.set, { auth_type: 'api_key', model: 'provider/model', chat_model: 'group/deep', memory_curator_model: 'group/memory', ...(prepared ? { base_url: context.gateway.baseUrl } : {}) })
    assert.deepEqual(plan.remove, ['fast_model'])
    assert.deepEqual(plan.restoreWhenOmitted, [])
  } else if (vetta) {
    assert.equal(plan.format, 'json')
    assert.equal(plan.configLocation, '~/.vetta/agent/models.json')
    const provider = plan.set['providers.ofm']
    assert.equal(provider.source, 'magpie')
    assert.equal(provider.displayName, 'OFM')
    assert.equal(provider.api, 'openai-completions')
    assert.deepEqual(provider.headers, { 'User-Agent': 'Vetta' })
    assert.equal(provider.models[0].id, 'provider/model')
    assert.deepEqual(provider.models[0].input, ['text', 'image'])
    assert.deepEqual(provider.models[0].reasoningLevels, ['low', 'high'])
    assert.equal(provider.models[0].contextWindow, 32768)
    assert.equal(provider.models[0].maxTokens, 4096)
    assert.deepEqual(provider.models[0].cost, { input: 1, output: 2 })
    assert.deepEqual(provider.models[1], { id: 'auto/route', name: 'Route', input: ['text'], reasoning: false })
    assert.equal(provider.baseUrl, prepared ? context.gateway.baseUrl : undefined)
    assert.equal(provider.apiKey, undefined)
  } else {
    assert.equal(plan.format, 'jsonc')
    assert.equal(plan.configLocation, 'native-discovery:pink-registered-profiles')
    assert.deepEqual(plan.profileSelection, { ids: ['default', 'work'], registeredOnly: true, followInheritance: true, deduplicateTargets: true })
    assert.equal(plan.group.name, 'OFM (PinK)')
    assert.equal(plan.group.vendor, 'customendpoint')
    assert.equal(plan.group.apiType, 'chat-completions')
    assert.equal(plan.group.models[0].id, 'provider/model')
    assert.equal(plan.group.models[0].url, prepared ? context.gateway.baseUrl + '/chat/completions' : undefined)
    assert.equal(plan.group.models[0].toolCalling, true)
    assert.equal(plan.group.models[0].contextWindow, 32768)
    assert.equal(plan.group.models[0].maxOutputTokens, 4096)
    assert.deepEqual(plan.group.models[0].supportsReasoningEffort, ['low', 'high'])
    assert.deepEqual(plan.set, { 'chat.defaultModel': 'provider/model' })
    assert.deepEqual(plan.targetFiles, ['chatLanguageModels.json', 'settings.json'])
  }
}

test('manifest exists and validates ManifestV3, AgentDescriptor and admission', async () => {
  assert.ok(fs.existsSync(path.join(root, 'ofm-plugin.json')), 'agent manifest must exist')
  const manifest = read('ofm-plugin.json')
  assertContract('ManifestV3', manifest)
  assertContract('AgentDescriptor', manifest.contributes.agents[0])
  assert.equal(manifest.id, id)
  assert.equal(manifest.version, identity.version)
  assert.equal(manifest.kind, 'agent')
  assert.equal(assessManifestAdmission(manifest, 'install').decision, 'ALLOW')
})

test('factory rejects incorrect package, version and contract', async () => {
  const { createPlugin } = await load('main.mjs')
  for (const bad of [undefined, { ...identity, packageId: 'other' }, { ...identity, version: '9.0.0' }, { ...identity, contract: 'invalid' }]) await assert.rejects(createPlugin(bad), code(prefix + '_FACTORY_SCOPE'))
  assert.ok((await createPlugin({ ...identity, contract: 'ofm-provider-api/3' })).agents[agentId])
})

test('agent id and descriptor match manifest without invented tools or models', async () => {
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

test('onEvent returns real application mapping without claiming any write', async () => {
  const { createPlugin } = await load('main.mjs'), agent = (await createPlugin(identity)).agents[agentId]
  assertContract('HostEvent', event())
  const result = await agent.onEvent(event(), context)
  assert.equal(result.agentId, agentId)
  assert.equal(result.status, 'host-required')
  assert.equal(result.applied, false)
  assert.equal(result.requiredPort, 'ofm-' + agentId + '-configuration/1')
  checkMapping(result.plan)
  assert.equal(result.activation, kaku ? 'reopen-overlay-or-next-command' : vetta ? 'application-model-picker' : 'application-reload-may-be-required')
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

test('session handler checks cancellation and both AccountRef boundaries', async () => {
  const { onSessionEvent } = await load('protocol.mjs')
  await assert.rejects(onSessionEvent(event(), { ...context, signal: AbortSignal.abort() }), code('CANCELLED'))
  await assert.rejects(onSessionEvent(event(), { ...context, accountRef: { ...accountRef, accountId: 'other' } }), code(prefix + '_ACCOUNT_SCOPE'))
  await assert.rejects(onSessionEvent(event(), {}), code(prefix + '_ACCOUNT_SCOPE'))
  await assert.rejects(onSessionEvent(event('session-start', { input: { ...input, accountRef: { ...accountRef, accountId: 'other' } } }), context), code(prefix + '_ACCOUNT_SCOPE'))
})

test('prepareRequest uses fixed host URL and secret-free app-specific mapping', async () => {
  const p = await load('protocol.mjs'), before = structuredClone(input), request = p.prepareRequest(input, context)
  assert.equal(request.requestId, input.requestId)
  assert.equal(request.transport, 'host')
  assert.equal(request.url, 'ofm-host://' + agentId + '/configuration')
  assert.equal(request.method, 'PATCH')
  assert.equal(request.responseProtocol, 'ofm-' + agentId + '-configuration/1')
  assert.equal(request.credentialRef, context.gateway.credentialRef)
  checkMapping(request.body, true)
  assert.equal(JSON.stringify(request.body).includes('vault:'), false)
  assert.deepEqual(input, before)
})

test('restore has fixed target and conflict-preserving policy without secrets', async () => {
  const p = await load('protocol.mjs'), request = p.prepareRequest({ requestId: 'restore-1', action: 'restore' }, { accountRef })
  assert.equal(request.body.restorePolicy, kaku ? 'restore-original-managed-values-preserve-user-edits' : vetta ? 'restore-owned-provider-unit-preserve-user-edits' : 'restore-owned-profile-fields-preserve-user-edits')
  assert.equal(request.credentialRef, null)
  assert.deepEqual(request.body.set, {})
  assert.equal(request.body.action, 'restore')
  assert.equal(request.body.group, undefined)
})

test('status is read-only and requires neither catalog nor credentials', async () => {
  const p = await load('protocol.mjs'), request = p.prepareRequest({ requestId: 'status-1', action: 'status' }, {})
  assert.equal(request.method, 'GET')
  assert.equal(request.credentialRef, null)
  assert.deepEqual(request.body.set, {})
})

test('input rejects endpoint, path, header, credential and prototype injection', async () => {
  const p = await load('protocol.mjs')
  for (const key of ['url', 'headers', 'apiKey', 'path', 'gateway', 'permissions', 'credentialRef', 'configPath', 'userDataDir']) assert.throws(() => p.prepareRequest({ ...input, [key]: 'injected' }, context), code(prefix + '_INPUT_INVALID'))
  const poisoned = JSON.parse('{"requestId":"r","action":"status","__proto__":{"polluted":true}}')
  assert.throws(() => p.prepareRequest(poisoned, {}), code(prefix + '_INPUT_INVALID'))
  assert.equal({}.polluted, undefined)
})

test('invalid action, incomplete payload and unsafe identifiers fail closed', async () => {
  const p = await load('protocol.mjs')
  const invalidDetails = kaku ? { roles: { simple: 'a', deep: 'b', apiKey: 'PRIVATE' } } : { models: [{ id: '../escape' }] }
  for (const invalid of [{ ...input, action: 'execute' }, { requestId: 'r', action: 'connect' }, { ...input, requestId: '' }, { ...input, requestId: 'bad id' }, { ...input, action: 'status' }, { ...input, ...invalidDetails }]) assert.throws(() => p.prepareRequest(invalid, context), code(prefix + '_INPUT_INVALID'))
})

test('gateway accepts only clean v1 URLs and opaque credential references', async () => {
  const p = await load('protocol.mjs')
  assert.equal(p.gatewayOf({ baseUrl: 'https://gateway.example/v1/', credentialRef: 'vault:one' }).baseUrl, 'https://gateway.example/v1')
  for (const baseUrl of ['file:///tmp/config', 'https://user@gateway.example/v1', 'https://gateway.example/v1?key=secret', 'https://gateway.example/v1#x', 'https://gateway.example/other', 'http://gateway.example/v1']) assert.throws(() => p.prepareRequest(input, { ...context, gateway: { ...context.gateway, baseUrl } }), code(prefix + '_GATEWAY_INVALID'))
  assert.throws(() => p.prepareRequest(input, { ...context, gateway: { ...context.gateway, apiKey: 'PRIVATE' } }), code(prefix + '_GATEWAY_INVALID'))
  assert.throws(() => p.prepareRequest(input, { ...context, gateway: undefined }), code(prefix + '_GATEWAY_INVALID'))
})

test('input AccountRef cannot exceed or manufacture host scope', async () => {
  const p = await load('protocol.mjs')
  for (const key of ['packageId', 'providerId', 'accountId']) assert.throws(() => p.prepareRequest({ ...input, accountRef: { ...accountRef, [key]: 'other' } }, context), code(prefix + '_ACCOUNT_SCOPE'))
  assert.throws(() => p.prepareRequest(input, { gateway: context.gateway }), code(prefix + '_ACCOUNT_SCOPE'))
  assert.throws(() => p.prepareRequest({ ...input, accountRef: { ...accountRef, apiKey: 'PRIVATE' } }, context), code(prefix + '_ACCOUNT_SCOPE'))
  assert.equal(p.prepareRequest({ requestId: 'r', action: 'status' }, { accountRef }).method, 'GET')
})

test('unknown quota and token usage are null rather than zero', async () => {
  const p = await load('protocol.mjs'), usage = p.usageOf()
  assert.equal(usage.state, 'unknown')
  assert.equal(usage.used, null)
  assert.equal(usage.limit, null)
  assert.equal(usage.remaining, null)
})

test('host factory requires authorization and native configuration ports', async () => {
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

test('host authorizes exact scope and delegates real plans and private bindings', async () => {
  const factory = (await load('host.mjs'))[factoryName], p = ports(), host = factory(p)
  assert.deepEqual(await host.services.run(input, context), receipt())
  assert.equal(p.calls.length, 1)
  checkMapping(p.calls[0].request.body, true)
  assert.deepEqual(p.authorizations, [{ packageId: id, permission: agentId + '.configure', action: 'connect', accountRef }])
  assert.deepEqual(p.calls[0].options.accountRef, accountRef)
  assert.equal(p.calls[0].options.signal.aborted, false)
  const expected = kaku ? { target: 'configuration', name: 'api_key', secret: 'gatewayKey', prefix: '' } : vetta ? { target: 'configuration', name: 'providers.ofm.apiKey', secret: 'gatewayKey', prefix: '' } : { target: 'configuration', name: 'group.models.*.requestHeaders.Authorization', secret: 'gatewayKey', prefix: 'Bearer ' }
  assert.deepEqual(host.credentialBindings, [expected])
  assert.deepEqual(p.calls[0].options.credentialBindings, [expected])
  await host.close()
})

test('denial and account mismatch cause no configuration access', async () => {
  const factory = (await load('host.mjs'))[factoryName], p = ports({ authorize: async () => false }), host = factory(p)
  await assert.rejects(host.services.run(input, context), code(prefix + '_PERMISSION_DENIED'))
  assert.equal(p.calls.length, 0)
  const allowed = ports(), second = factory(allowed)
  await assert.rejects(second.services.run({ ...input, accountRef: { ...accountRef, accountId: 'other' } }, context), code(prefix + '_ACCOUNT_SCOPE'))
  assert.equal(allowed.calls.length, 0)
  await host.close(); await second.close()
})

test('adapter invokes declared agent and refuses unrelated identities and methods', async () => {
  const factory = (await load('host.mjs'))[factoryName], host = factory(ports())
  const invocation = { packageId: id, kind: 'agents', id: agentId, method: 'onEvent', input: event(), accountRef }
  checkMapping((await host.adapter.invoke(invocation)).plan)
  assert.deepEqual(await host.adapter.invoke({ ...invocation, method: 'describe' }), read('ofm-plugin.json').contributes.agents[0])
  for (const bad of [{ ...invocation, kind: 'tools' }, { ...invocation, id: 'other' }, { ...invocation, packageId: 'other' }, { ...invocation, method: 'run' }]) await assert.rejects(host.adapter.invoke(bad), code(prefix + '_INVOCATION_SCOPE'))
  await host.close()
})

test('receipt stream emits one validated result and exactly one finish', async () => {
  const { responseEvents } = await load('protocol.mjs')
  assert.deepEqual(await collect(responseEvents([{ type: 'receipt', receipt: receipt() }, { type: 'finish' }])), [{ type: 'start' }, { type: 'configuration', receipt: receipt() }, { type: 'finish' }])
})

test('stream error is sanitized and cannot be followed by success', async () => {
  const { responseEvents } = await load('protocol.mjs')
  const result = await collect(responseEvents([{ type: 'error', code: prefix + '_PERMISSION_DENIED', message: 'PRIVATE' }, { type: 'finish' }]))
  assert.equal(result.at(-1).error.code, prefix + '_PERMISSION_DENIED')
  assert.equal(result.some(row => row.type === 'finish'), false)
  assert.equal(JSON.stringify(result).includes('PRIVATE'), false)
})

test('duplicate finish or receipt never publishes success', async () => {
  const { responseEvents } = await load('protocol.mjs')
  for (const packets of [[{ type: 'receipt', receipt: receipt() }, { type: 'finish' }, { type: 'finish' }], [{ type: 'receipt', receipt: receipt() }, { type: 'receipt', receipt: receipt() }, { type: 'finish' }]]) {
    const result = await collect(responseEvents(packets))
    assert.equal(result.at(-1).error.code, prefix + '_RESPONSE_INVALID')
    assert.equal(result.some(row => row.type === 'finish'), false)
  }
})

test('empty stream, finish only and silent EOF are failures', async () => {
  const { responseEvents } = await load('protocol.mjs')
  for (const packets of [[], [{ type: 'receipt', receipt: receipt() }], [{ type: 'finish' }]]) {
    const result = await collect(responseEvents(packets))
    assert.equal(result.at(-1).error.code, prefix + '_RESPONSE_INCOMPLETE')
    assert.equal(result.some(row => row.type === 'finish'), false)
  }
})

test('malformed receipts and private transport exceptions are not echoed', async () => {
  const p = await load('protocol.mjs')
  for (const invalid of [undefined, { ...receipt(), changed: 'yes' }, { ...receipt(), apiKey: 'PRIVATE' }, { ...receipt(), state: 'unknown' }, { ...receipt('restore'), state: 'connected' }, { ...receipt('status'), changed: true }]) assert.throws(() => p.receiptOf(invalid), code(prefix + '_RESPONSE_INVALID'))
  const source = { async *[Symbol.asyncIterator]() { throw new Error('PRIVATE') } }
  const result = await collect(p.responseEvents(source))
  assert.equal(result.at(-1).error.code, prefix + '_HOST_FAILED')
  assert.equal(JSON.stringify(result).includes('PRIVATE'), false)
})

test('pending stream cancellation is prompt and closes the iterator', async () => {
  const { responseEvents } = await load('protocol.mjs'), controller = new AbortController()
  let closed = 0
  const source = { [Symbol.asyncIterator]() { return { next: () => new Promise(() => {}), return: async () => { closed++; return { done: true } } } } }
  const iterator = responseEvents(source, { signal: controller.signal })
  assert.deepEqual((await iterator.next()).value, { type: 'start' })
  const pending = iterator.next(); controller.abort()
  assert.deepEqual((await pending).value, { type: 'cancelled', code: 'CANCELLED' })
  assert.equal((await iterator.next()).done, true)
  assert.equal(closed, 1)
})

test('host cancellation and close abort native work and prevent reuse', async () => {
  const factory = (await load('host.mjs'))[factoryName], controller = new AbortController()
  let entered
  const ready = new Promise(resolve => { entered = resolve })
  const host = factory(ports({ configuration: { execute: (_request, { signal }) => { entered(signal); return new Promise(() => {}) } } }))
  const pending = host.services.run(input, { ...context, signal: controller.signal })
  const signal = await ready; controller.abort()
  await assert.rejects(pending, code('CANCELLED'))
  assert.equal(signal.aborted, true)
  const nextReady = new Promise(resolve => { entered = resolve })
  const second = host.services.run(input, context), secondSignal = await nextReady
  await host.close()
  await assert.rejects(second, code('CANCELLED'))
  assert.equal(secondSignal.aborted, true)
  await assert.rejects(host.services.run(input, context), code(prefix + '_CLOSED'))
})

test('host refuses overlapping native configuration mutations', async () => {
  const factory = (await load('host.mjs'))[factoryName]
  let entered, finish
  const ready = new Promise(resolve => { entered = resolve })
  const host = factory(ports({ configuration: { execute: () => { entered(); return new Promise(resolve => { finish = resolve }) } } }))
  const pending = host.services.run(input, context); await ready
  await assert.rejects(host.services.run(input, context), code(prefix + '_BUSY'))
  finish(receipt()); assert.deepEqual(await pending, receipt())
  await host.close()
})

test('host validates receipt action and sanitizes private port failures', async () => {
  const factory = (await load('host.mjs'))[factoryName]
  for (const [execute, expected] of [[async () => receipt('restore'), prefix + '_RESPONSE_INVALID'], [async () => { throw new Error('PRIVATE') }, prefix + '_HOST_FAILED']]) {
    const host = factory(ports({ configuration: { execute } }))
    await assert.rejects(host.services.run(input, context), code(expected))
    await host.close()
  }
})

test('host execute converts real native receipt to validated stream', async () => {
  const factory = (await load('host.mjs'))[factoryName], host = factory(ports())
  const result = await collect(host.services.execute(input, context))
  assert.equal(result.filter(row => row.type === 'finish').length, 1)
  assert.deepEqual(result.find(row => row.type === 'configuration').receipt, receipt())
  await host.close()
})

test('application-specific optional selection is mapped without fictional defaults', async () => {
  const p = await load('protocol.mjs')
  if (kaku) {
    const plan = p.configurationPlan({ action: 'connect', roles: { simple: 'group/simple', deep: 'provider/deep' } })
    assert.equal(plan.set.model, 'group/simple')
    assert.equal(plan.set.chat_model, 'provider/deep')
    assert.equal(plan.set.memory_curator_model, undefined)
    assert.deepEqual(plan.restoreWhenOmitted, ['memory_curator_model'])
    assert.deepEqual(plan.remove, ['fast_model'])
  } else if (vetta) {
    const plan = p.configurationPlan({ action: 'connect', models: [{ id: 'unknown' }], decisionModels: [{ id: 'unknown', group: true }, { id: 'ignored', group: false }, { id: 'auto/new', group: true }] })
    const entries = plan.set['providers.ofm'].models
    assert.equal(entries.length, 2)
    assert.deepEqual(entries[0], { id: 'unknown', name: 'unknown', input: ['text'], reasoning: false })
    assert.equal(entries[1].id, 'auto/new')
    assert.equal(entries[0].cost, undefined)
  } else {
    const plan = p.configurationPlan({ action: 'connect', models: [{ id: 'unknown' }] })
    assert.equal(plan.profileSelection.ids, null)
    assert.equal(plan.profileSelection.registeredOnly, true)
    assert.equal(plan.group.models[0].toolCalling, false)
    assert.equal(plan.group.models[0].vision, false)
    assert.equal(plan.group.models[0].contextWindow, undefined)
    assert.equal(plan.group.models[0].maxOutputTokens, undefined)
    assert.deepEqual(plan.set, {})
  }
})

test('nested role/catalog/profile injection and duplicate selections are refused', async () => {
  const p = await load('protocol.mjs')
  const invalid = kaku ? [
    { action: 'connect', roles: { simple: 'a', deep: 'b', url: 'PRIVATE' } },
    { action: 'connect', roles: { simple: 'a//b', deep: 'b' } },
    { action: 'connect', roles: { simple: '../x', deep: 'b' } },
    { action: 'connect', roles: { simple: 'a', deep: 'b', memory: '' } },
  ] : [
    { ...input, models: [{ id: 'm', apiKey: 'PRIVATE' }] },
    { ...input, models: [{ id: 'm' }, { id: 'm' }] },
    { ...input, models: [{ id: 'm', efforts: ['low', 'low'] }] },
    { ...input, models: [{ id: 'm', context: -1 }] },
    ...(vetta ? [{ ...input, models: [{ id: 'm', pricing: { prompt: 'unknown' } }] }] : [{ ...input, profileIds: ['default', '../x'] }, { ...input, profileIds: [] }, { ...input, profileIds: ['default', 'default'] }, { ...input, selectedModel: 'not-in-catalog' }]),
  ]
  for (const value of invalid) assert.throws(() => p.configurationPlan(value, { accountRef }), code(prefix + '_INPUT_INVALID'))
})

test('catalog token and price conversions preserve only known supplied metadata', async () => {
  const p = await load('protocol.mjs')
  if (kaku) {
    assert.equal(p.configurationPlan({ action: 'connect', roles: { simple: 'a', deep: 'b' } }).set.auth_type, 'api_key')
    assert.throws(() => p.configurationPlan({ action: 'connect', roles: { simple: 'a', deep: 'b' }, models: [] }), code(prefix + '_INPUT_INVALID'))
  } else {
    const plan = p.configurationPlan({ action: 'connect', models: [{ id: 'small', context: 100, output: 999, efforts: ['none', 'off'], pricing: { prompt: 0, completion: 0, input_cache_read: 0.000003 } }] })
    const model = vetta ? plan.set['providers.ofm'].models[0] : plan.group.models[0]
    assert.equal(vetta ? model.maxTokens : model.maxOutputTokens, 100)
    assert.equal(model.reasoningLevels, undefined)
    if (vetta) assert.deepEqual(model.cost, { input: 0, output: 0, cacheRead: 3 })
    else assert.equal(model.supportsReasoningEffort, undefined)
  }
})

test('build inventories and exact locked source evidence match physical files', async () => {
  const manifest = read('ofm-plugin.json'), build = read('ofm-build.json'), source = read('source.json')
  const actual = fs.readdirSync(root, { recursive: true, withFileTypes: true }).filter(row => row.isFile()).map(row => path.relative(root, path.join(row.parentPath ?? row.path, row.name)).split(path.sep).join('/')).sort()
  assert.deepEqual([...build.files].sort(), actual)
  assert.deepEqual([...manifest.files].sort(), actual)
  assert.ok(build.files.includes('tests/contract.test.mjs'))
  assert.deepEqual(build.licenseFiles, ['LICENSE'])
  assert.deepEqual(build.noticeFiles, ['NOTICE.md'])
  assert.equal(source.upstream.package, kaku ? 'magpie-agent-kaku' : vetta ? 'magpie-vetta' : 'magpie-plugin-pink')
  assert.equal(source.upstream.version, vetta ? '0.2.1' : '0.1.1')
  assert.equal(source.upstream.shasum, kaku ? 'f92834e129763e64a078d223f982b886217783a1' : vetta ? '608dbaacc850e44034e1ece7400e2fd1076cbec8' : '97b8cc95220a819cbbc853bf24a018756b4009fe')
  assert.equal(source.upstream.verification.sha512, true)
  assert.equal(source.upstream.verification.shasum, true)
  assert.equal(source.acceptance.realUpstream, 'NOT_RUN')
  assert.ok(source.gaps.includes('上游仅含外部应用配置接入逻辑，无会话协议；实际配置写入需宿主提供原生配置端口'))
  for (const name of ['main.mjs', 'protocol.mjs', 'common.mjs', 'mapping.mjs', 'host.mjs']) {
    const text = fs.readFileSync(path.join(root, name), 'utf8')
    assert.doesNotMatch(text, /\b(?:Buffer|process|fetch|crypto|setInterval|atob|btoa|require|eval|Function)\b/)
    assert.doesNotMatch(text, /node:|import\s*\(/)
  }
})

test('realistic VM globals execute factory, plan, receipts, native adapter and cancellation', () => {
  const child = spawnSync(process.execPath, ['--experimental-vm-modules', path.join(root, 'tests/sandbox-runner.mjs')], { encoding: 'utf8', timeout: 15000 })
  assert.equal(child.status, 0, child.stdout + child.stderr)
  assert.match(child.stdout, /SANDBOX_EXECUTION_OK/)
})
