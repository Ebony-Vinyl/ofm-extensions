export const PACKAGE_ID = 'raccoon'
export const VERSION = '0.1.0'
export const SOURCE_VERSION = '0.1.15'
export const CONTRACT = 'ofm-raccoon-host/1'
export const authMethods = Object.freeze([
  { id: 'browser-loopback', label: 'Browser authorization', kind: 'browser', inputSchema: { type: 'object', properties: {}, additionalProperties: false }, resumable: false, expiresInMs: 600000 },
  { id: 'manual-callback-or-token', label: 'Import callback or tokens', kind: 'manual', inputSchema: { type: 'object', properties: { format: { type: 'string', enum: ['callback-url', 'access-token', 'token-pair'] }, value: { type: 'string' } }, additionalProperties: false }, resumable: true, expiresInMs: 600000 },
  { id: 'desktop-readonly', label: 'Import from Raccoon desktop', kind: 'manual', inputSchema: { type: 'object', properties: { selection: { type: 'string' } }, required: ['selection'], additionalProperties: false }, resumable: false, expiresInMs: 600000 },
])
export const checkinAction = Object.freeze({ id: 'checkin', label: 'Check in and reconcile grants', kind: 'checkin', inputSchema: { type: 'object', properties: {}, additionalProperties: false }, outputSchema: { type: 'object' }, idempotent: false, reentrant: false, sideEffects: ['May grant daily credits', 'May claim a one-time desktop onboarding grant'] })
export const provider = Object.freeze({ id: PACKAGE_ID, name: 'Raccoon', operationKinds: ['chat'], authMethods, actions: [checkinAction], models: [],
  evidence: { version: SOURCE_VERSION, source: 'magpie-community/plugins@d065859462647722214164d5112279815d70d0c5/packages/raccoon; static protocol study; live behavior NOT_RUN' },
  extensions: { readiness: 'requires-artifact-bound-host-services', liveBehavior: 'NOT_RUN' },
})
