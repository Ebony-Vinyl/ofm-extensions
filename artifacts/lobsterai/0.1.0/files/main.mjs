import { ID, VERSION, descriptor, models, prepareRequest, usageFromPayload } from './protocol.mjs'
import { clone, fail, scoped } from './runtime.mjs'
import { createLobsterAIHostServices } from './host.mjs'

export async function createPlugin(context) {
  if (!['ofm-provider-api/3', 'ofm-native-mechanism/1'].includes(context?.contract) || context.packageId !== ID || context.version !== VERSION) fail('FACTORY_IDENTITY')
  const list = (input, call) => { scoped(input, call); return models.map(row => ({ ...clone(row), accountRef: clone(call.accountRef) })) }
  return { providers: { [ID]: {
    'request.prepare': prepareRequest,
    'models.list': list,
    'models.refresh': list,
    'usage.read': (input, call) => { scoped(input, call); return usageFromPayload({}, call.accountRef) },
  } } }
}
export function createLobsterAIProviderRegistration({ artifactDigest, ...ports } = {}) {
  if (typeof artifactDigest !== 'string' || !/^[a-f0-9]{64}$/.test(artifactDigest)) fail('ARTIFACT_BINDING_REQUIRED')
  return { packageId: ID, providerId: ID, artifactDigest, ...createLobsterAIHostServices(ports), providerDescriptor: clone(descriptor) }
}
