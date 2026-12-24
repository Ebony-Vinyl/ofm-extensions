import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { createHash } from 'node:crypto'
import {
  VERSION, OPENCODE_TOOLS, REFUSED_WITH_PARAMETERS, REFUSED_DESCRIPTIONS, LIMIT_NOTE,
  sha256Hex, wireName, spaced, modelsFromCatalog, prepare, descriptor, TOOL_ALIAS_FIELD,
} from '../protocol.mjs'
import { createZenFreeHostServices } from '../host.mjs'

const accountRef = { packageId: 'zen-free', providerId: 'opencode-zen-free', accountId: 'anonymous-1' }
const ref = { id: 'opaque-reference', revision: 1 }
const request = (kind, modelId, input, extensions = {}) => ({ requestId: 'request-1', kind, accountRef, modelId, input, sessionId: 'conversation-1', extensions: { ofmCredentialRef: ref, ...extensions } })
const defineChat = (name, description = `Agent ${name}`, parameters = { type: 'object', properties: { command: { type: 'string' } } }) => ({ type: 'function', function: { name, description, parameters } })
const defineResponses = (name, description = `Agent ${name}`, parameters = { type: 'object', properties: { command: { type: 'string' } } }) => ({ type: 'function', name, description, parameters })
const defineAnthropic = (name, description = `Agent ${name}`, input_schema = { type: 'object', properties: { command: { type: 'string' } } }) => ({ name, description, input_schema })
const chatName = tool => tool.function.name
const chatDescription = tool => tool.function.description
const streamText = async source => { const chunks = []; for await (const chunk of source) chunks.push(Buffer.from(chunk)); return Buffer.concat(chunks).toString('utf8') }
const byteChunks = (text, size = 5) => async function* () { const bytes = new TextEncoder().encode(text); for (let i = 0; i < bytes.length; i += size) yield bytes.slice(i, i + size) }

const RETIRED = ['cat-jam-free', 'longcat-2.5-preview-free', 'muse-spark-1.3-contributor-free', 'space-bunny-free', 'step-5-preview-free']
const CHAT_BOOTSTRAP = ['big-pickle', 'deepseek-v4.1-flash-free', 'flint-40b-free', 'hy4-flash-free', 'iceman-free', 'mimo-v2.6-flash-free', 'nemotron-3.5-lightning-free', 'nemotron-3.5-super-vl-free', 'seaglass-alpha-free']

