import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { assertContract } from '../../../sdk/index.mjs'
import { AGENT_FILE, TOKEN_FILE, decodeTokenFile, defuseCommands, parseModels, parseUsageReport, promptParts, promptUsage, restoreCommands, tokenCredential } from '../protocol.mjs'
import { AcpConnection } from '../acp.mjs'
import { createAgyCliHostServices } from '../host.mjs'
import { openToolServer } from '../mcp.mjs'
import { normalizedTools, schemaNumber, schemaInteger, sanitizeToolSchema, sanitizeToolType } from '../protocol.mjs'

const accountRef = { packageId: 'agy-cli', providerId: 'agy-cli', accountId: 'fixture-account' }, credentialRef = { id: 'opaque', revision: 1 }
const tokenFile = { token: { access_token: 'fixture-access', refresh_token: 'fixture-refresh', expiry: '2030-01-01T00:00:00Z' }, auth_method: 'consumer', id_token_email: 'fixture@example.invalid' }
const initial = tokenCredential(tokenFile, 'fixture-login')
const context = () => ({ accountRef, providerId: 'agy-cli', credentialRef, expectedRevision: 1, artifactDigest: 'a'.repeat(64) })
const offered = () => [{ id: 'model', category: 'model', type: 'select', currentValue: 'model-a', options: [{ value: 'model-a', name: 'Model A' }, { value: 'model-b', name: 'Model B' }] }, { id: 'thought_level', type: 'select', currentValue: 'low', options: [{ value: 'low', name: 'Low' }, { value: 'high', name: 'High' }] }]
function byteQueue() { const values = []; let resolve, done = false; return { push(value) { values.push(Buffer.from(value)); resolve?.(); resolve = null }, end() { done = true; resolve?.(); resolve = null }, async *[Symbol.asyncIterator]() { while (!done || values.length) { if (!values.length) { await new Promise(next => { resolve = next }); continue }; yield values.shift() } } } }
function ports({ onPrompt, empty = false, version = '1.5.18' } = {}) {
  const calls = [], commands = [], handles = [], homes = new Map()
  const processPorts = { async open(input) {
    calls.push(input)
    const homeKey = JSON.stringify([input.accountRef, input.homeId]), files = homes.get(homeKey) ?? new Map(); homes.set(homeKey, files)
    for (const file of input.privateFiles) if (!files.has(`${file.root}/${file.path}`)) files.set(`${file.root}/${file.path}`, file.text)
    const output = byteQueue(), stderr = byteQueue(), options = offered(), sessionId = `upstream-${handles.length}`, controller = new AbortController()
    let resolveExit, stopped = false, mcp
    const exit = new Promise(resolve => { resolveExit = resolve })
    const result = (id, value) => output.push(`${JSON.stringify({ jsonrpc: '2.0', id, result: value })}\n`)
    const update = (kind, text) => output.push(`${JSON.stringify({ jsonrpc: '2.0', method: 'session/update', params: { sessionId, update: { sessionUpdate: kind, content: { type: 'text', text } } } })}\n`)
    const handle = { output, stderr, exit, workspace: `D:/fixture/workspaces/${sessionId}`,
      async readPrivateFile({ root, path }) { const text = files.get(`${root}/${path}`); if (!text) throw new Error('missing fixture file'); return text },
      async write(bytes) {
        const text = Buffer.from(bytes).toString('utf8')
        if (input.profileId === 'login') { assert.match(text, /fixture-code/); files.set(`home/${TOKEN_FILE}`, JSON.stringify(tokenFile)); output.end(); stderr.end(); resolveExit({ code: 0, signal: null }); return }
        const message = JSON.parse(text); commands.push({ input, message })
        if (message.id === undefined) return
        if (message.method === 'initialize') result(message.id, { protocolVersion: 1, agentInfo: { name: 'agy', version }, agentCapabilities: { promptCapabilities: { image: true } } })
        else if (message.method === 'session/new') {
          mcp = message.params.mcpServers?.[0]
          if (mcp) { const headers = Object.fromEntries(mcp.headers.map(row => [row.name, row.value])); headers['content-type'] = 'application/json'; const listed = await fetch(mcp.url, { method: 'POST', headers, body: JSON.stringify({ jsonrpc: '2.0', id: 'list', method: 'tools/list' }) }).then(response => response.json()); assert.ok(listed.result.tools.length) }
          result(message.id, { sessionId, configOptions: empty ? [] : options, models: empty ? { availableModels: [] } : undefined })
        } else if (message.method === 'session/set_config_option') { options.find(option => option.id === message.params.configId).currentValue = message.params.value; result(message.id, { configOptions: options }) }
        else if (message.method === 'session/prompt') {
          Promise.resolve().then(async () => {
            if (onPrompt) return onPrompt({ input, message, result, update, mcp, controller })
            update('agent_thought_chunk', 'consider'); update('agent_message_chunk', 'hello'); result(message.id, { stopReason: 'end_turn', usage: { inputTokens: 10, outputTokens: 4, cachedReadTokens: 3, totalTokens: 14 } })
          }).catch(() => { if (!stopped) output.push(`${JSON.stringify({ jsonrpc: '2.0', id: message.id, error: { code: -32000, message: 'fixture cancelled' } })}\n`) })
        } else if (message.method === 'session/set_model') result(message.id, {})
        else result(message.id, {})
      },
      async close() { if (stopped) return; stopped = true; controller.abort(); output.end(); stderr.end(); resolveExit({ code: 0, signal: null }) },
    }
    input.signal?.addEventListener('abort', () => { void handle.close() }, { once: true })
    handles.push(handle)
    if (input.profileId === 'login') stderr.push('Open https://accounts.google.com/o/oauth2/auth?state=fixture-state&client_id=fixture-client\n')
    if (input.profileId === 'usage') { output.push(JSON.stringify({ status: 'SUCCESS', command: { name: 'usage', data: { groups: [{ displayName: 'Claude quota', buckets: [{ remainingFraction: 0.75, resetTime: 1900000000 }] }] } } })); output.end(); stderr.end(); resolveExit({ code: 0, signal: null }) }
    return handle
  } }
  return { processPorts, calls, commands, handles, homes }
}
async function hostFixture(t, options) { const fixture = ports(options), host = createAgyCliHostServices({ processPorts: fixture.processPorts, authPorts: { async withCredential(_ref, operation) { return operation({ credential: initial }) } } }); t.after(() => host.close()); return { ...fixture, host } }
const request = (id, input, sessionId = 'fixture-conversation') => ({ requestId: id, kind: 'chat', accountRef, modelId: 'model-a', sessionId, input })
const collect = async stream => { const events = []; for await (const event of stream) { assertContract('ExecuteEvent', event); events.push(event) }; return events }

