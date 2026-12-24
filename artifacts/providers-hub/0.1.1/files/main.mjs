import {
  PACKAGE_ID, VERSION, API_CONTRACT, PROVIDER_IDS, descriptorOf, prepareRequest,
  listModels, readUsage, fail, scopedAccount,
} from './protocol.mjs'
import { createProvidersHubHostServices } from './host.mjs'

function describe(providerId) {
  const provider = descriptorOf(providerId)
  return {
    packageId: PACKAGE_ID,
    version: VERSION,
    providers: [provider],
    contributes: { providers: [provider] },
  }
}

function scopeFor(providerId, input, call) {
  if (call?.signal?.aborted) fail('HUB_CANCELLED')
  return scopedAccount(providerId, input ?? {}, call ?? {})
}

export async function createPlugin(context) {
  if (context?.packageId !== PACKAGE_ID || context?.version !== VERSION || ![API_CONTRACT, 'ofm-native-mechanism/1'].includes(context?.contract)) {
    fail('HUB_FACTORY_IDENTITY')
  }
  const providers = {}
  for (const providerId of PROVIDER_IDS) {
    providers[providerId] = Object.freeze({
      describe: () => describe(providerId),
      'request.prepare': (request, call = {}) => prepareRequest(providerId, request, call),
      'models.list': (input = {}, call = {}) => listModels(providerId, input, call),
      'usage.read': (input = {}, call = {}) => {
        const accountRef = scopeFor(providerId, input, call)
        if (input.payload !== undefined) return readUsage(providerId, input.payload, accountRef, input.fetchedAt ?? call.now)
        const hostRead = call.hostServices?.services?.read?.methods?.[`${providerId}.usage.read`]
        if (typeof hostRead === 'function') return hostRead({ ...input, accountRef }, call)
        return readUsage(providerId, {}, accountRef, input.fetchedAt ?? call.now)
      },
    })
  }
  return Object.freeze({ providers: Object.freeze(providers) })
}

export function createProvidersHubProviderRegistration({ artifactDigest, providerId, ports } = {}) {
  if (typeof artifactDigest !== 'string' || !/^[a-f0-9]{64}$/.test(artifactDigest)) fail('HUB_ARTIFACT_BINDING_REQUIRED')
  if (!PROVIDER_IDS.includes(providerId)) fail('HUB_PROVIDER_UNKNOWN')
  const host = createProvidersHubHostServices(ports)
  return Object.freeze({ packageId: PACKAGE_ID, providerId, artifactDigest, ...host })
}
