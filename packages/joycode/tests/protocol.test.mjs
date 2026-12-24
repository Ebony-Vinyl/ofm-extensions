import test from 'node:test'
import assert from 'node:assert/strict'
import { validateContract } from '../../../../dsh-our-free-model/packages/plugin-sdk/src/index.mjs'
const load = () => import('../protocol.mjs')
const ref = { packageId: 'joycode', providerId: 'joycode', accountId: 'one' }
const credentialRef = { id: 'credential', revision: 1 }
const context = { accountRef: ref, signal: new AbortController().signal }
const catalog = [
  { chatApiModel: 'chat-live', label: 'Chat', maxTotalTokens: 32000, respMaxTokens: 4000, features: ['vision', 'function_call'], extJson: JSON.stringify({ reasoning: { sendThinking: true, toggle: true, efforts: [{ value: 'high' }] } }) },
  { chatApiModel: 'resp-live', extJson: { adapterType: 'openai-responses' }, billingRate: '1.5x' },
  { chatApiModel: 'msg-live', adapterType: 'anthropic', billingRate: 0 },
  { chatApiModel: 'hidden', hidden: true }, { chatApiModel: 'image', modelFunctionType: 'image' }
]
const request = (kind, input, model = 'chat-live') => ({ requestId: 'req', kind, modelId: `joycode/${model}`, accountRef: ref, input, extensions: { ofmCredentialRef: credentialRef } })

test('JoyCode catalog derives three protocols capacities features and tenant rates without static fallback', async () => {
  const p = await load(), rows = p.parseModels(catalog, ref, { tenant: 'team', pricing: { result: { config: { billingRates: [{ chatApiModel: 'chat-live', billingRate: '2×' }] } } } })
  assert.deepEqual(rows.map(r => r.operationKinds), [['chat'], ['responses'], ['messages']])
  assert.equal(rows[0].contextWindow, 32000); assert.equal(rows[0].tools, true); assert.equal(rows[0].pricing.multiplier, 2)
  assert.equal(rows[1].contextWindow, null); assert.equal(rows[1].maxOutput, null); assert.equal(rows[1].pricing.multiplier, 1.5)
  assert.equal(rows[2].pricing.free, true)
  for (const row of rows) assert.deepEqual(validateContract('ModelDescriptor', row).issues, [])
  const excluded = p.parseModels([catalog[0]], ref, { tenant: 'team', pricing: { billingRates: [{ chatApiModel: 'chat-live', billingRate: 2 }], excludeTenants: ['team'] } })
  assert.equal(excluded[0].pricing, null)
  assert.deepEqual(p.parseModels([], ref), []); assert.throws(() => p.parseModels({}, ref), /CATALOG/)
})

test('JoyCode prepares chat responses and messages preserving tools and excluding forged account identity', async () => {
  const p = await load(), tools = [{ type: 'function', function: { name: 't', parameters: {} } }]
  const chat = p.prepareRequest(request('chat', { messages: [{ role: 'user', content: [{ type: 'image_url', image_url: { url: 'https://example.invalid/a' } }] }], tools, stream: true }), context)
  assert.equal(new URL(chat.url).searchParams.get('functionId'), 'chat_completions'); assert.deepEqual(chat.body.tools, tools)
  assert.equal(chat.responseProtocol, 'openai-chat'); assert.equal(chat.headers.ptkey, undefined)
  const responses = p.prepareRequest(request('responses', { input: [{ type: 'reasoning', id: 'rs_old', summary: [], encrypted_content: 'keep' }], stream: true }, 'resp-live'), context)
  assert.equal(responses.body.input[0].id, undefined); assert.equal(responses.body.input[0].encrypted_content, 'keep')
  assert.equal(responses.responseProtocol, 'openai-responses')
  const messages = p.prepareRequest(request('messages', { messages: [{ role: 'user', content: 'hello' }], max_tokens: 100 }, 'msg-live'), context)
  assert.equal(messages.responseProtocol, 'anthropic-messages')
  for (const plan of [chat, responses, messages]) assert.deepEqual(validateContract('PreparedRequest', plan).issues, [])
  for (const input of [{ userId: 'forged' }, { tenant: 'other' }, { headers: {} }, { baseURL: 'https://evil.invalid' }]) assert.throws(() => p.prepareRequest(request('chat', { messages: [{ role: 'user', content: 'x' }], ...input }), context), /PARAMETER/)
  assert.throws(() => p.prepareRequest({ ...request('chat', { messages: [] }), accountRef: { ...ref, accountId: 'other' } }, context), /SCOPE/)
  assert.throws(() => p.prepareRequest({ ...request('messages', {}), protocol: 'count_tokens' }, context), /UNSUPPORTED/)
})

test('JoyCode applies thinking only from catalog metadata and retains stored reasoning ids', async () => {
  const p = await load(), model = p.parseModels(catalog, ref)[0]
  const req = request('chat', { messages: [{ role: 'user', content: 'x' }], reasoning_effort: 'none' })
  const noMetadata = p.prepareRequest(req, context); assert.equal(noMetadata.body.thinking, undefined)
  const disabled = p.prepareRequest({ ...req, extensions: { ...req.extensions, joycodeModel: model } }, context)
  assert.deepEqual(disabled.body.thinking, { type: 'disabled' }); assert.equal(disabled.body.reasoning_effort, undefined)
  const stored = p.prepareRequest(request('responses', { input: [{ type: 'reasoning', id: 'rs_keep' }], store: true }, 'resp-live'), context)
  assert.equal(stored.body.input[0].id, 'rs_keep')
})

