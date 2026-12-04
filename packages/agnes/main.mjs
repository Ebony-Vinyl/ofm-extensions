import { PACKAGE_ID, VERSION, providerDescriptor, prepareChat, clone, fail } from './protocol.mjs'
import { createAgnesHostServices } from './host.mjs'
export async function createPlugin(context = {}) {
  if (!['ofm-provider-api/3', 'ofm-native-mechanism/1'].includes(context.contract) || context.packageId !== PACKAGE_ID || context.version !== VERSION) fail('AGNES_FACTORY_IDENTITY_MISMATCH')
  return { providers: { agnes: { describe() { const descriptor = clone(providerDescriptor); return { packageId: PACKAGE_ID, version: VERSION, providers: [descriptor], contributes: { providers: [descriptor] } } }, 'request.prepare': prepareChat } } }
}
export function createAgnesProviderRegistration({ artifactDigest, ...ports } = {}) {
  if (!/^[a-f0-9]{64}$/.test(artifactDigest ?? '')) fail('AGNES_ARTIFACT_BINDING_REQUIRED')
  const host = createAgnesHostServices(ports)
  // candidate.mjs currently reads registration.services.services.read.
  return { packageId: PACKAGE_ID, providerId: PACKAGE_ID, artifactDigest, adapter: host.adapter, credentialBindings: host.credentialBindings, requestProfiles: host.requestProfiles, services: host, close: host.close }
}