test('declaration and VM-only worker validate without any host/process imports', () => {
  const script = `
    import assert from 'node:assert/strict'
    import fs from 'node:fs'
    import { SourceTextModule, createContext } from 'node:vm'
    import { assertContract, normalizeManifestV3 } from ${JSON.stringify(new URL('../../../sdk/index.mjs', import.meta.url).href)}
    const root = new URL(${JSON.stringify(new URL('../', import.meta.url).href)})
    const manifest = JSON.parse(fs.readFileSync(new URL('ofm-plugin.json', root)))
    normalizeManifestV3(manifest)
    const modules = new Map(), context = createContext({ structuredClone })
    async function load(url) { if (modules.has(url.href)) return modules.get(url.href); const module = new SourceTextModule(fs.readFileSync(url, 'utf8'), { identifier: url.href, context }); modules.set(url.href, module); await module.link(specifier => { assert.ok(specifier.startsWith('./')); return load(new URL(specifier, url)) }); return module }
    const module = await load(new URL(manifest.main, root)); await module.evaluate()
    const plugin = await module.namespace.createPlugin({ packageId: 'agy-cli', version: '0.1.2', contract: 'ofm-native-mechanism/1' })
    assertContract('DescribeResult', JSON.parse(JSON.stringify(plugin.providers['agy-cli'].describe())))
    assert.throws(() => plugin.providers['agy-cli']['request.prepare'](), { code: 'AGY_TRUSTED_PROCESS_EXECUTION_REQUIRED' })
  `
  const result = spawnSync(process.execPath, ['--experimental-vm-modules', '--input-type=module', '-e', script], { encoding: 'utf8', timeout: 15000, windowsHide: true })
  assert.equal(result.status, 0, result.stderr || result.stdout)
})
test('only supplied compatible tokens import; arbitrary refresh strings and paths cannot sign in', async () => {
  assert.equal(decodeTokenFile(JSON.stringify(tokenFile)).token.refresh_token, 'fixture-refresh')
  assert.throws(() => decodeTokenFile({ refreshToken: 'unrelated-client' }), { code: 'AGY_REQUIRES_OWN_OAUTH_TOKEN' })
  const host = createAgyCliHostServices()
  await assert.rejects(host.adapter.begin({ method: { id: 'session-json' }, transactionId: 'tx', input: { session: JSON.stringify(tokenFile) } }), { code: 'NATIVE_PROCESS_PROFILE_NOT_READY' })
  await assert.rejects(host.adapter.begin({ method: { id: 'selected-import' }, input: { selection: 'C:/Users/private-token' } }), { code: 'AGY_EXPLICIT_IMPORT_SELECTION_REQUIRED' })
  await host.close()
})
test('catalog uses actual ACP options and no static fallback; modalities and effort are explicit', () => {
  const models = parseModels({ configOptions: offered() }, { promptCapabilities: { image: true } }, accountRef, 1000)
  assert.equal(models.length, 2); assert.deepEqual(models[0].extensions.effortLevels, ['low', 'high']); assert.equal(models[0].contextWindow, null); assert.ok(models[0].inputModalities.includes('image')); models.forEach(model => assertContract('ModelDescriptor', model))
  assert.throws(() => parseModels({}, {}, accountRef, 1000), { code: 'AGY_EMPTY_MODEL_CATALOG' })
})
test('prompt preserves history and base64 images while defusing CLI slash commands', () => {
  const result = promptParts({ messages: [{ role: 'user', content: 'old' }, { role: 'assistant', content: 'answer' }, { role: 'user', content: [{ type: 'text', text: '/logout\n/usage' }, { type: 'image_url', image_url: { url: 'data:image/png;base64,eA==' } }] }] }, { promptCapabilities: { image: true } })
  assert.equal(result.at(-1).type, 'image'); assert.ok(result[0].text.includes('Conversation history')); assert.equal(result[1].text, '/\u2060logout\n/\u2060usage')
  assert.equal(defuseCommands('/help'), '/\u2060help'); assert.equal(defuseCommands('Mention /learn and /etc exactly.'), 'Mention /\u2060learn and /etc exactly.')
  assert.deepEqual(restoreCommands({ text: '/\u2060learn' }), { text: '/learn' })
  assert.throws(() => promptParts({ messages: [{ role: 'user', content: [{ type: 'image_url', image_url: { url: 'https://outside.example/image' } }] }] }, { promptCapabilities: { image: true } }), { code: 'AGY_IMAGE_REQUIRES_BOUNDED_BASE64' })
})
test('quota and prompt usage retain measured fractions, cache semantics and unknown data', () => {
  const quota = parseUsageReport({ status: 'SUCCESS', command: { name: 'usage', data: { groups: [{ buckets: [{ remainingFraction: 0.75 }, { remainingFraction: null }] }] } } }, accountRef, 1000)
  assert.equal(quota.state, 'unknown'); assert.equal(quota.windows[0].used, 0.25); assert.equal(quota.windows[1].remaining, null); assertContract('UsageSnapshot', quota)
  const usage = promptUsage({ inputTokens: 100, cachedReadTokens: 40, outputTokens: 20, thoughtTokens: 15, totalTokens: 120 }, accountRef, 1000)
  assert.equal(usage.windows.find(window => window.id === 'input_tokens').used, 60); assert.equal(usage.windows.find(window => window.id === 'output_tokens').used, 20); assertContract('UsageSnapshot', usage)
})
test('models, usage and execution use locked isolated profiles, private files and account scope', async t => {
  const { host, calls, commands } = await hostFixture(t)
  const models = await host.services.read.methods['models.list']({ accountRef }, context()); assert.equal(models.length, 2)
  const usage = await host.services.read.methods['usage.read']({ accountRef }, context()); assert.equal(usage.windows[0].remaining, 0.75); assertContract('UsageSnapshot', usage)
  const events = await collect(host.services.execute(request('request1', { messages: [{ role: 'user', content: 'hello' }], reasoning_effort: 'high' }), context()))
  assert.deepEqual(events.filter(event => ['text', 'reasoning'].includes(event.type)).map(event => event.type), ['reasoning', 'text']); assert.equal(events.at(-1).type, 'finish'); assert.equal(events.at(-1).reason, 'stop')
  assert.ok(calls.every(call => call.helperId === 'agy' && call.isolatedHome && Object.keys(call.environment).join() === 'SSH_CONNECTION'))
  assert.ok(calls.some(call => call.privateFiles.some(file => file.path === AGENT_FILE))); assert.ok(calls.every(call => !Object.hasOwn(call, 'command') && !Object.hasOwn(call, 'args')))
  assert.equal(JSON.stringify(events).includes('fixture-refresh'), false)
  assert.ok(commands.some(call => call.message.method === 'session/set_config_option' && call.message.params.value === 'high'))
  await assert.rejects(collect(host.services.execute(request('request2', { messages: [{ role: 'user', content: 'x' }] }), { ...context(), accountRef: { ...accountRef, accountId: 'other' } })), { code: 'AGY_ACCOUNT_SCOPE' })
})
test('CLI terminal sign-in keeps its Google URL private, accepts code and persists verified token data', async t => {
  const { host, calls } = await hostFixture(t)
  const input = { method: { id: 'cli-login' }, transactionId: 'transaction1', nonce: 'fixture-nonce-123456', input: {} }
  const waiting = await host.adapter.begin(input)
  assert.equal(waiting.state, 'waiting'); assert.match(waiting.presentation.url, /^https:\/\/accounts.google.com\//)
  const result = await host.adapter.step({ ...input, privateState: waiting.privateState, input: { code: 'fixture-code' } })
  assert.equal(result.state, 'completed'); assert.equal(JSON.parse(result.credential.secrets.tokenFile).token.refresh_token, 'fixture-refresh')
  assert.equal(calls[0].profileId, 'login'); assert.ok(calls[0].accountRef.accountId.startsWith('auth-'))
  assert.equal(calls[1].transactionId, input.transactionId)
})
test('renewal retains the private home identity while reauthentication creates a new identity', async t => {
  const { host, calls } = await hostFixture(t)
  const renewed = await host.adapter.refresh({ accountRef, credential: initial, expectedRevision: 1 })
  assert.equal(JSON.parse(renewed.secrets.accountData).loginId, 'fixture-login'); assert.equal(calls[0].homeId, 'fixture-login'); assert.equal(calls[0].expectedRevision, 1)
  const imported = await host.adapter.begin({ method: { id: 'session-json' }, transactionId: 'import1', input: { session: JSON.stringify(tokenFile) } })
  assert.notEqual(JSON.parse(imported.credential.secrets.accountData).loginId, 'fixture-login'); assert.equal(calls[1].transactionId, 'import1')
})
test('cancelling a waiting CLI login releases its process and forbids reuse', async t => {
  const { host, handles } = await hostFixture(t), input = { method: { id: 'cli-login' }, transactionId: 'cancel-login', nonce: 'fixture-nonce-123456', input: {} }
  const waiting = await host.adapter.begin(input); await host.adapter.cancel({ transactionId: input.transactionId })
  assert.equal((await handles[0].exit).code, 0)
  await assert.rejects(host.adapter.step({ ...input, privateState: waiting.privateState, input: { code: 'fixture-code' } }), { code: 'AGY_AUTH_RESTART_REQUIRED' })
})
test('custom MCP tools suspend an actual upstream call until matched caller tool results arrive', async t => {
  let receivedResult, prompts = 0
  const { host } = await hostFixture(t, { async onPrompt({ message, result, update, mcp, controller }) {
    prompts++; update('agent_message_chunk', 'checking')
    const response = await fetch(mcp.url, { method: 'POST', signal: controller.signal, headers: { ...Object.fromEntries(mcp.headers.map(row => [row.name, row.value])), 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 'upstream-tool1', method: 'tools/call', params: { name: 'lookup', arguments: { q: 'value' } } }) }).then(value => value.json())
    receivedResult = response.result; update('agent_message_chunk', 'continued'); result(message.id, { stopReason: 'end_turn', usage: { inputTokens: 20, outputTokens: 5 } })
  } })
  const input = { messages: [{ role: 'user', content: 'look this up' }], tools: [{ type: 'function', function: { name: 'lookup', parameters: { type: 'object', properties: { q: { type: 'string' } } } } }] }
  const first = await collect(host.services.execute(request('request1', input), context()))
  assert.equal(first.at(-1).reason, 'tool_calls')
  const call = first.find(event => event.type === 'tool-call').payload
  const secondInput = { ...input, messages: [...input.messages, { role: 'assistant', content: 'checking', tool_calls: [{ id: call.toolId, type: 'function', function: { name: call.name, arguments: call.fragment } }] }, { role: 'tool', tool_call_id: call.toolId, content: 'tool result' }] }
  const second = await collect(host.services.execute(request('request2', secondInput), context()))
  assert.equal(prompts, 1); assert.equal(receivedResult.content[0].text, 'tool result'); assert.ok(second.some(event => event.type === 'text' && event.payload.text === 'continued')); assert.equal(second.at(-1).reason, 'stop')
})
test('cancellation stops the process and emits cancellation without a false finish', async t => {
  const controller = new AbortController()
  const { host, handles, commands } = await hostFixture(t, { async onPrompt({ controller: processController }) { await new Promise(resolve => processController.signal.addEventListener('abort', resolve, { once: true })) } })
  const stream = host.services.execute(request('request-cancel', { messages: [{ role: 'user', content: 'wait' }] }), { ...context(), signal: controller.signal })
  const start = await stream.next(); assert.equal(start.value.type, 'start')
  const waiting = stream.next(); setTimeout(() => controller.abort(), 10)
  const event = await waiting; assert.equal(event.value.type, 'cancelled'); await stream.return()
  await Promise.all(handles.map(handle => handle.exit)); assert.ok(commands.some(call => call.message.method === 'session/cancel'))
})
test('MCP listener rejects unauthenticated access and never invokes undeclared tools', async t => {
  let count = 0
  const server = await openToolServer([{ name: 'lookup', inputSchema: { type: 'object' } }], () => { count++; return { content: [] } }); t.after(() => server.close())
  const denied = await fetch(server.declaration.url, { method: 'POST', body: '{}' }); assert.equal(denied.status, 403)
  const unknown = await fetch(server.declaration.url, { method: 'POST', headers: { ...Object.fromEntries(server.declaration.headers.map(row => [row.name, row.value])), 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'undeclared', arguments: {} } }) }).then(response => response.json())
  assert.ok(unknown.error); assert.equal(count, 0)
  const call = () => fetch(server.declaration.url, { method: 'POST', headers: { ...Object.fromEntries(server.declaration.headers.map(row => [row.name, row.value])), 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 'same-call', method: 'tools/call', params: { name: 'lookup' } }) }).then(response => response.json())
  const [first, second] = await Promise.all([call(), call()]); assert.deepEqual(first.result, second.result); assert.equal(count, 1)
})
test('invalid ACP bytes reject pending requests instead of fabricating a response', async () => {
  const output = byteQueue(); let close
  const exit = new Promise(resolve => { close = resolve })
  const connection = new AcpConnection({ output, exit, async write() { output.push('not json\n') }, async close() { output.end(); close({ code: 0 }) } })
  await assert.rejects(connection.request('initialize', {}), { code: 'AGY_ACP_INVALID_JSON' }); await connection.close()
})