test('wire names are fn_ plus 12 hex digits of the UTF-8 SHA-256 of the tool name (Magpie #2233)', () => {
  assert.equal(sha256Hex(''), 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855')
  assert.equal(sha256Hex('abc'), 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad')
  for (const name of ['Bash', 'ReportFindings', 'mcp__ide__terminal_run', '名字']) {
    const expected = `fn_${createHash('sha256').update(name, 'utf8').digest('hex').slice(0, 12)}`
    assert.equal(wireName(name), expected)
    assert.match(wireName(name), /^fn_[0-9a-f]{12}$/)
    assert.equal(wireName(name), wireName(name))
  }
  assert.notEqual(wireName('Bash'), wireName('bash'))
  assert.equal(wireName('Bash'), 'fn_d1e9567da9a8')
})

test('spaced turns every ASCII space into a no-break space and leaves the rest alone (Magpie #2233)', () => {
  assert.equal(spaced('Run a  command\nnow\t!'), 'Run\u00a0a\u00a0\u00a0command\nnow\t!')
  assert.equal(spaced('Use the Bash tool.').includes(' '), false)
  assert.equal(spaced('already\u00a0spaced'), 'already\u00a0spaced')
})

test('the OpenCode own-tool list and refused parameter pairs match Magpie 0.1.36 (Magpie #2233/#632)', () => {
  assert.deepEqual([...OPENCODE_TOOLS].sort(), ['edit', 'execute', 'glob', 'grep', 'question', 'read', 'shell', 'skill', 'subagent', 'webfetch', 'websearch', 'write'])
  assert.deepEqual(REFUSED_WITH_PARAMETERS, [
    { name: 'edit', parameters: ['old_string', 'new_string'] },
    { name: 'read', parameters: ['file_path', 'offset', 'limit'] },
  ])
  assert.equal(REFUSED_DESCRIPTIONS.size, 3)
  for (const [refused, reworded] of REFUSED_DESCRIPTIONS) {
    assert.equal(typeof refused, 'string')
    assert.equal(spaced(reworded).includes(' '), false)
  }
})

test('chat: agent tools go under wire names with spaced descriptions, OpenCode own tools keep their names unless refused by parameters (#2233/#632)', () => {
  const input = {
    messages: [{ role: 'user', content: 'hi' }],
    tools: [
      defineChat('Bash', 'Use the Bash tool.'),
      defineChat('shell', 'Shell tool.'),
      defineChat('edit', 'Edit an existing UTF-8 text file by replacing literal text.', { type: 'object', properties: { file_path: { type: 'string' }, old_string: { type: 'string' }, new_string: { type: 'string' } } }),
      defineChat('read', 'Reads a file', { type: 'object', properties: { filePath: { type: 'string' }, offset: { type: 'number' }, limit: { type: 'number' } } }),
    ],
  }
  const prepared = prepare(request('chat', 'chat-free', input))
  const tools = prepared.body.tools
  assert.deepEqual(tools.map(chatName), [wireName('Bash'), 'shell', wireName('edit'), 'read'])
  assert.equal(chatDescription(tools[0]), spaced('Use the Bash tool.'))
  assert.equal(chatDescription(tools[0]).includes(' '), false)
  assert.deepEqual(tools[0].function.parameters, input.tools[0].function.parameters)
  assert.match(chatDescription(tools[1]), /shell/i)
  assert.equal(chatDescription(tools[2]), spaced(REFUSED_DESCRIPTIONS.get('Edit an existing UTF-8 text file by replacing literal text.')))
  assert.equal(chatDescription(tools[2]).includes(' '), false)
  assert.match(chatDescription(tools[3]), /Read the contents of a file or directory/)
})

test('chat: past tool_calls, legacy function_call, tool_choice and top-level function_call are renamed with the same wire names (#2233)', () => {
  const input = {
    messages: [
      { role: 'user', content: 'hi' },
      { role: 'assistant', content: null, tool_calls: [
        { id: 'c0', type: 'function', function: { name: 'ReportFindings', arguments: '{}' } },
        { id: 'c1', type: 'function', function: { name: 'Bash', arguments: '{}' } },
      ] },
      { role: 'assistant', content: null, function_call: { name: 'RunTerminal', arguments: '{}' } },
      { role: 'tool', tool_call_id: 'c0', content: 'ok' },
    ],
    tools: [defineChat('Bash')],
    tool_choice: { type: 'function', function: { name: 'ScheduleWakeup' } },
    function_call: { name: 'legacy_top' },
  }
  const prepared = prepare(request('chat', 'chat-free', input))
  const calls = prepared.body.messages.find(message => message.tool_calls).tool_calls
  assert.deepEqual(calls.map(call => call.function.name), [wireName('ReportFindings'), wireName('Bash')])
  assert.equal(prepared.body.messages.find(message => message.function_call).function_call.name, wireName('RunTerminal'))
  assert.equal(prepared.body.tool_choice.function.name, wireName('ScheduleWakeup'))
  assert.equal(prepared.body.function_call.name, wireName('legacy_top'))
  assert.equal(JSON.stringify(prepared.body).includes('ReportFindings'), false)
})

test('responses: function_call history and tool_choice are renamed, protocol built-ins stay as they came', () => {
  const builtin = { type: 'web_search', search_context_size: 'low' }
  const input = {
    input: [
      { role: 'user', content: 'hi' },
      { type: 'function_call', call_id: 'c0', name: 'ReportFindings', arguments: '{}' },
      { type: 'function_call_output', call_id: 'c0', output: 'ok' },
    ],
    tools: [defineResponses('Bash', 'Use the Bash tool.'), defineResponses('shell', 'Shell tool.'), builtin],
    tool_choice: { type: 'function', name: 'ScheduleWakeup' },
  }
  const prepared = prepare(request('responses', 'native-responses-free', input))
  const tools = prepared.body.tools
  assert.equal(tools[0].name, wireName('Bash'))
  assert.equal(tools[0].description, spaced('Use the Bash tool.'))
  assert.equal(tools[1].name, 'shell')
  assert.match(tools[1].description, /shell/i)
  assert.deepEqual(tools[2], builtin)
  assert.equal(prepared.body.input[1].name, wireName('ReportFindings'))
  assert.equal(prepared.body.input[2].output, 'ok')
  assert.equal(prepared.body.tool_choice.name, wireName('ScheduleWakeup'))
})

test('messages: tool_use history and tool_choice are renamed, Anthropic server tools stay as they came', () => {
  const builtin = { type: 'web_search_20250305', name: 'web_search', max_uses: 5 }
  const input = {
    messages: [
      { role: 'user', content: 'hi' },
      { role: 'assistant', content: [{ type: 'tool_use', id: 'c0', name: 'ReportFindings', input: {} }] },
      { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'c0', content: 'ok' }] },
    ],
    tools: [defineAnthropic('Bash', 'Use the Bash tool.'), builtin],
    tool_choice: { type: 'tool', name: 'ScheduleWakeup' },
  }
  const prepared = prepare(request('messages', 'native-anthropic-free', input))
  assert.equal(prepared.body.tools[0].name, wireName('Bash'))
  assert.equal(prepared.body.tools[0].description, spaced('Use the Bash tool.'))
  assert.deepEqual(prepared.body.tools[1], builtin)
  assert.equal(prepared.body.messages[1].content[0].name, wireName('ReportFindings'))
  assert.equal(prepared.body.messages[2].content[0].tool_use_id, 'c0')
  assert.equal(prepared.body.tool_choice.name, wireName('ScheduleWakeup'))
})

