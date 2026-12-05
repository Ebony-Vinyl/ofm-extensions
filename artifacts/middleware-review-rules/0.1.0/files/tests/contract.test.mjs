import strict from 'node:assert/strict'
import { test, after } from 'node:test'
import fs from 'node:fs'
import { assertContract } from '../../../sdk/index.mjs'
let count = 0
const assert = new Proxy(strict, { get(target, name) { const value = target[name]; return typeof value === 'function' ? (...args) => { count++; return value(...args) } : value } })
after(() => console.log(`# reviewRulesAssertions ${count}`))
const root = new URL('../', import.meta.url)
const readJson = file => JSON.parse(fs.readFileSync(new URL(file, root), 'utf8'))
const identity = { packageId: 'middleware-review-rules', version: '0.1.0', contract: 'ofm-native-mechanism/1' }
const context = extra => ({ hostDerived: true, phase: 'request', agent: 'claude-desktop', protocol: 'anthropic', ...extra })
const event = (payload, type = 'messages') => ({ eventId: 'fixture-event', sessionId: 'fixture-session', occurredAt: 1, type, payload })
const rule = (profile = 'sonnet-5.5', extra = {}) => ({ enabled: true, name: 'fixture rule', profile, models: ['demo/reviewer'], customEnabled: false, code: '', ...extra })
const review = extra => ({ model: 'demo/chat', system: '<severity>policy</severity>', messages: [{ role: 'user', content: '  <transcript>action</transcript>' }], ...extra })
async function implementation() {
  assert.ok(fs.existsSync(new URL('protocol.mjs', root)), 'review-rules implementation is required')
  return { ...await import('../protocol.mjs'), ...await import('../main.mjs'), ...await import('../host.mjs') }
}
async function run(body, configuration = {}, call = context(), type = 'messages', extraPorts = {}) {
  const { createReviewRulesHostServices } = await implementation(), host = createReviewRulesHostServices({ configuration, ...extraPorts })
  try { return (await host.services.hooks.handle(event(body, type), call)).payload } finally { await host.close() }
}
test('manifest is API 3 enhancement with exact identity and least permissions', async () => {
  await implementation(); const manifest = readJson('ofm-plugin.json')
  assert.doesNotThrow(() => assertContract('ManifestV3', manifest)); assert.equal(manifest.id, identity.packageId); assert.equal(manifest.version, identity.version); assert.equal(manifest.kind, 'enhancement')
  assert.deepEqual(manifest.permissions, { network: [], secrets: [], storage: false })
})
test('factory rejects incorrect package/version/contract', async () => {
  const { createPlugin } = await implementation()
  for (const patch of [{ packageId: 'foreign' }, { version: '1.1.3' }, { contract: 'foreign' }]) await assert.rejects(createPlugin({ ...identity, ...patch }), { code: 'REVIEW_RULES_FACTORY_IDENTITY' })
})
test('declared hook IDs and events exactly correspond to factory handlers', async () => {
  const { createPlugin, hookDescriptors } = await implementation(), manifest = readJson('ofm-plugin.json'), plugin = await createPlugin(identity)
  assert.deepEqual(hookDescriptors, manifest.contributes.enhancements); assert.deepEqual(Object.keys(plugin.enhancements), hookDescriptors.map(row => row.id)); assert.deepEqual(hookDescriptors.map(row => row.event), ['messages', 'parameters'])
  for (const row of hookDescriptors) assert.equal(typeof plugin.enhancements[row.id].handle, 'function')
})
test('factory reviewer handler transforms a real review while preserving caller input', async () => {
  const { createPlugin } = await implementation(), plugin = await createPlugin({ ...identity, config: { reviewerEnabled: true, reviewer: 'demo/reviewer' } }), body = review(), before = structuredClone(body)
  assert.deepEqual(await plugin.enhancements['select-reviewer'].handle(event(body), context()), { payload: { ...body, model: 'demo/reviewer' } }); assert.deepEqual(body, before)
})
test('review detector requires no tools, policy markers and a transcript-prefixed user', async () => {
  const { isReview } = await implementation()
  assert.equal(isReview(review()), true); assert.equal(isReview(review({ system: [{ type: 'text', text: '<block>policy</block>' }] })), true)
  for (const body of [review({ tools: [{}] }), review({ system: 'ordinary' }), review({ messages: [{ role: 'user', content: 'not <transcript>' }] }), review({ messages: [{ role: 'assistant', content: '<transcript>' }] })]) assert.equal(isReview(body), false)
})
test('review reroute is opt-in and limited to Claude Desktop Anthropic traffic', async () => {
  const body = review(), cfg = { reviewerEnabled: true, reviewer: 'demo/reviewer' }
  assert.equal((await run(body, cfg)).model, 'demo/reviewer')
  for (const [options, call] of [[{}, context()], [{ ...cfg, enabled: false }, context()], [cfg, context({ agent: 'codex' })], [cfg, context({ protocol: 'chat' })], [cfg, context({ hostDerived: false })], [cfg, context({ phase: 'stream' })]]) assert.deepEqual(await run(body, options, call), body)
  assert.equal((await run(review({ tools: [{}] }), cfg)).model, 'demo/chat')
})
test('model compatibility matches final provider/model exactly, not requested aliases', async () => {
  const body = { model: 'alias/asked', temperature: 0.4 }, cfg = { rules: [rule()] }
  assert.deepEqual(await run(body, cfg, context({ provider: { id: 'demo', model: 'other' } }), 'parameters'), body)
  assert.deepEqual(await run(body, cfg, context(), 'parameters'), body)
  assert.deepEqual(await run(body, cfg, context({ provider: { id: 'demo', model: 'reviewer' } }), 'parameters'), { model: 'alias/asked', thinking: { type: 'between_tools' } })
})
test('Sonnet and Haiku presets produce exact disabled-thinking forms and remove sampling', async () => {
  const { applyProfile } = await implementation(), body = { temperature: 1, top_p: 0.8, top_k: 40, max_tokens: 64, output_config: { effort: 'max', other: 1 } }
  assert.deepEqual(applyProfile(body, 'sonnet-5.5'), { max_tokens: 64, thinking: { type: 'between_tools' }, output_config: { effort: 'high', other: 1 } })
  assert.deepEqual(applyProfile(body, 'haiku-5.5'), { max_tokens: 64, thinking: { type: 'disabled' }, output_config: { effort: 'high', other: 1 } })
  assert.equal(body.temperature, 1)
})
test('explicit thinking budgets map to effort and remove obsolete budget', async () => {
  const { applyProfile } = await implementation()
  for (const [budget, effort] of [[4096, 'low'], [4097, 'medium'], [12000, 'medium'], [12001, 'high'], [24000, 'high'], [24001, 'max']]) assert.deepEqual(applyProfile({ thinking: { type: 'enabled', budget_tokens: budget, display: 'summary' } }, 'opus-5.5'), { thinking: { type: 'adaptive', display: 'summary' }, output_config: { effort } })
  assert.equal(applyProfile({ thinking: { type: 'enabled', budget_tokens: 4096 }, output_config: { effort: 'high' } }, 'sonnet-5.5').output_config.effort, 'high')
})
test('Opus and generic adaptive expand only short outputs and generic keeps sampling', async () => {
  const { applyProfile } = await implementation()
  assert.deepEqual(applyProfile({ max_tokens: 128, temperature: 0.5 }, 'opus-5.5'), { max_tokens: 2176, thinking: { type: 'adaptive' }, output_config: { effort: 'low' } })
  assert.deepEqual(applyProfile({ max_tokens: 2048, temperature: 0.5 }, 'adaptive'), { max_tokens: 2048, temperature: 0.5, thinking: { type: 'adaptive' }, output_config: { effort: 'low' } })
  assert.deepEqual(applyProfile({ thinking: { type: 'future-mode' }, temperature: 0.5 }, 'sonnet-5.5'), { thinking: { type: 'future-mode' } })
})
test('matching presets execute in configured order and disabled rules do nothing', async () => {
  const cfg = { rules: [rule('sonnet-5.5'), rule('haiku-5.5'), rule('opus-5.5', { enabled: false })] }
  assert.deepEqual(await run({ max_tokens: 128 }, cfg, context({ provider: { id: 'demo', model: 'reviewer' } }), 'parameters'), { max_tokens: 128, thinking: { type: 'disabled' } })
})
test('nested request/body wrappers are preserved and payload metadata cannot select an agent', async () => {
  for (const key of ['body', 'request']) {
    const body = { [key]: review(), agent: 'claude-desktop' }
    assert.equal((await run(body, { reviewerEnabled: true, reviewer: 'demo/reviewer' }))[key].model, 'demo/reviewer')
    assert.deepEqual(await run(body, { reviewerEnabled: true, reviewer: 'demo/reviewer' }, context({ agent: 'other' })), body)
  }
})
test('configuration limits and injection attempts reject with sanitized errors', async () => {
  const { normalizeOptions } = await implementation()
  for (const cfg of [{ apiKey: 'private' }, { headers: {} }, { url: 'https://evil.invalid' }, { enabled: 'true' }, { reviewerEnabled: true, reviewer: 'invalid' }, { rules: [{}] }, { rules: [rule('unknown')] }, { rules: Array.from({ length: 31 }, () => rule()) }, { rules: [rule('custom', { code: '' })] }]) assert.throws(() => normalizeOptions(cfg), { code: 'REVIEW_RULES_OPTIONS_INVALID' })
  assert.deepEqual(normalizeOptions({ rules: '[]' }).rules, [])
})
test('custom JavaScript requires an explicit isolated host evaluator, never eval in package', async () => {
  const { createReviewRulesHostServices } = await implementation(), configuration = { rules: [rule('custom', { code: 'body.max_tokens = 128' })] }
  assert.throws(() => createReviewRulesHostServices({ configuration }), { code: 'REVIEW_RULES_EVALUATOR_PORT_REQUIRED' })
  assert.throws(() => createReviewRulesHostServices({ configuration, ruleExecutor: { contract: 'unknown', evaluate() {} } }), { code: 'REVIEW_RULES_EVALUATOR_PORT_REQUIRED' })
  const calls = [], body = { max_tokens: 64 }
  const result = await run(body, configuration, context({ phase: 'provider', provider: { id: 'demo', model: 'reviewer' } }), 'parameters', { ruleExecutor: { contract: 'ofm-review-rules-evaluator/1', async evaluate(input, options) { calls.push({ input, options }); return { ...input.body, max_tokens: 128 } } } })
  assert.deepEqual(result, { max_tokens: 128 }); assert.equal(calls[0].input.code, configuration.rules[0].code); assert.deepEqual(calls[0].input.context, { agent: 'claude-desktop', protocol: 'anthropic', provider: { id: 'demo', model: 'reviewer' }, model: 'demo/reviewer', review: false }); assert.equal(calls[0].options.timeoutMs, 250); assert.equal(JSON.stringify(calls[0].input).includes('apiKey'), false); assert.deepEqual(body, { max_tokens: 64 })
})
test('custom evaluator invalid output and endpoint injection are rejected atomically', async () => {
  const cfg = { rules: [rule('custom', { code: 'return body' })] }, call = context({ provider: { id: 'demo', model: 'reviewer' } })
  for (const value of [null, [], { url: 'https://evil.invalid' }, { headers: { authorization: 'private' } }, { apiKey: 'private' }]) await assert.rejects(run({ max_tokens: 64 }, cfg, call, 'parameters', { ruleExecutor: { contract: 'ofm-review-rules-evaluator/1', evaluate: async () => value } }), { code: 'REVIEW_RULES_CUSTOM_RESULT_INVALID' })
})
test('cancellation interrupts a silent custom evaluator and closes its signal lifetime', async () => {
  const { createReviewRulesHostServices } = await implementation(), controller = new AbortController(); let suppliedSignal
  const host = createReviewRulesHostServices({ configuration: { rules: [rule('custom', { code: 'return body' })] }, ruleExecutor: { contract: 'ofm-review-rules-evaluator/1', evaluate(_input, { signal }) { suppliedSignal = signal; return new Promise(() => {}) } } })
  const active = host.services.hooks.handle(event({}, 'parameters'), context({ signal: controller.signal, provider: { id: 'demo', model: 'reviewer' } }))
  setImmediate(() => controller.abort()); await assert.rejects(active, { code: 'CANCELLED' }); assert.equal(suppliedSignal.aborted, true); await host.close()
})
test('custom evaluator timeout and exceptions return only sanitized errors', async () => {
  const cfg = { rules: [rule('custom', { code: 'return body' })] }, call = context({ provider: { id: 'demo', model: 'reviewer' } })
  await assert.rejects(run({}, cfg, call, 'parameters', { ruleExecutor: { contract: 'ofm-review-rules-evaluator/1', evaluate: () => new Promise(() => {}) } }), { code: 'REVIEW_RULES_EVALUATOR_TIMEOUT' })
  await assert.rejects(run({}, cfg, call, 'parameters', { ruleExecutor: { contract: 'ofm-review-rules-evaluator/1', evaluate() { throw new Error('private diagnostic') } } }), error => { assert.equal(error.message, 'REVIEW_RULES_CUSTOM_FAILED'); return error.code === 'REVIEW_RULES_CUSTOM_FAILED' })
})
test('host close cancels pending custom work and discards late results', async () => {
  const { createReviewRulesHostServices } = await implementation(); let entered
  const started = new Promise(resolve => { entered = resolve })
  const host = createReviewRulesHostServices({ configuration: { rules: [rule('custom', { code: 'return body' })] }, ruleExecutor: { contract: 'ofm-review-rules-evaluator/1', evaluate() { entered(); return new Promise(() => {}) } } })
  const pending = host.services.hooks.handle(event({}, 'parameters'), context({ provider: { id: 'demo', model: 'reviewer' } }))
  await started; await host.close(); await assert.rejects(pending, { code: 'CANCELLED' })
})
test('missing explicit host configuration and calls after close reject clearly', async () => {
  const { createReviewRulesHostServices } = await implementation()
  assert.throws(() => createReviewRulesHostServices(), { code: 'REVIEW_RULES_CONFIGURATION_REQUIRED' })
  const host = createReviewRulesHostServices({ configuration: {} }); assert.equal(host.adapter, null); assert.deepEqual(host.requestProfiles, {}); assert.deepEqual(host.credentialBindings, []); assert.equal(host.providerDescriptor, null); assert.equal(host.integrationStatus.realUpstream, 'NOT_RUN')
  await host.close(); await assert.rejects(host.services.hooks.handle(event({}), context()), { code: 'REVIEW_RULES_HOST_CLOSED' })
})
test('hook rejects unsafe JSON, transport injection and excessive payloads without mutation', async () => {
  const body = review({ headers: { authorization: 'private' } }), before = structuredClone(body)
  await assert.rejects(run(body), { code: 'REVIEW_RULES_PAYLOAD_INVALID' }); assert.deepEqual(body, before)
  await assert.rejects(run(review({ extra: 'x'.repeat(2 * 1024 * 1024) })), { code: 'REVIEW_RULES_PAYLOAD_TOO_LARGE' })
  await assert.rejects(run(JSON.parse('{"__proto__":{"polluted":true}}')), { code: 'REVIEW_RULES_PAYLOAD_INVALID' }); assert.equal({}.polluted, undefined)
})
test('unknown final provider preserves payload without diagnostic pollution or unreachable read methods', async () => {
  const { createReviewRulesHostServices } = await implementation(), host = createReviewRulesHostServices({ configuration: { rules: [rule()] } }), body = { model: 'demo/reviewer', temperature: 0.4 }
  assert.deepEqual(await host.services.hooks.handle(event(body, 'parameters'), context()), { payload: body })
  assert.deepEqual(Object.keys(host.services), ['hooks']); assert.equal(host.services.read, undefined)
  assert.equal(body.__reviewRules, undefined)
  await host.close()
})
test('file sets are complete, include tests and record verified source without upstream imports', async () => {
  await implementation(); const manifest = readJson('ofm-plugin.json'), build = readJson('ofm-build.json'), source = readJson('source.json')
  const walk = (url, prefix = '') => fs.readdirSync(url, { withFileTypes: true }).flatMap(row => row.isDirectory() ? walk(new URL(row.name + '/', url), prefix + row.name + '/') : [prefix + row.name])
  assert.deepEqual([...build.files].sort(), walk(root).sort()); assert.deepEqual(manifest.files, build.files); assert.ok(build.files.includes('tests/contract.test.mjs')); assert.deepEqual(build.licenseFiles, ['LICENSE']); assert.deepEqual(build.noticeFiles, ['NOTICE.md'])
  assert.equal(source.upstream.package, 'magpie-review-rules'); assert.equal(source.upstream.version, '1.1.3'); assert.equal(source.verification.sha512, true); assert.equal(source.verification.shasum, true); assert.equal(source.acceptance.realUpstream, 'NOT_RUN'); assert.ok(source.gaps.length)
  for (const name of ['main.mjs', 'protocol.mjs', 'host.mjs']) assert.equal(/(?:from\s*|import\s*)['"]node:|\beval\s*\(|new\s+Function\b/.test(fs.readFileSync(new URL(name, root), 'utf8')), false)
})
