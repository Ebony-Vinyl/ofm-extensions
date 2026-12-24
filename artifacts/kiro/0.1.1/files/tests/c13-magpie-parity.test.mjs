import test from 'node:test'
import assert from 'node:assert/strict'
import { crc32, transformKiroStream } from '../stream.mjs'

function frame(kind, data) {
  const encodeHeader = (key, value) => { const name = Buffer.from(key), text = Buffer.from(value), result = Buffer.alloc(1 + name.length + 3 + text.length); result[0] = name.length; name.copy(result, 1); result[1 + name.length] = 7; result.writeUInt16BE(text.length, name.length + 2); text.copy(result, name.length + 4); return result }
  const headers = Buffer.concat([encodeHeader(':message-type', 'event'), encodeHeader(':event-type', kind)]), payload = Buffer.from(JSON.stringify(data)), out = Buffer.alloc(16 + headers.length + payload.length)
  out.writeUInt32BE(out.length, 0); out.writeUInt32BE(headers.length, 4); out.writeUInt32BE(crc32(out.subarray(0, 8)), 8); headers.copy(out, 12); payload.copy(out, 12 + headers.length); out.writeUInt32BE(crc32(out.subarray(0, -4)), out.length - 4); return out
}
async function output(input) { let result = ''; const bytes = async function* () { for (let i = 0; i < input.length; i += 5) yield input.subarray(i, i + 5) }; for await (const part of transformKiroStream(bytes(), { requestId: 'c13-request' })) result += Buffer.from(part).toString('utf8'); return result }
const metadata = stopReason => frame('metadataEvent', { stopReason, tokenUsage: { inputTokens: 10, outputTokens: 5 } })
const RESTRICTED = 'Your access to this model is restricted. You can continue using other available models. Contact support if you believe this is a mistake.'

test('a model Kiro has taken from the account is a 404 error, not the answer (magpie kiro 0.1.60)', async () => {
  const whole = Buffer.concat([frame('assistantResponseEvent', { content: RESTRICTED }), metadata('CONTENT_FILTERED')])
  await assert.rejects(output(whole), error => error.code === 'KIRO_MODEL_RESTRICTED' && error.details?.status === 404 && error.retryable === false)
  // the line split across events is still recognised at the end
  const split = Buffer.concat([frame('assistantResponseEvent', { content: 'Your access to this ' }), frame('assistantResponseEvent', { content: 'model is restricted. Other models remain.' }), metadata('CONTENT_FILTERED')])
  await assert.rejects(output(split), { code: 'KIRO_MODEL_RESTRICTED' })
})

test('the restricted line in a turn that ended well, a refusal in other words, and a longer text starting with it come through (magpie kiro 0.1.60)', async () => {
  // same line but the turn ended well: the model's own words, finish stop
  const fine = await output(Buffer.concat([frame('assistantResponseEvent', { content: RESTRICTED }), metadata('END_TURN')]))
  assert.match(fine, /Your access to this model is restricted/)
  assert.match(fine, /"finish_reason":"stop"/)
  // a longer text that begins with it comes through even when filtered
  const longer = await output(Buffer.concat([frame('assistantResponseEvent', { content: RESTRICTED + ' ' + 'x'.repeat(500) }), metadata('CONTENT_FILTERED')]))
  assert.match(longer, /"finish_reason":"content_filter"/)
  // a refusal in other words is unchanged
  const other = await output(Buffer.concat([frame('assistantResponseEvent', { content: 'I cannot help with that request.' }), metadata('CONTENT_FILTERED')]))
  assert.match(other, /I cannot help with that request./)
  assert.match(other, /"finish_reason":"content_filter"/)
  // an ordinary reply still streams normally
  const normal = await output(Buffer.concat([frame('assistantResponseEvent', { content: 'Hello there' }), metadata('END_TURN')]))
  assert.match(normal, /Hello there/)
  assert.match(normal, /[DONE]/)
})

test('empty text and short prefixes are not mistaken for the restricted notice and flushed content keeps its final flag', async () => {
  const empty = await output(Buffer.concat([frame('assistantResponseEvent', { content: '' }), metadata('CONTENT_FILTERED')]))
  assert.match(empty, /"finish_reason":"content_filter"/)
  assert.doesNotMatch(empty, /KIRO_MODEL_RESTRICTED/)
  const prefix = await output(Buffer.concat([frame('assistantResponseEvent', { content: 'Your' }), metadata('CONTENT_FILTERED')]))
  assert.match(prefix, /"content":"Your"/)
  assert.match(prefix, /"finish_reason":"content_filter"/)
  // a whitespace-only or short prefix held to the end of a normal turn must be emitted, not dropped
  const spaces = await output(Buffer.concat([frame('assistantResponseEvent', { content: '   ' }), metadata('END_TURN')]))
  assert.match(spaces, /"content":"   "/)
  const short = await output(Buffer.concat([frame('assistantResponseEvent', { content: 'Your' }), metadata('END_TURN')]))
  assert.match(short, /"content":"Your"/)
  const leading = await output(Buffer.concat([frame('assistantResponseEvent', { content: '  Your' }), metadata('END_TURN')]))
  assert.match(leading, /"content":"  Your"/)
})