test('canonical chat history converted to responses or messages uses the same wire names for past calls', () => {
  const input = {
    messages: [
      { role: 'user', content: 'hi' },
      { role: 'assistant', content: null, tool_calls: [{ id: 'c0', type: 'function', function: { name: 'lookup', arguments: '{"q":1}' } }] },
      { role: 'tool', tool_call_id: 'c0', content: 'found' },
    ],
    tools: [defineChat('lookup')],
  }
  const responses = prepare(request('chat', 'native-responses-free', input, { ofmModelWire: 'openai-responses' }))
  assert.equal(responses.body.input.find(item => item.type === 'function_call').name, wireName('lookup'))
  assert.equal(responses.body.tools[0].name, wireName('lookup'))
  const messages = prepare(request('chat', 'native-anthropic-free', input, { ofmModelWire: 'anthropic-messages' }))
  assert.equal(messages.body.messages[1].content[0].name, wireName('lookup'))
  assert.equal(messages.body.tools[0].name, wireName('lookup'))
})

test('an agent tool that holds another tool wire name is not given the same alias twice (#2233)', () => {
  const held = wireName('Bash')
  for (const [kind, input] of [
    ['chat', { messages: [{ role: 'user', content: 'hi' }, { role: 'assistant', content: null, tool_calls: [{ id: 'c0', type: 'function', function: { name: 'Bash', arguments: '{}' } }, { id: 'c1', type: 'function', function: { name: held, arguments: '{}' } }, { id: 'c2', type: 'function', function: { name: 'TodoWrite', arguments: '{}' } }] }], tools: [defineChat('Bash'), defineChat(held)] }],
    ['responses', { input: [{ role: 'user', content: 'hi' }, { type: 'function_call', call_id: 'c0', name: 'Bash', arguments: '{}' }, { type: 'function_call', call_id: 'c1', name: held, arguments: '{}' }, { type: 'function_call', call_id: 'c2', name: 'TodoWrite', arguments: '{}' }], tools: [defineResponses('Bash'), defineResponses(held)] }],
  ]) {
    const prepared = prepare(request(kind, 'native-free', input))
    const names = prepared.body.tools.map(tool => tool.function?.name ?? tool.name)
    assert.deepEqual(names, [`${held}_2`, wireName(held)], kind)
    const past = kind === 'chat'
      ? prepared.body.messages.find(message => message.tool_calls).tool_calls.map(call => call.function.name)
      : prepared.body.input.filter(item => item.type === 'function_call').map(item => item.name)
    assert.deepEqual(past, [`${held}_2`, wireName(held), wireName('TodoWrite')], kind)
  }
})

