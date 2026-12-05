import assert from 'node:assert/strict'
import test from 'node:test'
import {
  BASE, PACKAGE_ID, RESPONSE_PROTOCOL, VERSION, accountKey, decodeChatResponse,
  models, prepareChat, providerDescriptor, responseEvents,
} from '../protocol.mjs'
import { createPlugin } from '../main.mjs'

const accountRef = { packageId: PACKAGE_ID, providerId: PACKAGE_ID, accountId: 'acct-1' }
const credentialRef = { id: 'vault-ref', revision: 3 }
const call = { accountRef, signal: new AbortController().signal }
const request = overrides => ({
  requestId: 'v0-request-1',
  accountRef,
  kind: 'chat',
  modelId: 'v0/v0-max',
  protocol: 'openai-chat',
  input: { model: 'v0/v0-max', messages: [{ role: 'user', content: 'Hello' }], stream: true },
  extensions: { ofmCredentialRef: credentialRef },
  ...overrides,
})

test('describes only the four documented text models and an API-key method', () => {
  assert.equal(providerDescriptor.id, 'v0')
  assert.deepEqual(models.map(model => model.upstreamId), ['v0-mini', 'v0-pro', 'v0-max', 'v0-max-fast'])
  assert.ok(models.every(model => model.operationKinds.includes('chat') && model.tools === false && model.contextWindow === null && model.maxOutput === null))
  assert.equal(providerDescriptor.authMethods[0].kind, 'api-key')
  assert.equal(providerDescriptor.extensions.liveBehavior, 'NOT_RUN')
})

test('factory checks package identity and exposes describe plus request.prepare', async () => {
  await assert.rejects(() => createPlugin({ contract: 'ofm-native-mechanism/1', packageId: PACKAGE_ID, version: '0.0.0' }), { code: 'V0_FACTORY_IDENTITY' })
  const plugin = await createPlugin({ contract: 'ofm-native-mechanism/1', packageId: PACKAGE_ID, version: VERSION })
  const descriptor = plugin.providers.v0.describe()
  assert.equal(descriptor.packageId, 'v0')
  assert.deepEqual(descriptor.providers[0].models.map(model => model.id), models.map(model => model.id))
  assert.equal(typeof plugin.providers.v0['request.prepare'], 'function')
  assert.equal(typeof plugin.providers.v0['models.list'], 'function')
  assert.equal(typeof plugin.providers.v0['usage.read'], 'function')
})

test('API 3 model reads are account-scoped and usage remains explicitly unknown', async () => {
  const plugin = await createPlugin({ contract: 'ofm-provider-api/3', packageId: PACKAGE_ID, version: VERSION })
  const provider = plugin.providers.v0
  const rows = provider['models.list']({ accountRef }, { accountRef })
  assert.equal(rows.length, models.length)
  assert.ok(rows.every(row => JSON.stringify(row.accountRef) === JSON.stringify(accountRef)))
  assert.throws(() => provider['models.list']({ accountRef }, { accountRef: { ...accountRef, accountId: 'acct-2' } }), { code: 'V0_ACCOUNT_SCOPE_MISMATCH' })
  const usage = provider['usage.read']({ accountRef }, { accountRef })
  assert.equal(usage.state, 'unknown')
  assert.equal(usage.credits, null)
  assert.equal(usage.calls, null)
  assert.equal(usage.windows[0].used, null)
  assert.equal(usage.windows[0].limit, null)
})

test('prepares one private chat without exposing API key material', () => {
  const plan = prepareChat(request(), call)
  assert.deepEqual(plan, {
    requestId: 'v0-request-1',
    transport: 'http',
    url: `${BASE}/chats`,
    method: 'POST',
    headers: { accept: 'application/json', 'content-type': 'application/json' },
    body: { privacy: 'private', modelConfiguration: { modelId: 'v0-max' }, message: 'Hello' },
    credentialRef,
    responseProtocol: RESPONSE_PROTOCOL,
  })
  assert.equal(JSON.stringify(plan).includes('test-key'), false)
  assert.equal(JSON.stringify(plan).includes('apiKey'), false)
})

test('preserves role-labelled multi-message transcript as the upstream adapter does', () => {
  const plan = prepareChat(request({ modelId: 'v0/v0-pro', input: {
    model: 'v0/v0-pro',
    messages: [
      { role: 'system', content: 'Be concise' },
      { role: 'user', content: [{ type: 'text', text: 'Hello' }] },
      { role: 'assistant', content: 'Hi' },
      { role: 'user', content: 'One more thing' },
    ],
  } }), call)
  assert.deepEqual(JSON.parse(plan.body.message), [
    { role: 'system', content: 'Be concise' },
    { role: 'user', content: 'Hello' },
    { role: 'assistant', content: 'Hi' },
    { role: 'user', content: 'One more thing' },
  ])
  assert.equal(plan.body.modelConfiguration.modelId, 'v0-pro')
})

