import test from 'node:test'
import strictAssert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { spawnSync } from 'node:child_process'
import { MessageChannel } from 'node:worker_threads'
import { assertContract } from '../../../sdk/index.mjs'

let assertions = 0
const assert = new Proxy(strictAssert, { get(target, key) {
  const value = target[key]
  return typeof value === 'function' ? (...args) => { assertions++; return value(...args) } : value
} })
test.after(() => console.log(`contract assert calls: ${assertions}`))
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const json = file => JSON.parse(fs.readFileSync(path.join(root, file), 'utf8'))
const f = json('tests/fixtures.json')
const scope = { packageId: f.id, version: '0.1.0', contract: 'ofm-native-mechanism/1' }
const owner = { owner: true }
async function load(file) {
  assert.ok(fs.existsSync(path.join(root, file)), `missing page implementation: ${file}`)
  return import(new URL('../' + file, import.meta.url))
}
const valueAt = (value, keys) => keys.reduce((row, key) => row?.[key], value)
async function factory(port, options = {}) {
  const module = await load('host.mjs')
  return module[f.factory]({ [f.port]: port, ...options })
}
const rpc = (host, method = f.method, input = f.input, context = owner) => host.services.pages.rpc({ pageId: f.pageId, method, input }, context)
const readPort = (value = f.raw) => ({ async query() { return structuredClone(value) } })
const match = suffix => new RegExp(`${f.prefix}_${suffix}`)

test('manifest contract and PageDescriptor match the API3 page capability', async () => {
  assert.ok(fs.existsSync(path.join(root, 'ofm-plugin.json')), 'missing API3 page manifest')
  const manifest = json('ofm-plugin.json'), p = await load('protocol.mjs')
  assert.doesNotThrow(() => assertContract('ManifestV3', manifest))
  assert.deepEqual([manifest.id, manifest.version, manifest.kind], [f.id, '0.1.0', 'page'])
  assert.deepEqual(manifest.contributes, { pages: [p.PAGE] })
  assert.deepEqual(manifest.permissions, { network: [], secrets: [], storage: false })
})

test('build inventory lists every actual file, including the contract test', () => {
  const build = json('ofm-build.json')
  const files = fs.readdirSync(root, { recursive: true }).filter(name => fs.statSync(path.join(root, name)).isFile()).map(name => name.replaceAll('\\', '/')).sort()
  assert.deepEqual([...build.files].sort(), files)
  assert.ok(build.files.includes('tests/contract.test.mjs'))
  assert.deepEqual(build.licenseFiles, ['LICENSE']); assert.deepEqual(build.noticeFiles, ['NOTICE.md'])
})

test('factory page ids and RPC sets equal contributes.pages exactly', async () => {
  const { createPlugin } = await load('main.mjs'), manifest = json('ofm-plugin.json')
  const plugin = await createPlugin(scope)
  assert.deepEqual(Object.keys(plugin), ['pages'])
  assert.deepEqual(Object.keys(plugin.pages).sort(), manifest.contributes.pages.map(row => row.id).sort())
  for (const page of manifest.contributes.pages) {
    assert.deepEqual(Object.keys(plugin.pages[page.id]).sort(), [...page.rpcMethods].sort())
    for (const method of Object.values(plugin.pages[page.id])) assert.throws(() => method({}), match('TRUSTED_HOST_REQUIRED'))
  }
})

test('factory enforces package, version and mechanism identity', async () => {
  const { createPlugin } = await load('main.mjs')
  for (const change of [{ packageId: 'foreign' }, { version: '9.0.0' }, { contract: 'foreign/1' }]) await assert.rejects(createPlugin({ ...scope, ...change }), match('FACTORY_SCOPE'))
  await assert.rejects(createPlugin(null), match('FACTORY_SCOPE'))
})

test('unknown configuration is rejected rather than silently activating options', async () => {
  const { createPlugin } = await load('main.mjs')
  await createPlugin({ ...scope, config: {} })
  for (const config of [{ url: 'https://invalid.test' }, { autoApprove: true }, [], null]) await assert.rejects(createPlugin({ ...scope, config }), match('CONFIG_INVALID'))
  await assert.rejects(factory(readPort(), { unexpected: true }), match('CONFIG_INVALID'))
})