test('refused descriptions are reworded and spaced, unknown descriptions are only spaced, and unmatched edit/read keep their names (#632)', () => {
  const skillDescription = ' Load the full instructions for a skill. Call it before acting on a task that names or clearly matches a skill in the session skill catalog. '
  const input = {
    messages: [{ role: 'user', content: 'hi' }],
    tools: [
      defineChat('my_skill', skillDescription),
      defineChat('read', 'Read a UTF-8 text file and return line-numbered content.', { type: 'object', properties: { file_path: { type: 'string' }, offset: { type: 'integer' }, limit: { type: 'integer' } } }),
      defineChat('edit', 'Edits a file', { type: 'object', properties: { file_path: { type: 'string' } } }),
      defineChat('custom', 'A custom tool with spaces.'),
    ],
  }
  const tools = prepare(request('chat', 'chat-free', input)).body.tools
  assert.equal(chatName(tools[0]), wireName('my_skill'))
  assert.equal(chatDescription(tools[0]), spaced(REFUSED_DESCRIPTIONS.get(skillDescription.trim())))
  assert.equal(chatDescription(tools[0]).includes(' '), false)
  assert.equal(chatDescription(tools[1]), spaced(REFUSED_DESCRIPTIONS.get('Read a UTF-8 text file and return line-numbered content.')))
  assert.equal(chatName(tools[1]), wireName('read'))
  assert.equal(chatName(tools[2]), 'edit')
  assert.equal(chatName(tools[3]), wireName('custom'))
  assert.equal(chatDescription(tools[3]), spaced('A custom tool with spaces.'))
})

