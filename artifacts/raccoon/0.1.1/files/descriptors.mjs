export const PACKAGE_ID = 'raccoon'
export const VERSION = '0.1.1'
export const SOURCE_VERSION = '0.1.45'
export const CONTRACT = 'ofm-raccoon-host/1'
export const authMethods = Object.freeze([
  { id: 'browser-loopback', label: 'Browser authorization', kind: 'browser', inputSchema: { type: 'object', properties: {}, additionalProperties: false }, resumable: false, expiresInMs: 600000 },
  { id: 'manual-callback-or-token', label: 'Import callback or tokens', kind: 'manual', inputSchema: { type: 'object', properties: { format: { type: 'string', enum: ['callback-url', 'access-token', 'token-pair'] }, value: { type: 'string' } }, additionalProperties: false }, resumable: true, expiresInMs: 600000 },
  { id: 'desktop-readonly', label: 'Import from Raccoon desktop', kind: 'manual', inputSchema: { type: 'object', properties: { selection: { type: 'string' } }, required: ['selection'], additionalProperties: false }, resumable: false, expiresInMs: 600000 },
])
export const checkinAction = Object.freeze({ id: 'checkin', label: 'Check in and reconcile grants', kind: 'checkin', inputSchema: { type: 'object', properties: {}, additionalProperties: false }, outputSchema: { type: 'object' }, idempotent: false, reentrant: false, sideEffects: ['May grant daily credits', 'May claim a one-time desktop onboarding grant'] })
export const BAN_RISK_NOTICE = '使用第三方客户端访问 Raccoon 存在账号被风控或封禁的风险：Raccoon 会对异常调用返回 200109（检测到异常调用或非官方客户端访问），并已对部分账号的模型服务返回 403/200114，连其官方桌面端也被拒绝。'
export const provider = Object.freeze({ id: PACKAGE_ID, name: 'Raccoon', operationKinds: ['chat'], authMethods, actions: [checkinAction], models: [],
  evidence: { version: SOURCE_VERSION, source: 'magpie-community/plugins@545c080afdd20d38bc42181e1708f13b64064b82/packages/raccoon; static protocol study; live behavior NOT_RUN' },
  extensions: { readiness: 'requires-artifact-bound-host-services', liveBehavior: 'NOT_RUN', banRisk: true, banRiskNotice: BAN_RISK_NOTICE },
})
