import { createHash } from 'node:crypto'
import { gzipSync } from 'node:zlib'
import { Message, metadata, concatenate, fail } from './protocol.mjs'

export function encodeChat(body, token, os = 'unknown') {
  const payload = new Message().bytes(1, metadata(token, os))
  for (let index = 0; index < body.messages.length; index++) {
    const row = body.messages[index], uuid = createHash('sha256').update(body.requestId + '\0' + index).digest('hex').slice(0, 32)
    const prompt = new Message().bytes(1, `${uuid.slice(0,8)}-${uuid.slice(8,12)}-${uuid.slice(12,16)}-${uuid.slice(16,20)}-${uuid.slice(20)}`).int(2, row.role)
    if (row.text) prompt.bytes(3, row.text)
    if (row.callId) prompt.bytes(7, row.callId)
    for (const call of row.calls ?? []) prompt.bytes(6, new Message().bytes(1, call.id).bytes(2, call.name).bytes(3, call.arguments))
    payload.bytes(3, prompt)
  }
  payload.int(7, 5).bytes(8, new Message().int(1, 1).int(2, body.max).int(3, 400).double(5, body.temperature === 0 ? 0.000001 : body.temperature).int(7, 40).double(8, body.topP === 0 ? 0.000001 : body.topP))
  const definitions = new Map(body.tools.map(tool => [tool.name, { description: tool.description ? 'See the tool descriptions in the instructions.' : tool.name, schema: tool.schema }]))
  for (const row of body.messages) for (const call of row.calls ?? []) if (!definitions.has(call.name)) definitions.set(call.name, { description: 'Previously used tool', schema: { type: 'object', properties: {} } })
  for (const [name, tool] of definitions) payload.bytes(10, new Message().bytes(1, name).bytes(2, tool.description).bytes(3, JSON.stringify(tool.schema)))
  const raw = payload.bytes(21, body.model).done()
  if (raw.length > 64 * 1024 * 1024) fail('DEVIN_REQUEST_TOO_LARGE')
  const zipped = raw.length > 8192, data = zipped ? gzipSync(raw) : raw
  const head = new Uint8Array(5); head[0] = zipped ? 1 : 0; new DataView(head.buffer).setUint32(1, data.length)
  return { bodyBytes: concatenate([head, data]), headers: zipped ? { 'connect-content-encoding': 'gzip' } : {} }
}

