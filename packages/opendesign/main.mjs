import { PACKAGE_ID, VERSION, descriptor, clone, fail, prepareRequest } from './protocol.mjs'
import { createOpenDesignHostServices } from './host.mjs'

export async function createPlugin(context) {
  if (!['ofm-provider-api/3', 'ofm-native-mechanism/1'].includes(context?.contract) || context.packageId !== PACKAGE_ID || context.version !== VERSION) fail('OPENDESIGN_FACTORY_IDENTITY')
  const description = clone(descriptor)
  return { providers: { [PACKAGE_ID]: {
    describe() { return { packageId: PACKAGE_ID, version: VERSION, providers: [clone(description)], contributes: { providers: [clone(description)] } } },
    'request.prepare': prepareRequest,
  } } }
}

export function createOpenDesignProviderRegistration({ artifactDigest, ...ports } = {}) {
  if (typeof artifactDigest !== 'string' || !/^[a-f0-9]{64}$/.test(artifactDigest)) fail('OPENDESIGN_ARTIFACT_BINDING_REQUIRED')
  return { packageId: PACKAGE_ID, providerId: PACKAGE_ID, artifactDigest, ...createOpenDesignHostServices(ports) }
}
