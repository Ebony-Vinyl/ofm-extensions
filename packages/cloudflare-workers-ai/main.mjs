import { PACKAGE_ID, PROVIDER_ID, VERSION, fail, prepareRequest, seedModels } from './protocol.mjs'
import { createCloudflareWorkersAiHostServices } from './host.mjs'
export async function createPlugin(context) {
  if (context?.packageId !== PACKAGE_ID || context?.version !== VERSION || !['ofm-provider-api/3','ofm-native-mechanism/1'].includes(context?.contract)) fail('FACTORY_IDENTITY')
  return { providers: { [PROVIDER_ID]: { 'request.prepare': prepareRequest, 'models.list': (input, call) => seedModels(call?.accountRef ?? input.accountRef) } } }
}
export function createCloudflareWorkersAiProviderRegistration({ artifactDigest, ...ports } = {}) {
  if (!/^[a-f0-9]{64}$/.test(artifactDigest ?? '')) fail('ARTIFACT_BINDING_REQUIRED')
  const host = createCloudflareWorkersAiHostServices(ports)
  return { packageId: PACKAGE_ID, providerId: PROVIDER_ID, artifactDigest, ...host }
}