test('normalizes a completed response and leaves usage explicitly unknown', () => {
  const decoded = decodeChatResponse({ id: 'chat_1', messages: [
    { role: 'user', content: 'Hello' },
    { role: 'assistant', content: 'first answer', finishReason: 'stop' },
    { role: 'assistant', content: 'final answer', finishReason: 'length' },
  ] })
  assert.deepEqual(decoded, { chatId: 'chat_1', text: 'final answer', finishReason: 'length', usage: null })
  assert.deepEqual(responseEvents({ id: 'chat_2', messages: [{ role: 'assistant', content: 'answer', finishReason: 'stop' }] }), [
    { type: 'text', payload: { text: 'answer', index: 0 } },
    { type: 'finish', reason: 'stop' },
  ])
})

test('rejects malformed response data instead of inventing an answer or usage', () => {
  for (const [payload, code] of [
    [null, 'V0_RESPONSE_INVALID'],
    [{ id: 'chat' }, 'V0_RESPONSE_INVALID'],
    [{ id: 'chat', messages: [{ role: 'assistant', content: ' ', finishReason: 'stop' }] }, 'V0_RESPONSE_EMPTY'],
    [{ id: 'chat', messages: [{ role: 'assistant', content: 'answer', finishReason: 'tool_calls' }] }, 'V0_FINISH_REASON_UNVERIFIED'],
  ]) assert.throws(() => decodeChatResponse(payload), { code })
})

test('rejects unsupported input instead of silently dropping capability-bearing fields', () => {
  const invalid = [
    [request({ modelId: 'v0/unknown', input: { model: 'v0/unknown', messages: [{ role: 'user', content: 'x' }] } }), 'V0_MODEL_UNSUPPORTED'],
    [request({ input: { model: 'v0/v0-max', messages: [{ role: 'user', content: [{ type: 'image_url', image_url: 'x' }] }] } }), 'V0_TEXT_ONLY'],
    [request({ input: { model: 'v0/v0-max', messages: [{ role: 'tool', content: 'result' }] } }), 'V0_ROLE_UNSUPPORTED'],
    [request({ input: { model: 'v0/v0-max', messages: [{ role: 'user', content: 'x' }], tools: [{ type: 'function' }] } }), 'V0_CLIENT_TOOLS_UNSUPPORTED'],
    [request({ input: { model: 'v0/v0-max', messages: [{ role: 'user', content: 'x' }], tool_choice: 'required' } }), 'V0_CLIENT_TOOLS_UNSUPPORTED'],
    [request({ input: { model: 'v0/v0-max', messages: [{ role: 'user', content: 'x' }], n: 2 } }), 'V0_MULTIPLE_CHOICES_UNSUPPORTED'],
    [request({ input: { model: 'v0/v0-max', messages: [{ role: 'user', content: 'x' }], temperature: 0.2 } }), 'V0_PARAMETER_UNVERIFIED:temperature'],
    [request({ input: { model: 'v0/v0-max', messages: [{ role: 'user', content: 'x' }], parallel_tool_calls: true } }), 'V0_PARAMETER_UNVERIFIED:parallel_tool_calls'],
    [request({ input: { model: 'v0/v0-max', messages: [{ role: 'user', name: 'ignored', content: 'x' }] } }), 'V0_MESSAGE_FIELD_UNVERIFIED'],
    [request({ input: { model: 'v0/v0-max', messages: [{ role: 'assistant', content: 'tool?', tool_calls: [{ id: 'call-1' }] }] } }), 'V0_CLIENT_TOOLS_UNSUPPORTED'],
  ]
  for (const [candidate, code] of invalid) assert.throws(() => prepareChat(candidate, call), { code })
})

test('binds credentials to one account and requires the vault reference', () => {
  assert.equal(accountKey(accountRef), '["v0","v0","acct-1"]')
  assert.throws(() => accountKey({ packageId: 'other', providerId: 'v0', accountId: 'acct-1' }), { code: 'V0_ACCOUNT_SCOPE_MISMATCH' })
  assert.throws(() => prepareChat(request({ extensions: {} }), call), { code: 'V0_CREDENTIAL_REFERENCE_REQUIRED' })
  assert.throws(() => prepareChat(request({ accountRef: { ...accountRef, accountId: 'acct-2' } }), call), { code: 'V0_ACCOUNT_SCOPE_MISMATCH' })
})

test('honors cancellation and rejects malformed request and model references', () => {
  const controller = new AbortController(); controller.abort()
  assert.throws(() => prepareChat(request(), { accountRef, signal: controller.signal }), { code: 'V0_CANCELLED' })
  assert.throws(() => prepareChat({ ...request(), requestId: 'bad id' }, call), { code: 'V0_REQUEST_INVALID' })
  assert.throws(() => prepareChat(request({ modelId: 'v0/v0-mini', input: { model: 'v0/v0-max', messages: [{ role: 'user', content: 'x' }] } }), call), { code: 'V0_MODEL_MISMATCH' })
})
