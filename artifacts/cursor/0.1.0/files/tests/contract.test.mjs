import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { gzipSync } from 'node:zlib'
import { assertContract } from '../../../sdk/index.mjs'
import { API, jsonKey, parseModels, selectModel, usageSnapshot } from '../protocol.mjs'
import { buildRun, connectFrame, connectFrames, decodeValue, encodeValue, fields, number, one, proto, readTool, string, toolsOf, usageFields } from '../wire.mjs'
import { createCursorHostServices } from '../host.mjs'

const accountRef = { packageId: 'cursor', providerId: 'cursor', accountId: 'fixture-account' }, credentialRef = { id: 'opaque', revision: 1 }
const jwt = payload => `header.${Buffer.from(JSON.stringify(payload)).toString('base64url')}.signature`, token = jwt({ sub: 'auth0|fixture-user', exp: 1893456000 })
const credential = { secrets: { accessToken: token, apiKey: 'fixture-api-key', accountData: JSON.stringify({ kind: 'api-key', teamId: 123 }) }, expiresAt: 1893456000000 }
const picker = { models: [{ name: 'model-a', clientDisplayName: 'Model A', supportsAgent: true, contextTokenLimit: 128000, contextTokenLimitForMaxMode: 500000, parameterDefinitions: [{ id: 'context', parameterType: { enumParameter: { values: [{ value: '128k' }, { value: '500k' }] } } }, { id: 'effort', parameterType: { enumParameter: { values: [{ value: 'low' }, { value: 'high' }] } } }], variants: [{ legacySlug: 'model-a-low', isDefaultNonMaxConfig: true, parameterValues: [{ id: 'context', value: '128k' }, { id: 'effort', value: 'low' }] }, { legacySlug: 'model-a-high', isMaxMode: true, parameterValues: [{ id: 'context', value: '500k' }, { id: 'effort', value: 'high' }] }] }] }
const usable = { models: [{ modelId: 'model-a-low' }, { modelId: 'model-a-high' }] }
function byteQueue() { const items = []; let resolve, ended = false; return { push(value) { const data = Buffer.from(value); for (let offset = 0; offset < data.length; offset += 7) items.push(data.subarray(offset, offset + 7)); resolve?.(); resolve = null }, end() { ended = true; resolve?.(); resolve = null }, async *[Symbol.asyncIterator]() { while (!ended || items.length) { if (!items.length) { await new Promise(done => { resolve = done }); continue }; yield items.shift() } } } }
async function fixture(t, { withTool = false, stall = false, cut = false, quota = false } = {}) {
  let host
  const streams = new Map(), appends = [], requests = [], wireRequests = [], completedResults = []
  const send = (stream, message) => stream.body.push(connectFrame(message))
  const update = (stream, kind, message) => send(stream, proto().bytes(1, proto().bytes(kind, message)).buffer())
  const text = (stream, value) => update(stream, 1, proto().text(1, value))
  const finish = (stream, input = 100, output = 5) => { update(stream, 14, proto().number(1, input).number(2, output).number(3, 20).number(4, 0).number(5, 2)); stream.body.end() }
  const context = { accountRef, providerId: 'cursor', credentialRef, expectedRevision: 1, artifactDigest: 'a'.repeat(64), transport: {
    async requestJson(plan) { requests.push(plan); if (plan.url.endsWith('/GetUsableModels')) return usable; if (plan.url.endsWith('/AvailableModels')) return picker; if (plan.url.endsWith('/GetCurrentPeriodUsage')) return { planUsage: { autoPercentUsed: 25, apiPercentUsed: 50, totalPercentUsed: 30 }, billingCycleEnd: '1893456000000' }; if (plan.url.endsWith('/GetPlanInfo')) return { planInfo: { planName: 'Pro' } }; return {} },
    async requestStream(plan, options) {
      assert.equal(options.retry.maxAttempts, 1)
      const draft = await host.signers['cursor-auth']({ url: plan.url, method: plan.method, headers: {}, body: Buffer.from(JSON.stringify(plan.body)) }, { credential, accountRef, signal: options.signal })
      wireRequests.push(draft)
      const id = draft.headers['x-request-id']
      if (plan.url.endsWith('/RunSSE')) {
        const message = fields(draft.body.subarray(5)); assert.equal(string(message, 1), id)
        const stream = { body: byteQueue(), cancelled: false }; streams.set(id, stream)
        options.signal.addEventListener('abort', () => stream.body.end(), { once: true })
        return { status: 200, headers: {}, body: stream.body, completion: Promise.resolve(), async cancel() { stream.cancelled = true; stream.body.end() } }
      }
      assert.ok(plan.url.endsWith('/BidiAppend'))
      const envelope = fields(draft.body), streamId = string(fields(one(envelope, 2).data), 1), sequence = number(envelope, 3), bytes = Buffer.from(string(envelope, 1), 'hex'), messages = fields(bytes), stream = streams.get(streamId)
      assert.equal(streamId, id); assert.equal(sequence, appends.filter(item => item.streamId === id).length); appends.push({ streamId, bytes, messages })
      if (messages.some(message => message.num === 1)) {
        const run = fields(one(messages, 1).data), state = fields(one(run, 1).data), wanted = state.find(field => field.num === 1).data
        stream.wanted = wanted.toString('hex'); stream.first = run
        send(stream, proto().bytes(4, proto().number(1, 1).bytes(2, proto().bytes(1, wanted))).buffer())
      } else if (messages.some(message => message.num === 3)) {
        const response = fields(one(messages, 3).data)
        assert.equal(number(response, 1), 1)
        const answer = fields(one(response, 2).data), blob = one(answer, 1)?.data
        assert.ok(blob?.length); stream.history = blob.toString('utf8')
        if (stall) return { status: 200, headers: {}, body: (async function* () {})(), completion: Promise.resolve(), async cancel() {} }
        if (quota) { stream.body.push(connectFrame(Buffer.from(JSON.stringify({ error: { code: 'resource_exhausted', message: `quota rejected ${token}` } })), 2)); stream.body.end(); return { status: 200, headers: {}, body: (async function* () {})(), completion: Promise.resolve(), async cancel() {} } }
        update(stream, 4, proto().text(1, 'consider')); text(stream, 'hello')
        if (cut) { stream.body.end(); return { status: 200, headers: {}, body: (async function* () {})(), completion: Promise.resolve(), async cancel() {} } }
        if (withTool) {
          const args = proto().text(1, 'tools-lookup').bytes(2, proto().text(1, 'q').bytes(2, encodeValue('value'))).text(3, 'native-call-1').text(4, 'tools').text(5, 'lookup')
          send(stream, proto().bytes(2, proto().number(1, 0).text(15, 'exec1').bytes(11, args)).buffer())
          update(stream, 27, proto().number(1, 1)); update(stream, 31, proto().text(1, 'step1').number(2, 100).number(3, 5).number(4, 20).number(5, 0).number(6, 2))
        } else finish(stream)
      } else if (messages.some(message => message.num === 2)) {
        const response = fields(one(messages, 2).data), mcp = one(response, 11)
        if (mcp) { completedResults.push(response); text(stream, 'continued'); finish(stream, 120, 8) }
      }
      return { status: 200, headers: {}, body: (async function* () {})(), completion: Promise.resolve(), async cancel() {} }
    },
  } }
  host = createCursorHostServices({ authPorts: { async withCredential(_ref, operation) { return operation({ credential }) } } })
  t.after(() => host.close())
  return { host, context, streams, appends, requests, wireRequests, completedResults }
}
const request = (id, input, modelId = 'model-a@128k') => ({ requestId: id, accountRef, kind: 'chat', modelId, sessionId: 'conversation1', input })
const collect = async stream => { const events = []; for await (const event of stream) { assertContract('ExecuteEvent', event); events.push(event) }; return events }