test('AGY tool schemas bring stringified numeric bounds to agy as numbers', () => {
  const rows = normalizedTools({ tools: [{ type: 'function', function: { name: 'lookup', description: 'x', parameters: { type: 'object', properties: { n: { type: 'integer', minimum: '1', maximum: '50', minLength: '2', multipleOf: '0.5' }, bad: { type: 'integer', minimum: 'not-a-number', maximum: '', minItems: '1.5', maxLength: '-2' } } } } }] })
  const schema = rows[0].inputSchema
  assert.equal(schema.properties.n.minimum, 1)
  assert.equal(schema.properties.n.maximum, 50)
  assert.equal(schema.properties.n.minLength, 2)
  assert.equal(schema.properties.n.multipleOf, 0.5)
  assert.equal(schema.properties.bad.minimum, undefined)
  assert.equal(schema.properties.bad.maximum, undefined)
  assert.equal(schema.properties.bad.minItems, undefined)
  assert.equal(schema.properties.bad.maxLength, undefined)
})
test('AGY tool schemas recurse into properties, items and drop non-positive multiples', () => {
  const rows = normalizedTools({ tools: [{ type: 'function', function: { name: 'lookup', parameters: { type: 'object', properties: { nested: { type: 'object', properties: { count: { type: 'array', maxItems: '4', items: { type: 'string' } } } }, list: { type: 'array', items: { type: 'object', properties: { at: { type: 'number', exclusiveMinimum: '0', multipleOf: '0' } } } } } } } }] })
  const props = rows[0].inputSchema.properties
  assert.equal(props.nested.properties.count.maxItems, 4)
  assert.equal(props.list.items.properties.at.exclusiveMinimum, 0)
  assert.equal(props.list.items.properties.at.multipleOf, undefined)
})
test('AGY numeric bounds leave already valid values and non numeric keywords alone', () => {
  const schema = { type: 'object', properties: { a: { type: 'number', minimum: 2, maximum: 3, pattern: '^x$' } } }
  assert.deepEqual(schemaNumber('1e3'), 1000)
  assert.equal(schemaNumber('abc'), null)
  assert.equal(schemaNumber('0', true), null)
  assert.equal(schemaInteger('3'), 3)
  assert.equal(schemaInteger('3.5'), null)
  const out = sanitizeToolSchema(schema)
  assert.equal(out.properties.a.minimum, 2)
  assert.equal(out.properties.a.pattern, '^x$')
  assert.equal(schema.properties.a.minimum, 2)
})

