import test from 'node:test'
import strictAssert from 'node:assert/strict'
import fs from 'node:fs'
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
const json = name => JSON.parse(fs.readFileSync(path.join(root, name), 'utf8'))
const scope = { packageId: 'page-context', version: '0.1.0', contract: 'ofm-native-mechanism/1' }, ctx = { owner: true }
const storage = () => {
  let saved = { revision: 0, value: null }
  return { async read() { return structuredClone(saved) }, async compareAndSwap(expected, value) {
    if (expected !== saved.revision) throw new Error('private storage conflict')
    saved = { revision: saved.revision + 1, value: structuredClone(value) }; return { revision: saved.revision }
  } }
}
const session = () => ({ id: 'session-1', title: 'Context fixture', agent: 'dsh', modelId: 'unverified-model', contextWindow: 1000,
  turns: [
    { id: 'turn-1', role: 'system', content: '规则', tokens: 10, contextTokens: 10, timestamp: 1000, event: null },
    { id: 'turn-2', role: 'user', content: '<script>unsafe text</script>', tokens: 20, contextTokens: 30, timestamp: 2000, event: 'injection' },
    { id: 'turn-3', role: 'assistant', content: 'answer', tokens: 5, contextTokens: 15, timestamp: 3000, event: 'compaction' }
  ] })
const load = () => import('../protocol.mjs')
const factory = async ports => (await import('../host.mjs')).createContextHostServices(ports)
const rpc = (host, method, input = {}, context = ctx) => host.services.pages.rpc({ pageId: 'context', method, input }, context)
const collect = async stream => { const result = []; for await (const event of stream) result.push(event); return result }
async function* events(...values) { yield* values }

test('1 ManifestV3 and descriptor declare only the real page capability', async () => {
  assert.ok(fs.existsSync(path.join(root, 'ofm-plugin.json')), 'context page is implemented')
  const manifest = json('ofm-plugin.json'), p = await load()
  assert.doesNotThrow(() => assertContract('ManifestV3', manifest))
  assert.deepEqual([manifest.id, manifest.version, manifest.kind], [scope.packageId, scope.version, 'page'])
  assert.deepEqual(manifest.contributes.pages, [p.PAGE]); assert.equal(manifest.contributes.providers, undefined)
})

test('2 plugin identity and version are enforced', async () => {
  const { createPlugin } = await import('../main.mjs')
  for (const change of [{ packageId: 'other' }, { version: '9.0.0' }, { contract: 'wrong/1' }]) await assert.rejects(createPlugin({ ...scope, ...change }), /CONTEXT_FACTORY_SCOPE/)
})

test('3 registered methods exactly match the page manifest and require trusted services', async () => {
  const plugin = await (await import('../main.mjs')).createPlugin(scope), manifest = json('ofm-plugin.json')
  assert.deepEqual(Object.keys(plugin.pages), ['context'])
  assert.deepEqual(Object.keys(plugin.pages.context).sort(), manifest.contributes.pages[0].rpcMethods.toSorted())
  for (const method of Object.values(plugin.pages.context)) assert.throws(() => method({}), /CONTEXT_TRUSTED_HOST_REQUIRED/)
})

test('4 pure RPC preparation validates an explicit import without URLs, credentials or filesystem access', async () => {
  const { prepareRequest } = await load()
  assert.deepEqual(prepareRequest('sessions.list', {}, ctx), { pageId: 'context', method: 'sessions.list', input: {} })
  const planned = prepareRequest('sessions.import', { expectedRevision: 0, document: JSON.stringify(session()) }, ctx)
  assert.deepEqual(planned.input.document, session())
  assert.equal(planned.url, undefined); assert.equal(planned.credentialRef, undefined)
  for (const document of ['bad JSON', '{}', '[]']) assert.throws(() => prepareRequest('sessions.import', { expectedRevision: 0, document }, ctx), /CONTEXT_INPUT_INVALID/)
})

