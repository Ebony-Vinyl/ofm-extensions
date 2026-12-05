// Executed only in a separate Node child from a temporary script file.
import fs from 'node:fs'
import vm from 'node:vm'
import assert from 'node:assert/strict'
import { MessageChannel } from 'node:worker_threads'
const root = new URL(process.argv[2]), manifest = JSON.parse(fs.readFileSync(new URL('ofm-plugin.json', root), 'utf8'))
const fixture = await import(new URL('tests/fixtures.mjs', root)), { createHostServices } = await import(new URL('host.mjs', root))
class Element {
  constructor(tag = 'div') { this.tag = tag; this.children = []; this.handlers = {}; this.value = ''; this.textContent = ''; this.checked = false; this.disabled = false; this.attributes = {} }
  append(...values) { this.children.push(...values); if (this.tag === 'select' && !this.value && this.children[0]) this.value = this.children[0].value }
  replaceChildren(...values) { this.children = []; this.append(...values) }
  addEventListener(type, callback) { (this.handlers[type] ??= []).push(callback) }
  async fire(type) { for (const callback of this.handlers[type] ?? []) await callback({ target: this }) }
  setAttribute(key, value) { this.attributes[key] = value }
  get options() { return this.children }
  get selectedOptions() { return this.children.filter(option => option.selected) }
  focus() {} select() {} click() {}
  getContext() { return { fillRect() {}, fillText() {} } }
  toDataURL() { return 'data:image/png;base64,iVBORw0KGgo=' }
}
const nodes = new Map(), html = fs.readFileSync(new URL('page/index.html', root), 'utf8')
for (const match of html.matchAll(/<([a-z]+)\b([^>]*\bid="([^"]+)"[^>]*)>/g)) {
  const element = new Element(match[1]); element.value = /\bvalue="([^"]*)"/.exec(match[2])?.[1] ?? ''; element.checked = /\bchecked\b/.test(match[2]); element.disabled = /\bdisabled\b/.test(match[2]); nodes.set(match[3], element)
}
for (const match of html.matchAll(/<select\b[^>]*id="([^"]+)"[^>]*>([\s\S]*?)<\/select>/g)) {
  const select = nodes.get(match[1])
  for (const row of match[2].matchAll(/<option\b([^>]*)>([^<]*)<\/option>/g)) { const option = new Element('option'); option.value = /value="([^"]*)"/.exec(row[1])?.[1] ?? row[2]; option.textContent = row[2]; option.selected = /\bselected\b/.test(row[1]); select.append(option); if (option.selected) select.value = option.value }
}
const $ = id => { assert.ok(nodes.has(id), 'unknown DOM id ' + id); return nodes.get(id) }
const document = { hidden: false, getElementById: $, createElement: tag => new Element(tag) }, handlers = {}, sent = [], parent = { postMessage(value) { sent.push(value) } }
const window = { parent, confirm() { return true }, addEventListener(type, callback) { (handlers[type] ??= []).push(callback) } }
const context = vm.createContext({ window, document, TextEncoder, TextDecoder, URL, Blob, AbortController, structuredClone, setTimeout, clearTimeout, console: { log() {}, warn() {}, error() {} } }, { codeGeneration: { strings: false, wasm: false } })
const modules = new Map()
function moduleFor(url) {
  if (modules.has(url.href)) return modules.get(url.href)
  const module = new vm.SourceTextModule(fs.readFileSync(url, 'utf8'), { context, identifier: url.href, importModuleDynamically() { throw new Error('DYNAMIC_IMPORT_DENIED') } }); modules.set(url.href, module); return module
}
const entry = moduleFor(new URL('page/page.mjs', root))
await entry.link((specifier, ref) => { assert.match(specifier, /^\.\.?\//); return moduleFor(new URL(specifier, ref.identifier)) }); await entry.evaluate()
assert.deepEqual(JSON.parse(JSON.stringify(sent)), [{ type: 'ofm:page:ready', packageId: manifest.id, pageId: manifest.contributes.pages[0].id }])
const pair = new MessageChannel(), host = createHostServices(fixture.ports()), calls = []
pair.port1.on('message', async message => {
  calls.push(message)
  try { pair.port1.postMessage({ id: message.id, result: await host.services.pages.rpc({ pageId: manifest.contributes.pages[0].id, method: message.method, input: message.input }, { owner: true }) }) }
  catch { pair.port1.postMessage({ id: message.id, error: { code: 'HOST_REJECTED' } }) }
})
async function until(predicate) { for (let count = 0; count < 300; count++) { if (predicate()) return; await new Promise(resolve => setTimeout(resolve, 5)) }; throw new Error('page state did not settle: ' + $('status').textContent) }
try {
  for (const callback of handlers.message) callback({ source: {}, data: { type: 'ofm:page:connect' }, ports: [pair.port2] })
  assert.equal(calls.length, 0)
  for (const callback of handlers.message) callback({ source: parent, data: { type: 'ofm:page:connect' }, ports: [pair.port2] })
  if (manifest.id === 'page-amp-usage') { await until(() => $('buckets').children.length > 0); assert.equal($('metrics').children.length, 4); $('auto').value = '0'; await $('auto').fire('change') }
  if (manifest.id === 'page-day-card') { $('date').value = '2026-11-29'; await until(() => $('accessible').children.length > 0); assert.match($('receipt').attributes['aria-label'], /UNKNOWN IS NOT ZERO/); assert.ok($('receipt').height >= 1000) }
  if (manifest.id === 'page-feishu-sidebar') { await until(() => !$('generate').disabled); $('address').value = 'https://ofm.example.test'; await $('generate').fire('click'); assert.match($('link').value, /^https:\/\/applink\.feishu\.cn\//); $('address').value = 'javascript:alert(1)'; await $('generate').fire('click'); assert.equal($('link').value, '') }
  if (manifest.id === 'page-fingerprint') {
    await until(() => $('models').children.length === 2); $('models').children[0].selected = true; $('consent').checked = true; await $('run').fire('click')
    assert.ok($('results').children.length > 0); assert.equal(calls.filter(call => call.method === 'bank.refresh').length, 0)
  }
  if (manifest.id === 'page-chat') {
    await until(() => $('status').textContent.includes('已连接原生')); $('prompt').value = 'hello'; await $('send').fire('click'); assert.equal($('messages').children.length, 2); assert.match($('status').textContent, /回答完成并已保存/)
    assert.ok(calls.some(call => call.method === 'conversations.save')); assert.equal($('messages').children[1].children[1].textContent, 'answer')
  }
  if (manifest.id === 'page-agent-office') { await until(() => $('office').children.length === 5); assert.match($('privacy').textContent, /文本关闭/); const worker = $('office').children[0].children.find(node => node.tag === 'button'); assert.ok(worker); await worker.fire('click'); assert.ok($('detail').children.length > 0) }
  assert.ok(calls.length > 0)
  for (const callback of handlers.pagehide ?? []) callback()
  console.log('PAGE_UI_PASS ' + manifest.id)
} finally { for (const callback of handlers.pagehide ?? []) callback(); pair.port1.close(); pair.port2.close(); await host.close() }
