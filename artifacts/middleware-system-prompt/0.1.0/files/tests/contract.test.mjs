import strict from 'node:assert/strict'
import { test, after } from 'node:test'
import fs from 'node:fs'
import { assertContract } from '../../../sdk/index.mjs'
let count = 0
const assert = new Proxy(strict, { get(target, name) { const value = target[name]; return typeof value === 'function' ? (...args) => { count++; return value(...args) } : value } })
after(() => console.log(`# systemPromptAssertions ${count}`))
const root = new URL('../', import.meta.url)
const readJson = file => JSON.parse(fs.readFileSync(new URL(file, root), 'utf8'))
const identity = { packageId: 'middleware-system-prompt', version: '0.1.0', contract: 'ofm-native-mechanism/1' }
const event = payload => ({ eventId: 'fixture-event', sessionId: 'fixture-session', occurredAt: 1, type: 'messages', payload })
const context = (protocol = 'chat', extra = {}) => ({ hostDerived: true, phase: 'request', protocol, agent: 'claude', ...extra })
async function implementation() {
  assert.ok(fs.existsSync(new URL('protocol.mjs', root)), 'system-prompt implementation is required')
  return { ...await import('../protocol.mjs'), ...await import('../main.mjs'), ...await import('../host.mjs') }
}
async function run(body, options = {}, call = context()) {
  const { createSystemPromptHostServices } = await implementation()
  const host = createSystemPromptHostServices({ configuration: { system_prompt: 'policy', ...options } })
  try { return (await host.services.hooks.handle(event(body), call)).payload } finally { await host.close() }
}
test('manifest is API 3 enhancement with exact identity and no external permissions', async () => {
  await implementation(); const manifest = readJson('ofm-plugin.json')
  assert.doesNotThrow(() => assertContract('ManifestV3', manifest))
  assert.equal(manifest.id, identity.packageId); assert.equal(manifest.version, identity.version); assert.equal(manifest.kind, 'enhancement')
  assert.deepEqual(manifest.permissions, { network: [], secrets: [], storage: false })
})
test('factory checks package, version and loader contract', async () => {
  const { createPlugin } = await implementation()
  for (const patch of [{ packageId: 'foreign' }, { version: '2.0.0' }, { contract: 'foreign' }]) await assert.rejects(createPlugin({ ...identity, ...patch }), { code: 'SYSTEM_PROMPT_FACTORY_IDENTITY' })
  const plugin = await createPlugin(identity)
  assert.deepEqual(Object.keys(plugin.enhancements), readJson('ofm-plugin.json').contributes.enhancements.map(row => row.id))
})
test('declared hook event and direct factory handler transform an actual request', async () => {
  const { createPlugin, hookDescriptors } = await implementation(), manifest = readJson('ofm-plugin.json')
  assert.deepEqual(hookDescriptors, manifest.contributes.enhancements); assert.deepEqual(hookDescriptors.map(row => row.event), ['messages'])
  const plugin = await createPlugin({ ...identity, config: { system_prompt: 'policy' } })
  assert.deepEqual(await plugin.enhancements.inject.handle(event({ messages: [] }), context()), { payload: { messages: [{ role: 'system', content: 'policy' }] } })
})
test('chat inserts a missing system prompt without mutating the input', async () => {
  const body = { model: 'demo', messages: [{ role: 'user', content: 'hello' }], tools: [{ name: 'kept' }] }, before = structuredClone(body)
  assert.deepEqual(await run(body), { ...body, messages: [{ role: 'system', content: 'policy' }, ...body.messages] }); assert.deepEqual(body, before)
})
test('existing chat developer prompt is preserved unless override is enabled', async () => {
  const body = { messages: [{ role: 'developer', content: 'original' }, { role: 'user', content: 'hello' }] }
  assert.deepEqual(await run(body), body)
  assert.equal((await run(body, { override: true })).messages[0].content, 'original\npolicy')
  assert.equal((await run(body, { override: true, position: 'prepend' })).messages[0].content, 'policy\noriginal')
})
test('chat structured prompt preserves text metadata and non-text blocks', async () => {
  const first = { role: 'system', content: [{ type: 'text', text: 'original', cache_control: { type: 'ephemeral' } }] }, body = { messages: [first] }
  assert.deepEqual((await run(body, { override: true })).messages[0], { ...first, content: [...first.content, { type: 'text', text: 'policy' }] })
  assert.deepEqual((await run(body, { override: true, position: 'prepend' })).messages[0].content, [{ type: 'text', text: 'policy' }, ...first.content])
})
test('anthropic handles absent, empty, string and block-array system values', async () => {
  for (const system of [undefined, null, '', []]) assert.equal((await run({ ...(system === undefined ? {} : { system }), messages: [] }, {}, context('anthropic'))).system, 'policy')
  assert.equal((await run({ system: 'original' }, { override: true }, context('messages'))).system, 'original\npolicy')
  const blocks = [{ type: 'text', text: 'original', cache_control: { type: 'ephemeral' } }]
  assert.deepEqual((await run({ system: blocks }, { override: true, position: 'prepend' }, context('anthropic'))).system, [{ type: 'text', text: 'policy' }, ...blocks])
  assert.deepEqual(await run({ system: blocks }, {}, context('anthropic')), { system: blocks })
})
test('Responses uses instructions and leaves the input conversation untouched', async () => {
  assert.equal((await run({ input: 'hello' }, {}, context('responses'))).instructions, 'policy')
  const body = { instructions: 'original', input: [{ role: 'user', content: 'hello' }] }
  assert.deepEqual(await run(body, {}, context('responses')), body)
  assert.deepEqual(await run(body, { override: true, position: 'prepend' }, context('responses')), { ...body, instructions: 'policy\noriginal' })
})
test('Gemini preserves camelCase and snake_case instruction envelopes', async () => {
  assert.deepEqual(await run({ contents: [] }, {}, context('gemini')), { contents: [], systemInstruction: { parts: [{ text: 'policy' }] } })
  for (const key of ['systemInstruction', 'system_instruction']) {
    const body = { [key]: { role: 'system', parts: [{ text: 'original' }] }, contents: [] }
    assert.deepEqual(await run(body, {}, context('gemini')), body)
    assert.deepEqual((await run(body, { override: true }, context('gemini')))[key], { role: 'system', parts: [{ text: 'original' }, { text: 'policy' }] })
  }
})
test('agent exact filter and model-prefix filter use trusted host context, not body metadata', async () => {
  const body = { model: 'qwen/demo', messages: [] }
  assert.deepEqual(await run(body, { agents: ['codex'] }), body)
  assert.deepEqual(await run(body, { models: ['other/'] }), body)
  assert.equal((await run(body, { agents: '["claude"]', models: '["qwen/"]' })).messages[0].content, 'policy')
  assert.deepEqual(await run(body, { agents: ['claude'] }, context('chat', { agent: 'codex' })), body)
})
test('unknown protocols, response phases, untrusted calls and empty prompt are no-ops', async () => {
  const body = { messages: [] }
  for (const call of [context('binary'), context('chat', { phase: 'stream' }), context('chat', { hostDerived: false }), {}]) assert.deepEqual(await run(body, {}, call), body)
  assert.deepEqual(await run(body, { system_prompt: '' }), body)
})
test('nested request/body payloads retain wrapper metadata', async () => {
  for (const key of ['body', 'request']) {
    const payload = { [key]: { messages: [] }, metadata: { model: 'not-a-selector' } }
    const result = await run(payload)
    assert.deepEqual(result[key], { messages: [{ role: 'system', content: 'policy' }] }); assert.deepEqual(result.metadata, payload.metadata)
  }
})
test('options reject transport/credential injection and malformed selectors', async () => {
  const { normalizeOptions } = await implementation()
  for (const patch of [{ url: 'https://evil.invalid' }, { headers: {} }, { apiKey: 'private' }, { override: 'yes' }, { position: 'replace' }, { agents: [''] }, { models: '{}' }, { system_prompt: 1 }]) assert.throws(() => normalizeOptions(patch), { code: 'SYSTEM_PROMPT_OPTIONS_INVALID' })
  assert.throws(() => normalizeOptions({ system_prompt: 'x'.repeat(65537) }), { code: 'SYSTEM_PROMPT_OPTIONS_INVALID' })
})
test('request transport and credential fields are rejected without touching nested user data', async () => {
  for (const key of ['url', 'headers', 'apiKey', 'authorization']) await assert.rejects(run({ messages: [], [key]: key === 'headers' ? {} : 'injected' }), { code: 'SYSTEM_PROMPT_PAYLOAD_INVALID' })
  assert.deepEqual((await run({ messages: [{ role: 'user', content: 'url=https://example.invalid apiKey is just text' }] })).messages[1], { role: 'user', content: 'url=https://example.invalid apiKey is just text' })
})
test('malformed supported-protocol envelopes fail closed instead of erasing prompts', async () => {
  for (const [protocol, body] of [['chat', { messages: 'not-array' }], ['anthropic', { system: {} }], ['responses', { instructions: {} }], ['gemini', { systemInstruction: { parts: 'bad' } }]]) await assert.rejects(run(body, {}, context(protocol)), { code: 'SYSTEM_PROMPT_PAYLOAD_INVALID' })
})
test('hook cancellation and host close fail with explicit codes', async () => {
  const { createSystemPromptHostServices } = await implementation(), host = createSystemPromptHostServices({ configuration: { system_prompt: 'policy' } }), controller = new AbortController(); controller.abort()
  await assert.rejects(host.services.hooks.handle(event({ messages: [] }), context('chat', { signal: controller.signal })), { code: 'CANCELLED' })
  await host.close(); await assert.rejects(host.services.hooks.handle(event({ messages: [] }), context()), { code: 'SYSTEM_PROMPT_HOST_CLOSED' })
})
test('host requires explicit configuration and exposes no invented provider/network bindings', async () => {
  const { createSystemPromptHostServices } = await implementation()
  assert.throws(() => createSystemPromptHostServices(), { code: 'SYSTEM_PROMPT_CONFIGURATION_REQUIRED' })
  const host = createSystemPromptHostServices({ configuration: {} })
  assert.deepEqual(host.requestProfiles, {}); assert.deepEqual(host.credentialBindings, []); assert.equal(host.providerDescriptor, null); assert.equal(host.adapter, null)
  assert.equal(host.integrationStatus.realUpstream, 'NOT_RUN'); await host.close()
})
test('input budget and prototype-key rejection happen before transformation', async () => {
  const { transformRequest } = await implementation()
  assert.throws(() => transformRequest({ messages: [], extra: 'x'.repeat(2 * 1024 * 1024) }, {}, {}), { code: 'SYSTEM_PROMPT_PAYLOAD_TOO_LARGE' })
  assert.throws(() => transformRequest(JSON.parse('{"messages":[],"__proto__":{"polluted":true}}'), {}, {}), { code: 'SYSTEM_PROMPT_PAYLOAD_INVALID' })
  assert.equal({}.polluted, undefined)
})
test('manifest/build file sets exactly match disk and source records verified upstream', async () => {
  await implementation(); const manifest = readJson('ofm-plugin.json'), build = readJson('ofm-build.json'), source = readJson('source.json')
  const walk = (url, prefix = '') => fs.readdirSync(url, { withFileTypes: true }).flatMap(row => row.isDirectory() ? walk(new URL(row.name + '/', url), prefix + row.name + '/') : [prefix + row.name])
  assert.deepEqual([...build.files].sort(), walk(root).sort()); assert.deepEqual(manifest.files, build.files)
  assert.ok(build.files.includes('tests/contract.test.mjs')); assert.deepEqual(build.licenseFiles, ['LICENSE']); assert.deepEqual(build.noticeFiles, ['NOTICE.md'])
  assert.equal(source.upstream.package, '@magpie-community/middleware-system-prompt'); assert.equal(source.upstream.version, '0.1.0'); assert.equal(source.upstream.integrity, 'sha512-Ul8ShZiLKlI26eSLZAV5XRI2Faa9ni41uACIrKlMxtztqLNI5RqRxbpzRad6PqCGjpoWvFE3NFoXzh5Qy6BSZQ=='); assert.equal(source.upstream.shasum, '1c18bf95653e71a990e53bd49d9994542dc9f622'); assert.equal(source.verification.sha512, true); assert.equal(source.verification.shasum, true); assert.equal(source.acceptance.realUpstream, 'NOT_RUN')
  for (const name of ['main.mjs', 'protocol.mjs', 'host.mjs']) assert.equal(/(?:from\s*|import\s*)['"]node:/.test(fs.readFileSync(new URL(name, root), 'utf8')), false)
})
