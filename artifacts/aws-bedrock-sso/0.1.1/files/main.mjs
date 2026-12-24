import { PACKAGE_ID, VERSION, descriptors, clone, fail, scoped, listModels, readUsage, prepareRequest } from './protocol.mjs'
import { createAwsBedrockSsoHostServices } from './host.mjs'

export async function createPlugin(context) {
  if (!['ofm-provider-api/3', 'ofm-native-mechanism/1'].includes(context?.contract) || context.packageId !== PACKAGE_ID || context.version !== VERSION) fail('FACTORY_IDENTITY')
  const providers = Object.fromEntries(descriptors.map(descriptor => [descriptor.id, Object.freeze({
    'models.list': (input, call) => listModels(input, call, descriptor.id),
    'models.refresh': (input, call) => listModels(input, call, descriptor.id),
    'usage.read': (input, call) => readUsage(input, call, descriptor.id),
    'request.prepare': (input, call) => { scoped(input, call, descriptor.id); return prepareRequest(input, call) },
  })]))
  return Object.freeze({ providers: Object.freeze(providers) })
}
export function createAwsBedrockSsoProviderRegistration({ artifactDigest, ...ports } = {}) {
  if (typeof artifactDigest !== 'string' || !/^[a-f0-9]{64}$/.test(artifactDigest)) fail('ARTIFACT_BINDING_REQUIRED')
  const host = createAwsBedrockSsoHostServices(ports)
  return { packageId: PACKAGE_ID, providerId: host.providerDescriptor.id, artifactDigest, ...host }
}
