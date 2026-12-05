import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { execPath } from 'node:process'
import { readFileSync, readdirSync } from 'node:fs'
import { relative, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { assertContract, assessManifestAdmission } from '../../../sdk/index.mjs'

import * as entry from '../main.mjs'
import * as protocol from '../protocol.mjs'
import * as hostModule from '../host.mjs'
const identity = { contract: 'ofm-native-mechanism/1', packageId: 'tools-comfyui-link', version: '0.1.0' }
const root = new URL('../', import.meta.url)
const jsonFile = name => JSON.parse(readFileSync(new URL(name, root), 'utf8'))
const graph = { '1': { class_type: 'LoadImage', inputs: { image: '中文.png' } } }
const options = { connections: { studio: { server: 'https://comfy.example.test/base///' } } }
const enc = value => new TextEncoder().encode(value)
function response(data = {}, { status = 200, mime = 'application/json', bytes, headers = {}, onCancel = () => {} } = {}) {
  const chunks = bytes === undefined ? [enc(JSON.stringify(data))] : Array.isArray(bytes) ? bytes : [bytes]
  let index = 0
  return {
    status, headers: { 'content-type': mime, ...headers },
    body: {
      [Symbol.asyncIterator]() { return this },
      async next() { return index < chunks.length ? { value: chunks[index++], done: false } : { done: true } },
      async return() { onCancel(); return { done: true } },
      async cancel() { onCancel() },
    },
  }
}
function harness(send = async () => response(), configuration = options, configurationPort) {
  assert.equal(typeof hostModule.createComfyUILinkHostServices, 'function')
  const seen = []
  const host = hostModule.createComfyUILinkHostServices({ configuration, configurationPort, fetch: async (url, init) => {
    seen.push({ url, init })
    return send(url, init)
  } })
  const call = (toolId, input, context = {}) => host.services.tools.call({ toolId, input }, context)
  return { host, seen, call }
}

test('manifest declares API3 identity, four full descriptors and correct idempotency', () => {
  const manifest = jsonFile('ofm-plugin.json')
  assertContract('ManifestV3', manifest)
  assert.equal(assessManifestAdmission(manifest, 'install').decision, 'ALLOW')
  assert.equal(manifest.id, identity.packageId); assert.equal(manifest.version, identity.version)
  assert.equal(manifest.schemaVersion, 3); assert.equal(manifest.providerApi, 3); assert.equal(manifest.kind, 'tool')
  assert.deepEqual(manifest.contributes.tools, protocol.TOOLS)
  assert.deepEqual(manifest.contributes.tools.map(tool => tool.id).sort(), ['history', 'resources', 'submit', 'view'])
  for (const tool of manifest.contributes.tools) {
    assertContract('ToolDescriptor', tool)
    assert.ok(tool.outputSchema); assert.ok(tool.source)
    assert.deepEqual(tool.permissions, ['network']); assert.equal(tool.accountRequired, false)
    assert.equal(tool.idempotent, tool.id !== 'submit')
  }
})
test('build and manifest enumerate every actual file including contracts and notices', () => {
  const manifest = jsonFile('ofm-plugin.json'), build = jsonFile('ofm-build.json')
  const actual = readdirSync(root, { recursive: true, withFileTypes: true }).filter(item => item.isFile()).map(item => {
    const parent = item.parentPath ?? item.path
    return relative(fileURLToPath(root), join(parent, item.name)).replace(/\\/g, '/')
  }).sort()
  assert.deepEqual([...build.files].sort(), actual)
  assert.deepEqual([...manifest.files].sort(), actual)
  assert.deepEqual(build.licenseFiles, ['LICENSE']); assert.deepEqual(build.noticeFiles, ['NOTICE.md'])
  for (const name of actual) assert.ok(readFileSync(new URL(name, root)).length > 0)
})
test('factory validates all identity fields and returns exactly the manifest tool set', async () => {
  assert.equal(typeof entry.createPlugin, 'function')
  const plugin = await entry.createPlugin(identity)
  assert.deepEqual(Object.keys(plugin.tools).sort(), jsonFile('ofm-plugin.json').contributes.tools.map(tool => tool.id).sort())
  for (const id of Object.keys(plugin.tools)) {
    assert.equal(typeof plugin.tools[id].call, 'function')
    await assert.rejects(async () => plugin.tools[id].call({}), /COMFYUI_TRUSTED_HOST_REQUIRED/)
  }
  for (const change of [{ packageId: 'wrong' }, { version: '9.0.0' }, { contract: 'wrong' }]) await assert.rejects(entry.createPlugin({ ...identity, ...change }), /COMFYUI_FACTORY_SCOPE/)
})
test('host requires a network port and rejects unknown configuration and malformed credential fields', () => {
  assert.equal(typeof hostModule.createComfyUILinkHostServices, 'function')
  assert.throws(() => hostModule.createComfyUILinkHostServices(), /COMFYUI_TRANSPORT_REQUIRED/)
  for (const configuration of [{ url: 'https://evil.test' }, { connections: [] }, { connections: { a: { server: 'http://localhost', apiKey: 'secret' } } }, { connections: { a: { token_env: 'BAD-NAME' } } }, { connections: { a: { user: 'a\nb' } } }]) {
    assert.throws(() => harness(undefined, configuration), /COMFYUI_CONFIG_INVALID/)
  }
})
test('resources lists configured connections without network or secrets and reports invalid servers as null', async () => {
  const { call, seen } = harness(undefined, { connections: {
    good: { server: 'https://comfy.example.test/root///', token_env: 'COMFY_TOKEN', user: 'alice' },
    bad: { server: 'https://comfy.example.test?secret=x' }, broken: null,
  } })
  assert.deepEqual(await call('resources', { resource: 'connections' }), [
    { id: 'good', server: 'https://comfy.example.test/root' }, { id: 'bad', server: null }, { id: 'broken', server: null },
  ])
  assert.equal(seen.length, 0)
})
test('resources builds all live GET endpoints and encodes model or class segments', async () => {
  const { call, seen } = harness(async () => response({ live: true }))
  for (const resource of ['models', 'object_info', 'system_stats', 'queue']) assert.deepEqual(await call('resources', { connection: 'studio', resource }), { live: true })
  await call('resources', { connection: 'studio', resource: 'models', name: '中文 name#?' })
  await call('resources', { connection: 'studio', resource: 'object_info', name: 'Load Image' })
  assert.deepEqual(seen.map(row => row.url), ['models', 'object_info', 'system_stats', 'queue', 'models/%E4%B8%AD%E6%96%87%20name%23%3F', 'object_info/Load%20Image'].map(path => 'https://comfy.example.test/base/' + path))
  assert.ok(seen.every(row => row.init.method === 'GET' && row.init.redirect === 'manual' && row.init.body === undefined))
})
test('resources rejects invalid enums, misplaced name, unknown fields and unknown connection', async () => {
  const { call, seen } = harness()
  for (const input of [{ resource: 'files' }, ...['connections', 'queue', 'system_stats'].map(resource => ({ resource, name: 'x' })), { resource: 'models', connection: 'studio', url: 'https://evil.test' }]) await assert.rejects(call('resources', input), /COMFYUI_INPUT_INVALID/)
  await assert.rejects(call('resources', { resource: 'models', connection: 'missing' }), /COMFYUI_CONNECTION_UNKNOWN/)
  assert.equal(seen.length, 0)
})
test('server normalization rejects credentials, query, fragment, control bytes and non-HTTP URLs', async () => {
  for (const server of ['https://u:p@comfy.test', 'https://comfy.test?x=1', 'https://comfy.test#frag', 'https://comfy.test?', 'https://comfy.test#', 'file:///tmp/a', 'https://comfy.test/\nx']) {
    const { call, seen } = harness(undefined, { connections: { studio: { server } } })
    await assert.rejects(call('resources', { resource: 'queue', connection: 'studio' }), /COMFYUI_SERVER_INVALID/)
    assert.equal(seen.length, 0)
  }
})
test('path segments reject traversal, separators and line injection before network', async () => {
  const { call, seen } = harness()
  for (const name of ['.', '..', 'a/b', 'a\\b', 'a\nb', 'a\rb', 'a\0b', '']) {
    await assert.rejects(call('resources', { connection: 'studio', resource: 'models', name }), /COMFYUI_SEGMENT_INVALID/)
    await assert.rejects(call('history', { connection: 'studio', prompt_id: name }), /COMFYUI_SEGMENT_INVALID/)
  }
  assert.equal(seen.length, 0)
})
test('submit sends a native API graph once with optional existing targets and returns prompt_id', async () => {
  const { call, seen } = harness(async () => response({ prompt_id: 'job-1', number: 2, node_errors: {} }))
  const result = await call('submit', { connection: 'studio', prompt: graph, partial_execution_targets: ['1'] })
  assert.equal(result.prompt_id, 'job-1'); assert.equal(seen.length, 1)
  assert.equal(seen[0].url, 'https://comfy.example.test/base/prompt'); assert.equal(seen[0].init.method, 'POST')
  assert.deepEqual(JSON.parse(seen[0].init.body), { prompt: graph, partial_execution_targets: ['1'] })
  assert.equal(seen[0].init.headers['Content-Type'], 'application/json')
})
test('submit rejects empty/editor/invalid graphs and missing partial targets without dispatch', async () => {
  const { call, seen } = harness()
  for (const prompt of [null, [], {}, { nodes: [] }, { x: { class_type: '', inputs: {} } }, { x: { class_type: ' ', inputs: {} } }, { x: { class_type: 'A', inputs: [] } }]) await assert.rejects(call('submit', { connection: 'studio', prompt }), /COMFYUI_PROMPT_INVALID/)
  for (const partial_execution_targets of [[], ['missing'], [1], '1']) await assert.rejects(call('submit', { connection: 'studio', prompt: graph, partial_execution_targets }), /COMFYUI_TARGETS_INVALID/)
  assert.equal(seen.length, 0)
})
test('unconfirmed POST transport, HTTP and malformed-response failures warn against blind retries', async () => {
  for (const send of [async () => { throw new Error('secret-token') }, async () => response({}, { status: 500 }), async () => response({}), async () => response({}, { bytes: enc('invalid') })]) {
    const { call, seen } = harness(send)
    await assert.rejects(call('submit', { connection: 'studio', prompt: graph }), error => /提交未确认.*重试前先查 ComfyUI 队列\/历史/.test(error.message) && !error.message.includes('secret-token'))
    assert.equal(seen.length, 1)
  }
})
test('history preserves empty pending and completed payloads and encodes the prompt ID', async () => {
  const completed = { job: { outputs: { '1': { images: [{ filename: 'image.png', subfolder: '', type: 'output' }] } } } }
  const { call, seen } = harness(async url => response(url.endsWith('/pending') ? {} : completed))
  assert.deepEqual(await call('history', { connection: 'studio', prompt_id: 'pending' }), {})
  assert.deepEqual(await call('history', { connection: 'studio', prompt_id: 'job ?中文' }), completed)
  assert.ok(seen[1].url.endsWith('/history/job%20%3F%E4%B8%AD%E6%96%87'))
})
test('view encodes query fields and returns unchanged original image bytes with default type', async () => {
  const { call, seen } = harness(async () => response(null, { bytes: Uint8Array.of(0, 255, 128, 1), mime: 'image/png; charset=binary' }))
  assert.deepEqual(await call('view', { connection: 'studio', filename: '中文 &a.png', subfolder: 'nested/images' }), { mime_type: 'image/png', base64: 'AP+AAQ==' })
  const query = new URL(seen[0].url).searchParams
  assert.equal(query.get('filename'), '中文 &a.png'); assert.equal(query.get('subfolder'), 'nested/images'); assert.equal(query.get('type'), 'output')
  for (const type of ['input', 'temp']) await call('view', { connection: 'studio', filename: 'a.png', type })
  assert.equal(new URL(seen[2].url).searchParams.get('type'), 'temp')
})
test('view rejects bad type or filename and non-image content types', async () => {
  const { call, seen } = harness()
  for (const input of [{ filename: 'a', type: 'other' }, { filename: '' }, { filename: 'a', subfolder: 1 }]) await assert.rejects(call('view', { connection: 'studio', ...input }), /COMFYUI_INPUT_INVALID/)
  assert.equal(seen.length, 0)
  await assert.rejects(call('view', { connection: 'studio', filename: 'a' }), /COMFYUI_IMAGE_REQUIRED/)
})
test('host configuration port resolves token names without reading ambient credentials', async () => {
  const names = []
  const config = { connections: { studio: { server: 'http://localhost:8188/', token_env: 'COMFY_TOKEN', user: 'alice' } } }
  const { call, seen, host } = harness(undefined, config, { async readToken(name, context) { names.push(name); assert.ok(context.signal); return 'fixture-token' } })
  await call('resources', { resource: 'queue', connection: 'studio' })
  assert.deepEqual(names, ['COMFY_TOKEN'])
  assert.equal(seen[0].init.headers.Authorization, 'Bearer fixture-token'); assert.equal(seen[0].init.headers['Comfy-User'], 'alice')
  assert.equal(JSON.stringify(host.requestProfiles).includes('fixture-token'), false)
  assert.ok(Object.values(host.requestProfiles).some(profile => profile.origin === 'http://localhost:8188'))
  await assert.rejects(harness(undefined, config).call('resources', { resource: 'queue', connection: 'studio' }), /COMFYUI_CONFIGURATION_PORT_REQUIRED/)
  for (const token of ['', 'a\rb']) await assert.rejects(harness(undefined, config, { readToken: async () => token }).call('resources', { resource: 'queue', connection: 'studio' }), /COMFYUI_TOKEN_INVALID/)
})
test('every 3xx redirect and unexpectedly followed response is refused and its body cancelled', async () => {
  for (const status of [300, 301, 302, 303, 304, 307, 308, 399]) {
    let cancelled = 0
    const { call, seen } = harness(async () => response({}, { status, onCancel: () => cancelled++ }))
    await assert.rejects(call('resources', { resource: 'queue', connection: 'studio' }), /COMFYUI_REDIRECT_DENIED/)
    assert.equal(cancelled, 1); assert.equal(seen[0].init.redirect, 'manual')
  }
  await assert.rejects(harness(async () => ({ ...response(), redirected: true })).call('history', { connection: 'studio', prompt_id: 'p' }), /COMFYUI_REDIRECT_DENIED/)
})
test('16 MiB response limit is enforced on streamed bytes even without Content-Length', async () => {
  const limit = 16 * 1024 * 1024
  const full = new Uint8Array(limit)
  const exact = harness(async () => response(null, { bytes: full, mime: 'image/png' }))
  assert.equal((await exact.call('view', { connection: 'studio', filename: 'a.png' })).base64.length, Math.ceil(limit / 3) * 4)
  let cancelled = 0
  const over = harness(async () => response(null, { bytes: [full, Uint8Array.of(1)], onCancel: () => cancelled++ }))
  await assert.rejects(over.call('history', { connection: 'studio', prompt_id: 'p' }), /COMFYUI_RESPONSE_TOO_LARGE/)
  assert.ok(cancelled > 0)
  await assert.rejects(harness(async () => response({}, { headers: { 'content-length': String(limit + 1) } })).call('history', { connection: 'studio', prompt_id: 'p' }), /COMFYUI_RESPONSE_TOO_LARGE/)
})
test('pure base64 matches published vectors, UTF-8 Chinese and all binary byte values', () => {
  assert.equal(typeof protocol.encodeBase64, 'function')
  for (const [input, expected] of [['', ''], ['f', 'Zg=='], ['fo', 'Zm8='], ['foo', 'Zm9v'], ['foob', 'Zm9vYg=='], ['fooba', 'Zm9vYmE='], ['foobar', 'Zm9vYmFy'], ['中文', '5Lit5paH']]) assert.equal(protocol.encodeBase64(enc(input)), expected)
  assert.equal(protocol.encodeBase64(Uint8Array.of(0, 255, 128, 1)), 'AP+AAQ==')
  const binary = Uint8Array.from({ length: 256 }, (_, i) => i)
  assert.equal(protocol.encodeBase64(binary), Buffer.from(binary).toString('base64'))
  assert.equal(protocol.utf8Size('中文😀'), 10)
})
test('31 MiB tool JSON-line limit measures escaped serialized bytes rather than character count', () => {
  assert.equal(typeof protocol.assertResultFits, 'function')
  assert.doesNotThrow(() => protocol.assertResultFits({ text: '中文' }))
  assert.throws(() => protocol.assertResultFits({ text: '"'.repeat(8 * 1024 * 1024) }), /COMFYUI_RESULT_TOO_LARGE/)
})
test('payload pollution, inherited input, cycles and unknown override fields are rejected', async () => {
  const { call, seen } = harness()
  for (const key of ['__proto__', 'constructor', 'prototype']) {
    const bad = JSON.parse('{"1":{"class_type":"A","inputs":{"' + key + '":{"polluted":true}}}}')
    await assert.rejects(call('submit', { connection: 'studio', prompt: bad }), /COMFYUI_PAYLOAD_INVALID/)
    const hostile = harness(async () => response(JSON.parse('{"' + key + '":{"polluted":true}}')))
    await assert.rejects(hostile.call('history', { connection: 'studio', prompt_id: 'p' }), /COMFYUI_PAYLOAD_INVALID/)
  }
  const inherited = Object.assign(Object.create({ leaked: true }), { connection: 'studio', prompt_id: 'p' })
  await assert.rejects(call('history', inherited), /COMFYUI_PAYLOAD_INVALID/)
  const cycle = {}; cycle.self = cycle
  await assert.rejects(call('submit', { connection: 'studio', prompt: { x: { class_type: 'A', inputs: cycle } } }), /COMFYUI_PAYLOAD_INVALID/)
  await assert.rejects(call('history', { connection: 'studio', prompt_id: 'p', headers: {} }), /COMFYUI_INPUT_INVALID/)
  assert.equal(seen.length, 0); assert.equal({}.polluted, undefined)
})
test('sparse targets and inherited null-prototype payloads cannot bypass graph validation', async () => {
  const { call, seen } = harness()
  await assert.rejects(call('submit', { connection: 'studio', prompt: graph, partial_execution_targets: new Array(1) }), /COMFYUI_PAYLOAD_INVALID|COMFYUI_TARGETS_INVALID/)
  const inputs = Object.create(Object.assign(Object.create(null), { polluted: true }))
  await assert.rejects(call('submit', { connection: 'studio', prompt: { x: { class_type: 'A', inputs } } }), /COMFYUI_PAYLOAD_INVALID/)
  assert.equal(seen.length, 0)
})
test('the host rejects an escaped result over 31 MiB even when its response is below 16 MiB', async () => {
  const data = { text: '"'.repeat(8 * 1024 * 1024 - 32) }
  assert.ok(enc(JSON.stringify(data)).byteLength < 16 * 1024 * 1024)
  await assert.rejects(harness(async () => response(data)).call('resources', { resource: 'queue', connection: 'studio' }), /COMFYUI_RESULT_TOO_LARGE/)
})
test('empty, invalid JSON, invalid history shape and unsafe HTTP errors do not become successes', async () => {
  for (const bytes of [new Uint8Array(), enc('{bad'), Uint8Array.of(255)]) await assert.rejects(harness(async () => response(null, { bytes })).call('history', { connection: 'studio', prompt_id: 'p' }), /COMFYUI_RESPONSE_INVALID/)
  await assert.rejects(harness(async () => response([])).call('history', { connection: 'studio', prompt_id: 'p' }), /COMFYUI_RESPONSE_INVALID/)
  await assert.rejects(harness(async () => response({ error: 'fixture-secret' }, { status: 401 })).call('history', { connection: 'studio', prompt_id: 'p' }), error => error.code === 'COMFYUI_HTTP_ERROR' && !error.message.includes('fixture-secret'))
})
test('caller abort works before dispatch and during an uncooperative host request', async () => {
  const aborted = new AbortController(); aborted.abort()
  const { call, seen } = harness()
  await assert.rejects(call('history', { connection: 'studio', prompt_id: 'p' }, { abort: aborted.signal }), /CANCELLED/)
  assert.equal(seen.length, 0)
  const controller = new AbortController()
  const pending = harness(async (_url, init) => { assert.notEqual(init.signal, controller.signal); controller.abort(); return new Promise(() => {}) })
  await assert.rejects(pending.call('history', { connection: 'studio', prompt_id: 'p' }, { abort: controller.signal }), /CANCELLED/)
})
test('abort cancels body reads and POST cancellation carries submission uncertainty', async () => {
  const controller = new AbortController(); let cancelled = 0
  const { call } = harness(async () => ({ status: 200, headers: {}, body: {
    getReader() { return { async read() { controller.abort(); return new Promise(() => {}) }, async cancel() { cancelled++ }, releaseLock() {} } },
  } }))
  await assert.rejects(call('submit', { connection: 'studio', prompt: graph }, { signal: controller.signal }), /提交未确认.*CANCELLED/)
  assert.equal(cancelled, 1)
})
test('cleanup aborts active work, releases configuration state and denies later calls', async () => {
  let started
  const ready = new Promise(resolve => { started = resolve })
  const { host, call } = harness(async () => { started(); return new Promise(() => {}) })
  const pending = call('history', { connection: 'studio', prompt_id: 'p' })
  await ready; await host.close()
  await assert.rejects(pending, /COMFYUI_CLOSED/)
  await assert.rejects(call('resources', { resource: 'connections' }), /COMFYUI_CLOSED/)
  assert.deepEqual(host.requestProfiles, {})
  await assert.doesNotReject(host.close())
})
test('tool identity and account input cannot cross the host call boundary', async () => {
  const { call } = harness()
  await assert.rejects(call('unknown', {}), /COMFYUI_TOOL_UNKNOWN/)
  await assert.rejects(call('history', { connection: 'studio', prompt_id: 'p', accountRef: { packageId: 'other' } }, { accountRef: { packageId: identity.packageId } }), /COMFYUI_INPUT_INVALID/)
})
test('source evidence records locked provenance and never claims live acceptance or product wiring', () => {
  const source = jsonFile('source.json')
  assert.equal(source.taskId, 'X038'); assert.equal(source.upstream.package, 'magpie-comfyui-link')
  assert.equal(source.upstream.version, '0.2.0'); assert.equal(source.upstream.license, 'MIT')
  assert.deepEqual(source.upstream.verification, { sha512: true, shasum: true })
  assert.equal(source.acceptance.realUpstream, 'NOT_RUN'); assert.equal(source.acceptance.productionWiring, 'NOT_CONNECTED')
  assert.equal(source.implementation.importsUpstream, false)
})
test('actual calls run in the host VM with relative imports, timeout, bytes and cancellation', () => {
  const script = `
    import assert from 'node:assert/strict'
    import { readFileSync } from 'node:fs'
    import path from 'node:path'
    import { SourceTextModule, createContext } from 'node:vm'
    const root = new URL(${JSON.stringify(root.href)})
    const manifest = JSON.parse(readFileSync(new URL('ofm-plugin.json', root), 'utf8'))
    let fastTimeout = false
    const delays = [], timers = new Set()
    const context = createContext({ TextEncoder, TextDecoder, URL, URLSearchParams, AbortController, structuredClone,
      setTimeout(fn, delay) { delays.push(delay); const id = setTimeout(() => { timers.delete(id); fn() }, fastTimeout ? 1 : delay); timers.add(id); return id },
      clearTimeout(id) { timers.delete(id); clearTimeout(id) },
    }, { codeGeneration: { strings: false, wasm: false } })
    const modules = new Map()
    function moduleFor(name) {
      assert.ok(manifest.files.includes(name), 'UNDECLARED_MODULE: ' + name)
      if (!modules.has(name)) modules.set(name, new SourceTextModule(readFileSync(new URL(name, root), 'utf8'), {
        context, identifier: name,
        importModuleDynamically() { throw new Error('DYNAMIC_IMPORT_DENIED') },
      }))
      return modules.get(name)
    }
    const entry = moduleFor(manifest.main)
    await entry.link((specifier, referencing) => {
      assert.ok(specifier.startsWith('./') || specifier.startsWith('../'), 'HOST_IMPORT_DENIED: ' + specifier)
      const target = path.posix.normalize(path.posix.join(path.posix.dirname(referencing.identifier), specifier))
      assert.ok(!target.startsWith('../') && !target.startsWith('/'), 'UNSAFE_PACKAGE_PATH')
      return moduleFor(target)
    })
    await entry.evaluate()
    const api = await entry.namespace.createPlugin(${JSON.stringify(identity)})
    assert.deepEqual(Object.keys(api.tools).sort(), ['history', 'resources', 'submit', 'view'])
    const run = new SourceTextModule(\`
      import { createComfyUILinkHostServices } from './host.mjs'
      import { encodeBase64 } from './protocol.mjs'
      export async function exercise(send, tokenPort, mode) {
        const host = createComfyUILinkHostServices({ configuration: { connections: { a: { server: 'https://comfy.test', token_env: 'TOKEN' } } }, fetch: send, configurationPort: tokenPort })
        try {
          if (mode === 'timeout') return await host.services.tools.call({ toolId: 'history', input: { connection: 'a', prompt_id: 'p' } })
          const submitted = await host.services.tools.call({ toolId: 'submit', input: { connection: 'a', prompt: { '1': { class_type: 'A', inputs: {} } } } })
          const image = await host.services.tools.call({ toolId: 'view', input: { connection: 'a', filename: '中文.png' } })
          const cancelled = new AbortController(); cancelled.abort()
          let rejected = false
          try { await host.services.tools.call({ toolId: 'history', input: { connection: 'a', prompt_id: 'p' } }, { abort: cancelled.signal }) } catch (error) { rejected = error.code === 'CANCELLED' }
          return { submitted, image, rejected, encoded: encodeBase64(new TextEncoder().encode('中文')) }
        } finally { await host.close() }
      }
    \`, { context, identifier: 'exercise.mjs' })
    await run.link(specifier => moduleFor(specifier.slice(2))); await run.evaluate()
    const result = await run.namespace.exercise(async (url, init) => {
      assert.equal(init.headers.Authorization, 'Bearer fixture'); assert.equal(init.redirect, 'manual')
      const image = url.includes('/view?')
      const data = image ? Uint8Array.of(0, 255, 128, 1) : new TextEncoder().encode('{"prompt_id":"vm-job"}')
      return { status: 200, headers: { 'content-type': image ? 'image/png' : 'application/json' }, body: (async function* () { yield data })() }
    }, { readToken: async () => 'fixture' })
    assert.equal(result.submitted.prompt_id, 'vm-job'); assert.equal(result.image.base64, 'AP+AAQ==')
    assert.equal(result.encoded, '5Lit5paH'); assert.equal(result.rejected, true)
    fastTimeout = true
    await assert.rejects(run.namespace.exercise(async () => new Promise(() => {}), { readToken: async () => 'fixture' }, 'timeout'), /COMFYUI_TIMEOUT/)
    assert.ok(delays.every(delay => delay === 30000)); assert.equal(timers.size, 0)
  `
  const result = spawnSync(execPath, ['--experimental-vm-modules', '--input-type=module'], { input: script, encoding: 'utf8', timeout: 15000, windowsHide: true })
  assert.ifError(result.error)
  assert.equal(result.status, 0, result.stderr || result.stdout)
})
