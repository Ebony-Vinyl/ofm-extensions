import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createPlugin, createZcodeProviderRegistration } from '../main.mjs'

test('factory exposes the provider and request preparation', async () => {
  const plugin = await createPlugin({ contract: 'ofm-provider-api/3', packageId: 'zcode', version: '0.1.0' })
  assert.equal(typeof plugin.providers.zcode.describe, 'function')
  assert.equal(typeof plugin.providers.zcode['request.prepare'], 'function')
  await assert.rejects(createPlugin({ contract: 'bad', packageId: 'zcode', version: '0.1.0' }), /ZCODE_FACTORY_IDENTITY/)
})

test('entry graph loads and migration hashes work in a relative-import-only VM without Node globals', () => {
  const script = `
    import assert from 'node:assert/strict'
    import { createHash } from 'node:crypto'
    import { readFileSync } from 'node:fs'
    import path from 'node:path'
    import { SourceTextModule, createContext } from 'node:vm'
    const root = new URL(${JSON.stringify(new URL('../', import.meta.url).href)})
    const manifest = JSON.parse(readFileSync(new URL('ofm-plugin.json', root), 'utf8'))
    const context = createContext({ TextEncoder, TextDecoder, URL, URLSearchParams, AbortController, structuredClone, setTimeout, clearTimeout }, { codeGeneration: { strings: false, wasm: false } })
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
    assert.equal(typeof plugin.providers.zcode.describe, 'function')
    const raw = { zcode_jwt: 'fixture-vm-session', device_mid: 'fixture-device', user_id: '迁移用户😀' }
    const result = modules.get('legacy-import.mjs').namespace.prepareLegacyImport({ sourceKind: 'accounts', provider: 'zcode', account: { provider: 'zcode' }, credentialRaw: JSON.stringify(raw) })
    assert.equal(result.identity, createHash('sha256').update(JSON.stringify(['zcode', raw.user_id])).digest('hex'))
    assert.equal(result.identityKind, 'account')
  `
  const result = spawnSync(process.execPath, ['--experimental-vm-modules', '--input-type=module', '-e', script], { encoding: 'utf8', timeout: 15000, windowsHide: true })
  assert.ifError(result.error)
  assert.equal(result.status, 0, result.stderr || result.stdout)
})

test('registration is bound to a package artifact digest', () => {
  const registration = createZcodeProviderRegistration({ artifactDigest: 'a'.repeat(64), clock: () => 1 })
  assert.equal(registration.packageId, 'zcode')
  assert.equal(registration.requestProfiles['zcode.start.chat'].origin, 'https://zcode.z.ai')
  assert.throws(() => createZcodeProviderRegistration({ artifactDigest: 'bad' }), /ZCODE_ARTIFACT_BINDING_REQUIRED/)
})
