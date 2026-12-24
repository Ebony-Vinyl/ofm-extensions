// Byte primitives deliberately use only the OFM worker's standard globals.
const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'
const encoder = new TextEncoder()
export const utf8Bytes = text => encoder.encode(text)
export const uint32 = (bytes, offset) => new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getUint32(offset, false)
export const uint16 = (bytes, offset) => new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getUint16(offset, false)
export function joinBytes(first, second) { const joined = new Uint8Array(first.length + second.length); joined.set(first); joined.set(second, first.length); return joined }
export function base64Encode(bytes) {
  let text = ''
  for (let offset = 0; offset < bytes.length; offset += 3) {
    const first = bytes[offset], second = bytes[offset + 1] ?? 0, third = bytes[offset + 2] ?? 0
    text += alphabet[first >>> 2] + alphabet[((first & 3) << 4) | (second >>> 4)] + (offset + 1 < bytes.length ? alphabet[((second & 15) << 2) | (third >>> 6)] : '=') + (offset + 2 < bytes.length ? alphabet[third & 63] : '=')
  }
  return text
}
export function base64Decode(text) {
  const invalid = () => { throw Object.assign(new Error('AWS_QUICK_EVENTSTREAM_INVALID'), { code: 'AWS_QUICK_EVENTSTREAM_INVALID' }) }
  if (typeof text !== 'string' || text.length % 4 || !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(text)) invalid()
  const padding = text.endsWith('==') ? 2 : text.endsWith('=') ? 1 : 0, bytes = new Uint8Array(text.length / 4 * 3 - padding)
  for (let offset = 0, written = 0; offset < text.length; offset += 4) {
    const a = alphabet.indexOf(text[offset]), b = alphabet.indexOf(text[offset + 1]), c = text[offset + 2] === '=' ? 0 : alphabet.indexOf(text[offset + 2]), d = text[offset + 3] === '=' ? 0 : alphabet.indexOf(text[offset + 3])
    bytes[written++] = (a << 2) | (b >>> 4)
    if (written < bytes.length) bytes[written++] = (b << 4) | (c >>> 2)
    if (written < bytes.length) bytes[written++] = (c << 6) | d
  }
  if (base64Encode(bytes) !== text) invalid()
  return bytes
}
export function decodeJwtExpiry(token) {
  const parts = typeof token === 'string' ? token.split('.') : []
  if (parts.length !== 3 || !parts[1]) return null
  try {
    let encoded = parts[1].replaceAll('-', '+').replaceAll('_', '/')
    encoded += '='.repeat((4 - encoded.length % 4) % 4)
    const claims = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(base64Decode(encoded)))
    return Number.isSafeInteger(claims?.exp) && claims.exp > 0 ? claims.exp * 1000 : null
  } catch { return null }
}
const constants = new Uint32Array([
  0x428a2f98,0x71374491,0xb5c0fbcf,0xe9b5dba5,0x3956c25b,0x59f111f1,0x923f82a4,0xab1c5ed5,
  0xd807aa98,0x12835b01,0x243185be,0x550c7dc3,0x72be5d74,0x80deb1fe,0x9bdc06a7,0xc19bf174,
  0xe49b69c1,0xefbe4786,0x0fc19dc6,0x240ca1cc,0x2de92c6f,0x4a7484aa,0x5cb0a9dc,0x76f988da,
  0x983e5152,0xa831c66d,0xb00327c8,0xbf597fc7,0xc6e00bf3,0xd5a79147,0x06ca6351,0x14292967,
  0x27b70a85,0x2e1b2138,0x4d2c6dfc,0x53380d13,0x650a7354,0x766a0abb,0x81c2c92e,0x92722c85,
  0xa2bfe8a1,0xa81a664b,0xc24b8b70,0xc76c51a3,0xd192e819,0xd6990624,0xf40e3585,0x106aa070,
  0x19a4c116,0x1e376c08,0x2748774c,0x34b0bcb5,0x391c0cb3,0x4ed8aa4a,0x5b9cca4f,0x682e6ff3,
  0x748f82ee,0x78a5636f,0x84c87814,0x8cc70208,0x90befffa,0xa4506ceb,0xbef9a3f7,0xc67178f2,
])
const rotate = (word, bits) => (word >>> bits) | (word << (32 - bits))
export function sha256(input) {
  const bytes = typeof input === 'string' ? utf8Bytes(input) : input
  const padded = new Uint8Array(Math.ceil((bytes.length + 9) / 64) * 64); padded.set(bytes); padded[bytes.length] = 128
  const view = new DataView(padded.buffer), bitLength = bytes.length * 8
  view.setUint32(padded.length - 8, Math.floor(bitLength / 4294967296), false); view.setUint32(padded.length - 4, bitLength >>> 0, false)
  const state = new Uint32Array([0x6a09e667,0xbb67ae85,0x3c6ef372,0xa54ff53a,0x510e527f,0x9b05688c,0x1f83d9ab,0x5be0cd19]), words = new Uint32Array(64)
  for (let block = 0; block < padded.length; block += 64) {
    for (let i = 0; i < 16; i++) words[i] = view.getUint32(block + i * 4, false)
    for (let i = 16; i < 64; i++) { const x = words[i - 15], y = words[i - 2]; words[i] = (words[i - 16] + (rotate(x, 7) ^ rotate(x, 18) ^ (x >>> 3)) + words[i - 7] + (rotate(y, 17) ^ rotate(y, 19) ^ (y >>> 10))) >>> 0 }
    let [a,b,c,d,e,f,g,h] = state
    for (let i = 0; i < 64; i++) {
      const first = (h + (rotate(e, 6) ^ rotate(e, 11) ^ rotate(e, 25)) + ((e & f) ^ (~e & g)) + constants[i] + words[i]) >>> 0
      const second = ((rotate(a, 2) ^ rotate(a, 13) ^ rotate(a, 22)) + ((a & b) ^ (a & c) ^ (b & c))) >>> 0
      h = g; g = f; f = e; e = (d + first) >>> 0; d = c; c = b; b = a; a = (first + second) >>> 0
    }
    for (const [i, value] of [a,b,c,d,e,f,g,h].entries()) state[i] = (state[i] + value) >>> 0
  }
  return Array.from(state, word => word.toString(16).padStart(8, '0')).join('')
}
let correlationSequence = 0
// These IDs associate turns; they are not OAuth state, credentials or security nonces.
export function correlationId() {
  const bytes = new Uint8Array(16)
  for (let i = 0; i < 16; i++) bytes[i] = Math.floor(Math.random() * 256)
  const sequence = ++correlationSequence
  for (let i = 0; i < 4; i++) bytes[12 + i] ^= sequence >>> (8 * i)
  bytes[6] = (bytes[6] & 15) | 64; bytes[8] = (bytes[8] & 63) | 128
  const hex = Array.from(bytes, value => value.toString(16).padStart(2, '0')).join('')
  return `${hex.slice(0,8)}-${hex.slice(8,12)}-${hex.slice(12,16)}-${hex.slice(16,20)}-${hex.slice(20)}`
}