test('HTML, CSS and recursive module resources exist inside the artifact under a no-network CSP', () => {
  const manifest = json('ofm-plugin.json'), build = json('ofm-build.json'), page = manifest.contributes.pages[0]
  assert.deepEqual(page.csp, { connectSrc: ["'none'"], scriptSrc: ["'self'"] })
  const html = fs.readFileSync(path.join(root, page.entry), 'utf8')
  assert.match(html, /name="viewport"/); assert.match(html, /role="status"/)
  assert.doesNotMatch(html, /<script(?![^>]*src=)|\son\w+=|style=/i)
  const resources = [...html.matchAll(/(?:src|href)="([^"]+)"/g)].map(m => path.posix.join('page', m[1]))
  assert.ok(resources.some(name => name.endsWith('.css'))); assert.ok(resources.some(name => name.endsWith('.mjs')))
  const seen = new Set()
  function visit(name) {
    if (seen.has(name)) return
    seen.add(name); assert.ok(name.startsWith('page/')); assert.ok(!name.includes('..'))
    assert.ok(fs.statSync(path.join(root, name)).isFile(), name)
    assert.ok(manifest.files.includes(name), name); assert.ok(build.files.includes(name), name)
    if (name.endsWith('.mjs')) for (const match of fs.readFileSync(path.join(root, name), 'utf8').matchAll(/from\s+['"]([^'"]+)['"]/g)) {
      assert.ok(match[1].startsWith('./') || match[1].startsWith('../'))
      visit(path.posix.normalize(path.posix.join(path.posix.dirname(name), match[1])))
    }
  }
  for (const name of resources) visit(name)
})

test('host construction requires its documented private data port and bounded timeout', async () => {
  await assert.rejects(factory(undefined), match('PORT_REQUIRED'))
  await assert.rejects(factory({}), match('PORT_REQUIRED'))
  for (const timeoutMs of [0, -1, 60001, Infinity, '100']) await assert.rejects(factory(readPort(), { timeoutMs }), match('CONFIG_INVALID'))
})

test('owner, page and method scope are checked before any port access', async () => {
  let calls = 0
  const host = await factory({ async query() { calls++; return f.raw } })
  try {
    await assert.rejects(rpc(host, f.method, f.input, {}), match('SCOPE_DENIED'))
    await assert.rejects(rpc(host, f.method, f.input, { owner: 'true' }), match('SCOPE_DENIED'))
    await assert.rejects(host.services.pages.rpc({ pageId: 'foreign', method: f.method, input: f.input }, owner), match('SCOPE_DENIED'))
    await assert.rejects(rpc(host, 'vault.read', {}), match('METHOD_DENIED'))
    assert.equal(calls, 0)
  } finally { await host.close() }
})

test('unknown inputs cannot inject URLs, paths, commands, credentials or account authority', async () => {
  let calls = 0
  const host = await factory({ async query() { calls++; return f.raw } })
  try {
    for (const key of ['url', 'headers', 'path', 'command', 'apiKey', 'accountRef', 'owner']) await assert.rejects(rpc(host, f.method, { ...f.input, [key]: 'injected' }), match('INPUT_INVALID'))
    assert.equal(calls, 0)
  } finally { await host.close() }
})

for (const sample of f.samples) test(`page data shape: ${sample.name}`, async () => {
  let received, signal
  const host = await factory({ async query(input, options) { received = input; signal = options.signal; return structuredClone(sample.raw) } })
  try {
    const result = await rpc(host)
    assert.deepEqual(received, f.input); assert.equal(signal.aborted, false)
    for (const check of sample.checks) assert.deepEqual(valueAt(result, check.path), check.value, check.path.join('.'))
    assert.equal(result.finish, undefined); assert.equal(result.credentials, undefined)
    const again = await rpc(host); assert.deepEqual(again, result)
  } finally { await host.close() }
})

test('empty, malformed or unsafe port results never become a successful empty dashboard', async () => {
  for (const value of [null, undefined, {}, [], '', 'not-json', JSON.stringify({ apiKey: 'private' })]) {
    const host = await factory({ async query() { return value } })
    try { await assert.rejects(rpc(host), match('RESULT_INVALID')) } finally { await host.close() }
  }
})

test('upstream errors are sanitized and never return a false success marker', async () => {
  const host = await factory({ async query() { throw new Error('Bearer private-token C:/private/vault.json') } })
  try { await assert.rejects(rpc(host), { message: `${f.prefix}_READ_FAILED` }) } finally { await host.close() }
})

test('prototype pollution, inherited objects, accessors and nested poison are rejected', async () => {
  const { createPlugin } = await load('main.mjs')
  const host = await factory(readPort())
  try {
    for (const key of ['__proto__', 'constructor', 'prototype']) {
      const poison = JSON.parse(`{"${key}":{"polluted":true}}`)
      await assert.rejects(createPlugin({ ...scope, config: poison }), match('CONFIG_INVALID'))
      await assert.rejects(rpc(host, f.method, { ...f.input, ...poison }), match('INPUT_INVALID'))
      const raw = structuredClone(f.raw); raw.poison = poison
      const unsafe = await factory(readPort(raw))
      try { await assert.rejects(rpc(unsafe), match('RESULT_INVALID')) } finally { await unsafe.close() }
    }
    await assert.rejects(rpc(host, f.method, Object.assign(Object.create({ inherited: true }), f.input)), match('INPUT_INVALID'))
    let accessed = false
    const accessor = Object.defineProperty({ ...f.input }, 'url', { enumerable: true, get() { accessed = true; return 'bad' } })
    await assert.rejects(rpc(host, f.method, accessor), match('INPUT_INVALID')); assert.equal(accessed, false)
    assert.equal({}.polluted, undefined)
  } finally { await host.close() }
})

