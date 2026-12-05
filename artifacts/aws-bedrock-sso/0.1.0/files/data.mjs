export const settings = {
  id: 'aws-bedrock-sso', prefix: 'BEDROCK_SSO', name: 'AWS Bedrock SSO', sourcePackage: 'magpie-aws-bedrock-sso', sourceVersion: '0.4.0', responseProtocol: 'bedrock-converse/1',
  authMethod: { id: 'sso', label: 'AWS IAM Identity Center profile (host broker)', kind: 'form', resumable: false,
    inputSchema: { type: 'object', properties: { profile: { type: 'string', minLength: 1, maxLength: 128 } }, required: ['profile'], additionalProperties: false } },
  providers: [{ id: 'bedrock-sso', name: 'AWS Bedrock SSO', origin: 'https://bedrock-runtime.us-west-2.amazonaws.com', path: '/model/{model}/converse-stream', models: [
    'us.anthropic.claude-opus-5-5', 'us.anthropic.claude-sonnet-5-5', 'us.anthropic.claude-haiku-5-5', 'us.openai.gpt-6-sol', 'us.openai.gpt-6-luna',
  ] }],
}
