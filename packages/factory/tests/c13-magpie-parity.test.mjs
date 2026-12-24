import test from 'node:test'
import assert from 'node:assert/strict'
import { aliasToolNames, calledIn, nameless, refusedName, salted } from '../tool-names.mjs'
import { anthropicBody, geminiBody } from '../compat.mjs'
import { byId, MODELS } from '../catalog.mjs'

// C13 parity with Magpie factory 0.1.73 and 0.1.75 (plugins#2882, #2921).

test('C13 factory 0.1.75: the Codex CLI opening goes as the sentence Factory takes', () => {
  const body = JSON.stringify({
    model: 'claude-sonnet-5',
    system: 'You are a coding agent running in the Codex CLI, a terminal-based coding assistant. Codex CLI is an open source project led by OpenAI.\nkeep me',
    messages: [{ role: 'user', content: 'hi' }],
  })
  const out = anthropicBody(body)
  const request = JSON.parse(out)
  const texts = request.system.map((block) => block.text)
  assert.ok(texts.includes('You are an AI software engineering agent.\nkeep me'))
  assert.ok(!out.includes('terminal-based coding assistant'))
  assert.ok(!out.includes('Codex CLI'))
})

test('C13 factory 0.1.73/0.1.75: refused Claude Code and Codex tool names go out under names Factory takes', () => {
  assert.equal(refusedName('AskUserQuestion'), true)
  assert.equal(refusedName('ReportFindings'), true)
  assert.equal(refusedName('ScheduleWakeup'), true)
  assert.equal(refusedName('tool_search'), true)
  const request = { tools: [
    { type: 'function', function: { name: 'tool_search', description: 'Search' } },
    { type: 'function', function: { name: 'AskUserQuestion', description: 'a' } },
    { type: 'function', function: { name: 'ReportFindings', description: 'b' } },
    { type: 'function', function: { name: 'ScheduleWakeup', description: 'c' } },
  ] }
  const { body, aliases } = aliasToolNames(JSON.stringify(request))
  assert.deepEqual(JSON.parse(body).tools.map((t) => t.function.name), ['search_available_tools', 'AskUser', 'ReviewFindings', 'WakeTimer'])
  assert.equal(aliases.get('search_available_tools'), 'tool_search')
  assert.equal(aliases.get('WakeTimer'), 'ScheduleWakeup')
})

test('C13 factory 0.1.73: a refused name without a droid name goes out in capitals, never starting with the refused name', () => {
  const alias = salted('TaskCreate')
  assert.ok(alias.startsWith('TaskCreate') === false)
  assert.ok(alias !== 'TaskCreate')
  assert.ok(!alias.startsWith('tool'))
  assert.equal(refusedName(alias), false)
  const { body } = aliasToolNames(JSON.stringify({ tools: [{ type: 'function', function: { name: 'TaskCreate', description: 'x' } }] }))
  assert.equal(JSON.parse(body).tools[0].function.name, alias)
})

test('C13 factory 0.1.75: capitals Factory refuses go nameless and say their own name before the description', () => {
  assert.match(salted('AskUserQuestion'), /^Tool_[0-9a-f]{4}$/)
  assert.match(salted('ScheduleWakeup'), /^Tool_[0-9a-f]{4}$/)
  assert.match(nameless('tool_search'), /^Tool_[0-9a-f]{4}$/)
  assert.equal(calledIn('TaskCreate', 'Create a task'), 'This is the tool `TaskCreate`. Create a task')
  assert.equal(calledIn('TaskCreate', ''), 'This is the tool `TaskCreate`.')
})

test('C13 factory 0.1.75: a full rename sends nameless tools and puts the tool name before the description', () => {
  const request = { tools: [
    { type: 'function', function: { name: 'web_fetch', description: 'Fetch' } },
    { type: 'function', function: { name: 'TaskCreate', description: 'Create' } },
  ] }
  const { body, aliases } = aliasToolNames(JSON.stringify(request), true)
  const tools = JSON.parse(body).tools
  assert.equal(tools[0].function.name, nameless('web_fetch'))
  assert.equal(tools[1].function.name, nameless('TaskCreate'))
  assert.equal(tools[0].function.description, calledIn('web_fetch', 'Fetch'))
  assert.equal(tools[1].function.description, calledIn('TaskCreate', 'Create'))
  assert.equal(aliases.get(tools[0].function.name), 'web_fetch')
})

