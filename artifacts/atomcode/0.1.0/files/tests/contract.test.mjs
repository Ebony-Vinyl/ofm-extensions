import assert from 'node:assert/strict'
import test from 'node:test'
import { createAtomCodeProviderRegistration, createPlugin } from '../main.mjs'

test('plugin factory exposes AtomCode through the Provider API 3 contract', async () => {
  const plugin = await createPlugin({ contract: 'ofm-provider-api/3', packageId: 'atomcode', version: '0.1.0' })
  const description = plugin.providers.atomcode.describe()
  assert.equal(description.packageId, 'atomcode')
  assert.equal(description.providers[0].id, 'atomcode')
  assert.equal(description.providers[0].extensions.realUpstream, 'NOT_RUN')
  const prepared = plugin.providers.atomcode['request.prepare']({
    kind: 'chat', requestId: 'factory-req', accountRef: { packageId: 'atomcode', providerId: 'atomcode', accountId: 'acct-1' },
    modelId: 'atom-1', input: { model: 'atom-1', messages: [{ role: 'user', content: 'hello' }] },
    extensions: { ofmCredentialRef: { id: 'cred-1', revision: 1 } },
  })
  assert.equal(prepared.url, 'https://llm-api.atomgit.com/v1/chat/completions')
})

test('provider factory retains the current loader envelope as compatibility input', async () => {
  const plugin = await createPlugin({ contract: 'ofm-native-mechanism/1', packageId: 'atomcode', version: '0.1.0' })
  assert.equal(plugin.providers.atomcode.describe().providers[0].id, 'atomcode')
})

test('provider factory rejects mismatched contract and package identities', async () => {
  await assert.rejects(createPlugin({ contract: 'wrong', packageId: 'atomcode', version: '0.1.0' }), /ATOMCODE_FACTORY_IDENTITY/)
  await assert.rejects(createPlugin({ contract: 'ofm-provider-api/3', packageId: 'other', version: '0.1.0' }), /ATOMCODE_FACTORY_IDENTITY/)
})

test('host registration builder connects all package-owned services with artifact identity', async () => {
  const registration = createAtomCodeProviderRegistration({
    artifactDigest: 'a'.repeat(64),
    authPorts: { brokerJson: async () => ({}) },
  })
  assert.equal(registration.packageId, 'atomcode')
  assert.equal(registration.providerId, 'atomcode')
  assert.equal(registration.artifactDigest, 'a'.repeat(64))
  assert.equal(typeof registration.adapter.begin, 'function')
  assert.equal(typeof registration.adapter.step, 'function')
  assert.equal(typeof registration.adapter.refresh, 'function')
  assert.equal(registration.requestProfiles['atomcode.chat'].signerId, 'atomcode-signing-v1')
  assert.deepEqual(registration.credentialBindings, [{ target: 'header', name: 'authorization', secret: 'accessToken', prefix: 'Bearer ' }])
  assert.deepEqual(Object.keys(registration.services.read.methods).sort(), ['models.list', 'models.refresh', 'usage.read'])
  assert.equal(typeof registration.services.actions.invoke, 'function')
  assert.equal(registration.signers, undefined)
  await registration.close()
  assert.throws(() => createAtomCodeProviderRegistration({ artifactDigest: 'bad' }), /ATOMCODE_ARTIFACT_BINDING_REQUIRED/)
  const signer = (draft) => draft
  const signed = createAtomCodeProviderRegistration({ artifactDigest: 'b'.repeat(64), signer })
  assert.equal(signed.signers['atomcode-signing-v1'], signer)
  await signed.close()
  assert.throws(() => createAtomCodeProviderRegistration({ artifactDigest: 'c'.repeat(64), signer: true }), /ATOMCODE_SIGNER_PORT_INVALID/)
})
