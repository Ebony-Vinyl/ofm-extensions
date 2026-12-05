import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import vm from 'node:vm'
import { fileURLToPath } from 'node:url'

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)))
const ID = path.basename(root)
const sandbox = { setTimeout, clearTimeout, TextEncoder, TextDecoder, AbortController, URL, URLSearchParams, structuredClone, console: Object.freeze({ log() {}, warn() {}, error() {} }) }
const context = vm.createContext(sandbox, { codeGeneration: { strings: false, wasm: false } })
const modules = new Map()
const moduleFor = name => {
  if (modules.has(name)) return modules.get(name)
  const module = new vm.SourceTextModule(fs.readFileSync(path.join(root, name), 'utf8'), { context, identifier: name, importModuleDynamically() { throw new Error('DYNAMIC_IMPORT_DENIED') } })
  modules.set(name, module); return module
}
const entry = moduleFor('main.mjs')
await entry.link((specifier, ref) => {
  if (!specifier.startsWith('./')) throw new Error('HOST_IMPORT_DENIED')
  return moduleFor(path.posix.normalize(path.posix.join(path.posix.dirname(ref.identifier), specifier)))
})
await entry.evaluate()
const plugin = await entry.namespace.createPlugin({ contract: 'ofm-native-mechanism/1', packageId: ID, version: '0.1.0' })
const accountRef = { packageId: ID, providerId: ID, accountId: 'vm-account' }
const modelId = { muse: 'muse-spark-1.1', junie: 'junie-lite', lobsterai: 'deepseek-flash' }[ID]
const request = { requestId: 'vm-request', accountRef, kind: 'chat', modelId: `${ID}/${modelId}`, input: { messages: [{ role: 'user', content: '你好' }] } }
const plan = plugin.providers[ID]['request.prepare'](request, { accountRef, credentialRef: { id: 'vm-vault', revision: 1 } })
assert.equal(plan.body.stream, true)
assert.equal(plan.url, { muse: 'https://api.meta.ai/v1/responses', junie: 'https://ingrazzio-cloud-prod.labs.jb.gg/v1/responses', lobsterai: 'https://lobsterai-server.youdao.com/api/proxy/v1/chat/completions' }[ID])
const protocol = modules.get('protocol.mjs').namespace
const frame = value => `data: ${JSON.stringify(value)}\n\n`
const source = text => (async function* () { const bytes = new TextEncoder().encode(text); for (let i = 0; i < bytes.length; i++) yield bytes.slice(i, i + 1) })()
const text = ID === 'lobsterai' ? { choices: [{ delta: { content: '你好' } }] } : { type: 'response.output_text.delta', delta: '你好' }
const finish = ID === 'lobsterai' ? { choices: [{ delta: {}, finish_reason: 'stop' }] } : { type: 'response.completed', response: { status: 'completed' } }
const collect = async iterable => { const events = []; for await (const row of iterable) events.push(row); return events }
const normal = await collect(protocol.responseEvents(source(frame(text) + frame(finish)), { request }))
assert.equal(normal.find(row => row.type === 'text').payload.text, '你好'); assert.equal(normal.at(-1).type, 'finish')
const failure = await collect(protocol.responseEvents(source(frame({ type: 'error', error: { status: 401 } })), { request }))
assert.equal(failure.at(-1).type, 'error'); assert.equal(failure.some(row => row.type === 'finish'), false)
const controller = new AbortController(); controller.abort()
const cancelled = await collect(protocol.responseEvents(source(''), { request, signal: controller.signal }))
assert.equal(cancelled.at(-1).type, 'cancelled')
if (modules.has('codec.mjs')) {
  assert.equal(modules.get('codec.mjs').namespace.sha256('abc'), 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad')
}
console.log('VM_EXECUTION_OK')