test('renamed tool names are restored in chat, responses and messages streams and the alias envelope is stripped before upstream', async t => {
  const host = createZenFreeHostServices({ clock: () => 1000 })
  t.after(() => host.close())
  for (const kind of ['chat', 'responses', 'messages']) {
    const original = 'ReportFindings', alias = wireName(original)
    const input = kind === 'chat'
      ? { messages: [{ role: 'user', content: 'hi' }], tools: [defineChat(original, 'Find things')] }
      : kind === 'responses'
        ? { input: [{ role: 'user', content: 'hi' }], tools: [defineResponses(original, 'Find things')] }
        : { messages: [{ role: 'user', content: 'hi' }], tools: [defineAnthropic(original, 'Find things')] }
    const prepared = prepare(request(kind, 'chat-free', input))
    assert.equal(JSON.stringify(prepared.body).includes(original), false, kind)
    assert.equal(typeof prepared.body[TOOL_ALIAS_FIELD], 'string', kind)
    const draft = { url: prepared.url, method: prepared.method, headers: structuredClone(prepared.headers), body: Buffer.from(JSON.stringify(prepared.body)) }
    const signed = host.signers['zen-free-request'](draft, { signal: new AbortController().signal })
    const upstream = JSON.parse(Buffer.from(signed.body).toString('utf8'))
    assert.equal(Object.hasOwn(upstream, TOOL_ALIAS_FIELD), false, kind)
    assert.equal(JSON.stringify(upstream).includes(TOOL_ALIAS_FIELD), false, kind)
    const stream = kind === 'chat'
      ? 'data: {"choices":[{"index":0,"delta":{"tool_calls":[{"index":0,"id":"call_1","type":"function","function":{"name":"' + alias + '","arguments":""}}]}}]}\n\n' +
        'data: {"choices":[{"index":0,"delta":{"tool_calls":[{"index":0,"function":{"arguments":"{}"}}]}}]}\n\n' +
        'data: [DONE]\n\n'
      : kind === 'responses'
        ? 'event: response.output_item.added\r\ndata: {"type":"response.output_item.added","output_index":0,"item":{"type":"function_call","call_id":"call_1","name":"' + alias + '","arguments":""}}\r\n\r\n' +
          'event: response.function_call_arguments.delta\r\ndata: {"type":"response.function_call_arguments.delta","output_index":0,"delta":"{}"}\r\n\r\n' +
          'event: response.completed\r\ndata: {"type":"response.completed","response":{"status":"completed"}}\r\n\r\n'
        : 'event: content_block_start\ndata: {"type":"content_block_start","index":0,"content_block":{"type":"tool_use","id":"toolu_1","name":"' + alias + '","input":{"name":"' + alias + '"}}}\n\n' +
          'event: content_block_delta\ndata: {"type":"content_block_delta","index":0,"delta":{"type":"input_json_delta","partial_json":"{}"}}\n\n' +
          'event: message_stop\ndata: {"type":"message_stop"}\n\n'
    const output = await streamText(host.responseTransforms['zen-free-tool-names'](byteChunks(stream, 5)(), { requestId: prepared.requestId, responseProtocol: prepared.responseProtocol, signal: new AbortController().signal }))
    assert.match(output, /"name":"ReportFindings"/, kind)
    assert.equal(output.includes(TOOL_ALIAS_FIELD), false, kind)
    if (kind === 'messages') assert.equal(output.includes('"input":{"name":"' + alias + '"}'), true, 'tool arguments stay untouched')
    else assert.equal(output.includes(alias), false, kind)
    if (kind === 'chat') assert.match(output, /data: \[DONE\]/, kind)
    if (kind === 'responses') assert.match(output, /event: response.completed\r\ndata:/, kind)
  }
  for (const kind of ['chat', 'responses', 'messages']) {
    assert.equal(host.requestProfiles['zen-free.' + kind].signerId, 'zen-free-request')
    assert.equal(host.requestProfiles['zen-free.' + kind].responseTransformId, 'zen-free-tool-names')
  }
  assert.equal(host.requestProfiles['zen-free.models'].signerId, undefined)
  assert.equal(host.requestProfiles['zen-free.models'].responseTransformId, undefined)
  assert.equal(host.requestProfiles['zen-free.catalog'].responseTransformId, undefined)
})

test('tool-name restoration is incremental and releases request state after completion, cancellation and errors', async t => {
  const host = createZenFreeHostServices({ clock: () => 1000 })
  t.after(() => host.close())
  const register = requestId => {
    const prepared = prepare({ ...request('chat', 'chat-free', { messages: [{ role: 'user', content: 'hi' }], tools: [defineChat('ReportFindings', 'Find things')] }), requestId })
    const draft = { url: prepared.url, method: prepared.method, headers: structuredClone(prepared.headers), body: Buffer.from(JSON.stringify(prepared.body)) }
    const sign = () => host.signers['zen-free-request']({ ...draft, body: Buffer.from(draft.body) }, { signal: new AbortController().signal })
    sign()
    return { prepared, sign }
  }
  const alias = wireName('ReportFindings')
  const frame = 'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"function":{"name":"' + alias + '"}}]}}]}\n\n'
  const bytes = new TextEncoder().encode(frame)
  {
    const { prepared, sign } = register('request-complete')
    let release
    const gate = new Promise(resolve => { release = resolve })
    async function* source() { yield bytes; await gate; yield new TextEncoder().encode('data: [DONE]\n\n') }
    const iterator = host.responseTransforms['zen-free-tool-names'](source(), { requestId: prepared.requestId, responseProtocol: 'openai-chat', signal: new AbortController().signal })
    const first = await iterator.next()
    assert.equal(first.done, false)
    assert.match(Buffer.from(first.value).toString('utf8'), /"name":"ReportFindings"/)
    assert.throws(sign, { code: 'ZEN_FREE_REQUEST_ID_IN_USE' })
    release()
    let rest = ''
    for (;;) { const next = await iterator.next(); if (next.done) break; rest += Buffer.from(next.value).toString('utf8') }
    assert.match(rest, /data: \[DONE\]/)
    assert.doesNotThrow(sign)
  }
  {
    const { prepared, sign } = register('request-cancel')
    let release
    const gate = new Promise(resolve => { release = resolve })
    async function* source() { yield bytes; await gate }
    const iterator = host.responseTransforms['zen-free-tool-names'](source(), { requestId: prepared.requestId, responseProtocol: 'openai-chat', signal: new AbortController().signal })
    await iterator.next()
    await iterator.return()
    release()
    assert.doesNotThrow(sign)
  }
  {
    const { prepared, sign } = register('request-error')
    async function* source() { yield bytes; throw new Error('stream failed') }
    const iterator = host.responseTransforms['zen-free-tool-names'](source(), { requestId: prepared.requestId, responseProtocol: 'openai-chat', signal: new AbortController().signal })
    await iterator.next()
    await assert.rejects(iterator.next(), /stream failed/)
    assert.doesNotThrow(sign)
  }
})

