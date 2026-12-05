import test from 'node:test'
import strictAssert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { spawnSync } from 'node:child_process'
import { assertContract } from '../../../sdk/index.mjs'

let assertions = 0
const assert = new Proxy(strictAssert, { get(target, key) {
  const value = target[key]
  return typeof value === 'function' ? (...args) => { assertions++; return value(...args) } : value
} })
test.after(() => console.log(`contract assert calls: ${assertions}`))
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const json = name => JSON.parse(fs.readFileSync(path.join(root, name), 'utf8'))
const scope = { packageId: 'page-dafeiyu', version: '0.1.0', contract: 'ofm-native-mechanism/1' }
const ctx = { owner: true }
const storage = () => {
  let saved = { revision: 0, value: null }
  return {
    async read() { return structuredClone(saved) },
    async compareAndSwap(expected, value) {
      if (expected !== saved.revision) throw new Error('conflict with private storage path')
      saved = { revision: saved.revision + 1, value: structuredClone(value) }
      return { revision: saved.revision }
    }
  }
}
const load = () => import('../protocol.mjs')
const factory = async ports => (await import('../host.mjs')).createDafeiyuHostServices(ports)
const rpc = (host, method, input = {}, context = ctx) => host.services.pages.rpc({ pageId: 'dafeiyu', method, input }, context)
const collect = async stream => { const result = []; for await (const event of stream) result.push(event); return result }
async function* events(...values) { yield* values }

test('1 ManifestV3 and descriptor identify a page, not a model provider', async () => {
  assert.ok(fs.existsSync(path.join(root, 'ofm-plugin.json')), 'page manifest is implemented')
  const manifest = json('ofm-plugin.json'), p = await load()
  assert.doesNotThrow(() => assertContract('ManifestV3', manifest))
  assert.deepEqual([manifest.id, manifest.version, manifest.kind], [scope.packageId, scope.version, 'page'])
  assert.deepEqual(manifest.contributes.pages, [p.PAGE])
  assert.equal(manifest.contributes.providers, undefined)
})

test('2 factory rejects each mismatched identity and contract', async () => {
  const { createPlugin } = await import('../main.mjs')
  for (const change of [{ packageId: 'foreign' }, { version: '9.0.0' }, { contract: 'other/1' }]) {
    await assert.rejects(createPlugin({ ...scope, ...change }), { message: 'DAFEIYU_FACTORY_SCOPE' })
  }
})

test('3 every manifest RPC has exactly one registration requiring the trusted host', async () => {
  const plugin = await (await import('../main.mjs')).createPlugin(scope), manifest = json('ofm-plugin.json')
  assert.deepEqual(Object.keys(plugin.pages), ['dafeiyu'])
  assert.deepEqual(Object.keys(plugin.pages.dafeiyu).sort(), manifest.contributes.pages[0].rpcMethods.toSorted())
  for (const method of Object.values(plugin.pages.dafeiyu)) assert.throws(() => method({}), /DAFEIYU_TRUSTED_HOST_REQUIRED/)
})

test('4 RPC plans contain no endpoint, credential, launcher or invented quota', async () => {
  const { prepareRequest } = await load()
  assert.deepEqual(prepareRequest('guide.read', {}, ctx), { pageId: 'dafeiyu', method: 'guide.read', input: {} })
  assert.deepEqual(prepareRequest('preferences.save', { expectedRevision: 0, preferences: { platform: 'windows', acknowledged: true } }, ctx).input,
    { expectedRevision: 0, preferences: { platform: 'windows', acknowledged: true } })
  assert.throws(() => prepareRequest('preferences.save', { expectedRevision: -1, preferences: {} }, ctx), /DAFEIYU_INPUT_INVALID/)
  assert.throws(() => prepareRequest('app.launch', {}, ctx), /DAFEIYU_METHOD_DENIED/)
})

