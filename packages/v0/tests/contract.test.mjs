import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { assertContract, normalizeManifestV3 } from '../../../sdk/index.mjs'
import { createV0ProviderRegistration, createPlugin } from '../main.mjs'

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)))
const manifest = JSON.parse(fs.readFileSync(path.join(root, 'ofm-plugin.json'), 'utf8'))
const build = JSON.parse(fs.readFileSync(path.join(root, 'ofm-build.json'), 'utf8'))

test('v0 manifest satisfies the locked provider API 3 contract', () => {
  assert.doesNotThrow(() => assertContract('ManifestV3', manifest))
  const normalized = normalizeManifestV3(manifest)
  assert.equal(normalized.id, 'v0')
  assert.equal(normalized.providerApi, 3)
  assert.equal(normalized.contributes.providers[0].authMethods[0].kind, 'api-key')
  assert.deepEqual(normalized.requires, [])
})

test('factory executes through Provider API 3 and rejects mismatched identities', async () => {
  const plugin = await createPlugin({ contract: 'ofm-provider-api/3', packageId: 'v0', version: '0.1.4' })
  const description = plugin.providers.v0.describe()
  assert.equal(description.providers[0].id, 'v0')
  assert.equal(description.providers[0].requiredCapabilities.length, 0)
  assert.equal(typeof plugin.providers.v0['request.prepare'], 'function')
  await assert.rejects(createPlugin({ contract: 'ofm-provider-api/3', packageId: 'other', version: '0.1.4' }), { code: 'V0_FACTORY_IDENTITY' })
  await assert.rejects(createPlugin({ contract: 'ofm-provider-api/3', packageId: 'v0', version: '9.9.9' }), { code: 'V0_FACTORY_IDENTITY' })
})

test('host registration binds provider auth and request policy to immutable artifact bytes', async () => {
  const registration = createV0ProviderRegistration({ artifactDigest: 'a'.repeat(64) })
  assert.equal(registration.packageId, 'v0')
  assert.equal(registration.providerId, 'v0')
  assert.equal(registration.artifactDigest, 'a'.repeat(64))
  assert.equal(typeof registration.adapter.begin, 'function')
  assert.equal(registration.requestProfiles.chat.origin, 'https://api.v0.dev')
  assert.equal(registration.requestProfiles.billing.path, '/v1/user/billing')
  assert.equal(typeof registration.services.read.methods['usage.read'], 'function')
  assert.deepEqual(registration.credentialBindings, [{ target: 'header', name: 'authorization', secret: 'apiKey', prefix: 'Bearer ' }])
  assert.equal(registration.integrationStatus.productionRegistration, 'NOT_RUN')
  await registration.close()
  assert.throws(() => createV0ProviderRegistration({ artifactDigest: 'bad' }), { code: 'V0_ARTIFACT_BINDING_REQUIRED' })
})

test('package resources, license and notice are closed in the immutable build input', () => {
  assert.equal(build.schemaVersion, 1)
  assert.ok(build.files.includes('ofm-plugin.json') && build.files.includes('ofm-build.json'))
  assert.deepEqual(manifest.files, build.files)
  assert.ok(build.licenseFiles.includes('LICENSE'))
  assert.ok(build.noticeFiles.includes('NOTICE.md'))
  for (const file of build.files) assert.ok(fs.statSync(path.join(root, file)).isFile(), `missing ${file}`)
})
