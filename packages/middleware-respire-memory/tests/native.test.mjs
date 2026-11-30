import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import vm from 'node:vm'
import { MessageChannel } from 'node:worker_threads'
import { createRespireMemoryHostServices } from '../host.mjs'
import { DEFAULTS, OPEN, optionsOf, captureConversation } from '../protocol.mjs'
const signal = new AbortController().signal
const ctx = { signal, hostDerived: true, origin: 'local', agent: 'codex', sessionId: 'session', protocol: 'chat' }, owner = { owner: true, signal }
const request = { model: 'fixture', messages: [{ role: 'system', content: 'private system instructions' }, { role: 'user', content: 'Explain the current design.' }] }
const response = { choices: [{ finish_reason: 'stop', message: { role: 'assistant', content: 'Keep the current design.' } }] }
const memoryId = '11111111-1111-4111-8111-111111111111', runtimeOrigins = ['http://127.0.0.1:15169', 'http://[::1]:15169'], generationBase = 'https://generation.fixture.invalid/v1'
function harness(configuration = {}, initial = {}) {
  const calls = [], mappedErrors = [], operations = [], privateValues = initial.privateValues ?? new Map(), saved = initial.saved ?? { revision: 0, value: null }, diaries = new Map(), regular = new Map([[memoryId, { id: memoryId, title: 'Design decision', content: 'Use the native host.', kind: 'decision', project: 'demo', updated_at: 'v1' }]])
  let activeAccount = 'first', badReadback = false, modeReadonly = false, invalidEnvelope = false, modelStep = 0, onGenerate, now = 100, lastDiaryId
  const tool = (command, args) => ({ role: 'assistant', content: null, tool_calls: [{ id: 'call-' + modelStep, type: 'function', function: { name: 'respire_memory', arguments: JSON.stringify({ command, args }) } }] })
  const respond = async (plan, options) => {
    if (plan.endpointId === 'respire.generation') {
      operations.push('generation'); modelStep++
      const custom = onGenerate ? await onGenerate({ step: modelStep, plan, options, tool, lastDiaryId, regular }) : null
      const message = custom ?? (modelStep === 1 ? tool('remember', ['Checked current design and verification scope.', '--importance', 'trivial']) : modelStep === 2 ? tool('show', [lastDiaryId]) : { role: 'assistant', content: JSON.stringify({ result: 'stored', ids: [lastDiaryId] }) })
      return { choices: [{ finish_reason: message.tool_calls?.length ? 'tool_calls' : 'stop', message }] }
    }
    assert.equal(plan.endpointId, 'respire.runtime')
    const args = plan.body.args.slice(1), command = args[0]; operations.push('rpc:' + command)
    let doc
    if (command === 'status') doc = { status: 'ok', summary: { data_dir: '/synthetic/library', unlocked: true, session: { has_session: true, user: activeAccount, addr: 'runtime' } } }
    if (command === 'agent-config') doc = { status: 'ok', summary: { readonly: modeReadonly, memory_off: false, workspace_mode: 'normal' } }
    if (command === 'prompt') doc = { status: 'ok', summary: { instructions: 'Read existing candidates and preserve verification scope. Do not invent confirmations.' } }
    if (command === 'recall') doc = { status: 'ok', details: [{ id: memoryId }] }
    if (command === 'chain') doc = { status: 'ok', details: { edges: [{ cause: 'review', effect: 'native host' }] } }
    if (command === 'show') { const entry = regular.get(args[1]); doc = entry ? { status: 'ok', summary: { id: entry.id }, details: { entry: structuredClone(entry) } } : { status: 'skip' } }
    if (command === 'remember') { lastDiaryId = `22222222-2222-4222-8222-${String(diaries.size + 1).padStart(12, '0')}`; diaries.set(lastDiaryId, args[1]); doc = { status: 'ok', summary: { id: lastDiaryId } } }
    if (command === 'update') { const entry = regular.get(args[1]); entry.content = args[args.indexOf('--content') + 1]; entry.updated_at = 'v2'; doc = { status: 'ok', summary: { id: entry.id } } }
    if (command === 'diary-search') doc = { status: 'ok', details: { items: badReadback ? [] : [...diaries].filter(([, text]) => text.includes(args[1])).map(([id, text]) => ({ source_id: id, text, fragment_id: 'fragment', source_version: 'v1', truncated: false })) } }
    if (command === 'diary-fragment') { const text = diaries.get(args[1]); doc = { status: 'ok', details: { items: badReadback ? [] : [{ source_id: args[1], text, fragment_id: 'fragment', source_version: 'v1', truncated: false, start: 0, end: [...text].length }] } } }
    if (!doc) throw new Error('Unexpected command ' + command)
    return { v: 1, id: invalidEnvelope ? 'mismatch' : plan.body.id, ok: true, exit: 0, envelope: doc }
  }
  const ports = { http: { async json(url, requestOptions) {
    const target = new URL(url), endpointId = target.pathname === '/api/rpc' ? 'respire.runtime' : 'respire.generation'
    const plan = { endpointId, body: JSON.parse(requestOptions.body) }
    const credential = endpointId === 'respire.generation' && requestOptions.headers.authorization
      ? { secrets: { generationKey: requestOptions.headers.authorization.replace(/^Bearer\s+/i, '') } }
      : { secrets: {} }
    const options = { credential, signal: requestOptions.signal, timeoutMs: requestOptions.timeoutMs, maxResponseBytes: requestOptions.maxResponseBytes }
    calls.push({ plan, options, url, requestOptions })
    const result = await respond(plan, options)
    return { status: 200, headers: {}, body: result }
  } }, errors: { map(error) { mappedErrors.push(error); return error } } }
  const factoryOptions = { configuration, approvedOrigins: [...runtimeOrigins, 'https://generation.fixture.invalid'], clock: () => now, settings: { async read() { return structuredClone(saved) }, async compareAndSwap(revision, value) { if (revision !== saved.revision) throw new Error('REVISION_CONFLICT'); saved.value = structuredClone(value); return { revision: ++saved.revision, value } } }, packageSecrets: { async withValue(name, operation) { return operation(privateValues.get(name) ?? null) }, async set(name, value) { assert.ok(value === null || value.length <= 65536); operations.push('set:' + name); if (value === null) privateValues.delete(name); else privateValues.set(name, value) } }, adapters: ports }
  let host = createRespireMemoryHostServices(factoryOptions)
  return { get host() { return host }, calls, mappedErrors, operations, privateValues, saved, diaries, tool, async restart() { await host.close(); host = createRespireMemoryHostServices(factoryOptions); await host.initialize() }, rpc(method, input) { return host.services.pages.rpc({ pageId: 'settings', method, input }, owner) }, account(value) { activeAccount = value }, badReadback(value = true) { badReadback = value }, readonly(value = true) { modeReadonly = value }, invalid(value = true) { invalidEnvelope = value }, generation(fn) { onGenerate = fn }, tick() { now += 10000 }, recall(body = request, extra = {}) { return host.services.hooks.handle({ type: 'messages', payload: body }, { ...ctx, ...extra }) }, capture(body = request, reply = response, extra = {}) { return host.services.hooks.handle({ type: 'response', payload: { request: body, response: reply } }, { ...ctx, success: true, ...extra }) } }
}
test('Respire is opt-in, literal-loopback scoped, and cannot trust payload origin claims', async () => {
  const h = harness(); await h.recall(); await h.capture(); assert.equal(h.calls.length, 0)
  assert.equal(DEFAULTS.recall, false); assert.equal(DEFAULTS.capture, false); assert.equal(DEFAULTS.archive, false); assert.equal(DEFAULTS.readOnly, true)
  const enabled = harness({ recall: true })
  for (const extra of [{ hostDerived: false }, { origin: 'remote' }, { origin: 'unknown' }]) await enabled.recall({ ...request, origin: 'local' }, extra)
  assert.equal(enabled.calls.length, 0)
  for (const runtimeUrl of ['http://localhost:15169', 'http://192.168.1.1:15169', 'http://127.0.0.1:15169/other']) assert.throws(() => optionsOf({ runtimeUrl }), /APPROVED/)
  assert.throws(() => optionsOf({ generationBaseUrl: generationBase }), /APPROVED/)
})
test('Respire reads complete policy, selected record and causal chain, then restores scoped references after restart', async () => {
  const h = harness({ recall: true, project: 'demo' }), result = await h.recall()
  assert.match(result.payload.messages[1].content, /Use the native host/); assert.match(result.payload.messages[1].content, /preserve verification scope/); assert.match(result.payload.messages[1].content, /causalChain/); assert.doesNotMatch(result.payload.messages[1].content, /private system instructions/)
  assert.equal(h.calls.some(row => row.plan.body.args[1] === 'chain'), true); assert.equal(h.calls.find(row => row.plan.body.args[1] === 'recall').plan.body.args.includes('--project'), true)
  const recallCount = h.calls.filter(row => row.plan.body.args[1] === 'recall').length
  await h.restart(); const again = await h.recall(); assert.equal(again.payload.messages[1].content, result.payload.messages[1].content); assert.equal(h.calls.filter(row => row.plan.body.args[1] === 'recall').length, recallCount)
  h.account('different'); await h.recall(); assert.equal(h.calls.filter(row => row.plan.body.args[1] === 'recall').length, recallCount + 1)
  const skip = harness({ recall: true }); const skipped = await skip.recall({ messages: [{ role: 'user', content: '/nomem explain' }] }); assert.match(skipped.payload.messages[0].content, /"recall":"skipped"/); assert.equal(skip.calls.some(row => row.plan.body.args[1] === 'recall'), false); assert.equal(skip.calls.some(row => row.plan.body.args[1] === 'prompt'), true)
})
test('Respire capture only writes admitted complete turns, verifies bounded diary readback and deduplicates across restart', async () => {
  const h = harness({ recall: true, capture: true, readOnly: false })
  await h.capture(); assert.equal(h.diaries.size, 0)
  const admitted = await h.recall(); await h.capture(admitted.payload)
  assert.equal(h.diaries.size, 1); const text = [...h.diaries.values()][0]; assert.doesNotMatch(text, /respire-reference|private system instructions|Use the native host/); assert.match(text, /Keep the current design/)
  assert.equal(h.calls.some(row => row.plan.body.args[1] === 'diary-search'), true); assert.equal(h.calls.some(row => row.plan.body.args[1] === 'diary-fragment'), true)
  assert.equal((await h.rpc('settings.load')).receipts.at(-1).status, 'completed')
  const writes = h.calls.filter(row => row.plan.body.args[1] === 'remember').length
  await h.restart(); await h.recall(); await h.capture(); assert.equal(h.calls.filter(row => row.plan.body.args[1] === 'remember').length, writes)
})
test('Respire unconfirmed writes are journaled and never replay after readback failure or restart', async () => {
  const h = harness({ capture: true, readOnly: false }); h.badReadback(); await h.recall(); await h.capture(); assert.equal(h.diaries.size, 1)
  assert.equal((await h.rpc('settings.load')).receipts.at(-1).status, 'unconfirmed')
  await h.restart(); await h.recall(); await h.capture(); assert.equal(h.diaries.size, 1)
  await h.rpc('cache.clear'); assert.equal((await h.rpc('settings.load')).receipts.at(-1).status, 'unconfirmed')
})
test('Respire model archival performs restricted memory tools and exact source diary verification using its own endpoint/key', async () => {
  const h = harness({ archive: true, readOnly: false, generationBaseUrl: generationBase, generationModel: 'archive-model' })
  h.privateValues.set('generationKey', JSON.stringify({ endpoint: generationBase, key: 'private-generation-fixture' }))
  await h.recall(); await h.capture(); const load = await h.rpc('settings.load'); assert.equal(load.receipts.at(-1).status, 'completed'); assert.equal(h.diaries.size, 1)
  const generations = h.calls.filter(row => row.plan.endpointId === 'respire.generation'); assert.equal(generations.length, 3); assert.equal(generations[0].plan.body.model, 'archive-model'); assert.equal(generations[0].options.credential.secrets.generationKey, 'private-generation-fixture')
  assert.equal(generations[0].url, 'https://generation.fixture.invalid/v1/chat/completions'); assert.equal(generations[0].requestOptions.method, 'POST'); assert.equal(generations[0].requestOptions.headers.authorization, 'Bearer private-generation-fixture'); assert.equal(generations[0].requestOptions.maxResponseBytes, 1024 * 1024)
  assert.doesNotMatch(JSON.stringify(load), /private-generation-fixture|private system instructions/); assert.ok(generations.every(row => row.options.timeoutMs <= 120000)); assert.equal(h.host.requestProfiles['respire.generation'].path, '/v1/chat/completions')
})
test('Respire archival encrypts an existing record backup before update and requires verified readback plus a diary', async () => {
  const h = harness({ archive: true, readOnly: false, project: 'demo', generationBaseUrl: generationBase, generationModel: 'archive-model' })
  h.generation(({ step, tool, lastDiaryId }) => step === 1 ? tool('show', [memoryId]) : step === 2 ? tool('update', [memoryId, '--title', 'Design decision', '--content', 'Keep the reviewed native host and pending verification scope.']) : step === 3 ? tool('show', [memoryId]) : step === 4 ? tool('remember', ['Process diary: checked existing decision and actual scope.', '--importance', 'trivial']) : step === 5 ? tool('show', [lastDiaryId]) : { role: 'assistant', content: JSON.stringify({ result: 'stored', ids: [memoryId, lastDiaryId] }) })
  await h.recall(); await h.capture(); assert.equal((await h.rpc('settings.load')).receipts.at(-1).status, 'completed')
  assert.ok(h.operations.indexOf('set:updateBackups') < h.operations.indexOf('rpc:update')); assert.match(h.privateValues.get('updateBackups'), /Use the native host/); assert.equal(h.diaries.size, 1)
})
test('Respire checks fresh account and engine mode before writes and fails open on malformed Runtime envelopes', async () => {
  const changed = harness({ capture: true, readOnly: false }); await changed.recall(); changed.account('other'); await changed.capture(); assert.equal(changed.diaries.size, 0)
  const paused = harness({ capture: true, readOnly: false }); await paused.recall(); paused.readonly(); await paused.capture(); assert.equal(paused.diaries.size, 0)
  const invalid = harness({ recall: true }); invalid.invalid(); assert.deepEqual((await invalid.recall()).payload, request)
  const controller = new AbortController(); controller.abort(); await assert.rejects(invalid.recall(request, { signal: controller.signal }), /CANCELLED/)
})
test('Respire disabling archival interrupts an in-flight generation before any write', async () => {
  const h = harness({ archive: true, readOnly: false, generationBaseUrl: generationBase, generationModel: 'archive-model' })
  let started; const begun = new Promise(resolve => { started = resolve })
  h.generation(({ options }) => new Promise((_, reject) => { started(); options.signal.addEventListener('abort', () => reject(new Error('cancelled')), { once: true }) }))
  await h.recall(); const running = h.capture(); await begun
  const saved = await h.rpc('settings.save', { expectedRevision: 0, options: { ...DEFAULTS, generationBaseUrl: generationBase, generationModel: 'archive-model' } }); assert.equal(saved.saved, true)
  await running; assert.equal(h.diaries.size, 0); assert.equal((await h.rpc('settings.load')).receipts.at(-1).status, 'failed')
})
test('Respire conversation projection rejects incomplete tools, secrets, truncation and unseen provider history across supported protocols', () => {
  assert.equal(captureConversation(request, { choices: [{ finish_reason: 'length', message: { content: 'partial' } }] }, 'chat'), null)
  assert.equal(captureConversation({ messages: [{ role: 'user', content: 'api_key=sk-credential-fixture' }] }, response, 'chat'), null)
  assert.equal(captureConversation({ messages: [{ role: 'user', content: 'Check' }, { role: 'assistant', content: '', tool_calls: [{ id: 'c', type: 'function', function: { name: 'read', arguments: '{}' } }] }] }, response, 'chat'), null)
  assert.ok(captureConversation({ input: 'Question' }, { status: 'completed', output: [{ type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'Answer' }] }] }, 'responses'))
  assert.equal(captureConversation({ input: 'Question', previous_response_id: 'unseen' }, { status: 'completed', output: [] }, 'responses'), null)
  assert.ok(captureConversation({ messages: [{ role: 'user', content: 'Question' }] }, { role: 'assistant', stop_reason: 'end_turn', content: [{ type: 'text', text: 'Answer' }] }, 'anthropic'))
  assert.ok(captureConversation({ contents: [{ role: 'user', parts: [{ text: 'Question' }] }] }, { candidates: [{ finishReason: 'STOP', content: { role: 'model', parts: [{ text: 'Answer' }] } }] }, 'gemini'))
})
test('Respire settings CAS protects endpoint-bound secrets and the parent-owned page never reads the key', async () => {
  const h = harness(), fields = {}, handlers = {}, nodes = new Map(); await h.host.initialize()
  await assert.rejects(h.host.services.pages.rpc({ pageId: 'settings', method: 'settings.load' }, {}), /SCOPE/)
  await h.rpc('settings.save', { expectedRevision: 0, options: { ...DEFAULTS, generationBaseUrl: generationBase }, generationKey: 'independent-key' }); const secret = h.privateValues.get('generationKey')
  await assert.rejects(h.rpc('settings.save', { expectedRevision: 0, options: DEFAULTS, generationKey: 'stale-key' }), /KEY_INVALID|REVISION/); assert.equal(h.privateValues.get('generationKey'), secret)
  await h.restart(); assert.equal((await h.rpc('settings.load')).keyConfigured, true); assert.equal((await h.rpc('connection.test')).ok, true); assert.equal(h.calls.some(row => row.plan.endpointId === 'respire.generation'), false)
  for (const key of [...Object.keys(DEFAULTS), 'generationKey', 'clearKey']) fields[key] = { value: '', checked: false }
  let complete; const loaded = new Promise(resolve => { complete = resolve }), status = {}
  Object.defineProperty(status, 'textContent', { get() { return this.value }, set(value) { this.value = value; if (value.startsWith('Connected to the host.')) complete() } })
  for (const [selector, node] of [['#settings', { elements: fields, addEventListener(type, fn) { handlers['form:' + type] = fn } }], ['#status', status], ['#origins', {}], ['#receipts', {}], ...['save', 'test', 'clear'].map(id => ['#' + id, { addEventListener() {} }])]) nodes.set(selector, node)
  const parent = { postMessage(value) { assert.equal(value.packageId, 'middleware-respire-memory') } }, window = { parent, addEventListener(type, fn) { handlers[type] = fn } }
  vm.runInNewContext(fs.readFileSync(new URL('../page/page.mjs', import.meta.url), 'utf8'), { window, document: { querySelector(selector) { return nodes.get(selector) } }, setTimeout, clearTimeout, Map, Promise, Error, Date })
  const { port1, port2 } = new MessageChannel(); port1.on('message', async message => { try { port1.postMessage({ id: message.id, result: await h.rpc(message.method, message.input) }) } catch { port1.postMessage({ id: message.id, error: true }) } })
  handlers.message({ source: parent, data: { type: 'ofm:page:connect' }, ports: [port2] }); await loaded
  assert.equal(fields.recall.checked, false); assert.equal(fields.archive.checked, false); assert.equal(fields.readOnly.checked, true); assert.equal(fields.generationKey.value, '')
  port1.close(); port2.close(); await h.host.close()
})
