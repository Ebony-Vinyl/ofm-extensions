import fs from 'node:fs'
import path from 'node:path'
import vm from 'node:vm'
import assert from 'node:assert/strict'
import { fileURLToPath } from 'node:url'
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const sandbox = vm.createContext({ setTimeout, clearTimeout, TextEncoder, TextDecoder, AbortController, URL, URLSearchParams, structuredClone,
  console: Object.freeze({ log() {}, warn() {}, error() {} }) }, { codeGeneration: { strings: false, wasm: false } })
const modules = new Map()
function moduleFor(name) {
  if (modules.has(name)) return modules.get(name)
  const value = new vm.SourceTextModule(fs.readFileSync(path.join(root, name), 'utf8'), {
    context: sandbox, identifier: name, importModuleDynamically() { throw new Error('DYNAMIC_IMPORT_DENIED') }
  })
  modules.set(name, value); return value
}
async function evaluate(name) {
  const entry = moduleFor(name)
  if (entry.status === 'unlinked') await entry.link((spec, ref) => {
    if (!spec.startsWith('./') && !spec.startsWith('../')) throw new Error('HOST_IMPORT_DENIED')
    return moduleFor(path.posix.normalize(path.posix.join(path.posix.dirname(ref.identifier), spec)))
  })
  if (entry.status === 'linked') await entry.evaluate()
  return entry.namespace
}
const main = await evaluate('main.mjs'), p = await evaluate('protocol.mjs'), h = await evaluate('host.mjs')
const plugin = await main.createPlugin({ contract: 'ofm-native-mechanism/1', packageId: 'page-dafeiyu', version: '0.1.0' })
assert.ok(plugin.pages.dafeiyu['guide.read'])
assert.equal(p.prepareRequest('guide.read', {}, { owner: true }).pageId, 'dafeiyu')
const host = h.createDafeiyuHostServices({ settings: { async read() { return { revision: 0, value: null } }, async compareAndSwap() { return { revision: 1 } } } })
assert.equal((await host.services.pages.rpc({ pageId: 'dafeiyu', method: 'preferences.load', input: {} }, { owner: true })).revision, 0)
assert.equal((await host.services.pages.rpc({ pageId: 'dafeiyu', method: 'guide.read', input: {} }, { owner: true })).usage.used, null)
const raw = new TextEncoder().encode('{"type":"result","value":{"title":"鱼"}}')
async function* events() { yield raw; yield { type: 'finish' } }
const result = []; for await (const event of p.responseEvents(events())) result.push(event)
assert.equal(result[0].value.title, '鱼'); assert.equal(result.at(-1).type, 'finish')
const controller = new AbortController(); controller.abort()
await assert.rejects(host.services.pages.rpc({ pageId: 'dafeiyu', method: 'guide.read', input: {} }, { owner: true, signal: controller.signal }), /CANCELLED/)
await host.close()
console.log('SANDBOX_PASS')