test('5 terminal RPC event decoding supports UTF-8 data, explicit errors and cancellation', async () => {
  const { responseEvents } = await load()
  const data = { title: '蓝色大肥鱼' }, bytes = new TextEncoder().encode(JSON.stringify({ type: 'result', value: data }))
  assert.deepEqual(await collect(responseEvents(events(bytes, { type: 'finish' }))), [{ type: 'result', value: data }, { type: 'finish' }])
  assert.deepEqual(await collect(responseEvents(events({ type: 'error', code: 'PRIVATE_SECRET' }))), [{ type: 'error', code: 'DAFEIYU_READ_FAILED' }])
  const controller = new AbortController(); controller.abort()
  await assert.rejects(collect(responseEvents(events({ type: 'finish' }), { signal: controller.signal })), /CANCELLED/)
})

test('6 missing or invalid storage ports fail at construction with a stable error', async () => {
  await assert.rejects(factory(), /DAFEIYU_SETTINGS_REQUIRED/)
  await assert.rejects(factory({ settings: { read() {} } }), /DAFEIYU_SETTINGS_REQUIRED/)
  await assert.rejects(factory({ settings: storage(), timeoutMs: 0 }), /DAFEIYU_TIMEOUT_INVALID/)
})

test('7 owner, page, method and parameter injection are denied before storage', async () => {
  let reads = 0
  const host = await factory({ settings: { ...storage(), async read() { reads++; return { revision: 0, value: null } } } })
  for (const key of ['url', 'headers', 'apiKey', 'path', 'command']) {
    await assert.rejects(rpc(host, 'guide.read', { [key]: 'injected' }), /DAFEIYU_INPUT_INVALID/)
  }
  await assert.rejects(rpc(host, 'guide.read', {}, {}), /DAFEIYU_SCOPE_DENIED/)
  await assert.rejects(host.services.pages.rpc({ pageId: 'foreign', method: 'guide.read', input: {} }, ctx), /DAFEIYU_SCOPE_DENIED/)
  await assert.rejects(rpc(host, 'arbitrary.read'), /DAFEIYU_METHOD_DENIED/)
  assert.equal(reads, 0)
  await host.close()
})

test('8 errors never produce finish; duplicate finish, silent EOF and malformed results fail closed', async () => {
  const { responseEvents } = await load()
  for (const input of [[], [{ type: 'finish' }], [{ type: 'result', value: {} }],
    [{ type: 'result', value: {} }, { type: 'finish' }, { type: 'finish' }],
    [{ type: 'error', code: 'bad' }, { type: 'finish' }],
    [{ type: 'result', value: {} }, { type: 'result', value: {} }, { type: 'finish' }], ['not json']]) {
    await assert.rejects(collect(responseEvents(events(...input))), /DAFEIYU_RESPONSE_INVALID/)
  }
})

test('9 account references cannot change an owner-wide guide scope', async () => {
  const host = await factory({ settings: storage() })
  const accountRef = { packageId: 'aa', providerId: 'bb', accountId: 'one' }
  await assert.rejects(rpc(host, 'guide.read', { accountRef: { ...accountRef, accountId: 'two' } }, { ...ctx, accountRef }), /DAFEIYU_ACCOUNT_SCOPE_DENIED/)
  await assert.rejects(rpc(host, 'guide.read', { accountRef }, { ...ctx, accountRef }), /DAFEIYU_INPUT_INVALID/)
  await host.close()
})

test('10 guide does not invent telemetry and unknown quota stays unknown, never zero', async () => {
  const host = await factory({ settings: storage() }), result = await rpc(host, 'guide.read')
  assert.deepEqual(result.usage, { state: 'unknown', used: null })
  assert.equal(result.autoInstall, false)
  assert.equal(result.ofmCompatibility, 'unverified')
  assert.equal(result.releaseUrl, 'https://github.com/wolfvoid/magpie-DaFeiYu/releases/tag/v0.1.5')
  assert.equal(result.upstream.version, '0.1.5')
  assert.ok(result.warnings.some(value => value.includes('非商用')))
  await host.close()
})