test('AGY tool schemas clear union leftovers and non-string enums', () => {
  const union = sanitizeToolSchema({ type: ['string', 'null'], enum: ['a', 7], maxItems: '3', properties: { x: {} }, minLength: '2' })
  assert.deepEqual(union.type, ['null', 'string'])
  assert.equal(union.enum, undefined)
  assert.equal(union.maxItems, undefined)
  assert.equal(union.properties, undefined)
  assert.equal(union.minLength, 2)
  const stringEnum = sanitizeToolSchema({ type: 'STRING', enum: ['a', 'b'] })
  assert.equal(stringEnum.type, 'string')
  assert.deepEqual(stringEnum.enum, ['a', 'b'])
  const empty = sanitizeToolSchema({ type: 'string', enum: [] })
  assert.equal(empty.enum, undefined)
  const arr = sanitizeToolSchema({ type: 'array', items: { type: 'integer', minimum: '0' }, maxItems: '5' })
  assert.equal(arr.maxItems, 5)
  assert.equal(arr.items.minimum, 0)
})

test('AGY tool schemas sanitize union-typed items objects', () => {
  const rows = normalizedTools({ tools: [{ type: 'function', function: { name: 'lookup', parameters: { type: 'object', properties: { list: { type: 'array', items: { type: ['string', 'null'], minLength: '3', minimum: '1', multipleOf: '0.5' } } } } } }] })
  const items = rows[0].inputSchema.properties.list.items
  assert.deepEqual(items.type, ['null', 'string'])
  assert.equal(items.minLength, 3)
  assert.equal(items.minimum, 1)
  assert.equal(items.multipleOf, 0.5)
})

