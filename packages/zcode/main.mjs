import { CONTRACT, PACKAGE_ID, VERSION, provider } from './descriptors.mjs'
import { accountKey, clone, fail, prepareChat } from './protocol.mjs'
import { createZcodeHostServices } from './host.mjs'

export async function createPlugin(context = {}) {
  if (!['ofm-provider-api/3', 'ofm-native-mechanism/1'].includes(context.contract) || context.packageId !== PACKAGE_ID || context.version !== VERSION) fail('ZCODE_FACTORY_IDENTITY')
  const described = clone(provider)
  return Object.freeze({ providers: Object.freeze({ zcode: Object.freeze({ describe: () => ({ packageId: PACKAGE_ID, version: VERSION, providers: [clone(described)], contributes: { providers: [clone(described)] } }), 'request.prepare': (input, call) => prepareChat(input, call), 'models.list': (input, call) => { const ref = call?.accountRef ?? input?.accountRef; accountKey(ref); return [] } }) }) })
}

export function createZcodeProviderRegistration({ artifactDigest, authPorts, clock, random, state } = {}) {
  if (typeof artifactDigest !== 'string' || !/^[a-f0-9]{64}$/.test(artifactDigest)) fail('ZCODE_ARTIFACT_BINDING_REQUIRED')
  const host = createZcodeHostServices({ authPorts, clock, random, state })
  return Object.freeze({ packageId: PACKAGE_ID, providerId: PACKAGE_ID, artifactDigest, contract: CONTRACT, adapter: host.adapter, requestProfiles: host.requestProfiles, credentialBindings: host.credentialBindings, services: host.services, onRequestFailure: host.onRequestFailure, onHttpFailure: host.onHttpFailure, close: host.close })
}