test('5 finite response decoding accepts UTF-8, sanitizes errors and observes AbortSignal', async () => {
  const { responseEvents } = await load(), value = { title: '上下文' }
  assert.deepEqual(await collect(responseEvents(events(new TextEncoder().encode(JSON.stringify({ type: 'result', value })), { type: 'finish' }))), [{ type: 'result', value }, { type: 'finish' }])
  assert.deepEqual(await collect(responseEvents(events({ type: 'error', code: 'private path' }))), [{ type: 'error', code: 'CONTEXT_READ_FAILED' }])
  const controller = new AbortController(); controller.abort()
  await assert.rejects(collect(responseEvents(events({ type: 'finish' }), { signal: controller.signal })), /CANCELLED/)
})

test('6 construction requires package-private atomic storage ports', async () => {
  await assert.rejects(factory(), /CONTEXT_SETTINGS_REQUIRED/)
  await assert.rejects(factory({ settings: { read() {} } }), /CONTEXT_SETTINGS_REQUIRED/)
  await assert.rejects(factory({ settings: storage(), timeoutMs: 0 }), /CONTEXT_TIMEOUT_INVALID/)
})

test('7 owner, page and method checks plus URL, header, credential and path injection fail before data access', async () => {
  let reads = 0
  const host = await factory({ settings: { ...storage(), async read() { reads++; return { revision: 0, value: null } } } })
  for (const key of ['url', 'headers', 'apiKey', 'path', 'command']) await assert.rejects(rpc(host, 'sessions.list', { [key]: 'bad' }), /CONTEXT_INPUT_INVALID/)
  await assert.rejects(rpc(host, 'sessions.list', {}, {}), /CONTEXT_SCOPE_DENIED/)
  await assert.rejects(host.services.pages.rpc({ pageId: 'other', method: 'sessions.list', input: {} }, ctx), /CONTEXT_SCOPE_DENIED/)
  await assert.rejects(rpc(host, 'scan.home'), /CONTEXT_METHOD_DENIED/)
  assert.equal(reads, 0); await host.close()
})

test('8 error cannot finish, duplicate terminal events fail and silent EOF is not success', async () => {
  const { responseEvents } = await load()
  for (const values of [[], [{ type: 'finish' }], [{ type: 'result', value: {} }],
    [{ type: 'error', code: 'bad' }, { type: 'finish' }],
    [{ type: 'result', value: {} }, { type: 'finish' }, { type: 'finish' }],
    [{ type: 'result', value: {} }, { type: 'result', value: {} }, { type: 'finish' }], ['not json']]) {
    await assert.rejects(collect(responseEvents(events(...values))), /CONTEXT_RESPONSE_INVALID/)
  }
})

test('9 accountRef cannot escape or redirect the owner-scoped imported library', async () => {
  const host = await factory({ settings: storage() }), accountRef = { packageId: 'aa', providerId: 'bb', accountId: 'one' }
  await assert.rejects(rpc(host, 'sessions.list', { accountRef: { ...accountRef, accountId: 'two' } }, { ...ctx, accountRef }), /CONTEXT_ACCOUNT_SCOPE_DENIED/)
  await assert.rejects(rpc(host, 'sessions.list', { accountRef }, { ...ctx, accountRef }), /CONTEXT_INPUT_INVALID/)
  await host.close()
})

test('10 unknown token usage and unknown model limits are not converted to zero', async () => {
  const { usageOf, sessionOf } = await load(), unknown = session()
  unknown.contextWindow = null; unknown.turns.at(-1).contextTokens = null; unknown.turns[0].tokens = null
  const value = sessionOf(unknown), usage = usageOf(value)
  assert.deepEqual(usage, { state: 'unknown', used: null, limit: null, remaining: null })
  const { compositionOf, countText } = await import('../page/view.mjs')
  assert.equal(compositionOf(value.turns).system, null); assert.equal(countText(null), '未知')
  assert.equal(countText(0), '0')
})

