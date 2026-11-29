import { ID, PROVIDER, VERSION, descriptor, copy, fail, prepareRequest } from './protocol.mjs'
import { createSenseNovaHostServices } from './host.mjs'
export async function createPlugin(context) {
  if (context?.packageId !== ID || context.version !== VERSION || !['ofm-native-mechanism/1', 'ofm-provider-api/3'].includes(context.contract)) fail('SENSENOVA_FACTORY_IDENTITY')
  return { providers: { [PROVIDER]: { describe: () => ({ packageId: ID, version: VERSION, providers: [copy(descriptor)], contributes: { providers: [copy(descriptor)] } }), 'request.prepare': prepareRequest } } }
}
export function createSenseNovaProviderRegistration({ artifactDigest, ...ports } = {}) {
  if (!/^[a-f0-9]{64}$/.test(artifactDigest ?? '')) fail('SENSENOVA_ARTIFACT_BINDING_REQUIRED')
  return { packageId: ID, providerId: PROVIDER, artifactDigest, ...createSenseNovaHostServices(ports) }
}
