import { PACKAGE_ID, VERSION, providerDescriptor, models, clone, fail, scopedAccount, prepareRequest, parseEntitlements, checkSignal } from './protocol.mjs'
import { createAwsQuickHostServices } from './host.mjs'

export async function createPlugin(context) {
  if (context?.packageId !== PACKAGE_ID || context?.version !== VERSION || !['ofm-provider-api/3', 'ofm-native-mechanism/1'].includes(context?.contract)) fail('AWS_QUICK_FACTORY_IDENTITY')
  const listModels = (input, call) => { checkSignal(call?.signal); const accountRef = scopedAccount(input, call); return models.map(model => ({ ...clone(model), accountRef: clone(accountRef) })) }
  return Object.freeze({ providers: Object.freeze({ [PACKAGE_ID]: Object.freeze({
    describe() { const descriptor = clone(providerDescriptor); return { packageId: PACKAGE_ID, version: VERSION, providers: [descriptor], contributes: { providers: [descriptor] } } },
    'models.list': listModels, 'models.refresh': listModels,
    'request.prepare': prepareRequest,
    'usage.read': (input, call) => { checkSignal(call?.signal); return parseEntitlements({}, scopedAccount(input, call), null) },
  }) }) })
}

export function createAwsQuickProviderRegistration({ artifactDigest, ...ports } = {}) {
  if (typeof artifactDigest !== 'string' || !/^[a-f0-9]{64}$/.test(artifactDigest)) fail('AWS_QUICK_ARTIFACT_BINDING_REQUIRED')
  return { packageId: PACKAGE_ID, providerId: PACKAGE_ID, artifactDigest, ...createAwsQuickHostServices(ports) }
}
