import test from 'node:test'
import assert from 'node:assert/strict'
import fs, { unlinkSync, writeFileSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { assertContract, normalizeManifestV3 } from '../../../sdk/index.mjs'
import { normalizeModels } from '../../../../dsh-our-free-model/src/plugin-platform/adapters/models.mjs'
import { mapAdapterError } from '../../../../dsh-our-free-model/src/plugin-platform/adapters/errors.mjs'

const accountRef = { packageId: 'zen-free', providerId: 'opencode-zen-free', accountId: 'anonymous-1' }
const ref = { id: 'opaque-reference', revision: 1 }
const entry = () => import('../main.mjs')
const host = () => import('../host.mjs')
const request = (kind, modelId, input) => ({ requestId: 'request-1', kind, accountRef, modelId, input, sessionId: 'conversation-1', extensions: { ofmCredentialRef: ref } })
const adapters = { models: { normalize: normalizeModels } }

test('native and API3 factories retain the upstream provider identity and valid manifest', async () => {
  const { createPlugin } = await entry()
  const manifest = JSON.parse(fs.readFileSync(new URL('../ofm-plugin.json', import.meta.url), 'utf8'))
  normalizeManifestV3(manifest)
  for (const contract of ['ofm-native-mechanism/1', 'ofm-provider-api/3']) {
    const plugin = await createPlugin({ contract, packageId: 'zen-free', version: '0.1.0' })
    assertContract('DescribeResult', plugin.providers['opencode-zen-free'].describe())
  }
  await assert.rejects(createPlugin({ contract: 'bad', packageId: 'zen-free', version: '0.1.0' }))
})

test('discovery intersects live listing, free cost and native protocol without manufacturing entitlement', async () => {
  const { modelsFromCatalog } = await import('../protocol.mjs')
  const models = modelsFromCatalog({ data: [{ id: 'chat-free' }, { id: 'response-free' }, { id: 'paid' }, { id: 'retired-free' }, { id: 'future-free' }, { id: 'fractional-free' }, { id: 'fractional-free' }] }, { opencode: { npm: '@ai-sdk/openai-compatible', models: {
    'chat-free': { cost: { input: 0, output: 0 }, limit: { context: 12345 }, tool_call: true },
    'response-free': { cost: { input: 0, output: 0 }, provider: { npm: '@ai-sdk/openai' } },
    paid: { cost: { input: 1, output: 1 } }, 'retired-free': { deprecated: true },
    'fractional-free': { cost: { input: 0, output: 0 }, limit: { context: 12345.5, output: 3.25 } },
  } } }, accountRef, 1000, normalizeModels)
  assert.deepEqual(models.map(row => row.id), ['chat-free', 'response-free', 'future-free', 'fractional-free'])
  assert.equal(models[0].contextWindow, 12345)
  assert.equal(models[1].wire, 'openai-responses')
  assert.equal(models[3].contextWindow, 12345.5)
  assert.equal(models[3].maxOutput, 3.25)
  for (const row of models.filter(row => row.id !== 'fractional-free')) assertContract('ModelDescriptor', row)
})

test('mixed free catalog skips an overlong model ID and preserves eligible IDs', async () => {
  const { modelsFromCatalog } = await import('../protocol.mjs')
  const longFreeId = `${'f'.repeat(252)}-free`
  const rows = modelsFromCatalog(
    { data: [{ id: 'short-free' }, { id: longFreeId }] },
    { opencode: { npm: '@ai-sdk/openai-compatible', models: {} } },
    accountRef, 1000, normalizeModels,
  )
  assert.deepEqual(rows.map(row => [row.id, row.upstreamId]), [['short-free', 'short-free']])
})

test('Zen Free leaves duplicate removal to shared normalization after free-eligibility filtering', async () => {
  const { modelsFromCatalog } = await import('../protocol.mjs')
  let offeredIds
  const rows = modelsFromCatalog(
    { data: [{ id: 'duplicate-free' }, { id: 'duplicate-free' }, { id: 'paid-model' }] },
    { opencode: { npm: '@ai-sdk/openai-compatible', models: { 'duplicate-free': { cost: { input: 0, output: 0 } }, 'paid-model': { cost: { input: 1, output: 1 } } } } },
    accountRef, 1000,
    (candidates, options) => { offeredIds = candidates.map(row => row.id); return normalizeModels(candidates, options) },
  )
  assert.deepEqual(offeredIds, ['duplicate-free', 'duplicate-free'])
  assert.deepEqual(rows.map(row => row.id), ['duplicate-free'])
})

test('prepare routes chat, responses and messages with opaque credentials and preserved official assets', async () => {
  const { createPlugin } = await entry()
  const provider = (await createPlugin({ contract: 'ofm-native-mechanism/1', packageId: 'zen-free', version: '0.1.0' })).providers['opencode-zen-free']
  for (const [kind, path, input] of [
    ['chat', '/inference/openai/v1/chat/completions', { messages: [{ role: 'user', content: 'Hello' }], tools: [{ type: 'function', function: { name: 'read', description: 'caller', parameters: { type: 'object' } } }] }],
    ['responses', '/inference/openai/v1/responses', { input: 'Hello', tools: [{ type: 'function', name: 'read', parameters: { type: 'object' } }] }],
    ['messages', '/inference/anthropic/v1/messages', { messages: [{ role: 'user', content: 'Hello' }], tools: [{ name: 'read', input_schema: { type: 'object' } }] }],
  ]) {
    const prepared = provider['request.prepare'](request(kind, 'chat-free', input), { accountRef })
    assertContract('PreparedRequest', prepared)
    assert.equal(new URL(prepared.url).pathname, path)
    assert.deepEqual(prepared.credentialRef, ref)
    assert.equal(JSON.stringify(prepared).includes('Bearer public'), false)
    assert.match(JSON.stringify(prepared.body), /AI agent running in OpenCode/)
    assert.match(JSON.stringify(prepared.body.tools), /Read the contents of a file or directory/)
    assert.equal(prepared.body.tools.length, 1, 'do not invent tools the host cannot execute')
    assert.equal(prepared.body.model, 'chat-free')
  }
})

test('anonymous auth is explicit and fixed profiles do not accept paid keys', async t => {
  const { createZenFreeHostServices } = await host()
  const services = createZenFreeHostServices({ clock: () => 1000, adapters })
  t.after(() => services.close())
  const done = await services.adapter.begin({ method: { id: 'public' }, transactionId: 'auth-1', nonce: '1234567890123456', input: {} })
  assert.deepEqual(done.credential.secrets, { publicKey: 'public' })
  await assert.rejects(services.adapter.begin({ method: { id: 'public' }, transactionId: 'auth-1', nonce: '1234567890123456', input: { key: 'paid-private-key' } }))
  assert.equal(services.requestProfiles['zen-free.messages'].credentialBindings[0].name, 'x-api-key')
  assert.equal(services.requestProfiles['zen-free.chat'].credentialBindings[0].prefix, 'Bearer ')
})

test('canonical chat envelopes convert complete tool history and images to each native wire', async () => {
  const { prepare } = await import('../protocol.mjs')
  const input = { max_tokens: 100, messages: [{ role: 'system', content: 'Keep instructions' }, { role: 'user', content: [{ type: 'text', text: 'Look' }, { type: 'image_url', image_url: { url: 'data:image/png;base64,eA==' } }] }, { role: 'assistant', content: null, tool_calls: [{ id: 'call_1', type: 'function', function: { name: 'lookup', arguments: '{"query":"x"}' } }] }, { role: 'tool', tool_call_id: 'call_1', content: 'found' }], tools: [{ type: 'function', function: { name: 'lookup', parameters: { type: 'object', properties: { query: { type: 'string' } } } } }] }
  const responses = prepare({ ...request('chat', 'native-responses-free', input), extensions: { ofmCredentialRef: ref, ofmModelWire: 'openai-responses' } })
  assert.equal(responses.body.max_output_tokens, 100)
  assert.equal(responses.body.input.find(m => m.type === 'function_call').name, 'lookup')
  assert.equal(responses.body.input.find(m => m.type === 'function_call_output').output, 'found')
  assert.equal(responses.body.input[0].content[1].type, 'input_image')
  const messages = prepare({ ...request('chat', 'native-anthropic-free', input), extensions: { ofmCredentialRef: ref, ofmModelWire: 'anthropic-messages' } })
  assert.equal(messages.body.messages[0].content[1].source.media_type, 'image/png')
  assert.equal(messages.body.messages[1].content[0].input.query, 'x')
  assert.equal(messages.body.messages[2].content[0].tool_use_id, 'call_1')
  assert.equal(messages.body.tools[0].input_schema.type, 'object')
  assert.match(messages.body.system, /Keep instructions/)
})

test('host observations are account-scoped, cancellable and keep unknown quota unknown', async t => {
  const { createZenFreeHostServices } = await host()
  const services = createZenFreeHostServices({ clock: () => 1000, adapters })
  t.after(() => services.close())
  const calls = []
  const context = { packageId: 'zen-free', providerId: 'opencode-zen-free', artifactDigest: 'a'.repeat(64), accountRef, expectedRevision: 1, credentialRef: ref, transport: { async requestJson(plan) { calls.push(plan); return new URL(plan.url).host === 'opencode.ai' ? { data: [{ id: 'new-free' }] } : { opencode: { models: {} } } } } }
  const models = await services.services.read.methods['models.list']({ accountRef }, context)
  assert.equal(models[0].id, 'new-free')
  assert.equal(calls.length, 2)
  const usage = await services.services.read.methods['usage.read']({ accountRef }, context)
  assertContract('UsageSnapshot', usage)
  assert.equal(usage.state, 'unknown')
  assert.equal(usage.credits, null)
  const controller = new AbortController(); controller.abort()
  await assert.rejects(services.services.read.methods['models.refresh']({ accountRef }, { ...context, signal: controller.signal }), { code: 'ZEN_FREE_CANCELLED' })
  await assert.rejects(services.services.read.methods['models.list']({ accountRef: { ...accountRef, accountId: 'other' } }, context))
})

test('Zen Free keeps diagnostic priority and non-retryable 429 while using shared categories', async t => {
  const { createZenFreeHostServices } = await host()
  const mapped = []
  const services = createZenFreeHostServices({ adapters: { errors: { map(error, context) { mapped.push(context.status); return mapAdapterError(error, context) } } } })
  t.after(() => services.close())
  assert.equal(services.onHttpFailure({ status: 401, diagnostic: 'FreeUsageLimitError: quota' }).code, 'ZEN_FREE_QUOTA')
  assert.equal(services.onHttpFailure({ status: 429, diagnostic: 'FreeTierError' }).code, 'ZEN_FREE_CLIENT_REQUIRED')
  assert.equal(services.onHttpFailure({ status: 401, diagnostic: {} }).code, 'ZEN_FREE_AUTH')
  assert.equal(services.onHttpFailure({ status: 403, diagnostic: {} }).code, 'ZEN_FREE_UPSTREAM')
  const limited = services.onHttpFailure({ status: 429, diagnostic: {} })
  assert.equal(limited.code, 'ZEN_FREE_RATE_LIMIT')
  assert.equal(limited.retryable, false)
  assert.deepEqual(mapped, [401, 429, 401, 403, 429])
})

test('worker pure modules instantiate in the actual VM import boundary with retained asset bytes', () => {
  const script = `
    import assert from 'node:assert/strict'
    import { createHash } from 'node:crypto'
    import fs from 'node:fs'
    import { SourceTextModule, createContext } from 'node:vm'
    const root = new URL(${JSON.stringify(new URL('../', import.meta.url).href)})
    const manifest = JSON.parse(fs.readFileSync(new URL('ofm-plugin.json', root)))
    const modules = new Map(), context = createContext({ structuredClone, URL, TextEncoder, TextDecoder })
    async function load(url) {
      if (modules.has(url.href)) return modules.get(url.href)
      const module = new SourceTextModule(fs.readFileSync(url, 'utf8'), { context, identifier: url.href })
      modules.set(url.href, module)
      await module.link(specifier => { assert.ok(specifier.startsWith('./')); return load(new URL(specifier, url)) })
      return module
    }
    const module = await load(new URL(manifest.main, root)); await module.evaluate()
    const plugin = await module.namespace.createPlugin({ contract: 'ofm-native-mechanism/1', packageId: 'zen-free', version: '0.1.0' })
    assert.ok(plugin.providers['opencode-zen-free'])
    const { officialPrompt, officialTools, assetDigests } = await import(new URL('official-assets.mjs', root))
    assert.equal(createHash('sha256').update(officialPrompt).digest('hex'), assetDigests.prompt)
    assert.equal(createHash('sha256').update(JSON.stringify(officialTools)).digest('hex'), assetDigests.tools)
  `
  const scriptPath = join(tmpdir(), `zen-free-vm-probe-${randomUUID()}.mjs`)
  writeFileSync(scriptPath, script, 'utf8')
  try {
    const result = spawnSync(process.execPath, ['--experimental-vm-modules', scriptPath], { encoding: 'utf8', timeout: 15000, windowsHide: true })
    assert.equal(result.status, 0, result.stderr || result.stdout)
  } finally { unlinkSync(scriptPath) }
})

test('explicit unsupported decision models and paid direct calls cannot enter the free chat lane', async () => {
  const { modelsFromCatalog, prepare } = await import('../protocol.mjs')
  const rows = modelsFromCatalog({ data: [{ id: 'decision-free' }, { id: 'new-free' }] }, { opencode: { npm: '@ai-sdk/openai-compatible', models: { 'decision-free': { provider: { npm: '@ai-sdk/systemone' }, cost: { input: 0, output: 0 } } } } }, accountRef, 1000, normalizeModels)
  assert.deepEqual(rows.map(row => row.id), ['new-free'])
  assert.throws(() => prepare(request('chat', 'paid-model', { messages: [] })), { code: 'ZEN_FREE_MODEL_NOT_FREE' })
})