test('AGY bare empty ending is asked once more in the same session and its answer is returned', async t => {
  const prompts = []
  const { host, commands } = await hostFixture(t, { async onPrompt({ message, result, update }) {
    prompts.push(message.params.prompt)
    if (prompts.length === 1) result(message.id, { stopReason: 'end_turn', usage: { inputTokens: 1, outputTokens: 0 } })
    else { update('agent_message_chunk', 'the answer after asking again'); result(message.id, { stopReason: 'end_turn', usage: { inputTokens: 2, outputTokens: 5 } }) }
  } })
  const events = await collect(host.services.execute(request('request1', { messages: [{ role: 'user', content: 'what is the answer?' }] }), context()))
  assert.equal(prompts.length, 2)
  assert.equal(prompts[1][0].text, 'Your last reply was empty. Continue: make the tool call you were about to make, or give your answer.')
  const promptCalls = commands.filter(call => call.message.method === 'session/prompt')
  assert.equal(promptCalls.length, 2)
  assert.equal(promptCalls[0].message.params.sessionId, promptCalls[1].message.params.sessionId)
  assert.ok(events.some(event => event.type === 'text' && event.payload.text === 'the answer after asking again'))
  assert.equal(events.at(-1).type, 'finish')
  assert.equal(events.at(-1).reason, 'stop')
})

