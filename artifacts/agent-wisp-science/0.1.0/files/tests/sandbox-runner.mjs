import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import vm from 'node:vm'
import { fileURLToPath } from 'node:url'

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)))
const manifest = JSON.parse(fs.readFileSync(path.join(root, 'ofm-plugin.json'), 'utf8'))
const context = vm.createContext({ setTimeout, clearTimeout, TextEncoder, TextDecoder, AbortController, URL, URLSearchParams, structuredClone, console: Object.freeze({ log() {}, warn() {}, error() {} }) }, { codeGeneration: { strings: false, wasm: false } })
const modules = new Map()
function moduleFor(name) {
  assert.ok(manifest.files.includes(name))
  if (!modules.has(name)) modules.set(name, new vm.SourceTextModule(fs.readFileSync(path.join(root, name), 'utf8'), { context, identifier: name, importModuleDynamically() { throw Error('DYNAMIC_IMPORT_DENIED') } }))
  return modules.get(name)
}
const linker = (specifier, referring) => {
  assert.ok(specifier.startsWith('./') || specifier.startsWith('../'))
  const relative = path.posix.normalize(path.posix.join(path.posix.dirname(referring.identifier), specifier))
  assert.ok(!relative.startsWith('../'))
  return moduleFor(relative)
}
const entry = moduleFor('main.mjs')
await entry.link(linker); await entry.evaluate()
const p = moduleFor('protocol.mjs').namespace
const accountRef = { packageId: 'gateway-owner', providerId: 'gateway', accountId: 'sandbox' }
const identity = { packageId: manifest.id, version: manifest.version, contract: 'ofm-native-mechanism/1' }
const plugin = await entry.namespace.createPlugin(identity)
const input = { requestId: 'sandbox-1', action: 'connect', model: { id: 'model/科学', context: 128000, output: 10000, efforts: ['high', 'medium'] } }
const event = { type: 'session-start', sessionId: 'sandbox-session', accountRef, payload: { input } }
const observed = await plugin.agents[p.AGENT_ID].onEvent(event, { accountRef })
assert.equal(observed.status, 'host-required'); assert.equal(observed.applied, false)
assert.equal(observed.modelInfo.context, 128000)
const gateway = { baseUrl: 'http://localhost:4321/v1', credentialRef: 'vault:sandbox' }
const request = p.prepareRequest(input, { accountRef, gateway })
assert.equal(request.url, `ofm-host://${p.AGENT_ID}/configuration`)
assert.equal(request.body.set.model, 'model/科学'); assert.equal(request.body.set.apiKey, undefined)
const bytes = new TextEncoder().encode(JSON.stringify({ type: 'finish', action: 'connect', revision: 'revision-1' }) + '\n')
const events = await Array.fromAsync(p.responseEvents([bytes.slice(0, 7), bytes.slice(7)]))
assert.equal(events.at(-1).type, 'finish'); assert.equal(events.at(-1).revision, 'revision-1')
const abort = new AbortController(); abort.abort()
const cancelled = await Array.fromAsync(p.responseEvents([], { signal: abort.signal }))
assert.equal(cancelled.at(-1).type, 'cancelled'); assert.equal(cancelled.some(row => row.type === 'finish'), false)
await assert.rejects(plugin.agents[p.AGENT_ID].onEvent(event, { accountRef, signal: abort.signal }), /CANCELLED/)
assert.throws(() => p.prepareRequest({ ...input, headers: {} }, { accountRef, gateway }), /INPUT_INVALID/)
const hostModule = moduleFor('host.mjs'); await hostModule.link(linker); await hostModule.evaluate()
const factory = Object.entries(hostModule.namespace).find(([name]) => /^create.*HostServices$/.test(name))[1]
const host = factory({ authorize: async () => true, configuration: { gateway: async () => gateway, apply: async (request, options) => {
  assert.equal(options.credentialBindings[0].secret, 'gatewayKey')
  return { action: request.body.action, revision: 'host-revision' }
} } })
assert.equal((await host.services.run(input, { accountRef })).revision, 'host-revision')
await host.close()
console.log('SANDBOX_PASS ' + manifest.id)