test('JoyCode quota buckets retain amounts without summing overlapping balances or inventing reset dates', async () => {
  const p = await load(), usage = p.parseUsage({ usageItems: [{ title: 'Plan', badge: 'Pro', used: 10, total: 100, remain: 90, usedPercent: 10, unit: '积分', expireText: '有效期至 2026年12月31日' }, { title: 'Gift', used: 1, total: 5, remain: 4, usedPercent: 20 }] }, ref, 100)
  assert.equal(usage.windows[0].remaining, 90); assert.equal(usage.windows[0].used, 10); assert.equal(usage.windows[0].resetsAt, null)
  assert.equal(usage.windows[0].endsAt, Date.UTC(2026, 11, 31, 15, 59, 59)); assert.equal(usage.credits, null)
  assert.equal(usage.extensions.bucketApplicability, 'unspecified; do not block all models')
  assert.deepEqual(validateContract('UsageSnapshot', usage).issues, [])
  assert.equal(p.parseUsage({}, ref, 100).state, 'unknown')
  assert.equal(p.expiryUntil('2026年02月30日'), null)
})

test('JoyCode accepts host upstream ids and converts canonical chat tools to selected native wire', async () => {
  const p = await load(), messages = [{ role: 'system', content: 'rules' }, { role: 'user', content: 'hello' }, { role: 'assistant', content: null, tool_calls: [{ id: 'call1', type: 'function', function: { name: 'lookup', arguments: '{"q":"x"}' } }] }, { role: 'tool', tool_call_id: 'call1', content: 'result' }]
  const req = { ...request('chat', { messages, tools: [{ type: 'function', function: { name: 'lookup', parameters: { type: 'object' } } }], max_tokens: 128, stream: true }), modelId: 'resp-live' }
  const responses = p.prepareRequest({ ...req, extensions: { ...req.extensions, ofmModelWire: 'openai-responses' } }, context)
  assert.equal(responses.body.model, 'resp-live'); assert.equal(responses.body.messages, undefined); assert.equal(responses.body.max_output_tokens, 128)
  assert.equal(responses.body.input[2].type, 'function_call'); assert.equal(responses.body.input[3].type, 'function_call_output'); assert.equal(responses.body.tools[0].name, 'lookup')
  const anthropic = p.prepareRequest({ ...req, modelId: 'msg-live', extensions: { ...req.extensions, ofmModelWire: 'anthropic-messages' } }, context)
  assert.equal(anthropic.body.system[0].text, 'rules'); assert.equal(anthropic.body.messages[1].content[0].type, 'tool_use'); assert.deepEqual(anthropic.body.messages[1].content[0].input, { q: 'x' })
  assert.equal(anthropic.body.messages[2].content[0].type, 'tool_result'); assert.equal(anthropic.body.tools[0].input_schema.type, 'object')
})

test('JoyCode raises only the context window verified for the exact model id', async () => {
  const p = await load(), rows = p.parseModels([
    { chatApiModel: 'DeepSeek-V4.1-Flash-1017-agent', maxTotalTokens: 200000, respMaxTokens: 25000, extJson: { contextWindowByPlatform: { 'JoyCode Desktop': 1048576 } } },
    { chatApiModel: 'DeepSeek-V4.1-Flash', maxTotalTokens: 200000 },
    { chatApiModel: 'GPT-6 Astra', maxTotalTokens: 200000 },
    { chatApiModel: 'plain-model', maxTotalTokens: 200000 },
    { chatApiModel: 'no-window' },
  ], ref)
  assert.deepEqual(rows.map(row => row.contextWindow), [500000, 1000000, 900000, 200000, null])
  assert.equal(p.contextLimitOf('DeepSeek-V4.1-Flash-1017-agent'), 500000); assert.equal(p.contextLimitOf('unknown'), null)
})

test('JoyCode joins a wrapped event name to its data and refuses a terminal name without a payload', async () => {
  const p = await load(), collect = async source => { const chunks = []; for await (const chunk of source) chunks.push(Buffer.from(chunk)); return Buffer.concat(chunks).toString('utf8') }
  const joined = 'data: event: content_block_delta\r\n\r\ndata: data: {"type":"content_block_delta"}\r\n\r\n'
  assert.equal(await collect(p.normalizeFraming((async function* () { yield Buffer.from(joined) })())), 'event: content_block_delta\r\ndata: {"type":"content_block_delta"}\r\n\r\n')
  const cutName = 'event: response.completed\n\n'
  await assert.rejects(collect(p.normalizeFraming((async function* () { yield Buffer.from(cutName) })())), /JOYCODE_INCOMPLETE_RESPONSE/)
  const cutData = 'event: response.completed\ndata: {"type":"response.compl'
  await assert.rejects(collect(p.normalizeFraming((async function* () { yield Buffer.from(cutData) })())), /JOYCODE_INCOMPLETE_RESPONSE/)
  const parsedTerminal = 'data: event: response.completed\r\n\r\ndata: data: {"type":"response.completed","response":{"status":"completed","output":[{"type":"message","content":"done"}]}}\r\n\r\n'
  assert.equal(await collect(p.normalizeFraming((async function* () { yield Buffer.from(parsedTerminal) })())), 'event: response.completed\r\ndata: {"type":"response.completed","response":{"status":"completed","output":[{"type":"message","content":"done"}]}}\r\n\r\n')
})
