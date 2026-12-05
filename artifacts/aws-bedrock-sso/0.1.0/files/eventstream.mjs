import { byteChunks } from './stream.mjs'
import { PREFIX, fail } from './common.mjs'

const uint32 = (bytes, offset) => new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getUint32(offset)
export function crc32(bytes) {
  let state = 0xffffffff
  for (const byte of bytes) {
    state ^= byte
    for (let bit = 0; bit < 8; bit++) state = state & 1 ? (state >>> 1) ^ 0xedb88320 : state >>> 1
  }
  return (state ^ 0xffffffff) >>> 0
}
const decoder = new TextDecoder('utf-8', { fatal: true })
function headersOf(bytes) {
  const headers = {}; let offset = 0
  while (offset < bytes.length) {
    const width = bytes[offset++]
    if (!width || offset + width + 3 > bytes.length) fail('EVENTSTREAM_INVALID')
    const name = decoder.decode(bytes.subarray(offset, offset + width)); offset += width
    if (bytes[offset++] !== 7 || Object.hasOwn(headers, name)) fail('EVENTSTREAM_INVALID')
    const length = (bytes[offset] << 8) | bytes[offset + 1]; offset += 2
    if (offset + length > bytes.length) fail('EVENTSTREAM_INVALID')
    headers[name] = decoder.decode(bytes.subarray(offset, offset + length)); offset += length
  }
  return headers
}
export async function* eventFrames(source, { signal } = {}) {
  let pending = new Uint8Array(0)
  for await (const bytes of byteChunks(source, { signal, prefix: PREFIX })) {
    if (pending.length + bytes.length > 8 * 1048576) fail('FRAME_TOO_LARGE')
    const joined = new Uint8Array(pending.length + bytes.length); joined.set(pending); joined.set(bytes, pending.length); pending = joined
    while (pending.length >= 12) {
      const size = uint32(pending, 0), headerLength = uint32(pending, 4)
      if (size < 16 || size > 4 * 1048576 || headerLength > size - 16) fail('EVENTSTREAM_INVALID')
      if (uint32(pending, 8) !== crc32(pending.subarray(0, 8))) fail('EVENTSTREAM_CRC')
      if (pending.length < size) break
      const frame = pending.subarray(0, size)
      if (uint32(frame, size - 4) !== crc32(frame.subarray(0, -4))) fail('EVENTSTREAM_CRC')
      const headers = headersOf(frame.subarray(12, 12 + headerLength)), text = decoder.decode(frame.subarray(12 + headerLength, -4))
      let payload; try { payload = JSON.parse(text) } catch { fail('RESPONSE_INVALID') }
      yield { headers, payload }
      pending = pending.slice(size)
    }
  }
  if (pending.length) fail('EVENTSTREAM_TRUNCATED')
}