test('import, list, detail, CAS conflict, restart and remove form a real persistence path', async () => {
  const settings = storage(), host = await factory({ settings })
  assert.deepEqual(await rpc(host, 'sessions.list'), { revision: 0, sessions: [] })
  const imported = await rpc(host, 'sessions.import', { expectedRevision: 0, document: JSON.stringify(session()) })
  assert.equal(imported.revision, 1); assert.equal(imported.session.id, 'session-1')
  const listed = await rpc(host, 'sessions.list')
  assert.equal(listed.sessions[0].turnCount, 3); assert.equal(listed.sessions[0].usage.used, 15)
  assert.equal(listed.sessions[0].turns, undefined)
  assert.doesNotMatch(JSON.stringify(listed), /unsafe text/)
  await assert.rejects(rpc(host, 'sessions.import', { expectedRevision: 0, document: JSON.stringify(session()) }), /CONTEXT_CONFLICT/)
  const restarted = await factory({ settings })
  const detail = await rpc(restarted, 'sessions.read', { sessionId: 'session-1' })
  assert.deepEqual(detail.session, session()); assert.equal(detail.usage.remaining, 985)
  assert.equal((await rpc(restarted, 'sessions.remove', { expectedRevision: 1, sessionId: 'session-1' })).revision, 2)
  assert.deepEqual((await rpc(host, 'sessions.list')).sessions, [])
  await assert.rejects(rpc(host, 'sessions.read', { sessionId: 'session-1' }), /CONTEXT_NOT_FOUND/)
  await host.close(); await restarted.close()
})

test('invalid roles, duplicate turns, unknown fields, unsafe numbers, huge data and credential fields are rejected', async () => {
  const { sessionOf, prepareRequest } = await load()
  for (const mutate of [s => { s.apiKey = 'bad' }, s => { s.turns[0].headers = {} }, s => { s.turns[0].role = 'code' },
    s => { s.turns[1].id = s.turns[0].id }, s => { s.turns[0].tokens = -1 }, s => { s.contextWindow = 0 },
    s => { s.turns[0].content = 'a'.repeat(65537) }]) {
    const value = session(); mutate(value); assert.throws(() => sessionOf(value), /CONTEXT_INPUT_INVALID/)
  }
  assert.throws(() => prepareRequest('sessions.import', { expectedRevision: 0, document: 'a'.repeat(524289) }, ctx), /CONTEXT_INPUT_INVALID/)
})

test('invalid, empty or failed storage cannot leak private errors or become success', async () => {
  for (const read of [async () => undefined, async () => ({ revision: -1, value: null }), async () => { throw new Error('secret path') }]) {
    const host = await factory({ settings: { ...storage(), read } })
    await assert.rejects(rpc(host, 'sessions.list'), /CONTEXT_RESPONSE_INVALID|CONTEXT_READ_FAILED/)
    await host.close()
  }
})

test('cancellation, close and timeout abort storage and never issue writes after cancellation', async () => {
  let signal, start, writes = 0
  const began = new Promise(resolve => { start = resolve })
  const host = await factory({ settings: { read(options) { signal = options.signal; start(); return new Promise(() => {}) }, async compareAndSwap() { writes++ } } })
  const controller = new AbortController(), pending = rpc(host, 'sessions.import', { expectedRevision: 0, document: JSON.stringify(session()) }, { ...ctx, signal: controller.signal })
  const rejected = assert.rejects(pending, /CANCELLED/); await began; controller.abort(); await rejected
  assert.equal(signal.aborted, true); assert.equal(writes, 0)
  const closing = assert.rejects(rpc(host, 'sessions.list'), /CONTEXT_CLOSED/); await host.close(); await closing
  await assert.rejects(rpc(host, 'sessions.list'), /CONTEXT_CLOSED/)
  const timed = await factory({ settings: { ...storage(), read() { return new Promise(() => {}) } }, timeoutMs: 10 })
  await assert.rejects(rpc(timed, 'sessions.list'), /CONTEXT_TIMEOUT/); await timed.close()
})