test('pre-cancelled reads never invoke the underlying port', async () => {
  let calls = 0
  const host = await factory({ async query() { calls++; return f.raw } }), controller = new AbortController()
  controller.abort()
  try { await assert.rejects(rpc(host, f.method, f.input, { ...owner, signal: controller.signal }), /CANCELLED/); assert.equal(calls, 0) } finally { await host.close() }
})

test('in-flight cancellation forwards abort even when the port ignores it', async () => {
  let start, signal
  const began = new Promise(resolve => { start = resolve })
  const host = await factory({ query(_input, options) { signal = options.signal; start(); return new Promise(() => {}) } })
  const controller = new AbortController(), rejected = assert.rejects(rpc(host, f.method, f.input, { ...owner, signal: controller.signal }), /CANCELLED/)
  await began; controller.abort(); await rejected; assert.equal(signal.aborted, true); await host.close()
})

test('cleanup aborts active requests, is idempotent and prevents subsequent RPC access', async () => {
  let start, signal
  const began = new Promise(resolve => { start = resolve })
  const host = await factory({ query(_input, options) { signal = options.signal; start(); return new Promise(() => {}) } })
  const rejected = assert.rejects(rpc(host), match('CLOSED'))
  await began; await host.close(); await rejected; assert.equal(signal.aborted, true)
  await host.close(); await assert.rejects(rpc(host), match('CLOSED'))
})

test('timeout aborts the port and subsequent valid reads still succeed', async () => {
  let signal, calls = 0
  const host = await factory({ query(_input, options) { signal = options.signal; return calls++ ? structuredClone(f.raw) : new Promise(() => {}) } }, { timeoutMs: 15 })
  try {
    await assert.rejects(rpc(host), match('TIMEOUT')); assert.equal(signal.aborted, true)
    assert.ok(await rpc(host))
  } finally { await host.close() }
})

