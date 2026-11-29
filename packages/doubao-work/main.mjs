import { ID, VERSION, descriptor, copy, fail, prepareRequest } from './protocol.mjs'
import { createDoubaoWorkHostServices } from './host.mjs'
export async function createPlugin(context) {
  if (context?.packageId !== ID || context.version !== VERSION || !['ofm-native-mechanism/1', 'ofm-provider-api/3'].includes(context.contract)) fail('DOUBAO_FACTORY_IDENTITY')
  return { providers: { [ID]: { describe: () => ({ packageId: ID, version: VERSION, providers: [copy(descriptor)], contributes: { providers: [copy(descriptor)] } }), 'request.prepare': prepareRequest } } }
}
export function createDoubaoWorkProviderRegistration({ artifactDigest, ...ports } = {}) {
  if (!/^[a-f0-9]{64}$/.test(artifactDigest ?? '')) fail('DOUBAO_ARTIFACT_BINDING_REQUIRED')
  return { packageId: ID, providerId: ID, artifactDigest, ...createDoubaoWorkHostServices(ports) }
}
