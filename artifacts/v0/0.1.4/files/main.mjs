import { PACKAGE_ID, VERSION, accountKey, models, providerDescriptor, prepareChat } from './protocol.mjs'
import { createV0HostServices } from './host.mjs'

const fail = code => { throw Object.assign(new Error(code), { code }) }
const clone = value => structuredClone(value)
const API_CONTRACT = 'ofm-provider-api/3'
const LOADER_COMPAT_CONTRACT = 'ofm-native-mechanism/1'

function scopedAccount(input, call) {
  const accountRef = call?.accountRef ?? input?.accountRef
  if (!accountRef || input?.accountRef && accountKey(input.accountRef) !== accountKey(accountRef)) fail('V0_ACCOUNT_SCOPE_MISMATCH')
  return accountRef
}

function listModels(input, call) {
  const accountRef = scopedAccount(input, call)
  return models.map(model => ({ ...clone(model), accountRef: clone(accountRef) }))
}

function readUsage(input, call) {
  const accountRef = scopedAccount(input, call)
  return {
    accountRef: clone(accountRef), fetchedAt: null, state: 'unknown',
    windows: [{ id: 'unknown', state: 'unknown', unit: 'unknown', used: null, limit: null, remaining: null, resetsAt: null }],
    plan: null, credits: null, calls: null,
  }
}

export async function createPlugin(context) {
  if (![API_CONTRACT, LOADER_COMPAT_CONTRACT].includes(context?.contract) || context.packageId !== PACKAGE_ID || context.version !== VERSION) {
    fail('V0_FACTORY_IDENTITY')
  }

  return Object.freeze({
    providers: Object.freeze({
      [PACKAGE_ID]: Object.freeze({
        describe() {
          const descriptor = clone(providerDescriptor)
          return { packageId: PACKAGE_ID, version: VERSION, providers: [descriptor], contributes: { providers: [descriptor] } }
        },
        'request.prepare': (request, call) => prepareChat(request, call),
        'models.list': listModels,
        'models.refresh': listModels,
        'usage.read': readUsage,
      }),
    }),
  })
}

/**
 * Trusted-host registration for OFM's candidate host. The artifact digest is
 * required so auth and request policy cannot be rebound to different bytes.
 */
export function createV0ProviderRegistration({ artifactDigest, ...ports } = {}) {
  if (typeof artifactDigest !== 'string' || !/^[a-f0-9]{64}$/.test(artifactDigest)) {
    fail('V0_ARTIFACT_BINDING_REQUIRED')
  }
  return Object.freeze({
    packageId: PACKAGE_ID,
    providerId: PACKAGE_ID,
    artifactDigest,
    ...createV0HostServices(ports),
  })
}