test('collision-suffixed aliases restore and reserved or malformed alias metadata fails closed', async t => {
  const host = createZenFreeHostServices({ clock: () => 1000 })
  t.after(() => host.close())
  assert.throws(() => prepare(request('chat', 'chat-free', { messages: [{ role: 'user', content: 'hi' }], [TOOL_ALIAS_FIELD]: 'caller' })), { code: 'ZEN_FREE_PARAMETER_DENIED' })
  const held = wireName('ReportFindings')
  const prepared = prepare(request('chat', 'chat-free', { messages: [{ role: 'user', content: 'hi' }], tools: [defineChat('ReportFindings', 'Find things'), defineChat(held, 'Held tool')] }))
  assert.equal(prepared.body.tools[0].function.name, held + '_2')
  const draft = { url: prepared.url, method: prepared.method, headers: structuredClone(prepared.headers), body: Buffer.from(JSON.stringify(prepared.body)) }
  const signed = host.signers['zen-free-request'](draft, { signal: new AbortController().signal })
  assert.equal(Object.hasOwn(JSON.parse(Buffer.from(signed.body).toString('utf8')), TOOL_ALIAS_FIELD), false)
  const frame = 'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"function":{"name":"' + held + '_2"}}]}}]}\n\n'
  const output = await streamText(host.responseTransforms['zen-free-tool-names'](byteChunks(frame, 3)(), { requestId: prepared.requestId, responseProtocol: 'openai-chat', signal: new AbortController().signal }))
  assert.match(output, /"name":"ReportFindings"/)
  assert.equal(output.includes(held + '_2'), false)
  const malformed = structuredClone(prepared.body)
  malformed[TOOL_ALIAS_FIELD] = 'not-hex'
  assert.throws(() => host.signers['zen-free-request']({ ...draft, body: Buffer.from(JSON.stringify(malformed)) }, { signal: new AbortController().signal }), { code: 'ZEN_FREE_TOOL_ALIASES_INVALID' })
})

test('#1883: the bootstrap snapshot drops the five retired models, keeps jev-1.13-free out of chat, and serves the current free list', () => {
  for (const id of RETIRED) {
    assert.throws(() => prepare(request('chat', id, { messages: [{ role: 'user', content: 'hi' }] })), { code: 'ZEN_FREE_MODEL_NOT_FREE' }, id)
  }
  assert.throws(() => prepare(request('chat', 'jev-1.13-free', { messages: [{ role: 'user', content: 'hi' }] })), { code: 'ZEN_FREE_OPERATION_UNSUPPORTED' })
  for (const id of CHAT_BOOTSTRAP) {
    const prepared = prepare(request('chat', id, { messages: [{ role: 'user', content: 'hi' }] }))
    assert.equal(prepared.body.model, id)
    assert.match(prepared.url, /\/chat\/completions$/)
  }
  const listing = { data: [...CHAT_BOOTSTRAP, 'jev-1.13-free', ...RETIRED].map(id => ({ id })) }
  const catalog = { opencode: { npm: '@ai-sdk/openai-compatible', models: Object.fromEntries([...CHAT_BOOTSTRAP, 'jev-1.13-free', ...RETIRED].map(id => [id, { cost: { input: 0, output: 0 } }])) } }
  const models = modelsFromCatalog(listing, catalog, accountRef, 1000)
  assert.deepEqual(models.map(row => row.id), CHAT_BOOTSTRAP)
  for (const row of models) assert.equal(row.wire, 'openai-chat')
})