test('manifest and VM-only entrypoint validate without importing host/protobuf/network modules', () => {
  const script = `
    import assert from 'node:assert/strict'
    import fs from 'node:fs'
    import { SourceTextModule, createContext } from 'node:vm'
    import { assertContract, normalizeManifestV3 } from ${JSON.stringify(new URL('../../../sdk/index.mjs', import.meta.url).href)}
    const root = new URL(${JSON.stringify(new URL('../', import.meta.url).href)})
    const manifest = JSON.parse(fs.readFileSync(new URL('ofm-plugin.json', root)))
    normalizeManifestV3(manifest)
    const modules = new Map(), context = createContext({ structuredClone })
    async function load(url) { if (modules.has(url.href)) return modules.get(url.href); const module = new SourceTextModule(fs.readFileSync(url, 'utf8'), { context, identifier: url.href }); modules.set(url.href, module); await module.link(specifier => { assert.ok(specifier.startsWith('./')); return load(new URL(specifier, url)) }); return module }
    const module = await load(new URL(manifest.main, root)); await module.evaluate(); const plugin = await module.namespace.createPlugin({ contract: 'ofm-native-mechanism/1', packageId: 'cursor', version: '0.1.0' }); assertContract('DescribeResult', JSON.parse(JSON.stringify(plugin.providers.cursor.describe())))
    assert.throws(() => plugin.providers.cursor['request.prepare'](), { code: 'CURSOR_TRUSTED_CONNECT_EXECUTION_REQUIRED' })
  `
  // Run the check from a file rather than through -e. On Windows a long -e
  // argument can fail before the child starts at all (EPERM /
  // STATUS_DLL_INIT_FAILED, status null), which would masquerade as a defect.
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cursor-vm-'))
  const scriptPath = path.join(dir, 'vm-check.mjs')
  fs.writeFileSync(scriptPath, script)
  let result
  try {
    result = spawnSync(process.execPath, ['--experimental-vm-modules', scriptPath], { encoding: 'utf8', timeout: 15000, windowsHide: true })
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
  assert.equal(result.status, 0, result.error ? String(result.error) : (result.stderr || result.stdout))
})
test('protobuf values, corrupt tails, ambiguous oneofs and compressed split Connect frames are handled strictly', async () => {
  const value = { text: '文字', nested: [true, null, 1.25, { a: false }] }; assert.deepEqual(decodeValue(encodeValue(value).buffer()), value)
  assert.throws(() => fields(Buffer.from([0x12, 0x04, 0x41])), { code: 'CURSOR_TRUNCATED_PROTOBUF' })
  assert.throws(() => decodeValue(proto().text(3, 'a').number(4, 1).buffer()), { code: 'CURSOR_AMBIGUOUS_PROTO_VALUE' })
  assert.throws(() => string(fields(proto().bytes(1, Buffer.from([0xff])).buffer()), 1), { code: 'CURSOR_INVALID_PROTO_UTF8' })
  const message = proto().text(1, '文字').buffer(), framed = connectFrame(gzipSync(message), 1), chunks = (async function* () { for (let i = 0; i < framed.length; i += 3) yield framed.subarray(i, i + 3) })(), result = []
  for await (const frame of connectFrames(chunks)) result.push(frame); assert.equal(string(fields(result[0].data), 1), '文字')
  await assert.rejects(async () => { for await (const _ of connectFrames((async function* () { yield framed.subarray(0, -1) })())) {} }, { code: 'CURSOR_TRUNCATED_CONNECT_FRAME' })
})
test('live model variants preserve context, effort, usable IDs and required Max Mode', () => {
  const models = parseModels(picker, usable, {}, accountRef, 1000); assert.equal(models.length, 2); models.forEach(model => assertContract('ModelDescriptor', model))
  assert.equal(models[0].contextWindow, 128000); assert.equal(models[1].contextWindow, 500000)
  const selected = selectModel(models[1], { reasoning_effort: 'high' }); assert.equal(selected.id, 'model-a-high'); assert.equal(selected.maxMode, true); assert.ok(selected.parameters.some(parameter => parameter.id === 'context' && parameter.value === '500k'))
  assert.equal(selectModel(models[1], {}).id, 'model-a-high')
  assert.throws(() => selectModel(models[0], { reasoning_effort: 'high' }), { code: 'CURSOR_MODEL_VARIANT_UNAVAILABLE' })
  assert.throws(() => parseModels({}, {}, {}, accountRef, 1000), { code: 'CURSOR_EMPTY_MODEL_CATALOG' })
})
test('browser PKCE polls privately, API keys exchange/refresh, and imports require an explicit opaque selection', async t => {
  const calls = [], host = createCursorHostServices({ clock: () => 1000, authPorts: { async bootstrapJson(plan) { calls.push(plan); if (plan.endpointId === 'cursor.exchange') return { accessToken: token }; if (plan.endpointId === 'cursor.poll') return { accessToken: token, refreshToken: 'refresh' }; if (plan.endpointId === 'cursor.me') return { email: 'fixture@example.invalid' }; return { planInfo: { planName: 'Pro' } } } } }); t.after(() => host.close())
  const input = { method: { id: 'browser' }, transactionId: 'transaction1', nonce: 'fixture-nonce-123456', input: {} }, waiting = await host.adapter.begin(input)
  assert.equal(waiting.state, 'waiting'); const url = new URL(waiting.presentation.url); assert.equal(url.pathname, '/loginDeepControl'); assert.equal(url.searchParams.get('uuid'), waiting.privateState.uuid); assert.equal(url.searchParams.has('verifier'), false)
  const result = await host.adapter.step({ ...input, privateState: waiting.privateState }); assert.equal(result.state, 'completed'); assert.equal(result.credential.secrets.accessToken, token); assert.equal(calls[0].query.verifier, waiting.privateState.verifier)
  const key = await host.adapter.begin({ method: { id: 'api-key' }, input: { apiKey: 'key' } }); assert.equal(key.credential.secrets.apiKey, 'key'); await host.adapter.refresh({ credential: key.credential }); assert.equal(calls.filter(plan => plan.endpointId === 'cursor.exchange').length, 2)
  await assert.rejects(host.adapter.begin({ method: { id: 'selected-import' }, input: { selection: 'C:/private/token.json' } }), { code: 'CURSOR_EXPLICIT_SELECTION_REQUIRED' })
})
test('Connect signer and dashboard cookies are account private and cannot select another endpoint', async t => {
  const host = createCursorHostServices(); t.after(() => host.close()); const streamId = '12345678-1234-4234-8234-123456789012'
  const signed = await host.signers['cursor-auth']({ url: `${API}/agent.v1.AgentService/RunSSE`, method: 'POST', headers: {}, body: Buffer.from(JSON.stringify({ streamId })) }, { accountRef, credential })
  assert.equal(signed.headers.authorization, `Bearer ${token}`); assert.equal(signed.headers['x-cursor-team-id'], '123'); assert.equal(signed.headers['x-cursor-agent-allowed-tools'], 'mcp_tool_call,get_mcp_tools_tool_call'); assert.equal(string(fields(signed.body.subarray(5)), 1), streamId)
  const cookie = await host.signers['cursor-auth']({ url: 'https://cursor.com/api/usage-summary', method: 'GET', headers: {} }, { accountRef, credential }); assert.equal(cookie.headers.authorization, undefined); assert.match(cookie.headers.cookie, /WorkosCursorSessionToken=fixture-user/)
  await assert.rejects(host.signers['cursor-auth']({ url: 'https://outside.example/agent.v1.AgentService/RunSSE' }, { accountRef, credential }), { code: 'CURSOR_ENDPOINT_DENIED' })
})
test('real Connect envelope construction keeps history as content-addressed blobs and tools as protobuf definitions', () => {
  const input = { messages: [{ role: 'system', content: 'context' }, { role: 'user', content: 'question' }], tools: [{ type: 'function', function: { name: 'lookup', parameters: { type: 'object' } } }] }, tools = toolsOf(input), built = buildRun(input, tools, { id: 'model-a-low', maxMode: false, parameters: [] }, 'conversation')
  const run = fields(one(fields(built.first), 1).data), state = fields(one(run, 1).data)
  assert.equal(string(run, 5), 'conversation'); assert.equal(number(run, 37), 1); assert.equal(built.blobs.size, 4)
  for (const entry of state.filter(entry => [1, 8].includes(entry.num))) assert.ok(built.blobs.has(entry.data.toString('hex')))
  assert.match([...built.blobs.values()].map(blob => blob.toString()).join('\n'), /CallDynamicTool/)
})
test('native stream exchanges requested blobs and yields exact text, thinking and token usage', async t => {
  const { host, context, streams, appends } = await fixture(t)
  const events = await collect(host.services.execute(request('request1', { messages: [{ role: 'user', content: 'hello' }] }), context))
  assert.deepEqual(events.filter(event => ['text', 'reasoning'].includes(event.type)).map(event => event.type), ['reasoning', 'text']); assert.equal(events.at(-1).reason, 'stop'); assert.ok(appends.some(item => item.messages.some(message => message.num === 3)))
  const counts = Object.fromEntries(events.find(event => event.type === 'usage').usage.windows.map(window => [window.id, window.used])); assert.equal(counts.input_tokens, 80); assert.equal(counts.output_tokens, 5); assert.ok([...streams.values()].every(stream => stream.cancelled))
  assert.equal(JSON.stringify(events).includes(token), false)
})
test('a native tool call retains its Run and validates all caller results before one ordered append', async t => {
  const keepAlive = setTimeout(() => {}, 10000); t.after(() => clearTimeout(keepAlive))
  const { host, context, streams, appends, completedResults } = await fixture(t, { withTool: true }), input = { messages: [{ role: 'user', content: 'lookup' }], tools: [{ type: 'function', function: { name: 'lookup', parameters: { type: 'object', properties: { q: { type: 'string' } } } } }] }
  const first = await collect(host.services.execute(request('request1', input), context)); assert.equal(first.at(-1).reason, 'tool_calls')
  const call = first.find(event => event.type === 'tool-call').payload, assistant = { role: 'assistant', content: 'hello', tool_calls: [{ id: call.toolId, type: 'function', function: { name: call.name, arguments: call.fragment } }] }, bad = { ...input, messages: [...input.messages, assistant, { role: 'tool', tool_call_id: 'unknown', content: 'bad' }] }, before = appends.length
  await assert.rejects(collect(host.services.execute(request('bad', bad), context)), { code: 'CURSOR_UNKNOWN_TOOL_RESULT' }); assert.equal(appends.length, before)
  const resumed = { ...input, messages: [...input.messages, assistant, { role: 'tool', tool_call_id: call.toolId, content: 'tool-output' }] }, second = await collect(host.services.execute(request('request2', resumed), context))
  assert.equal(streams.size, 1); assert.equal(completedResults.length, 1); assert.equal(number(completedResults[0], 1), 0); assert.ok(second.some(event => event.type === 'text' && event.payload.text === 'continued')); assert.equal(second.at(-1).reason, 'stop')
  const inputTotal = [...first, ...second].filter(event => event.type === 'usage').reduce((sum, event) => sum + (event.usage.windows.find(window => window.id === 'input_tokens')?.used ?? 0), 0); assert.equal(inputTotal, 100)
})
test('account cancellation closes a silent native Run without claiming successful completion', async t => {
  const { host, context, streams } = await fixture(t, { stall: true }), controller = new AbortController(), stream = host.services.execute(request('cancel1', { messages: [{ role: 'user', content: 'wait' }] }), { ...context, signal: controller.signal })
  const start = await stream.next(); assert.equal(start.value.type, 'start'); const next = stream.next(); controller.abort(); const result = await next; assert.equal(result.value.type, 'cancelled'); await stream.return(); assert.ok([...streams.values()].every(value => value.cancelled))
})
test('a cut after visible output fails instead of inventing a successful turn', async t => {
  const { host, context, streams } = await fixture(t, { cut: true }), events = []
  await assert.rejects(async () => { for await (const event of host.services.execute(request('cut1', { messages: [{ role: 'user', content: 'reply' }] }), context)) events.push(event) }, { code: 'CURSOR_STREAM_TRUNCATED' })
  assert.ok(events.some(event => event.type === 'text')); assert.equal(events.some(event => event.type === 'finish'), false); assert.ok([...streams.values()].every(stream => stream.cancelled))
})
test('Connect quota errors expose a fixed code without returning private diagnostic text', async t => {
  const { host, context } = await fixture(t, { quota: true })
  await assert.rejects(collect(host.services.execute(request('quota1', { messages: [{ role: 'user', content: 'reply' }] }), context)), error => error.code === 'CURSOR_QUOTA' && !error.message.includes(token))
})
test('unregistered MCP tools and malformed argument maps cannot become executable calls', () => {
  const tools = [{ name: 'lookup' }], foreign = proto().number(1, 1).bytes(11, proto().text(1, 'tools-lookup').text(4, 'foreign').text(5, 'lookup')).buffer()
  assert.equal(readTool(foreign, tools).kind, 'unavailable')
  const malformed = proto().number(1, 1).bytes(11, proto().text(1, 'tools-lookup').text(5, 'lookup').bytes(2, proto().text(1, 'q').bytes(2, encodeValue(1))).bytes(2, proto().text(1, 'q').bytes(2, encodeValue(2)))).buffer()
  assert.throws(() => readTool(malformed, tools), { code: 'CURSOR_DUPLICATE_TOOL_ARGUMENT' }); assert.deepEqual(usageFields(proto().number(1, 100).number(2, 10).number(3, 20).number(4, 5).buffer()), { input_tokens: 75, output_tokens: 10, cache_read_tokens: 20, cache_write_tokens: 5 })
})
test('usage separates pooled cents, grants and Enterprise budgets, keeping absent counters unknown', () => {
  const unknown = usageSnapshot(accountRef, {}, 1000); assert.equal(unknown.state, 'unknown'); assertContract('UsageSnapshot', unknown)
  const usage = usageSnapshot(accountRef, { usage: { planUsage: { autoPercentUsed: 10, apiPercentUsed: 50 }, spendLimitUsage: { limitType: 'team', pooledUsed: 100, pooledLimit: '1000' }, billingCycleEnd: '1893456000000' }, plan: { planInfo: { planName: 'Teams' } }, grants: { activeGrants: [{ totalCents: '500', remainingCents: '200', expiresAtMs: '1893456000000', allowedClientTypes: ['glass'], campaignName: 'Cloud only' }] } }, 1000)
  assert.equal(usage.windows.find(window => window.id === 'on-demand').remaining, 9); assert.equal(usage.windows.find(window => window.id === 'grant-0').remaining, 2); assert.deepEqual(usage.extensions.grants[0].clients, ['glass']); assertContract('UsageSnapshot', usage)
})
