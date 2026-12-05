import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import vm from 'node:vm'
import { fileURLToPath } from 'node:url'

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)))
const manifest = JSON.parse(fs.readFileSync(path.join(root, 'ofm-plugin.json'), 'utf8'))
const sandbox = vm.createContext({ setTimeout, clearTimeout, TextEncoder, TextDecoder, AbortController, URL, URLSearchParams, structuredClone,
  console: Object.freeze({ log() {}, warn() {}, error() {} }) }, { codeGeneration: { strings: false, wasm: false } })
const modules = new Map()
function moduleFor(name) {
  if (modules.has(name)) return modules.get(name)
  if (name.startsWith('../') || path.isAbsolute(name)) throw new Error('HOST_IMPORT_DENIED')
  const module = new vm.SourceTextModule(fs.readFileSync(path.join(root, name), 'utf8'), { context: sandbox, identifier: name,
    importModuleDynamically() { throw new Error('DYNAMIC_IMPORT_DENIED') } })
  modules.set(name, module); return module
}
const entry = moduleFor('main.mjs')
await entry.link((specifier, ref) => {
  if (!specifier.startsWith('./') && !specifier.startsWith('../')) throw new Error('HOST_IMPORT_DENIED')
  return moduleFor(path.posix.normalize(path.posix.join(path.posix.dirname(ref.identifier), specifier)))
})
await entry.evaluate()
const plugin = await entry.namespace.createPlugin({ packageId: manifest.id, version: manifest.version, contract: 'ofm-native-mechanism/1' })
const protocol = modules.get('protocol.mjs').namespace
const credentialRef = { id: 'fixture-credential', revision: 1 }
for (const descriptor of manifest.contributes.providers) {
  const accountRef = { packageId: manifest.id, providerId: descriptor.id, accountId: 'fixture-vm' }
  const request = { requestId: 'fixture-vm', kind: 'chat', accountRef, modelId: descriptor.models[0].id,
    input: { messages: [{ role: 'user', content: '你好' }] }, extensions: { ofmCredentialRef: credentialRef } }
  const plan = plugin.providers[descriptor.id]['request.prepare'](request, { accountRef })
  assert.ok(manifest.permissions.network.includes(new URL(plan.url).origin)); assert.equal(plan.method, 'POST')
  const controller = new AbortController(); controller.abort()
  assert.throws(() => plugin.providers[descriptor.id]['request.prepare'](request, { accountRef, signal: controller.signal }))
  await assert.rejects(async () => { for await (const event of protocol.responseEvents([], { accountRef, signal: controller.signal })) void event })
}
const accountRef = { packageId: manifest.id, providerId: manifest.contributes.providers[0].id, accountId: 'fixture-vm' }
const collect = async source => { const result = []; for await (const value of source) result.push(value); return result }
function crc(bytes) { let state = 0xffffffff; for (const byte of bytes) { state ^= byte; for (let bit = 0; bit < 8; bit++) state = state & 1 ? (state >>> 1) ^ 0xedb88320 : state >>> 1 } return (state ^ 0xffffffff) >>> 0 }
function awsFrame(type, payload, messageType = 'event') {
  const headers = Buffer.concat(Object.entries({ ':message-type': messageType, ':event-type': type }).map(([key, value]) => {
    const a = Buffer.from(key), b = Buffer.from(value), size = Buffer.alloc(2); size.writeUInt16BE(b.length)
    return Buffer.concat([Buffer.from([a.length]), a, Buffer.from([7]), size, b])
  }))
  const body = Buffer.from(JSON.stringify(payload)), bytes = Buffer.alloc(16 + headers.length + body.length)
  bytes.writeUInt32BE(bytes.length); bytes.writeUInt32BE(headers.length, 4); bytes.writeUInt32BE(crc(bytes.subarray(0, 8)), 8)
  headers.copy(bytes, 12); body.copy(bytes, 12 + headers.length); bytes.writeUInt32BE(crc(bytes.subarray(0, -4)), bytes.length - 4); return bytes
}
const bedrock = manifest.id === 'aws-bedrock-sso'
const healthy = bedrock ? Buffer.concat([awsFrame('messageStart', { role: 'assistant' }), awsFrame('contentBlockDelta', { contentBlockIndex: 0, delta: { text: '你好' } }), awsFrame('contentBlockStop', { contentBlockIndex: 0 }), awsFrame('messageStop', { stopReason: 'end_turn' })])
  : new TextEncoder().encode('data: {"choices":[{"delta":{"content":"你好"},"finish_reason":null}]}\n\ndata: {"choices":[{"delta":{},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n')
const events = await collect(protocol.responseEvents([healthy], { accountRef }))
assert.equal(events[0].payload.text, '你好'); assert.equal(events.at(-1).type, 'finish')
const errorBytes = bedrock ? awsFrame('AccessDeniedException', {}, 'exception') : new TextEncoder().encode('data: {"error":{"code":"401"}}\n\n')
assert.equal((await collect(protocol.responseEvents([errorBytes], { accountRef })))[0].type, 'error')
if (modules.has('codec.mjs')) {
  const codec = modules.get('codec.mjs').namespace
  assert.equal(codec.sha256('abc'), 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad')
  assert.equal(codec.hex(codec.hmacSha256('Jefe', 'what do ya want for nothing?')), '5bdcc146bf60754e6a042426089575c75a003f089d2739839dec58b964ec3843')
}
console.log('VM_EXECUTION_OK')
