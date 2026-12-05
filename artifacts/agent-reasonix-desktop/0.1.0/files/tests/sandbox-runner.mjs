import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import vm from 'node:vm'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('../', import.meta.url))
const id = path.basename(root.replace(/[\\/]$/, '')), agentId = id.slice(6)
const sandbox = vm.createContext({ setTimeout, clearTimeout, TextEncoder, TextDecoder, AbortController, URL, URLSearchParams, structuredClone, console: Object.freeze({ log() {}, warn() {}, error() {} }) }, { codeGeneration: { strings: false, wasm: false } })
const modules = new Map()
function moduleFor(name) {
  if (modules.has(name)) return modules.get(name)
  assert.ok(['main.mjs', 'protocol.mjs', 'target.mjs', 'host.mjs'].includes(name))
  const module = new vm.SourceTextModule(fs.readFileSync(path.join(root, name), 'utf8'), { context: sandbox, identifier: name, importModuleDynamically() { throw new Error('DYNAMIC_IMPORT_DENIED') } })
  modules.set(name, module)
  return module
}
async function linked(name) {
  const module = moduleFor(name)
  if (module.status === 'unlinked') await module.link((specifier, ref) => {
    assert.ok(specifier.startsWith('./'))
    return moduleFor(path.posix.normalize(path.posix.join(path.posix.dirname(ref.identifier), specifier)))
  })
  if (module.status === 'linked') await module.evaluate()
  return module.namespace
}
const entry = await linked('main.mjs'), p = modules.get('protocol.mjs').namespace
const accountRef = { packageId: 'gateway', providerId: 'gateway', accountId: 'a-1' }
const context = { accountRef, gateway: { baseUrl: 'http://127.0.0.1:4321/v1', credentialRef: 'vault:test' } }
const input = { action: 'connect', requestId: 'r-1', selectedModel: 'vendor/model', accountRef }
const plugin = await entry.createPlugin({ packageId: id, version: '0.1.0', contract: 'ofm-native-mechanism/1' })
assert.equal(Object.keys(plugin.agents)[0], agentId)
const request = p.prepareRequest(input, context)
assert.equal(request.url, 'ofm-host://' + agentId + '/configuration')
assert.ok(request.body.changes.length > 0)
const output = await plugin.agents[agentId].onEvent({ eventId: 'e', sessionId: 's', type: 'session-start', occurredAt: 1, accountRef, payload: { input } }, { accountRef })
assert.equal(output.status, 'host-required')
assert.equal(output.plan.targetId, agentId)
const receipt = { action: 'connect', state: 'connected', revision: 'rev-1', changed: true }
async function collect(source) { const rows = []; for await (const row of source) rows.push(row); return rows }
const rows = await collect(p.responseEvents([{ type: 'receipt', receipt }, { type: 'finish' }]))
assert.equal(rows[1].receipt.revision, 'rev-1')
assert.equal(rows.at(-1).type, 'finish')
const failed = await collect(p.responseEvents([]))
assert.equal(failed.at(-1).type, 'error')
const cancelled = await collect(p.responseEvents([], { signal: AbortSignal.abort() }))
assert.equal(cancelled.at(-1).type, 'cancelled')
assert.throws(() => p.prepareRequest(input, { ...context, signal: AbortSignal.abort() }), error => error.code === 'CANCELLED')
assert.throws(() => p.prepareRequest({ ...input, accountRef: { ...accountRef, accountId: 'other' } }, context), error => error.code.endsWith('_ACCOUNT_SCOPE'))
const hostModule = await linked('host.mjs')
const host = Object.values(hostModule).find(value => typeof value === 'function')({ authorize: async () => true, configuration: { execute: async () => receipt } })
assert.equal((await host.services.run(input, context)).state, 'connected')
await host.close()
console.log('SANDBOX_EXECUTION_OK ' + id)
