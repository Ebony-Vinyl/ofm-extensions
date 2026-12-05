import { ID, VERSION, clone, descriptor, fail, prepareRequest } from './protocol.mjs'

export async function createPlugin(context) {
  if (!['ofm-provider-api/3', 'ofm-native-mechanism/1'].includes(context?.contract) || context.packageId !== ID || context.version !== VERSION) fail('DEVIN_FACTORY_IDENTITY')
  return { providers: { [ID]: {
    describe() { const provider = clone(descriptor); return { packageId: ID, version: VERSION, providers: [provider], contributes: { providers: [provider] } } },
    'request.prepare': prepareRequest,
  } } }
}

// Trusted Node host only. Delayed import keeps createPlugin's worker graph capability-free.
export async function createDevinProviderRegistration({ artifactDigest, ...ports } = {}) {
  if (typeof artifactDigest !== 'string' || !/^[a-f0-9]{64}$/.test(artifactDigest)) fail('DEVIN_ARTIFACT_BINDING_REQUIRED')
  const { createDevinHostServices } = await import('./host.mjs')
  return { packageId: ID, providerId: ID, artifactDigest, ...createDevinHostServices(ports) }
}
