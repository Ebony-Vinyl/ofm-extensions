import { PACKAGE_ID, SIGNER_ID, VERSION, provider } from './descriptors.mjs'
import { fail, prepareChat } from './protocol.mjs'
import { createAtomCodeHostServices } from './host.mjs'

const API_CONTRACT = 'ofm-provider-api/3'
const LOADER_COMPAT_CONTRACT = 'ofm-native-mechanism/1'
const HASH = /^[a-f0-9]{64}$/

function sameIdentity(context) {
  return context?.packageId === PACKAGE_ID && context?.version === VERSION
}

function clone(value) { return structuredClone(value) }

export async function createPlugin(context) {
  if (!sameIdentity(context) || ![API_CONTRACT, LOADER_COMPAT_CONTRACT].includes(context.contract)) fail('ATOMCODE_FACTORY_IDENTITY')
  const descriptor = clone(provider)
  return Object.freeze({
    providers: Object.freeze({
      [PACKAGE_ID]: Object.freeze({
        describe() { return { packageId: PACKAGE_ID, version: VERSION, providers: [clone(descriptor)], contributes: { providers: [clone(descriptor)] } } },
        'request.prepare': (request, callContext) => prepareChat(request, callContext),
      }),
    }),
  })
}

/**
 * Build the host-trusted registration shape consumed by F25 candidate hosts.
 * This exposes package services but does not register a signer or assert that
 * any production host has accepted the registration.
 */
export function createAtomCodeProviderRegistration({ artifactDigest, configuration, authPorts, clock, signer } = {}) {
  if (typeof artifactDigest !== 'string' || !HASH.test(artifactDigest)) fail('ATOMCODE_ARTIFACT_BINDING_REQUIRED')
  if (signer !== undefined && typeof signer !== 'function') fail('ATOMCODE_SIGNER_PORT_INVALID')
  const host = createAtomCodeHostServices({ configuration, authPorts, clock })
  return Object.freeze({
    packageId: PACKAGE_ID,
    providerId: PACKAGE_ID,
    artifactDigest,
    adapter: host.adapter,
    requestProfiles: host.requestProfiles,
    credentialBindings: host.credentialBindings,
    // The signing algorithm is a trusted host concern.  A production host
    // must inject the reviewed implementation; leaving it absent keeps the
    // request fail-closed instead of fabricating an AtomCode signature.
    ...(signer ? { signers: Object.freeze({ [SIGNER_ID]: signer }) } : {}),
    services: host.services,
    close: host.close,
  })
}
