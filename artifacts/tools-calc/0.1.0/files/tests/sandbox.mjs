import vm from 'node:vm'
import fs from 'node:fs'
import path from 'node:path'
import assert from 'node:assert/strict'
import { fileURLToPath } from 'node:url'
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const sandbox = vm.createContext({ setTimeout, clearTimeout, TextEncoder, TextDecoder, AbortController, URL, URLSearchParams, structuredClone, console: Object.freeze({ log() {}, warn() {}, error() {} }) }, { codeGeneration: { strings: false, wasm: false } })
const cache = new Map()
function moduleFor(name) {
  assert.ok(!name.startsWith('../') && !path.isAbsolute(name))
  if (!cache.has(name)) cache.set(name, new vm.SourceTextModule(fs.readFileSync(path.join(root, name), 'utf8'), { identifier: name, context: sandbox, importModuleDynamically() { throw new Error('DYNAMIC_IMPORT_DENIED') } }))
  return cache.get(name)
}
const entry = moduleFor('main.mjs')
await entry.link((specifier, ref) => { assert.ok(specifier.startsWith('./')); return moduleFor(path.posix.join(path.posix.dirname(ref.identifier), specifier)) })
await entry.evaluate()
for (const name of ['Buffer','process','fetch','crypto','setInterval','atob','btoa']) assert.equal(vm.runInContext(`typeof ${name}`, sandbox), 'undefined')
const plugin = await entry.namespace.createPlugin({ packageId: 'tools-calc', version: '0.1.0', contract: 'ofm-native-mechanism/1' })
const accountRef = { packageId: 'tools-calc', providerId: 'calc', accountId: 'vm-account' }, context = { accountRef, requestId: 'vm-request', signal: new AbortController().signal }
const request = { requestId: 'vm-request', kind: 'tool', accountRef, input: { toolId: 'eval', input: { expression: '0.1+0.2' } } }
assert.equal(plugin.providers.calc['request.prepare'](request, context).transport, 'local')
assert.equal((await plugin.tools.eval.call({ input: { expression: '2^64' } }, {})).exact, '18446744073709551616')
assert.equal((await plugin.tools.convert.call({ input: { value: '1', from: 'in', to: 'cm' } }, {})).decimal, '2.54')
assert.equal((await plugin.tools.date.call({ input: { date: '2024-01-31', add: '1mo' } }, {})).iso, '2024-02-29T00:00:00.000Z')
const events = []
for await (const event of plugin.providers.calc['request.execute'](request, context)) events.push(event)
assert.deepEqual(events.map(e => e.type), ['start','tool-result','finish'])
const errors = []
for await (const event of plugin.providers.calc['request.execute']({ ...request, input: { toolId: 'eval', input: { expression: '1/0' } } }, context)) errors.push(event)
assert.deepEqual(errors.map(e => e.type), ['start','error'])
const controller = new AbortController(); controller.abort()
await assert.rejects(plugin.tools.eval.call({ input: { expression: '1' } }, { signal: controller.signal }), { code: 'CANCELLED' })
console.log('CALC_VM_PASS')
