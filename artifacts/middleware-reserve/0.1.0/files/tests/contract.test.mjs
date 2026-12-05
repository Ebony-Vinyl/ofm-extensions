import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { assertContract, assessManifestAdmission } from '../../../sdk/index.mjs'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const expectedFiles = ['ofm-plugin.json', 'ofm-build.json', 'main.mjs', 'protocol.mjs', 'host.mjs', 'source.json', 'LICENSE', 'NOTICE.md', 'tests/contract.test.mjs'].sort()

test('middleware-reserve API 3 contract', async t => {
  for (const file of expectedFiles) assert.ok(fs.existsSync(path.join(root, file)), `missing package implementation: ${file}`)
  const { PACKAGE_ID, VERSION, MAX_SEATS, strategies, normalizeOptions, toolDescriptors } = await import('../protocol.mjs')
  const { createPlugin } = await import('../main.mjs')
  const { createMiddlewareReserveHostServices } = await import('../host.mjs')
  const manifest = JSON.parse(fs.readFileSync(path.join(root, 'ofm-plugin.json'), 'utf8'))
  const build = JSON.parse(fs.readFileSync(path.join(root, 'ofm-build.json'), 'utf8'))
  const identity = { contract: 'ofm-native-mechanism/1', packageId: PACKAGE_ID, version: VERSION }
  const used = value => ({ account: true, known: true, used: value })

  await t.test('manifest satisfies API 3, identity and admission contracts', () => {
    assert.doesNotThrow(() => assertContract('ManifestV3', manifest))
    assert.equal(manifest.id, 'middleware-reserve')
    assert.equal(manifest.id, PACKAGE_ID)
    assert.equal(manifest.version, VERSION)
    assert.equal(manifest.kind, 'enhancement')
    assert.equal(manifest.schemaVersion, 3)
    assert.equal(manifest.providerApi, 3)
    assert.equal(assessManifestAdmission(manifest, 'install').decision, 'ALLOW')
    assert.deepEqual(manifest.permissions, { network: [], secrets: [], storage: false })
  })

  await t.test('build and manifest list every real file including tests and legal notices', () => {
    const list = directory => fs.readdirSync(directory, { withFileTypes: true }).flatMap(entry => entry.isDirectory() ? list(path.join(directory, entry.name)) : [path.relative(root, path.join(directory, entry.name)).split(path.sep).join('/')])
    assert.equal(build.schemaVersion, 1)
    assert.deepEqual([...build.files].sort(), expectedFiles)
    assert.deepEqual([...manifest.files].sort(), expectedFiles)
    assert.deepEqual(list(root).sort(), expectedFiles)
    assert.deepEqual(build.licenseFiles, ['LICENSE'])
    assert.deepEqual(build.noticeFiles, ['NOTICE.md'])
  })

  await t.test('routing is not misrepresented as a hook or unsupported contribution', async () => {
    assert.deepEqual(Object.keys(manifest.contributes), ['tools'])
    assert.deepEqual(manifest.contributes.tools, toolDescriptors)
    assert.deepEqual(Object.keys(strategies), ['ceiling', 'accounts-first'])
    assert.equal(manifest.contributes.hooks, undefined)
    assert.equal(manifest.contributes.enhancements, undefined)
    assert.equal(manifest.contributes.providers, undefined)
    assert.deepEqual(manifest.requires, [])
    assert.deepEqual(manifest.runtimeDependencies, [])
    const plugin = await createPlugin(identity)
    assert.deepEqual(Object.keys(plugin.tools), ['order'])
    assert.equal(typeof plugin.tools.order.call, 'function')
    await plugin.cleanup()
  })

  await t.test('factory rejects wrong id, version, contract and missing identity', async () => {
    for (const overrides of [{ packageId: 'other' }, { version: '9.9.9' }, { contract: 'other' }]) {
      await assert.rejects(() => createPlugin({ ...identity, ...overrides }), /RESERVE_FACTORY_IDENTITY/)
    }
    await assert.rejects(() => createPlugin(), /RESERVE_FACTORY_IDENTITY/)
    await assert.rejects(() => createPlugin(null), /RESERVE_FACTORY_IDENTITY/)
  })

  await t.test('unknown configuration is refused by pure, plugin and host boundaries', async () => {
    assert.deepEqual(normalizeOptions(), { ceiling: 80 })
    assert.throws(() => normalizeOptions({ unknown: true }), /RESERVE_OPTIONS_INVALID/)
    for (const value of [null, [], '80']) assert.throws(() => normalizeOptions(value), /RESERVE_OPTIONS_INVALID/)
    await assert.rejects(() => createPlugin({ ...identity, config: { headers: {} } }), /RESERVE_OPTIONS_INVALID/)
    await assert.rejects(() => createPlugin({ ...identity, config: null }), /RESERVE_OPTIONS_INVALID/)
    assert.throws(() => createMiddlewareReserveHostServices({ configuration: { url: 'https://invalid.example' } }), /RESERVE_OPTIONS_INVALID/)
  })

  await t.test('ceiling preserves tier boundaries, unknown quota and resting-last priority', () => {
    const seats = [used(90), used(79), used(80), { known: false, used: 100 }, used(81), { ...used(0), resting: true }, { ...used(85), resting: true }, { used: 99 }]
    assert.deepEqual(strategies.ceiling('pool', seats), [1, 3, 7, 2, 4, 0, 5, 6])
    assert.deepEqual(strategies.ceiling('pool', [{ account: false, known: true, used: 90 }, { account: true, known: false, used: 100 }]), [1, 0])
  })

  await t.test('ceiling sorts two over-limit seats by usage, including resting seats', () => {
    assert.deepEqual(strategies.ceiling('', [used(99), used(80), used(85)]), [1, 2, 0])
    assert.deepEqual(strategies.ceiling('', [{ ...used(99), resting: true }, { ...used(80), resting: true }]), [1, 0])
    assert.deepEqual(strategies.ceiling('', [{ ...used(99), resting: true }, { ...used(20), resting: true }]), [0, 1])
  })

  await t.test('ceiling keeps listed order below the threshold and on every tie', () => {
    assert.deepEqual(strategies.ceiling('', [used(70), used(5), { known: false, used: 100 }, used(79)]), [0, 1, 2, 3])
    assert.deepEqual(strategies.ceiling('', [used(90), used(90), used(90)]), [0, 1, 2])
    assert.deepEqual(strategies.ceiling('', [{ resting: true }, { resting: true }, { resting: true }]), [0, 1, 2])
  })

  await t.test('ceiling falls back for every invalid numeric option without coercion', () => {
    const seats = [used(60), used(10)]
    for (const value of [undefined, 0, -1, 101, '80', '50', null, NaN, Infinity, -Infinity, 0.5, true, false, '', [50], {}]) {
      assert.equal(normalizeOptions({ ceiling: value }).ceiling, 80, `fallback for ${String(value)}`)
      assert.deepEqual(strategies.ceiling('', seats, { ceiling: value }), [0, 1])
    }
    assert.deepEqual(strategies.ceiling('', seats), [0, 1])
  })

  await t.test('ceiling accepts 50, 1, 100 and fractional thresholds within the declared range', () => {
    for (const value of [50, 1, 100, 50.5]) {
      assert.equal(normalizeOptions({ ceiling: value }).ceiling, value)
      assert.deepEqual(strategies.ceiling('', [used(value), used(value - 0.5), used(100)], { ceiling: value }), [1, 0, 2])
    }
  })

  await t.test('accounts-first places active subscriptions before active API keys', () => {
    const seats = [{ weight: 5, tokens: 1 }, used(70), { account: true, known: false, used: 99 }, { resting: true, weight: 99 }, { weight: 2, tokens: 100 }, used(10), { ...used(0), resting: true }]
    assert.deepEqual(strategies['accounts-first']('', seats), [2, 5, 1, 0, 4, 3, 6])
  })

  await t.test('accounts-first compares known usage and treats unknown account usage as zero', () => {
    assert.deepEqual(strategies['accounts-first']('', [used(90), { account: true, known: false, used: 99 }, used(0), used(5)]), [1, 2, 3, 0])
  })

  await t.test('accounts-first orders keys by descending weight then ascending tokens', () => {
    const seats = [{ weight: 1, tokens: 0 }, { weight: 5, tokens: 10 }, { weight: 5, tokens: 3 }, { tokens: 1 }, { weight: 0, tokens: 2 }]
    assert.deepEqual(strategies['accounts-first']('', seats), [2, 1, 0, 3, 4])
  })

  await t.test('resting account/key mixtures retain listed order instead of account priority', () => {
    const key = { resting: true, weight: 100, tokens: 0 }
    const account = { ...used(0), resting: true }
    assert.deepEqual(strategies['accounts-first']('', [key, account]), [0, 1])
    assert.deepEqual(strategies['accounts-first']('', [account, key]), [0, 1])
    assert.deepEqual(strategies['accounts-first']('', [account, {}, key]), [1, 0, 2])
  })

  await t.test('resting peers still use their account or key within-tier comparators', () => {
    assert.deepEqual(strategies['accounts-first']('', [{ ...used(90), resting: true }, { ...used(10), resting: true }]), [1, 0])
    assert.deepEqual(strategies['accounts-first']('', [{ resting: true, weight: 1, tokens: 0 }, { resting: true, weight: 2, tokens: 4 }]), [1, 0])
  })

  await t.test('accounts-first retains order on exact account and key ties', () => {
    assert.deepEqual(strategies['accounts-first']('', [used(30), used(30), used(30)]), [0, 1, 2])
    assert.deepEqual(strategies['accounts-first']('', [{ weight: 1, tokens: 2 }, { weight: 1, tokens: 2 }, { weight: 1, tokens: 2 }]), [0, 1, 2])
  })

  await t.test('missing and nonnumeric seat fields use documented comparison defaults', () => {
    const seats = [{}, { account: true, known: true }, { account: true, known: true, used: '90' }, { weight: '9', tokens: '2' }]
    assert.deepEqual(strategies.ceiling('', seats), [0, 1, 2, 3])
    assert.deepEqual(strategies['accounts-first']('', seats), [1, 2, 0, 3])
    assert.deepEqual(strategies['accounts-first']('', [{ weight: 0, tokens: 8 }, { weight: 1, tokens: 2 }, { weight: 2, tokens: 999 }, {}]), [2, 3, 1, 0])
  })

  await t.test('both strategies handle empty and singleton pools', () => {
    for (const strategy of Object.values(strategies)) {
      assert.deepEqual(strategy('', []), [])
      assert.deepEqual(strategy('', [{}]), [0])
      assert.deepEqual(strategy('', [{ resting: true }]), [0])
    }
  })

  await t.test('randomized orders are deterministic complete permutations without duplicate indexes', () => {
    let seed = 0x34c0ffee
    const random = limit => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return seed % limit }
    for (let round = 0; round < 250; round++) {
      const seats = Array.from({ length: random(80) }, (_, key) => ({ key: String(key), account: random(2) === 1, known: random(2) === 1, used: random(101), soon: random(2) === 1, pace: random(10), weight: random(5), resting: random(3) === 0, tokens: random(10000) }))
      const wanted = seats.map((_, index) => index)
      for (const strategy of Object.values(strategies)) {
        const actual = strategy('fixture', seats, { ceiling: 1 + random(100) })
        assert.equal(actual.length, seats.length)
        assert.equal(new Set(actual).size, seats.length)
        assert.deepEqual([...actual].sort((a, b) => a - b), wanted)
      }
    }
  })

  await t.test('sorting is immutable and ignores pool names and unrelated seat metadata', () => {
    const seats = Object.freeze([Object.freeze({ ...used(90), key: 'a', soon: true, pace: 99 }), Object.freeze({ ...used(20), key: 'b', soon: false, pace: 0 })])
    const before = structuredClone(seats)
    const options = Object.freeze({ ceiling: 80 })
    for (const strategy of Object.values(strategies)) {
      assert.deepEqual(strategy('one', seats, options), [1, 0])
      assert.deepEqual(strategy('two', seats, options), [1, 0])
    }
    assert.deepEqual(seats, before)
    assert.deepEqual(options, { ceiling: 80 })
  })

  await t.test('invalid seat containers, sparse arrays and excessive pools fail closed', () => {
    for (const strategy of Object.values(strategies)) {
      for (const invalid of [undefined, null, {}, 'seats', [null], [1], [[]], Array(2), Array.from({ length: MAX_SEATS + 1 }, () => ({}))]) {
        assert.throws(() => strategy('', invalid), /RESERVE_SEATS_INVALID|RESERVE_PAYLOAD_INVALID/)
      }
    }
  })

  await t.test('prototype-pollution keys are rejected in seats, options and nested metadata', () => {
    for (const key of ['__proto__', 'constructor', 'prototype']) {
      const polluted = JSON.parse(`{"${key}":{"polluted":true}}`)
      for (const strategy of Object.values(strategies)) assert.throws(() => strategy('', [{ metadata: polluted }]), /RESERVE_PAYLOAD_INVALID/)
      assert.throws(() => normalizeOptions(polluted), /RESERVE_PAYLOAD_INVALID/)
      assert.throws(() => normalizeOptions({ ceiling: polluted }), /RESERVE_PAYLOAD_INVALID/)
    }
    assert.equal({}.polluted, undefined)
  })

  await t.test('cycles, custom prototypes and accessors are rejected without invoking getters', () => {
    const cycle = {}; cycle.self = cycle
    let reads = 0
    const getter = { get used() { reads++; return 0 } }
    for (const bad of [cycle, getter, Object.create({ resting: true }), new Date(0)]) {
      for (const strategy of Object.values(strategies)) assert.throws(() => strategy('', [bad]), /RESERVE_PAYLOAD_INVALID/)
    }
    assert.equal(reads, 0)
  })

  await t.test('the real tools/order handler returns a permutation with configured and per-call options', async () => {
    const plugin = await createPlugin({ ...identity, config: { ceiling: 50 } })
    const input = { strategy: 'ceiling', pool: 'preview', seats: [used(60), used(10)] }
    assert.deepEqual(await plugin.tools.order.call({ input }), [1, 0])
    assert.deepEqual(await plugin.tools.order.call({ input: { ...input, options: { ceiling: 80 } } }), [0, 1])
    assert.deepEqual(await plugin.tools.order.call({ input: { strategy: 'accounts-first', seats: [{}, used(20)] } }), [1, 0])
    await plugin.cleanup()
  })

  await t.test('tool calls reject unknown strategies, keys and hostile payloads', async () => {
    const plugin = await createPlugin(identity)
    for (const input of [null, {}, { strategy: 'unknown', seats: [] }, { strategy: 'constructor', seats: [] }, { strategy: 'ceiling', seats: [], pool: 1 }, { strategy: 'ceiling', seats: [], headers: {} }, { strategy: 'ceiling', seats: [], options: { unknown: 1 } }, JSON.parse('{"strategy":"ceiling","seats":[],"__proto__":{}}')]) {
      await assert.rejects(() => plugin.tools.order.call({ input }), /RESERVE_(TOOL_INPUT|OPTIONS|PAYLOAD)_INVALID/)
    }
    await plugin.cleanup()
  })

  await t.test('an aborted tool call fails with cancellation instead of reporting an order', async () => {
    const plugin = await createPlugin(identity)
    const controller = new AbortController(); controller.abort()
    await assert.rejects(() => plugin.tools.order.call({ input: { strategy: 'ceiling', seats: [] } }, { signal: controller.signal }), /CANCELLED/)
    await plugin.cleanup()
  })

  await t.test('plugin cleanup is idempotent, disables captured handlers and isolates instances', async () => {
    const plugin = await createPlugin({ ...identity, config: { ceiling: 50 } })
    const other = await createPlugin(identity)
    const call = plugin.tools.order.call
    const envelope = { input: { strategy: 'ceiling', seats: [used(60), used(10)] } }
    await plugin.cleanup(); await plugin.cleanup()
    await assert.rejects(() => call(envelope), /RESERVE_CLOSED/)
    assert.deepEqual(await other.tools.order.call(envelope), [0, 1])
    assert.deepEqual(strategies.ceiling('', envelope.input.seats), [0, 1])
    await other.cleanup()
  })

  await t.test('host factory requires configuration and exposes the actual supported tool bridge', async () => {
    assert.throws(() => createMiddlewareReserveHostServices(), /RESERVE_CONFIGURATION_REQUIRED/)
    const host = createMiddlewareReserveHostServices({ configuration: { ceiling: 50 } })
    assert.equal(host.adapter, null)
    assert.equal(host.providerDescriptor, null)
    assert.deepEqual(host.requestProfiles, {})
    assert.deepEqual(host.credentialBindings, [])
    assert.equal(host.integrationStatus.realUpstream, 'NOT_RUN')
    assert.equal(host.integrationStatus.productionRegistration, 'NOT_CONNECTED')
    assert.equal(host.integrationStatus.routingStrategies, 'NOT_SUPPORTED')
    assert.deepEqual(await host.services.tools.call({ toolId: 'order', input: { strategy: 'ceiling', seats: [used(60), used(10)] } }), [1, 0])
    await assert.rejects(() => host.services.tools.call({ toolId: 'other', input: {} }), /RESERVE_TOOL_UNKNOWN/)
    await host.close(); await host.close()
    await assert.rejects(() => host.services.tools.call({ toolId: 'order', input: { strategy: 'ceiling', seats: [] } }), /RESERVE_CLOSED/)
  })

  await t.test('source records the verified npm archive, task, routing gap and actual acceptance limits', () => {
    const source = JSON.parse(fs.readFileSync(path.join(root, 'source.json'), 'utf8'))
    assert.equal(source.taskId, 'X034')
    assert.equal(source.upstream.package, '@magpie-community/middleware-reserve')
    assert.equal(source.upstream.version, '0.1.0')
    assert.equal(source.upstream.license, 'MIT')
    assert.equal(source.upstream.integrity, 'sha512-rFtHdBSdRFYnZQCLAHRq6NZYAfl0VhXSSvTAdNU/3qK6zzyzwpt1qpwlIKbYQNvV2ZjcOwoN8Fhh60/BWUjx3A==')
    assert.equal(source.upstream.shasum, '5e19a3ffe2609bf449e4f981414aee2cd2488c6b')
    assert.equal(source.acceptance.realUpstream, 'NOT_RUN')
    assert.equal(source.acceptance.productionWiring, 'NOT_CONNECTED')
    assert.equal(source.implementation.importsUpstream, false)
    assert.ok(source.gaps.some(gap => /spec\.mjs:5-7/.test(gap) && /routing/.test(gap)))
    assert.ok(source.gaps.some(gap => /spec\.mjs:171-176/.test(gap) && /minProperties/.test(gap)))
  })

  await t.test('all runtime files are static relative-import-only and avoid unavailable capabilities', () => {
    const denied = /\b(?:process|globalThis|WebAssembly|importScripts|child_process|worker_threads|Buffer|fetch|crypto|setInterval|queueMicrotask|atob|btoa)\b|\bglobal\s*\.|\b(?:require|Function|eval)\s*\(/
    for (const file of ['main.mjs', 'protocol.mjs', 'host.mjs']) {
      const source = fs.readFileSync(path.join(root, file), 'utf8')
      assert.doesNotMatch(source, denied, file)
      assert.doesNotMatch(source, /\bimport\s*\(/, file)
      for (const match of source.matchAll(/(?:import|export)\s+[^'"\n]*?from\s*['"]([^'"]+)['"]/g)) assert.match(match[1], /^\.{1,2}\//)
    }
  })

  await t.test('entry, pure strategies, tool execution, rejection and cleanup run inside the host VM', () => {
    const script = `
      import assert from 'node:assert/strict'
      import { readFileSync } from 'node:fs'
      import path from 'node:path'
      import { SourceTextModule, createContext } from 'node:vm'
      const root = new URL(${JSON.stringify(new URL('../', import.meta.url).href)})
      const manifest = JSON.parse(readFileSync(new URL('ofm-plugin.json', root), 'utf8'))
      const context = createContext({ setTimeout, clearTimeout, TextEncoder, TextDecoder, AbortController, URL, URLSearchParams, structuredClone, console: Object.freeze({ log() {}, warn() {}, error() {} }) }, { codeGeneration: { strings: false, wasm: false } })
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
      const plugin = await entry.namespace.createPlugin({ contract: 'ofm-native-mechanism/1', packageId: manifest.id, version: manifest.version })
      const seats = [{ account: true, known: true, used: 90 }, { account: false, weight: 2, tokens: 0 }, { account: true, known: false, used: 99 }]
      const pure = modules.get('protocol.mjs').namespace.strategies
      assert.equal(JSON.stringify(pure.ceiling('vm', seats)), '[1,2,0]')
      assert.equal(JSON.stringify(pure['accounts-first']('vm', seats)), '[2,0,1]')
      assert.equal(JSON.stringify(await plugin.tools.order.call({ input: { strategy: 'ceiling', seats } })), '[1,2,0]')
      await assert.rejects(() => plugin.tools.order.call({ input: { strategy: 'nope', seats } }), /RESERVE_TOOL_INPUT_INVALID/)
      await assert.rejects(() => plugin.tools.order.call({ input: { strategy: 'ceiling', seats: JSON.parse('[{"__proto__":{}}]') } }), /RESERVE_PAYLOAD_INVALID/)
      const controller = new AbortController(); controller.abort()
      await assert.rejects(() => plugin.tools.order.call({ input: { strategy: 'ceiling', seats } }, { signal: controller.signal }), /CANCELLED/)
      await plugin.cleanup()
      await assert.rejects(() => plugin.tools.order.call({ input: { strategy: 'ceiling', seats } }), /RESERVE_CLOSED/)
    `
    const result = spawnSync(process.execPath, ['--experimental-vm-modules', '--input-type=module', '-e', script], { encoding: 'utf8', timeout: 15000, windowsHide: true })
    assert.ifError(result.error)
    assert.equal(result.status, 0, result.stderr || result.stdout)
  })
})