test('entry graph and page scripts expose no network, vault, filesystem or dynamic-code bypass', () => {
  const manifest = json('ofm-plugin.json'), seen = new Set()
  function visit(file) {
    if (seen.has(file)) return
    seen.add(file); const code = fs.readFileSync(path.join(root, file), 'utf8')
    assert.doesNotMatch(code, /\b(?:Buffer|process|require|fetch|crypto|setInterval|queueMicrotask|atob|btoa|WebAssembly)\b|\b(?:eval|Function)\s*\(|\bimport\s*\(/)
    assert.doesNotMatch(code, /(?:parent|top)\.document|localStorage|sessionStorage|document\.cookie|innerHTML|outerHTML/)
    for (const match of code.matchAll(/(?:from\s+|import\s*)['"]([^'"]+)['"]/g)) {
      assert.ok(match[1].startsWith('./') || match[1].startsWith('../'), 'HOST_IMPORT_DENIED')
      const next = path.posix.normalize(path.posix.join(path.posix.dirname(file), match[1])); assert.ok(!next.startsWith('../')); visit(next)
    }
  }
  for (const file of manifest.files.filter(name => name.endsWith('.mjs'))) visit(file)
})

test('source provenance, exact task mapping, MIT upstream and unrun acceptance are recorded', () => {
  const source = json('source.json')
  assert.equal(source.upstream.package, '@magpie-community/' + f.id)
  assert.equal(source.upstream.commit, 'd065859462647722214164d5112279815d70d0c5')
  assert.equal(source.upstream.license, 'MIT'); assert.equal(source.taskId, f.taskId)
  assert.equal(source.upstream.retrievalPath, 'anonymous git sparse-checkout, no GitHub API, no credentials')
  assert.equal(source.verification.npmRegistry, 'HTTP_404_NOT_PUBLISHED')
  assert.equal(source.acceptance.realUpstream, 'NOT_RUN'); assert.equal(source.acceptance.productIntegration, 'NOT_CONNECTED')
  assert.ok(source.gaps.length > 0)
})

test('page RPC uses a real MessageChannel, rejects host errors and disposes pending requests', async () => {
  const { createRpcClient, countText } = await load('page/view.mjs')
  assert.equal(countText(null), '未知'); assert.equal(countText(0), '0')
  const client = createRpcClient({ timeoutMs: 100 }), pair = new MessageChannel()
  pair.port1.on('message', message => pair.port1.postMessage(message.method === 'bad' ? { id: message.id, error: { message: 'private' } } : { id: message.id, result: { ok: true } }))
  try {
    assert.equal(client.connect(pair.port2), true); assert.equal(client.connect(pair.port2), false)
    assert.deepEqual(await client.rpc(f.method, f.input), { ok: true })
    await assert.rejects(client.rpc('bad'), /PAGE_HOST_REJECTED/)
    const rejected = assert.rejects(client.rpc('pending'), /PAGE_CLOSED/); client.close(); await rejected
    await assert.rejects(client.rpc(f.method), /PAGE_DISCONNECTED/)
  } finally { client.close(); pair.port1.close(); pair.port2.close() }
})

for (const sample of f.actions ?? []) test(`mutation semantics: ${sample.name}`, async () => {
  let received
  const port = { ...readPort(), async [sample.portMethod](input) { received = input; return structuredClone(sample.raw) } }
  const host = await factory(port)
  try {
    const result = await rpc(host, sample.method, sample.input)
    assert.deepEqual(received, sample.planned)
    for (const check of sample.checks) assert.deepEqual(valueAt(result, check.path), check.value)
  } finally { await host.close() }
})

for (const sample of f.rejections ?? []) test(`boundary rejection: ${sample.name}`, async () => {
  const host = await factory(readPort())
  try { await assert.rejects(rpc(host, sample.method, sample.input), match(sample.error ?? 'INPUT_INVALID')) } finally { await host.close() }
})

test('real VM sandbox executes factory, byte decoding, page projection, input rejection and cancellation', () => {
  const script = `
    import assert from 'node:assert/strict'
    import fs from 'node:fs'
    import { SourceTextModule, createContext } from 'node:vm'
    const root = new URL(${JSON.stringify(new URL('../', import.meta.url).href)})
    const fixture = JSON.parse(fs.readFileSync(new URL('tests/fixtures.json', root), 'utf8'))
    const modules = new Map(), context = createContext({ setTimeout, clearTimeout, TextEncoder, TextDecoder, AbortController, URL, URLSearchParams, structuredClone, console: Object.freeze({ log() {}, warn() {}, error() {} }) }, { codeGeneration: { strings: false, wasm: false } })
    function moduleFor(url) {
      if (modules.has(url.href)) return modules.get(url.href)
      const module = new SourceTextModule(fs.readFileSync(url, 'utf8'), { context, identifier: url.href, importModuleDynamically() { throw new Error('DYNAMIC_IMPORT_DENIED') } })
      modules.set(url.href, module); return module
    }
    async function evaluate(name) {
      const module = moduleFor(new URL(name, root))
      if (module.status === 'unlinked') await module.link((specifier, ref) => { if (!specifier.startsWith('./') && !specifier.startsWith('../')) throw new Error('HOST_IMPORT_DENIED'); const url = new URL(specifier, ref.identifier); assert.ok(url.href.startsWith(root.href)); return moduleFor(url) })
      if (module.status === 'linked') await module.evaluate()
      return module.namespace
    }
    const main = await evaluate('main.mjs'), hostModule = await evaluate('host.mjs')
    const plugin = await main.createPlugin({ packageId: fixture.id, version: '0.1.0', contract: 'ofm-native-mechanism/1' })
    assert.ok(plugin.pages[fixture.pageId])
    const host = hostModule[fixture.factory]({ [fixture.port]: { async query() { return new TextEncoder().encode(JSON.stringify(fixture.raw)) } } })
    const envelope = { pageId: fixture.pageId, method: fixture.method, input: fixture.input }
    const result = await host.services.pages.rpc(envelope, { owner: true }); assert.ok(result && typeof result === 'object')
    await assert.rejects(host.services.pages.rpc({ ...envelope, input: { ...fixture.input, url: 'denied' } }, { owner: true }), new RegExp(fixture.prefix + '_INPUT_INVALID'))
    const cancelled = new AbortController(); cancelled.abort()
    await assert.rejects(host.services.pages.rpc(envelope, { owner: true, signal: cancelled.signal }), /CANCELLED/)
    await host.close(); console.log('SANDBOX_PASS')
  `
  // Run the check from a file rather than through -e. On Windows a long -e
  // argument can fail before the child starts at all (EPERM /
  // STATUS_DLL_INIT_FAILED, status null), which would masquerade as a defect.
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), f.id + '-vm-'))
  const scriptPath = path.join(dir, 'vm-check.mjs')
  fs.writeFileSync(scriptPath, script)
  let result
  try {
    result = spawnSync(process.execPath, ['--experimental-vm-modules', scriptPath], { encoding: 'utf8', timeout: 15000, windowsHide: true })
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
  assert.equal(result.status, 0, result.error ? String(result.error) : (result.stderr || result.stdout))
  assert.match(result.stdout, /SANDBOX_PASS/)
})
