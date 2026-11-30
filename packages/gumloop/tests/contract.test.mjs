import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, existsSync } from 'node:fs'
import { resolve, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createGumloopProviderRegistration, createPlugin } from '../main.mjs'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')

test('package manifest and build definition agree on every shipped file', () => {
  const manifest = JSON.parse(readFileSync(resolve(root, 'ofm-plugin.json'), 'utf8'))
  const build = JSON.parse(readFileSync(resolve(root, 'ofm-build.json'), 'utf8'))
  assert.deepEqual(build.files, manifest.files)
  for (const file of build.files) assert.equal(existsSync(resolve(root, file)), true, `missing package file: ${file}`)
  assert.deepEqual(build.licenseFiles, ['LICENSE'])
  assert.deepEqual(build.noticeFiles, ['NOTICE.md'])
})

test('Gumloop capability declarations stay bound to the locked source and fail closed without host services', () => {
  const manifest = JSON.parse(readFileSync(resolve(root, 'ofm-plugin.json'), 'utf8'))
  const source = JSON.parse(readFileSync(resolve(root, 'source-review.json'), 'utf8'))
  const provider = manifest.contributes.providers[0]
  assert.equal(manifest.id, 'gumloop')
  assert.equal(manifest.version, '0.1.0')
  assert.equal(source.taskId, 'C002')
  assert.equal(source.source.commit, 'd065859462647722214164d5112279815d70d0c5')
  assert.equal(source.source.files.length, 11)
  assert.ok(source.source.files.every(row => /^[a-f0-9]{64}$/.test(row.sha256)))
  assert.deepEqual(provider.models, [])
  assert.deepEqual(provider.actions, [])
  assert.ok(manifest.requires.includes('private-provider-services'))
  assert.equal(source.capabilities.usage, 'upstream has no documented balance endpoint; source package estimates credits locally; OFM estimate not implemented')
  assert.equal(source.capabilities.realBehavior, 'NOT_RUN')
})

test('Gumloop exposes the Provider API 3 factory and an artifact-bound host registration', async () => {
  const plugin = await createPlugin({ contract: 'ofm-provider-api/3', packageId: 'gumloop', version: '0.1.0' })
  assert.equal(plugin.providers.gumloop.describe().providers[0].id, 'gumloop')
  const registration = createGumloopProviderRegistration({ artifactDigest: 'a'.repeat(64), clock: () => 1 })
  assert.equal(registration.packageId, 'gumloop')
  assert.equal(registration.providerId, 'gumloop')
  assert.equal(typeof registration.adapter.begin, 'function')
  assert.equal(typeof registration.services.read.methods['models.list'], 'function')
  assert.equal(typeof registration.onHttpFailure, 'function')
  await registration.close()
  assert.throws(() => createGumloopProviderRegistration({ artifactDigest: 'bad' }), /GUMLOOP_ARTIFACT_BINDING_REQUIRED/)
})

test('artifact registration forwards host adapters through normal-catalog login', async t => {
  let normalized = 0
  const registration = createGumloopProviderRegistration({
    artifactDigest: 'a'.repeat(64), clock: () => 100,
    authPorts: { bootstrapJson: async () => ({ status: 200, data: { model_groups: [{ options: [{ value: 'glm-5.3', label: 'GLM 5.3', status: 'active', metadata: { capabilities: ['functions'] } }] }] } }) },
    adapters: { models: { normalize(rows) { normalized++; return rows } } },
  })
  t.after(() => registration.close())
  const result = await registration.adapter.begin({
    packageId: 'gumloop', providerId: 'gumloop', method: { id: 'api-key' },
    transactionId: 'transaction-registration', nonce: 'fixture-nonce-1234567890',
    signal: new AbortController().signal, input: { apiKey: 'fixture-api-key', userId: 'fixture-user-id' },
  })
  assert.equal(result.state, 'completed')
  assert.equal(normalized, 1)
})
