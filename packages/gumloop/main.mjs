import { PACKAGE_ID, VERSION, providerDescriptor, prepareChat } from './protocol.mjs'
import { createGumloopHostServices } from './host.mjs'

const fail = code => { throw Object.assign(new Error(code), { code }) }
const clone = value => structuredClone(value)
const API_CONTRACT = 'ofm-provider-api/3'
const LOADER_COMPAT_CONTRACT = 'ofm-native-mechanism/1'
const HASH = /^[a-f0-9]{64}$/

/** This entrypoint is package code only; network/auth privileges stay host-owned. */
export async function createPlugin(context = {}) {
  if (![API_CONTRACT, LOADER_COMPAT_CONTRACT].includes(context.contract) || context.packageId !== PACKAGE_ID || context.version !== VERSION) {
    fail('GUMLOOP_FACTORY_IDENTITY_MISMATCH')
  }
  return Object.freeze({
    providers: Object.freeze({
      [PACKAGE_ID]: Object.freeze({
        describe() {
          const descriptor = clone(providerDescriptor)
          return { packageId: PACKAGE_ID, version: VERSION, providers: [descriptor], contributes: { providers: [descriptor] } }
        },
        'request.prepare': (request, call) => prepareChat(request, call),
      }),
    }),
  })
}

/**
 * Build the artifact-bound registration consumed by the trusted candidate
 * host. Network and credential effects remain injected host ports; this
 * function only binds package-owned services to the immutable artifact.
 */
export function createGumloopProviderRegistration({ artifactDigest, authPorts, adapters, clock } = {}) {
  if (typeof artifactDigest !== 'string' || !HASH.test(artifactDigest)) fail('GUMLOOP_ARTIFACT_BINDING_REQUIRED')
  const host = createGumloopHostServices({ authPorts, adapters, clock })
  return Object.freeze({
    packageId: PACKAGE_ID,
    providerId: PACKAGE_ID,
    artifactDigest,
    adapter: host.adapter,
    requestProfiles: host.requestProfiles,
    credentialBindings: host.credentialBindings,
    services: host.services,
    onHttpFailure: host.onHttpFailure,
    close: host.close,
  })
}
