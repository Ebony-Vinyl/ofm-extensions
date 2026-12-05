export const PACKAGE_ID = 'atomcode'
export const VERSION = '0.1.0'
export const SOURCE_VERSION = '0.3.1'
export const SOURCE_COMMIT = 'd065859462647722214164d5112279815d70d0c5'
export const HOST_CONTRACT = 'ofm-atomcode-host/1'
export const SIGNER_ID = 'atomcode-signing-v1'
export const CLIENT_VERSION = '5.2.3'
export const PROVIDER_ORIGIN = 'https://llm-api.atomgit.com'
export const BROKER_ORIGIN = 'https://acs.atomgit.com'
export const CODING_PLAN_ORIGIN = 'https://api.gitcode.com'

export const authMethods = Object.freeze([
  {
    id: 'atomgit-browser-oauth',
    label: 'Sign in with AtomGit',
    kind: 'browser',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    resumable: true,
    expiresInMs: 600000,
    extensions: { broker: 'https://acs.atomgit.com', protocol: 'auth/login, auth/check, auth/token' },
  },
  {
    id: 'atomcode-cli-import',
    label: 'Import a selected AtomCode CLI login',
    kind: 'manual',
    inputSchema: {
      type: 'object',
      properties: { selection: { type: 'string', minLength: 1, maxLength: 128 } },
      required: ['selection'],
      additionalProperties: false,
    },
    resumable: false,
    expiresInMs: 600000,
    extensions: { importMode: 'host-selected-read-only-auth-toml' },
  },
])

export const checkinAction = Object.freeze({
  id: 'checkin',
  label: 'Claim an eligible CodingPlan tier',
  kind: 'checkin',
  inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  outputSchema: {
    type: 'object',
    properties: {
      claimed: { type: 'boolean' },
      duplicate: { type: 'boolean' },
      tier: { type: 'string' },
      attempts: { type: 'array', items: { type: 'object' } },
    },
    required: ['claimed', 'duplicate', 'tier', 'attempts'],
    additionalProperties: false,
  },
  idempotent: true,
  reentrant: false,
  sideEffects: ['May claim the upstream CodingPlan entitlement using Max, Pro, then Lite order.'],
  requiredCapabilities: [],
})

export const provider = Object.freeze({
  id: PACKAGE_ID,
  name: 'AtomCode',
  regions: ['global'],
  plans: ['CodingPlan Lite', 'CodingPlan Pro', 'CodingPlan Max'],
  operationKinds: ['chat'],
  authMethods,
  actions: [checkinAction],
  models: [],
  requiredCapabilities: [],
  optionalCapabilities: ['openai-chat', 'sse', 'tools', 'vision', 'reasoning'],
  evidence: {
    version: SOURCE_VERSION,
    source: `@magpie-community/opencode-atomcode-auth@${SOURCE_VERSION} at ${SOURCE_COMMIT}; reviewed protocol facts, no upstream implementation files shipped`,
  },
  extensions: {
    hostContract: HOST_CONTRACT,
    signing: { signerId: SIGNER_ID, stage: 'trusted-host-after-final-body-serialization' },
    realUpstream: 'NOT_RUN',
  },
})
