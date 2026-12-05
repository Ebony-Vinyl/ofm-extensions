import { PACKAGE_ID, descriptors, clone, safeText, localId, record, fail, accountKey, listModels, readUsage, REGION, ORIGIN } from './protocol.mjs'
import { createExecution } from './execution.mjs'
import { signRequest } from './codec.mjs'

const profileName = value => typeof value === 'string' && /^[A-Za-z0-9_.@+=-]{1,128}$/.test(value)
export function createAwsBedrockSsoHostServices({ awsSso, clock = () => Date.now() } = {}) {
  if (typeof awsSso?.authorize !== 'function' || typeof awsSso?.credentialsFor !== 'function') fail('SSO_PORT_REQUIRED')
  const execution = createExecution({ readMethods: { 'models.list': listModels, 'models.refresh': listModels, 'usage.read': readUsage } })
  function authContext(context) {
    execution.open(context?.signal)
    if (context?.packageId !== PACKAGE_ID || context.providerId !== 'bedrock-sso' || context.method?.id !== 'sso' || !localId(context.transactionId) || typeof context.nonce !== 'string' || context.nonce.length < 16) fail('AUTH_SCOPE')
  }
  function roleCredential(value, profile) {
    if (!record(value) || !safeText(value.accessKeyId) || !safeText(value.secretAccessKey) || !safeText(value.sessionToken)) fail('ROLE_CREDENTIAL_INVALID')
    const expiresAt = typeof value.expiresAt === 'string' ? Date.parse(value.expiresAt) : value.expiresAt
    if (!Number.isFinite(expiresAt) || expiresAt <= clock()) fail('AUTH_EXPIRED')
    return { secrets: { accessKeyId: value.accessKeyId, secretAccessKey: value.secretAccessKey, sessionToken: value.sessionToken, profile }, expiresAt }
  }
  const adapter = {
    async begin(context) {
      authContext(context)
      if (!record(context.input) || Object.keys(context.input).some(key => key !== 'profile') || !profileName(context.input.profile)) fail('AUTH_INPUT_INVALID')
      const profile = context.input.profile
      return execution.run(context.signal, async signal => {
        await awsSso.authorize(profile, { signal, region: REGION, transactionId: context.transactionId })
        const value = await awsSso.credentialsFor(profile, { signal, region: REGION })
        return { state: 'completed', credential: roleCredential(value, profile), region: REGION }
      })
    },
    async step(context) { authContext(context); fail('AUTH_RESTART_REQUIRED') },
    async refresh(context) {
      execution.open(context?.signal); accountKey(context?.accountRef)
      const profile = context.credential?.secrets?.profile
      if (!profileName(profile)) fail('REAUTH_REQUIRED')
      return execution.run(context.signal, async signal => roleCredential(await awsSso.credentialsFor(profile, { signal, region: REGION, refresh: true }), profile))
    },
  }
  const routes = descriptors[0].models.map(model => `/model/${encodeURIComponent(model.upstreamId)}/converse-stream`)
  async function signer(draft, context) {
    execution.open(context?.signal); accountKey(context?.accountRef)
    const url = new URL(draft.url)
    if (url.origin !== ORIGIN || !routes.includes(url.pathname) || url.search || url.hash || url.username || url.password || draft.method !== 'POST' || !(ArrayBuffer.isView(draft.body) && draft.body.BYTES_PER_ELEMENT === 1)) fail('SIGNING_TARGET_DENIED')
    if (!Number.isFinite(context.credential?.expiresAt) || context.credential.expiresAt <= clock()) fail('AUTH_EXPIRED')
    const timestamp = new Date(clock()).toISOString().replace(/[:-]|\.\d{3}/g, '')
    const headers = signRequest(draft, context.credential.secrets, { region: REGION, service: 'bedrock', timestamp })
    return { ...draft, headers }
  }
  const requestProfiles = Object.fromEntries(routes.map((path, index) => [`bedrock-sso.converse-${index}`, {
    providerId: 'bedrock-sso', origin: ORIGIN, path, method: 'POST', staticHeaders: { accept: 'application/vnd.amazon.eventstream', 'content-type': 'application/json' }, credentialBindings: [], signerId: 'sigv4',
  }]))
  return { adapter, requestProfiles, credentialBindings: [], signers: { sigv4: signer }, providerDescriptor: clone(descriptors[0]), services: execution.services,
    integrationStatus: { providerApi: 'ofm-provider-api/3', realUpstream: 'NOT_RUN', productionRegistration: 'NOT_RUN', region: REGION,
      credentialBroker: 'awsSso.authorize(profile, options) + awsSso.credentialsFor(profile, options); trusted host port required',
      credentialIsolation: 'host-vault-and-transport-signer-only', catalogue: 'static upstream seeds, account access unverified' },
    close: execution.close }
}
