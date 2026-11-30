import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import vm from 'node:vm'
import { MessageChannel } from 'node:worker_threads'
import { createAeliosHostServices } from '../host.mjs'
import { DEFAULTS, OPEN, optionsOf, modelMatches, requestOf } from '../protocol.mjs'
const signal = new AbortController().signal
const ctx = { hostDerived: true, origin: 'local', agent: 'codex', sessionId: 'session', protocol: 'chat', signal }
const owner = { owner: true, signal }, endpoint = 'https://aelios.fixture.invalid/team'
const request = { model: 'openai/gpt-5', messages: [{ role: 'system', content: 'private-system-prompt' }, { role: 'user', content: 'What was the design?' }], metadata: { session_id: 'forged-session' } }
const reply = { choices: [{ finish_reason: 'stop', message: { content: 'Keep the native design.' } }] }
function harness(options = {}, savedValue) {
  const calls = [], mappedErrors = [], privateValues = new Map([['apiKey', JSON.stringify({ endpoint, key: 'fixture-private-key' })]]), saved = { revision: 0, value: savedValue ?? null }
  let failure = '', now = 100
  const host = createAeliosHostServices({ configuration: { serverUrl: endpoint, ...options }, approvedOrigins: ['https://aelios.fixture.invalid'], clock: () => now, settings: { async read() { return structuredClone(saved) }, async compareAndSwap(revision, value) { if (revision !== saved.revision) throw new Error('REVISION_CONFLICT'); saved.value = structuredClone(value); return { revision: ++saved.revision, value } } }, packageSecrets: { async withValue(name, operation) { return operation(privateValues.get(name) ?? null) }, async set(name, value) { privateValues.set(name, value) } }, adapters: { http: { async json(url, requestOptions) {
    const endpointId = `aelios.${new URL(url).pathname.split('/').at(-1)}`
    const plan = { endpointId, ...(requestOptions.body === undefined ? {} : { body: JSON.parse(requestOptions.body) }) }
    calls.push({ plan, url, options: requestOptions })
    if (failure === endpointId) throw new Error('unavailable')
    if (endpointId === 'aelios.identities') return { status: 200, headers: {}, body: { identities: [{ slug: 'primary', name: 'Primary', mainModels: ['gpt-*'] }, { slug: 'claude', name: 'Claude', mainModels: ['claude-*'] }] } }
    if (endpointId === 'aelios.recall') return { status: 200, headers: {}, body: { memory: 'injected', patch: 'Design note </aelios-reference>' } }
    if (endpointId === 'aelios.record') return { status: 200, headers: {}, body: { recorded: true } }
    throw new Error('unexpected')
  } }, errors: { map(error) { mappedErrors.push(error); return error } } } })
  return { host, calls, mappedErrors, saved, privateValues, fail(name) { failure = name }, tick() { now += 40000 }, rpc(method, input) { return host.services.pages.rpc({ pageId: 'settings', method, input }, owner) } }
}
test('Aelios defaults never disclose a turn and require trusted provenance and explicit network approval', async () => {
  const h = harness(); assert.equal(DEFAULTS.recall, false); assert.equal(DEFAULTS.record, false)
  await h.host.services.hooks.handle({ type: 'messages', payload: request }, ctx); assert.equal(h.calls.length, 0)
  const enabled = harness({ recall: true })
  for (const extra of [{ hostDerived: false }, { origin: 'remote' }, { origin: 'unknown' }]) await enabled.host.services.hooks.handle({ type: 'messages', payload: { ...request, origin: 'local', hostDerived: true } }, { ...ctx, ...extra })
  assert.equal(enabled.calls.length, 0); assert.throws(() => optionsOf({ serverUrl: endpoint }), /APPROVED/); assert.throws(() => optionsOf({ serverUrl: 'http://192.168.1.1' }, ['http://192.168.1.1']), /APPROVED/)
})
test('Aelios authorized identities gate routed models before dialogue, and slim projection preserves source privacy', async () => {
  const h = harness({ recall: true }), result = await h.host.services.hooks.handle({ type: 'messages', payload: request }, ctx)
  assert.match(result.payload.messages[1].content, /Design note/); assert.match(result.payload.messages[1].content, /&lt;\/aelios-reference>/); assert.equal(request.messages[1].content.includes(OPEN), false)
  const sent = h.calls.find(row => row.plan.endpointId === 'aelios.recall').plan.body
  assert.equal(sent.identity, 'primary'); assert.equal(sent.record, false); assert.equal(sent.body.metadata.session_id, 'session'); assert.doesNotMatch(JSON.stringify(sent), /private-system-prompt|forged-session/)
  await h.host.services.hooks.handle({ type: 'messages', payload: { ...request, model: 'unmatched' } }, ctx); assert.equal(h.calls.filter(row => row.plan.endpointId === 'aelios.recall').length, 1)
  assert.equal(modelMatches('gpt-5.1', 'gpt-5x1'), false); assert.equal(modelMatches('GPT-*', 'openai/gpt-5'), true)
  const routes = harness({ recall: true, routes: [{ models: ['claude-*'], identity: 'claude' }] }); await routes.host.services.hooks.handle({ type: 'messages', payload: request }, ctx); assert.equal(routes.calls.length, 0)
  const projected = requestOf({ ...request, messages: [{ role: 'user', content: 'password=old' }, { role: 'assistant', content: null, tool_calls: [{ function: { name: 'lookup', arguments: 'private-args' } }] }, { role: 'tool', content: 'private-tool-result' }, request.messages[1]] }, 'chat', ctx)
  assert.doesNotMatch(JSON.stringify(projected), /password=old|private-args|private-tool-result/)
})
test('Aelios record binds to private prior admission and sends only complete safe replies once', async () => {
  const h = harness({ recall: true, record: true }), handle = (payload, extra = {}) => h.host.services.hooks.handle({ type: 'response', payload }, { ...ctx, success: true, ...extra })
  await handle({ request, response: reply }); assert.equal(h.calls.length, 0)
  const injected = await h.host.services.hooks.handle({ type: 'messages', payload: request }, ctx)
  await handle({ request: injected.payload, response: { ...reply, choices: [{ finish_reason: 'length', message: { content: 'partial' } }] } }); assert.equal(h.calls.some(row => row.plan.endpointId === 'aelios.record'), false)
  await handle({ request: injected.payload, response: reply }); assert.equal(h.calls.filter(row => row.plan.endpointId === 'aelios.record').length, 1); await handle({ request, response: reply })
  assert.equal(h.calls.filter(row => row.plan.endpointId === 'aelios.record').length, 1)
  const recorded = h.calls.find(row => row.plan.endpointId === 'aelios.record').plan.body; assert.equal(recorded.success, true); assert.doesNotMatch(JSON.stringify(recorded), /aelios-reference|Design note/)
  const sensitive = harness({ recall: true, record: true }); await sensitive.host.services.hooks.handle({ type: 'messages', payload: { ...request, messages: [{ role: 'user', content: 'api_key=sk-example-secret-token' }] } }, ctx); assert.equal(sensitive.calls.length, 0)
})
test('Aelios unsupported stateful protocols skip and network errors back off without mutating requests', async () => {
  const h = harness({ recall: true }); h.fail('aelios.recall')
  assert.deepEqual((await h.host.services.hooks.handle({ type: 'messages', payload: request }, ctx)).payload, request)
  assert.equal(h.mappedErrors.length, 1)
  await h.host.services.hooks.handle({ type: 'messages', payload: request }, ctx); assert.equal(h.calls.filter(row => row.plan.endpointId === 'aelios.recall').length, 1)
  h.tick(); await h.host.services.hooks.handle({ type: 'messages', payload: request }, ctx); assert.equal(h.calls.filter(row => row.plan.endpointId === 'aelios.recall').length, 2)
  const stateful = harness({ recall: true, record: true }); await stateful.host.services.hooks.handle({ type: 'messages', payload: { input: 'Question', model: 'gpt-5', previous_response_id: 'id' } }, { ...ctx, protocol: 'responses' }); await stateful.host.services.hooks.handle({ type: 'messages', payload: request }, { ...ctx, protocol: 'gemini' }); assert.equal(stateful.calls.length, 0)
  const controller = new AbortController(); controller.abort(); await assert.rejects(h.host.services.hooks.handle({ type: 'messages', payload: request }, { ...ctx, signal: controller.signal }), /CANCELLED/)
})
test('Aelios settings restore before page opening, CAS protects keys, and tests disclose only matching metadata', async () => {
  const h = harness({}, { ...DEFAULTS, serverUrl: endpoint, recall: true }); await h.host.initialize()
  assert.equal(h.host.requestProfiles['aelios.recall'].path, '/team/v1/hook/recall')
  await h.host.services.hooks.handle({ type: 'messages', payload: request }, ctx); assert.equal(h.calls.some(row => row.plan.endpointId === 'aelios.recall'), true)
  await assert.rejects(h.host.services.pages.rpc({ pageId: 'settings', method: 'settings.load' }, {}), /SCOPE/)
  const loaded = await h.rpc('settings.load'); assert.equal(loaded.options.recall, true); assert.equal(loaded.keyConfigured, true); assert.doesNotMatch(JSON.stringify(loaded), /fixture-private-key/)
  await h.rpc('settings.save', { expectedRevision: 0, options: { ...DEFAULTS, serverUrl: endpoint }, apiKey: 'new-fixture-key' }); const key = h.privateValues.get('apiKey')
  await assert.rejects(h.rpc('settings.save', { expectedRevision: 0, options: { ...DEFAULTS, serverUrl: endpoint }, apiKey: 'stale-key' }), /REVISION/); assert.equal(h.privateValues.get('apiKey'), key)
  const count = h.calls.length, check = await h.rpc('connection.test'); assert.equal(check.ok, true); assert.equal(h.calls.length, count + 1); assert.equal(h.calls.at(-1).plan.body, undefined)
  const signed = h.host.signers['aelios-auth']({ method: 'GET', url: 'https://aelios.fixture.invalid/team/v1/hook/identities' }, { credential: { secrets: { apiKey: 'key' } } }); assert.equal(signed.headers.authorization, 'Bearer key')
  assert.throws(() => h.host.signers['aelios-auth']({ method: 'GET', url: 'https://other.invalid/team/v1/hook/identities' }, { credential: {} }), /SCOPE/)
})
test('Aelios page loads through a parent-owned MessagePort without exposing its saved key', async () => {
  const h = harness(), handlers = {}, fields = {}, nodes = new Map()
  for (const name of [...Object.keys(DEFAULTS), 'apiKey', 'clearKey']) fields[name] = { value: '', checked: false }
  let complete; const loaded = new Promise(resolve => { complete = resolve }), status = {}
  Object.defineProperty(status, 'textContent', { get() { return this.value }, set(value) { this.value = value; if (value.startsWith('Connected to the host.')) complete() } })
  const form = { elements: fields, addEventListener(type, fn) { handlers[type] = fn } }
  for (const [selector, node] of [['#settings', form], ['#status', status], ['#origins', {}], ['#save', {}], ['#test', { addEventListener() {} }], ['#identities', {}]]) nodes.set(selector, node)
  const parent = { postMessage(value) { assert.equal(value.packageId, 'middleware-aelios') } }, window = { parent, addEventListener(type, fn) { handlers[type] = fn } }
  vm.runInNewContext(fs.readFileSync(new URL('../page/page.mjs', import.meta.url), 'utf8'), { window, document: { querySelector(selector) { return nodes.get(selector) } }, setTimeout, clearTimeout, Map, Promise, Error })
  const { port1, port2 } = new MessageChannel()
  port1.on('message', async message => { try { port1.postMessage({ id: message.id, result: await h.rpc(message.method, message.input) }) } catch { port1.postMessage({ id: message.id, error: true }) } })
  handlers.message({ source: parent, data: { type: 'ofm:page:connect' }, ports: [port2] }); await loaded
  assert.equal(fields.recall.checked, false); assert.equal(fields.record.checked, false); assert.equal(fields.apiKey.value, ''); assert.equal(fields.serverUrl.value, endpoint); assert.equal(nodes.get('#save').disabled, false)
  port1.close(); port2.close(); await h.host.close()
})