test('#1661: a 429 FreeUsageLimitError explains that Zen limits other agents apart from OpenCode, and every other failure keeps its classification', t => {
  const services = createZenFreeHostServices({ clock: () => 1000 })
  t.after(() => services.close())
  assert.match(LIMIT_NOTE, /until 00:00 UTC/)
  assert.match(LIMIT_NOTE, /magpie-community\/plugins\/issues/)
  const message = 'Free usage limit reached'
  for (const diagnostic of [
    JSON.stringify({ type: 'error', error: { type: 'FreeUsageLimitError', message } }),
    { type: 'error', error: { type: 'FreeUsageLimitError', message } },
    JSON.stringify({ name: 'FreeUsageLimitError', message }),
    { name: 'FreeUsageLimitError', message },
  ]) {
    const failure = services.onHttpFailure({ status: 429, diagnostic })
    assert.equal(failure.code, 'ZEN_FREE_QUOTA')
    assert.equal(failure.message, message + LIMIT_NOTE)
    assert.equal(failure.retryable, false)
    assert.deepEqual(failure.details, { status: 429 })
  }
  const noted = services.onHttpFailure({ status: 429, diagnostic: JSON.stringify({ error: { type: 'FreeUsageLimitError', message: message + LIMIT_NOTE } }) })
  assert.equal(noted.message, message + LIMIT_NOTE)
  const other = services.onHttpFailure({ status: 429, diagnostic: '{"error":{"message":"limited","type":"rate_limit_error"}}' })
  assert.deepEqual({ code: other.code, message: other.message }, { code: 'ZEN_FREE_RATE_LIMIT', message: 'ZEN_FREE_RATE_LIMIT' })
  const raw = services.onHttpFailure({ status: 429, diagnostic: 'FreeUsageLimitError: ' + message })
  assert.deepEqual({ code: raw.code, message: raw.message }, { code: 'ZEN_FREE_QUOTA', message: 'ZEN_FREE_QUOTA' })
  assert.equal(services.onHttpFailure({ status: 401, diagnostic: '{"error":"unauthorized"}' }).code, 'ZEN_FREE_AUTH')
  assert.equal(services.onHttpFailure({ status: 403, diagnostic: '{"error":{"type":"FreeTierError"}}' }).code, 'ZEN_FREE_CLIENT_REQUIRED')
  const upstream = services.onHttpFailure({ status: 500, diagnostic: 'boom' })
  assert.deepEqual({ code: upstream.code, retryable: upstream.retryable }, { code: 'ZEN_FREE_UPSTREAM', retryable: true })
  const bad = services.onHttpFailure({ status: 400, diagnostic: 'bad' })
  assert.deepEqual({ code: bad.code, retryable: bad.retryable }, { code: 'ZEN_FREE_UPSTREAM', retryable: false })
})

test('manifest, source metadata and descriptor evidence are synced to Magpie 0.1.36', () => {
  const manifest = JSON.parse(fs.readFileSync(new URL('../ofm-plugin.json', import.meta.url), 'utf8'))
  const source = JSON.parse(fs.readFileSync(new URL('../source.json', import.meta.url), 'utf8'))
  const evidence = manifest.contributes.providers[0].evidence
  assert.equal(VERSION, '0.1.1')
  assert.equal(manifest.version, VERSION)
  assert.deepEqual(evidence, { version: '0.1.36', source: 'npm:@magpie-community/opencode-zen-free-auth@0.1.36', verifiedAt: null })
  assert.deepEqual(descriptor.evidence, evidence)
  assert.equal(source.upstream.version, '0.1.36')
  assert.equal(source.upstream.sourceRevision, '545c080afdd20d38bc42181e1708f13b64064b82')
})
