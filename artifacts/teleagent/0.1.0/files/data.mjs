export const settings = {
  id: 'teleagent', prefix: 'TELEAGENT', name: 'TeleAgent', sourcePackage: 'opencode-teleagent-auth', sourceVersion: '0.2.0', responseProtocol: 'teleagent-chat/1',
  authMethod: { id: 'session-import', label: 'Explicit TeleAgent session import', kind: 'form', resumable: false,
    inputSchema: { type: 'object', properties: { token: { type: 'string', minLength: 1 }, apiKey: { type: 'string', minLength: 1 }, deviceId: { type: 'string', minLength: 1 }, installId: { type: 'string', minLength: 1 }, appVersion: { type: 'string', minLength: 1 } }, required: ['token', 'apiKey', 'deviceId', 'installId', 'appVersion'], additionalProperties: false } },
  providers: [{ id: 'teleagent', name: 'TeleAgent', origin: 'https://agent.teleai.com.cn', path: '/superCowork/sapi/api/v1/chat/completions', models: ['chat-pro', 'chat-flagship', 'chat-flash', 'chat-lite', 'chat-nano'] }],
}
