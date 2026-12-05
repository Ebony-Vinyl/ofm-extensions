import { createHash, randomUUID } from 'node:crypto'
import { gunzipSync } from 'node:zlib'
import { fail } from './protocol.mjs'

const empty = Buffer.alloc(0)
export class Proto {
  constructor() { this.parts = [] }
  uint(value) { if (!Number.isSafeInteger(value) || value < 0) fail('CURSOR_INVALID_PROTO_NUMBER'); const bytes = []; while (value > 127) { bytes.push(value % 128 | 128); value = Math.floor(value / 128) }; bytes.push(value); this.parts.push(Buffer.from(bytes)); return this }
  number(field, value) { return this.uint(field * 8).uint(value) }
  bytes(field, value) { const bytes = value instanceof Proto ? value.buffer() : Buffer.from(value ?? empty); this.uint(field * 8 + 2).uint(bytes.length); this.parts.push(bytes); return this }
  text(field, value) { return this.bytes(field, Buffer.from(String(value))) }
  double(field, value) { if (!Number.isFinite(value)) fail('CURSOR_INVALID_PROTO_NUMBER'); this.uint(field * 8 + 1); const bytes = Buffer.alloc(8); bytes.writeDoubleLE(value); this.parts.push(bytes); return this }
  buffer() { return Buffer.concat(this.parts) }
}
export const proto = () => new Proto()
export function fields(raw, maxFields = 100000) {
  const bytes = Buffer.from(raw), output = []; let position = 0
  const uint = () => { let value = 0, scale = 1; for (let index = 0; index < 10 && position < bytes.length; index++) { const byte = bytes[position++]; value += (byte & 127) * scale; if (byte < 128 && Number.isSafeInteger(value)) return value; scale *= 128 }; fail('CURSOR_MALFORMED_PROTOBUF') }
  while (position < bytes.length) {
    const tag = uint(), num = Math.floor(tag / 8), wire = tag % 8
    if (!num || num > 0x1fffffff || output.length >= maxFields) fail('CURSOR_MALFORMED_PROTOBUF')
    let data = empty, n = 0
    if (wire === 0) n = uint()
    else if ([1, 2, 5].includes(wire)) { const length = wire === 2 ? uint() : wire === 1 ? 8 : 4; if (position + length > bytes.length) fail('CURSOR_TRUNCATED_PROTOBUF'); data = bytes.subarray(position, position + length); position += length }
    else fail('CURSOR_UNSUPPORTED_PROTO_WIRE')
    output.push({ num, wire, n, data })
  }
  return output
}
export const one = (values, number) => { const found = values.filter(value => value.num === number); if (found.length > 1) fail('CURSOR_AMBIGUOUS_PROTO_FIELD'); return found[0] }
const utf8 = value => { try { return new TextDecoder('utf-8', { fatal: true }).decode(value) } catch { fail('CURSOR_INVALID_PROTO_UTF8') } }
export const string = (values, number) => { const value = one(values, number); if (value && value.wire !== 2) fail('CURSOR_INVALID_PROTO_FIELD'); return value ? utf8(value.data) : '' }
export const number = (values, field) => { const value = one(values, field); if (value && value.wire !== 0) fail('CURSOR_INVALID_PROTO_FIELD'); return value?.n ?? 0 }
export function encodeValue(value, depth = 0) {
  if (depth > 64) fail('CURSOR_VALUE_DEPTH')
  const message = proto()
  if (value === null || value === undefined) return message.number(1, 0)
  if (typeof value === 'number') return message.double(2, value)
  if (typeof value === 'string') return message.text(3, value)
  if (typeof value === 'boolean') return message.number(4, value ? 1 : 0)
  if (Array.isArray(value)) { const list = proto(); for (const item of value) list.bytes(1, encodeValue(item, depth + 1)); return message.bytes(6, list) }
  if (typeof value === 'object') { const map = proto(); for (const key of Object.keys(value).sort()) map.bytes(1, proto().text(1, key).bytes(2, encodeValue(value[key], depth + 1))); return message.bytes(5, map) }
  fail('CURSOR_INVALID_JSON_VALUE')
}
export function decodeValue(raw, depth = 0) {
  if (depth > 64) fail('CURSOR_VALUE_DEPTH')
  const values = fields(raw), known = values.filter(value => value.num >= 1 && value.num <= 6)
  if (known.length > 1) fail('CURSOR_AMBIGUOUS_PROTO_VALUE')
  const value = known[0]; if (!value) return null
  if (value.num === 1) { if (value.wire !== 0) fail('CURSOR_INVALID_PROTO_VALUE'); return null }
  if (value.num === 2) { if (value.wire !== 1 || value.data.length !== 8) fail('CURSOR_INVALID_PROTO_VALUE'); const n = value.data.readDoubleLE(); if (!Number.isFinite(n)) fail('CURSOR_INVALID_PROTO_VALUE'); return n }
  if (value.num === 3) { if (value.wire !== 2) fail('CURSOR_INVALID_PROTO_VALUE'); return utf8(value.data) }
  if (value.num === 4) { if (value.wire !== 0) fail('CURSOR_INVALID_PROTO_VALUE'); return value.n !== 0 }
  if (value.wire !== 2) fail('CURSOR_INVALID_PROTO_VALUE')
  if (value.num === 6) return fields(value.data).filter(item => item.num === 1).map(item => decodeValue(item.data, depth + 1))
  const pairs = [], seen = new Set()
  for (const entry of fields(value.data).filter(item => item.num === 1)) { const pair = fields(entry.data), key = string(pair, 1), data = one(pair, 2); if (seen.has(key)) fail('CURSOR_DUPLICATE_PROTO_KEY'); seen.add(key); pairs.push([key, data ? decodeValue(data.data, depth + 1) : null]) }
  return Object.fromEntries(pairs)
}
export function connectFrame(raw, flags = 0) { const data = Buffer.from(raw), header = Buffer.alloc(5); header[0] = flags; header.writeUInt32BE(data.length, 1); return Buffer.concat([header, data]) }
export async function* connectFrames(stream, signal) {
  let buffer = empty, ended = false
  for await (const chunk of stream) {
    if (signal?.aborted) fail('CURSOR_CANCELLED')
    if (ended && chunk.length) fail('CURSOR_DATA_AFTER_END')
    buffer = buffer.length ? Buffer.concat([buffer, chunk]) : Buffer.from(chunk)
    while (buffer.length >= 5) {
      const length = buffer.readUInt32BE(1), flags = buffer[0]
      if (length > 64 * 1024 * 1024 || flags & ~3) fail('CURSOR_INVALID_CONNECT_FRAME')
      if (buffer.length < length + 5) break
      let data = buffer.subarray(5, length + 5); buffer = buffer.subarray(length + 5)
      if (flags & 1) { try { data = gunzipSync(data, { maxOutputLength: 64 * 1024 * 1024 }) } catch { fail('CURSOR_INVALID_COMPRESSED_FRAME') } }
      const end = (flags & 2) !== 0
      if (end) ended = true
      yield { end, data }
      if (ended && buffer.length) fail('CURSOR_DATA_AFTER_END')
    }
    if (buffer.length > 64 * 1024 * 1024 + 5) fail('CURSOR_CONNECT_FRAME_LIMIT')
  }
  if (buffer.length) fail('CURSOR_TRUNCATED_CONNECT_FRAME')
}
export function toolsOf(input) {
  if (input.tool_choice === 'none') return []
  const chosen = typeof input.tool_choice === 'object' ? input.tool_choice?.function?.name : null, names = new Set()
  return (input.tools ?? []).filter(tool => !chosen || tool.function?.name === chosen).map(tool => {
    if (tool.type !== 'function' || !/^[A-Za-z_][A-Za-z0-9_.-]{0,127}$/.test(tool.function?.name ?? '') || names.has(tool.function.name)) fail('CURSOR_INVALID_TOOL')
    names.add(tool.function.name); const schema = structuredClone(tool.function.parameters ?? { type: 'object', properties: {} }); return { name: tool.function.name, description: String(tool.function.description ?? ''), schema, schemaText: JSON.stringify(schema) }
  })
}
const textOf = value => typeof value === 'string' ? value : Array.isArray(value) ? value.filter(part => part.type === 'text').map(part => part.text ?? '').join('\n') : ''
export function toolDefinition(tool) { return proto().text(1, tool.name).text(2, tool.description).bytes(3, encodeValue(tool.schema)).text(4, 'tools').text(5, tool.name).text(6, tool.schemaText).buffer() }
export function conversation(input, tools) {
  if (!Array.isArray(input?.messages) || !input.messages.length) fail('CURSOR_MESSAGES_REQUIRED')
  const messages = [], systems = [], pending = new Set(); let lastUser = '.'
  for (const message of input.messages) if (['system', 'developer'].includes(message.role)) systems.push(textOf(message.content))
  if (input.system) systems.unshift(textOf(input.system))
  if (tools.length) systems.push(`Client tools are available through CallDynamicTool using namespace "tools", toolName and arguments. Exact tool schemas:\n${JSON.stringify(tools.map(tool => ({ name: tool.name, description: tool.description, parameters: tool.schema })))}`)
  if (systems.some(Boolean)) messages.push({ role: 'system', content: systems.filter(Boolean).join('\n\n') })
  const flush = () => { if (pending.size) { messages.push({ role: 'tool', content: [...pending].map(id => ({ type: 'tool-result', toolCallId: id.replace('__fc_', '\nfc_'), toolName: 'CallDynamicTool', result: 'Tool use was interrupted and produced no result.', experimental_content: [{ type: 'text', text: 'Tool use was interrupted and produced no result.' }], isError: true })) }); pending.clear() } }
  for (const message of input.messages) {
    if (['system', 'developer'].includes(message.role)) continue
    if (message.role === 'tool') {
      if (!pending.delete(message.tool_call_id)) continue
      const text = textOf(message.content); let result = text; try { result = JSON.parse(text) } catch {}
      const entry = { type: 'tool-result', toolCallId: message.tool_call_id.replace('__fc_', '\nfc_'), toolName: 'CallDynamicTool', result, experimental_content: [{ type: 'text', text }], ...(message.is_error ? { isError: true } : {}) }
      if (messages.at(-1)?.role === 'tool') messages.at(-1).content.push(entry); else messages.push({ role: 'tool', content: [entry] })
      continue
    }
    flush()
    if (message.role === 'assistant') {
      const content = [], text = textOf(message.content)
      if (message.reasoning_content) content.push({ type: 'reasoning', text: message.reasoning_content })
      if (text) content.push({ type: 'text', text })
      for (const call of message.tool_calls ?? []) { let arguments_; try { arguments_ = JSON.parse(call.function?.arguments ?? '{}') } catch { fail('CURSOR_INVALID_TOOL_ARGUMENTS') }; content.push({ type: 'tool-call', toolCallId: call.id.replace('__fc_', '\nfc_'), toolName: 'CallDynamicTool', args: { namespace: 'tools', toolName: call.function?.name, arguments: arguments_ } }); pending.add(call.id) }
      if (content.length) messages.push({ role: 'assistant', content }); continue
    }
    if (message.role !== 'user') fail('CURSOR_ROLE_UNSUPPORTED')
    const content = []
    for (const part of typeof message.content === 'string' ? [{ type: 'text', text: message.content }] : message.content ?? []) {
      if (part.type === 'text') { content.push({ type: 'text', text: String(part.text ?? '') }); lastUser = part.text || lastUser }
      else if (part.type === 'image_url') { const value = typeof part.image_url === 'string' ? part.image_url : part.image_url?.url, match = /^data:(image\/(?:png|jpeg|webp|gif));base64,([A-Za-z0-9+/]+={0,2})$/.exec(value ?? ''); if (!match || match[2].length % 4 || match[2].length > 20 * 1024 * 1024) fail('CURSOR_IMAGE_REQUIRES_BOUNDED_BASE64'); content.push({ type: 'image', mimeType: match[1], image: { __type: 'Uint8Array', hex: Buffer.from(match[2], 'base64').toString('hex') } }) }
      else fail('CURSOR_CONTENT_UNSUPPORTED')
    }
    if (content.length) messages.push({ role: 'user', content })
  }
  flush(); return { messages: messages.map(message => Buffer.from(JSON.stringify(message))), lastUser }
}
export function buildRun(input, tools, selection, conversationId) {
  const blobs = new Map(), add = value => { const hash = createHash('sha256').update(value).digest(); blobs.set(hash.toString('hex'), value); return hash }, messages = conversation(input, tools), state = proto()
  for (const message of messages.messages) state.bytes(1, add(message))
  const messageId = randomUUID(), user = proto().text(1, messages.lastUser).text(2, messageId).number(4, 1).buffer(), turn = proto().bytes(1, proto().bytes(1, add(user)).text(10, messageId)).buffer()
  state.bytes(8, add(turn)).number(10, 1).text(22, 'cli')
  const env = proto().text(1, process.platform === 'win32' ? 'windows' : process.platform).text(2, '/ofm-session').text(10, 'UTC'), runtime = proto().bytes(4, env), mcp = proto()
  for (const tool of tools) { const definition = toolDefinition(tool); runtime.bytes(7, definition); mcp.bytes(1, definition) }
  const details = proto().text(1, selection.id).text(3, selection.id).text(4, selection.id), requested = proto().text(1, selection.id)
  if (selection.maxMode) { details.number(7, 1); requested.number(2, 1) }
  for (const parameter of selection.parameters) requested.bytes(3, proto().text(1, parameter.id).text(2, parameter.value))
  const request = proto().bytes(1, state).bytes(2, proto().bytes(2, proto().bytes(2, runtime))).bytes(3, details).bytes(4, mcp).text(5, conversationId).bytes(9, requested).number(19, 1).number(37, 1)
  return { first: proto().bytes(1, request).buffer(), blobs }
}
export function readTool(raw, tools) {
  if (raw.length > 2 * 1024 * 1024) fail('CURSOR_TOOL_ARGUMENT_LIMIT')
  const message = fields(raw), requestId = number(message, 1), execId = string(message, 15), envelopes = message.filter(field => field.num === 11)
  if (envelopes.length > 1) fail('CURSOR_AMBIGUOUS_TOOL_ENVELOPE')
  if (!envelopes.length) return { requestId, execId, kind: message.some(field => field.num === 36) ? 'catalog' : message.some(field => field.num === 10) ? 'environment' : 'unavailable' }
  const args = fields(envelopes[0].data), name = string(args, 5) || string(args, 1).replace(/^tools-/, ''), namespace = string(args, 4), server = string(args, 9)
  if (!tools.some(tool => tool.name === name) || !string(args, 5) && string(args, 1) !== `tools-${name}` || namespace && namespace !== 'tools' || server && server !== 'tools' || number(args, 7) || one(args, 6)) return { requestId, execId, kind: 'unavailable' }
  const pairs = [], names = new Set()
  for (const field of args.filter(field => field.num === 2)) { const pair = fields(field.data), key = string(pair, 1), value = one(pair, 2); if (names.has(key)) fail('CURSOR_DUPLICATE_TOOL_ARGUMENT'); names.add(key); pairs.push([key, value ? decodeValue(value.data) : null]) }
  const nativeId = string(args, 3), arguments_ = Object.fromEntries(pairs)
  if (JSON.stringify(arguments_).length > 1024 * 1024) fail('CURSOR_TOOL_ARGUMENT_LIMIT')
  return { kind: 'tool', requestId, execId, nativeId, name, arguments: arguments_ }
}
export function toolResult(call, message) {
  const success = proto(), content = typeof message.content === 'string' ? [{ type: 'text', text: message.content }] : message.content ?? []
  for (const part of content) {
    if (part.type === 'text') success.bytes(1, proto().bytes(1, proto().text(1, part.text ?? '')))
    else if (part.type === 'image_url') { const match = /^data:(image\/(?:png|jpeg|webp|gif));base64,([A-Za-z0-9+/]+={0,2})$/.exec(part.image_url?.url ?? ''); if (!match || match[2].length > 20 * 1024 * 1024) fail('CURSOR_INVALID_TOOL_RESULT_IMAGE'); success.bytes(1, proto().bytes(2, proto().bytes(1, Buffer.from(match[2], 'base64')).text(2, match[1]))) }
    else fail('CURSOR_TOOL_RESULT_CONTENT_UNSUPPORTED')
  }
  if (message.is_error || message.isError) success.number(2, 1)
  return proto().bytes(2, proto().number(1, call.requestId).text(15, call.execId).bytes(11, proto().bytes(1, success))).buffer()
}
export function usageFields(raw, shift = 0) { const values = fields(raw), has = field => one(values, field + shift) !== undefined, input = number(values, 1 + shift), read = number(values, 3 + shift), write = number(values, 4 + shift); return { ...(has(1) ? { input_tokens: Math.max(0, input - read - write) } : {}), ...(has(2) ? { output_tokens: number(values, 2 + shift) } : {}), ...(has(3) ? { cache_read_tokens: read } : {}), ...(has(4) ? { cache_write_tokens: write } : {}), ...(has(5) ? { reasoning_tokens: number(values, 5 + shift) } : {}) } }