test('build files are exact and every HTML/module resource exists under strict CSP', () => {
  const manifest = json('ofm-plugin.json'), build = json('ofm-build.json'), page = manifest.contributes.pages[0]
  const files = fs.readdirSync(root, { recursive: true }).filter(file => fs.statSync(path.join(root, file)).isFile()).map(file => file.replaceAll('\\', '/')).sort()
  assert.deepEqual(build.files.toSorted(), files); assert.ok(build.files.includes('tests/contract.test.mjs'))
  assert.deepEqual(page.csp, { connectSrc: ["'none'"], scriptSrc: ["'self'"] })
  assert.deepEqual(manifest.permissions, { network: [], secrets: [], storage: true })
  const html = fs.readFileSync(path.join(root, page.entry), 'utf8')
  const resources = [...html.matchAll(/(?:src|href)=["']([^"']+)["']/g)].map(match => path.posix.join('page', match[1]))
  assert.ok(resources.includes('page/page.css')); assert.ok(resources.includes('page/page.mjs'))
  for (const file of [...resources, 'page/view.mjs']) { assert.ok(fs.statSync(path.join(root, file)).isFile()); assert.ok(build.files.includes(file)); assert.ok(manifest.files.includes(file)) }
  assert.doesNotMatch(html, /<script(?![^>]*src=)|\son\w+=|style=/i)
})

test('view helpers compute composition, safe chart points, markers and search without fabricating estimates', async () => {
  const { compositionOf, chartOf, searchTurns } = await import('../page/view.mjs'), value = session()
  assert.deepEqual(compositionOf(value.turns), { system: 10, user: 20, assistant: 5, tool: 0 })
  const chart = chartOf(value.turns)
  assert.equal(chart.points.length, 3); assert.equal(chart.markers[0].event, 'injection'); assert.equal(chart.markers[1].event, 'compaction')
  assert.ok(chart.points.every(point => point.x >= 0 && point.x <= 600 && point.y >= 0 && point.y <= 150))
  assert.equal(searchTurns(value.turns, 'UNSAFE')[0].id, 'turn-2')
})

test('real MessageChannel bridges page calls, sanitizes host errors and rejects outstanding requests on close', async () => {
  const { createRpcClient } = await import('../page/view.mjs'), client = createRpcClient(), pair = new MessageChannel()
  const host = await factory({ settings: storage() })
  pair.port1.on('message', async message => {
    try { pair.port1.postMessage({ id: message.id, result: await rpc(host, message.method, message.input) }) }
    catch { pair.port1.postMessage({ id: message.id, error: { message: 'private host error' } }) }
  })
  assert.equal(client.connect(pair.port2), true); assert.equal(client.connect(pair.port2), false)
  assert.deepEqual(await client.rpc('sessions.list'), { revision: 0, sessions: [] })
  await assert.rejects(client.rpc('bad.method'), { message: 'PAGE_HOST_REJECTED' })
  const pending = client.rpc('sessions.list'), rejected = assert.rejects(pending, /PAGE_CLOSED/)
  client.close(); await rejected; pair.port1.close(); await host.close()
})

test('mobile action labels do not split and long metadata can wrap', () => {
  const css = fs.readFileSync(path.join(root, 'page/page.css'), 'utf8')
  assert.match(css, /button\s*\{[^}]*white-space:\s*nowrap/)
  assert.match(css, /\.detail-head\s*>\s*div\s*\{[^}]*min-width:\s*0/)
})

test('real host VM executes prepare, byte response decoding, import and cancellation paths', () => {
  const child = spawnSync(process.execPath, ['--experimental-vm-modules', path.join(root, 'tests/sandbox-runner.mjs')], { encoding: 'utf8', timeout: 15000 })
  assert.equal(child.status, 0, child.stdout + child.stderr); assert.match(child.stdout, /SANDBOX_PASS/)
})
