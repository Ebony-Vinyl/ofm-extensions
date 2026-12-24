import { PACKAGE_ID, PROVIDER_ID, VERSION, providerDescriptor, prepareRequest, clone, fail } from './protocol.mjs'
import { createCopilotHostServices } from './host.mjs'
export async function createPlugin(context = {}) {
  if (!['ofm-provider-api/3', 'ofm-native-mechanism/1'].includes(context.contract) || context.packageId !== PACKAGE_ID || context.version !== VERSION) fail('COPILOT_FACTORY_IDENTITY_MISMATCH')
  return { providers: { [PROVIDER_ID]: { describe() { const descriptor = clone(providerDescriptor); return { packageId: PACKAGE_ID, version: VERSION, providers: [descriptor], contributes: { providers: [descriptor] } } }, 'request.prepare': prepareRequest } } }
}
export function createCopilotProviderRegistration({ artifactDigest, ...ports } = {}) {
  if (!/^[a-f0-9]{64}$/.test(artifactDigest ?? '')) fail('COPILOT_ARTIFACT_BINDING_REQUIRED')
  const host = createCopilotHostServices(ports)
  return { packageId: PACKAGE_ID, providerId: PROVIDER_ID, artifactDigest, adapter: host.adapter, credentialBindings: host.credentialBindings, requestProfiles: host.requestProfiles, operations: host.operations, services: host, close: host.close }
}
