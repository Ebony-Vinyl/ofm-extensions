import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import vm from 'node:vm'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('../', import.meta.url))
const id = path.basename(root.replace(/[\\/]$/, ''))
const agentId = id === 'agent-aider' ? 'aider' : 'type4me'
const prefix = agentId === 'aider' ? 'AIDER' : 'TYPE4ME'
const context = vm.createContext({
  setTimeout, clearTimeout, TextEncoder, TextDecoder, AbortController,
  URL, URLSearchParams, structuredClone,
  console: Object.freeze({ log() {}, warn() {}, error() {} }),
}, { codeGeneration: { strings: false, wasm: false } })
const modules = new Map()
function moduleFor(name) {
  if (!['main.mjs', 'protocol.mjs', 'host.mjs'].includes(name)) throw new Error('HOST_IMPORT_DENIED')
  if (modules.has(name)) return modules.get(name)
  const module = new vm.SourceTextModule(fs.readFileSync(path.join(root, name), 'utf8'), {
    context, identifier: name,
    importModuleDynamically() { throw new Error('DYNAMIC_IMPORT_DENIED') },
  })
  modules.set(name, module)
  return module
}
const link = (specifier, reference) => {
  if (!specifier.startsWith('./')) throw new Error('HOST_IMPORT_DENIED')
  return moduleFor(path.posix.normalize(path.posix.join(path.posix.dirname(reference.identifier), specifier)))
}
const entry = moduleFor('main.mjs')
await entry.link(link); await entry.evaluate()
const plugin = await entry.namespace.createPlugin({ packageId: id, version: '0.1.0', contract: 'ofm-native-mechanism/1' })
assert.deepEqual(Object.keys(plugin.agents), [agentId])
const p = moduleFor('protocol.mjs').namespace
const accountRef = { packageId: 'gateway', providerId: 'gateway', accountId: 'one' }
const scoped = { accountRef, gateway: { baseUrl: 'http://127.0.0.1:4321/v1', credentialRef: 'vault:gateway' } }
const input = { requestId: 'r1', action: 'connect', selectedModel: 'provider/model', accountRef }
const plan = p.prepareRequest(input, scoped)
assert.equal(plan.body.set.model, agentId === 'aider' ? 'openai/provider/model' : 'provider/model')
const result = await plugin.agents[agentId].onEvent({ type: 'session-start', sessionId: 's1', payload: { input }, accountRef }, scoped)
assert.equal(result.status, 'host-required')
assert.equal(result.applied, false)
const receipt = { action: 'connect', state: 'connected', revision: 'r2', changed: true }
const collect = async stream => { const items = []; for await (const item of stream) items.push(item); return items }
const parsed = await collect(p.responseEvents([{ type: 'receipt', receipt }, { type: 'finish' }]))
assert.equal(parsed.at(-1).type, 'finish')
assert.equal(parsed[1].receipt.revision, 'r2')
const failed = await collect(p.responseEvents([]))
assert.equal(failed.at(-1).error.code, prefix + '_RESPONSE_INCOMPLETE')
const cancelled = await collect(p.responseEvents([], { signal: AbortSignal.abort() }))
assert.equal(cancelled.at(-1).type, 'cancelled')
assert.throws(() => p.prepareRequest(input, { ...scoped, signal: AbortSignal.abort() }), { code: 'CANCELLED' })
const hostModule = moduleFor('host.mjs')
await hostModule.link(link); await hostModule.evaluate()
const factory = hostModule.namespace[agentId === 'aider' ? 'createAiderHostServices' : 'createType4MeHostServices']
let calls = 0
const host = factory({
  authorize: async () => true,
  configuration: { execute: async (request, options) => {
    assert.equal(request.body.set.model, plan.body.set.model)
    assert.equal(options.credentialBindings[0].secret, 'gatewayKey')
    calls++; return receipt
  } },
})
assert.equal((await host.services.run(input, scoped)).state, 'connected')
assert.equal(calls, 1)
await host.close()
assert.equal(p.usageOf().used, null)
console.log('SANDBOX_EXECUTION_OK ' + id)
