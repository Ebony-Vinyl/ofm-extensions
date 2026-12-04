import { PACKAGE_ID, PROVIDER_ID, VERSION, clone, fail, scoped, checkAbort, models, prepareRequest, usageFromAllowance } from './protocol.mjs'
import { createDeepAICodeHostServices } from './host.mjs'

export async function createPlugin(context) {
  if (!['ofm-provider-api/3', 'ofm-native-mechanism/1'].includes(context?.contract) || context.packageId !== PACKAGE_ID || context.version !== VERSION) fail('DEEPAICODE_FACTORY_IDENTITY')
  const list = (input, call) => { const accountRef = scoped(input, call); checkAbort(call?.signal); return models.map(row => ({ ...clone(row), accountRef: clone(accountRef) })) }
  return { providers: { [PROVIDER_ID]: {
    'request.prepare': prepareRequest,
    'models.list': list,
    'models.refresh': list,
    'usage.read': (input, call) => { const accountRef = scoped(input, call); checkAbort(call?.signal); return usageFromAllowance({}, {}, accountRef) },
  } } }
}

export function createDeepAICodeProviderRegistration({ artifactDigest, ...ports } = {}) {
  if (typeof artifactDigest !== 'string' || !/^[a-f0-9]{64}$/.test(artifactDigest)) fail('DEEPAICODE_ARTIFACT_BINDING_REQUIRED')
  return { packageId: PACKAGE_ID, providerId: PROVIDER_ID, artifactDigest, ...createDeepAICodeHostServices(ports) }
}
