import test from 'node:test'
import assert from 'node:assert/strict'
import { promptOf, transformFrames } from '../protocol.mjs'

// C13 parity with Magpie gemini-web 0.2.14 (plugins#2789) and 0.2.18 (plugins#2852).

const wrap = payload => JSON.stringify([['wrb.fr', null, JSON.stringify(payload)]]) + '\n'
const frame = text => { const value = []; value[4] = [[null, [text]]]; return wrap(value) }
const done = wrap([null, null, { 46: ['chat', ''] }])
const bytes = async function* (text) { const value = new TextEncoder().encode(text); for (let i = 0; i < value.length; i += 7) yield value.slice(i, i + 7) }
const eventsOf = async (text, tools = ['lookup']) => {
  let output = ''
  for await (const chunk of transformFrames(bytes(frame(text) + done), { requestId: 'req', tools })) output += new TextDecoder().decode(chunk)
  return output.split('\n').filter(line => line.startsWith('data: ') && line !== 'data: [DONE]').map(line => JSON.parse(line.slice(6)))
}

test('C13 gemini-web 0.2.14: a tool call written almost right is still the call, never the answer text', async () => {
  const missingTag = await eventsOf('calling <tool_call>{"name":"lookup","arguments":{"q":"x"}}')
  assert.equal(missingTag.some(event => event.choices[0].delta.tool_calls?.[0]?.function?.name === 'lookup'), true)
  assert.equal(missingTag.some(event => event.choices[0].delta.content?.includes('<tool_call>')), false)
  const strayBracket = await eventsOf('<tool_call>{"name":"lookup","arguments":{"q":"x"}}]</tool_call>')
  assert.equal(strayBracket.some(event => event.choices[0].delta.tool_calls?.[0]?.function?.arguments === '{"q":"x"}'), true)
  const badEscape = await eventsOf('<tool_call>{"name":"lookup","arguments":{"q":"C:\\Users"}}</tool_call>')
  assert.equal(badEscape.some(event => JSON.parse(event.choices[0].delta.tool_calls?.[0]?.function?.arguments ?? '{}').q === 'C:\\Users'), true)
  const rawNewline = await eventsOf('<tool_call>{"name":"lookup","arguments":{"q":"a\nb"}}</tool_call>')
  assert.equal(rawNewline.some(event => JSON.parse(event.choices[0].delta.tool_calls?.[0]?.function?.arguments ?? '{}').q === 'a\nb'), true)
})

test('C13 gemini-web 0.2.14: a call cut inside a string or naming an unknown tool stays answer text', async () => {
  const cut = await eventsOf('<tool_call>{"name":"lookup","arguments":{"q":"hel')
  assert.equal(cut.some(event => event.choices[0].delta.tool_calls), false)
  assert.match(cut.map(event => event.choices[0].delta.content ?? '').join(''), /<tool_call>/)
  const unknown = await eventsOf('<tool_call>{"name":"evil","arguments":{}}</tool_call>')
  assert.equal(unknown.some(event => event.choices[0].delta.tool_calls), false)
  assert.match(unknown.map(event => event.choices[0].delta.content ?? '').join(''), /evil/)
})

test('C13 gemini-web 0.2.18: images and files are marked where they stood in the turn', () => {
  const plan = promptOf({ messages: [{ role: 'user', content: [
    { type: 'text', text: 'before ' },
    { type: 'image_url', image_url: { url: 'data:image/png;base64,YQ==' } },
    { type: 'text', text: ' between ' },
    { type: 'input_image', image_url: 'https://example.invalid/a.png' },
    { type: 'text', text: ' then ' },
    { type: 'file', file: { filename: 'notes.txt', file_data: 'data:text/plain;base64,YQ==' } },
    { type: 'input_file', filename: 'doc.pdf', file_data: 'data:application/pdf;base64,YQ==' },
    { type: 'text', text: ' after' },
  ] }] })
  assert.match(plan.prompt, /before \[image omitted: only text reaches this model\] between \[image omitted: only text reaches this model\] then \[file omitted: only text reaches this model\]\[file omitted: only text reaches this model\] after/)
})

test('C13 gemini-web 0.2.18: a part that is neither text, image nor file is still refused explicitly', () => {
  assert.throws(() => promptOf({ messages: [{ role: 'user', content: [{ type: 'audio', data: 'x' }] }] }), { code: 'GEMINI_WEB_TEXT_ONLY' })
})