test('preferences persist via CAS across restart and stale writes report conflicts', async () => {
  const settings = storage(), host = await factory({ settings })
  assert.deepEqual(await rpc(host, 'preferences.load'), { revision: 0, preferences: { platform: 'windows', acknowledged: false } })
  const preferences = { platform: 'macos-arm64', acknowledged: true }
  assert.deepEqual(await rpc(host, 'preferences.save', { expectedRevision: 0, preferences }), { revision: 1, preferences })
  await assert.rejects(rpc(host, 'preferences.save', { expectedRevision: 0, preferences }), /DAFEIYU_CONFLICT/)
  const restarted = await factory({ settings })
  assert.deepEqual(await rpc(restarted, 'preferences.load'), { revision: 1, preferences })
  await host.close(); await restarted.close()
})

test('port failures and empty storage responses never leak private details', async () => {
  for (const read of [async () => { throw new Error('private credential') }, async () => undefined]) {
    const host = await factory({ settings: { ...storage(), read } })
    await assert.rejects(rpc(host, 'preferences.load'), /DAFEIYU_READ_FAILED|DAFEIYU_RESPONSE_INVALID/)
    await host.close()
  }
})

test('abort, timeout and close cancel pending work and reject subsequent requests', async () => {
  let signal, start
  const began = new Promise(resolve => { start = resolve })
  const host = await factory({ settings: { ...storage(), read(options) { signal = options.signal; start(); return new Promise(() => {}) } } })
  const controller = new AbortController(), pending = rpc(host, 'preferences.load', {}, { ...ctx, signal: controller.signal })
  const rejected = assert.rejects(pending, /CANCELLED/)
  await began; controller.abort(); await rejected
  assert.equal(signal.aborted, true)
  const next = rpc(host, 'preferences.load'), closing = assert.rejects(next, /DAFEIYU_CLOSED/)
  await host.close(); await closing
  await assert.rejects(rpc(host, 'guide.read'), /DAFEIYU_CLOSED/)
  const timed = await factory({ settings: { ...storage(), read() { return new Promise(() => {}) } }, timeoutMs: 10 })
  await assert.rejects(rpc(timed, 'preferences.load'), /DAFEIYU_TIMEOUT/)
  await timed.close()
})

test('all real files exactly match the build list, page resource graph and strict CSP', () => {
  const manifest = json('ofm-plugin.json'), build = json('ofm-build.json'), page = manifest.contributes.pages[0]
  const files = fs.readdirSync(root, { recursive: true }).filter(file => fs.statSync(path.join(root, file)).isFile()).map(file => file.replaceAll('\\', '/')).sort()
  assert.deepEqual(build.files.toSorted(), files)
  assert.ok(build.files.includes('tests/contract.test.mjs'))
  assert.deepEqual(page.csp, { connectSrc: ["'none'"], scriptSrc: ["'self'"] })
  assert.deepEqual(manifest.permissions, { network: [], secrets: [], storage: true })
  const html = fs.readFileSync(path.join(root, page.entry), 'utf8')
  const assets = [...html.matchAll(/(?:src|href)=["']([^"']+)["']/g)].map(match => path.posix.join('page', match[1]))
  assert.ok(assets.includes('page/page.css')); assert.ok(assets.includes('page/page.mjs'))
  for (const file of [...assets, 'page/view.mjs']) {
    assert.ok(fs.statSync(path.join(root, file)).isFile()); assert.ok(manifest.files.includes(file)); assert.ok(build.files.includes(file))
  }
  assert.doesNotMatch(html, /<script(?![^>]*src=)|\son\w+=|style=/i)
})

test('page view helpers preserve unknown values and guide platform boundaries', async () => {
  const { platformOf, usageText } = await import('../page/view.mjs')
  assert.equal(platformOf('macos-arm64').includes('Apple Silicon'), true)
  assert.equal(platformOf('windows').includes('Windows'), true)
  assert.equal(usageText({ state: 'unknown', used: null }), '未知 · 本页不读取额度')
})

test('entry and host functions execute with exactly the real VM globals', () => {
  const child = spawnSync(process.execPath, ['--experimental-vm-modules', path.join(root, 'tests/sandbox-runner.mjs')], { encoding: 'utf8', timeout: 15000 })
  assert.equal(child.status, 0, child.stdout + child.stderr)
  assert.match(child.stdout, /SANDBOX_PASS/)
})
