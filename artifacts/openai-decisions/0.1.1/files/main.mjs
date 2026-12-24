import { PACKAGE_ID, PROVIDER_ID, VERSION, fail, accountKey, prepareRequest, seedModels } from './protocol.mjs'
import { createOpenaiDecisionsHostServices } from './host.mjs'
export async function createPlugin(context) {
  if (context?.packageId !== PACKAGE_ID || context?.version !== VERSION || !['ofm-provider-api/3','ofm-native-mechanism/1'].includes(context?.contract)) fail('FACTORY_IDENTITY')
  const listModels = (input, call) => {
    const ref = call?.accountRef ?? input?.accountRef
    accountKey(ref)
    if (input?.accountRef && accountKey(input.accountRef) !== accountKey(ref)) fail('ACCOUNT_SCOPE')
    return seedModels(ref)
  }
  return { providers: { [PROVIDER_ID]: { 'request.prepare': prepareRequest, 'models.list': listModels, 'models.refresh': listModels } } }
}
export function createOpenaiDecisionsProviderRegistration({ artifactDigest, ...ports } = {}) {
  if (!/^[a-f0-9]{64}$/.test(artifactDigest ?? '')) fail('ARTIFACT_BINDING_REQUIRED')
  const host = createOpenaiDecisionsHostServices(ports)
  return { packageId: PACKAGE_ID, providerId: PROVIDER_ID, artifactDigest, ...host }
}