test('C13 factory 0.1.72: droid 1.39.0 adds Opus 5.6, Sonnet 5.6 and DeepSeek V4.1 Flash 1214', () => {
  const expected = {
    'claude-opus-5-6': ['Opus 5.6', 'anthropic', 872000, 128000, ['low', 'medium', 'high', 'xhigh', 'max'], true, 1.6],
    'claude-sonnet-5-6': ['Sonnet 5.6', 'anthropic', 872000, 128000, ['low', 'medium', 'high', 'xhigh', 'max'], true, 0.8],
    'deepseek-v4.1-flash-1214': ['DeepSeek V4.1 Flash 1214', 'baseten', 1040000, 131072, ['none', 'low', 'high', 'max'], true, 0.1],
  }
  for (const [id, row] of Object.entries(expected)) {
    const model = byId.get(id)
    assert.ok(model, id)
    assert.deepEqual([model.name, model.upstream, model.context, model.output, model.efforts, model.images, model.rate], row, id)
  }
  const fastIndex = MODELS.findIndex(model => model.id.endsWith('-fast'))
  for (const id of Object.keys(expected)) assert.ok(MODELS.findIndex(model => model.id === id) < fastIndex, id)
  assert.equal(MODELS.some(model => ['claude-opus-5-6-fast', 'claude-sonnet-5-6-fast'].includes(model.id)), false)
})

test('C13 factory 0.1.74: deferred tool lists go on one line on Gemini and Responses routes', () => {
  const opening = 'The following deferred tools are now available via ToolSearch. Their schemas are NOT loaded — calling them directly will fail with InputValidationError. Use ToolSearch with query "select:<name>[,<name>...]" to load tool schemas before calling them:\n'
  const names = ['CronCreate', 'CronDelete', 'CronList', 'EnterPlanMode', 'EnterWorktree', 'ExitPlanMode', 'ExitWorktree']
  const hinted = opening + 'CronCreate\nCronList\nMcpTaskCheck: Use it to find out, not to wait.\nMonitor\nWebFetch'
  const cases = [
    [opening + names.join('\n'), opening + names.join(', ')],
    [hinted, opening + 'CronCreate, CronList\nMcpTaskCheck: Use it to find out, not to wait.\nMonitor, WebFetch'],
  ]
  for (const [text, expected] of cases) {
    const gemini = JSON.parse(geminiBody('gemini-4-neon', JSON.stringify({ systemInstruction: { parts: [{ text }] }, contents: [{ role: 'user', parts: [{ text: 'hi' }] }] })))
    assert.equal(gemini.systemInstruction.parts[0].text, 'You are Droid, an AI software engineering agent built by Factory.\n' + expected)
    const responses = JSON.parse(anthropicBody(JSON.stringify({ model: 'claude-sonnet-5', system: text, messages: [{ role: 'user', content: 'hi' }] })))
    assert.equal(responses.system.find(block => block.text.includes(opening.trim())).text, expected)
  }
  for (const text of [opening + 'Read\nnot a tool name\nBash', 'Use it as: ' + opening + 'Read\nBash', '```\n' + opening + 'Read\nBash\n```']) {
    const gemini = JSON.parse(geminiBody('gemini-4-neon', JSON.stringify({ systemInstruction: { parts: [{ text }] }, contents: [{ role: 'user', parts: [{ text: 'hi' }] }] })))
    assert.equal(gemini.systemInstruction.parts[0].text, 'You are Droid, an AI software engineering agent built by Factory.\n' + text)
  }
})

test('C13 factory 0.1.74: restored file notes and Read calls in system prompts are reworded outside fences', () => {
  const note = (path) => 'Note: ' + path + ' was read before the last conversation was summarized, but the contents are too large to include. Use Read tool if you need to access it.'
  const noted = (path) => 'Previously read file: ' + path + '. Its contents were omitted from the conversation summary because of length. Use Read tool if you need to access it.'
  const read = 'Called the Read tool with the following input: {"file_path":"C:\\\\work\\\\a b.ts"}'
  const renamed = read.replace('Called the Read tool with the following input:', 'Previously read file with these arguments:')
  const text = ['Be brief.', note('C:\\work\\大文件.log'), read, note('/tmp/b.log'), "Today's date is 2026-12-23."].join('\n\n')
  const expected = ['Be brief.', noted('C:\\work\\大文件.log'), renamed, noted('/tmp/b.log'), "Today's date is 2026-12-23."].join('\n\n')
  const gemini = JSON.parse(geminiBody('gemini-4-neon', JSON.stringify({ systemInstruction: { parts: [{ text }] }, contents: [{ role: 'user', parts: [{ text: 'hi' }] }] })))
  assert.equal(gemini.systemInstruction.parts[0].text, 'You are Droid, an AI software engineering agent built by Factory.\n' + expected)
  for (const quoted of ['Explain this line: ' + note('/tmp/a.log'), '> ' + note('/tmp/a.log'), '```\n' + note('/tmp/a.log') + '\n\n' + note('/tmp/b.log') + '\n```']) {
    const body = JSON.parse(geminiBody('gemini-4-neon', JSON.stringify({ systemInstruction: { parts: [{ text: quoted }] }, contents: [{ role: 'user', parts: [{ text: 'hi' }] }] })))
    assert.equal(body.systemInstruction.parts[0].text, 'You are Droid, an AI software engineering agent built by Factory.\n' + quoted)
  }
})
