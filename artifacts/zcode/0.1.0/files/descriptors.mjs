export const PACKAGE_ID = 'zcode'
export const VERSION = '0.1.0'
export const SOURCE_VERSION = '0.1.73'
export const SOURCE_COMMIT = 'd065859462647722214164d5112279815d70d0c5'
export const SOURCE_INTEGRITY = 'sha512-KDP5huhzGc/Er6EhHlRi4MzXh8T6nUZCCM61f/s7T0Cz6tD3cWw+cYnMlvVnjm/smor7Dpo55tNf2rtenD3Piw=='
export const CONTRACT = 'ofm-zcode-host/1'
export const ORIGIN = 'https://zcode.z.ai'
export const CODING_ORIGIN = 'https://api.z.ai'
export const APP_VERSION = '3.14.4'
export const authMethods = Object.freeze([
  { id: 'browser-oauth', label: 'ZCode browser sign-in', kind: 'browser', inputSchema: { type: 'object', properties: { provider: { type: 'string', enum: ['zai', 'bigmodel'] } }, additionalProperties: false }, resumable: false, expiresInMs: 600000 },
  { id: 'token-import', label: 'Import ZCode session token', kind: 'manual', inputSchema: { type: 'object', properties: { token: { type: 'string' }, provider: { type: 'string', enum: ['zai', 'bigmodel'] }, deviceMid: { type: 'string' } }, required: ['token'], additionalProperties: false }, resumable: false, expiresInMs: 600000 },
])
export const checkinAction = Object.freeze({ id: 'checkin', label: 'Claim daily ZCode grants', kind: 'checkin', inputSchema: { type: 'object', properties: {}, additionalProperties: false }, outputSchema: { type: 'object' }, idempotent: true, reentrant: false, sideEffects: ['May claim daily token grants', 'May require an interactive captcha in the ZCode app'] })
export const provider = Object.freeze({
  id: PACKAGE_ID, name: 'ZCode', regions: ['international', 'cn'], plans: [], operationKinds: ['chat'], authMethods, actions: [checkinAction], models: [],
  evidence: { version: SOURCE_VERSION, source: `Static review of @magpie-community/opencode-zcode-auth@${SOURCE_VERSION} (${SOURCE_COMMIT}); live behavior NOT_RUN`, verifiedAt: null },
  extensions: { hostContract: CONTRACT, modelCatalog: 'dynamic-account-config', creditsUnit: 'tokens', liveBehavior: 'NOT_RUN' },
})