test('AGY second bare empty ending fails with AGY_EMPTY_REPLY after one retry', async t => {
  let prompts = 0
  const { host } = await hostFixture(t, { async onPrompt({ message, result }) { prompts++; result(message.id, { stopReason: 'end_turn' }) } })
  await assert.rejects(collect(host.services.execute(request('request1', { messages: [{ role: 'user', content: 'hello' }] }), context())), error => error.code === 'AGY_EMPTY_REPLY')
  assert.equal(prompts, 2)
})

test('AGY Workspace quota-only ending is a 429 error and never leaks as text', async t => {
  const notice = '⚠ Your usage limit has been reached. Contact your administrator to enable overages.'
  const chunks = ['\n⚠ Your usage ', 'limit has been reached. Contact ', 'your administrator to enable overages.\n']
  let prompts = 0
  const { host } = await hostFixture(t, { async onPrompt({ message, result, update }) { prompts++; for (const chunk of chunks) update('agent_message_chunk', chunk); result(message.id, { stopReason: 'end_turn' }) } })
  const events = []
  let failure
  try { for await (const event of host.services.execute(request('request1', { messages: [{ role: 'user', content: 'hello' }] }), context())) events.push(event) } catch (error) { failure = error }
  assert.ok(failure)
  assert.equal(failure.code, 'AGY_QUOTA')
  assert.equal(failure.status, 429)
  assert.equal(failure.statusCode, 429)
  assert.equal(failure.retryable, false)
  assert.equal(prompts, 1)
  assert.equal(events.some(event => event.type === 'text'), false)
  assert.equal(events[0].type, 'start')
})

test('AGY model text quoting or starting like the Workspace notice stays ordinary text', async t => {
  const notice = '⚠ Your usage limit has been reached. Contact your administrator to enable overages.'
  for (const chunks of [['agy said\n' + notice], ['⚠ Your usage limit has been reached.\nThat line is agy\'s, not mine.'], ['⚠ Your tests fail on the first run.']]) {
    const { host } = await hostFixture(t, { async onPrompt({ message, result, update }) { for (const chunk of chunks) update('agent_message_chunk', chunk); result(message.id, { stopReason: 'end_turn' }) } })
    const events = await collect(host.services.execute(request('request1', { messages: [{ role: 'user', content: 'hello' }] }), context()))
    assert.ok(events.some(event => event.type === 'text' && event.payload.text === chunks.join('')))
    assert.equal(events.at(-1).type, 'finish')
  }
})
