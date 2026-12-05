// Portable byte/digest primitives for the restricted Provider API3 worker.
// SHA-1/SHA-256 follow FIPS 180-4; MD5 follows RFC 1321; HMAC follows RFC 2104.
const encoder = new TextEncoder()
export function bytes(value) {
  if (typeof value === 'string') return encoder.encode(value)
  if (value instanceof Uint8Array) return value
  if (value instanceof ArrayBuffer) return new Uint8Array(value)
  if (ArrayBuffer.isView(value)) return new Uint8Array(value.buffer, value.byteOffset, value.byteLength)
  throw new TypeError('HUB_BYTES_REQUIRED')
}
export const hex = value => [...bytes(value)].map(item => item.toString(16).padStart(2, '0')).join('')
export function base64(value) {
  const input = bytes(value)
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'
  let output = ''
  for (let index = 0; index < input.length; index += 3) {
    const word = (input[index] << 16) | ((input[index + 1] ?? 0) << 8) | (input[index + 2] ?? 0)
    output += alphabet[word >>> 18] + alphabet[(word >>> 12) & 63]
      + (index + 1 < input.length ? alphabet[(word >>> 6) & 63] : '=')
      + (index + 2 < input.length ? alphabet[word & 63] : '=')
  }
  return output
}
const left = (value, count) => (value << count) | (value >>> (32 - count))
const right = (value, count) => (value >>> count) | (value << (32 - count))
const sha256Constants = [
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]
const md5Shifts = [[7, 12, 17, 22], [5, 9, 14, 20], [4, 11, 16, 23], [6, 10, 15, 21]]
const md5Constants = Array.from({ length: 64 }, (_, index) => Math.floor(Math.abs(Math.sin(index + 1)) * 0x100000000) >>> 0)

export function digestBytes(algorithm, value) {
  if (!['sha256', 'sha1', 'md5'].includes(algorithm)) throw new TypeError('HUB_DIGEST_UNSUPPORTED')
  const input = bytes(value), little = algorithm === 'md5'
  const padded = new Uint8Array(Math.ceil((input.length + 9) / 64) * 64)
  padded.set(input)
  padded[input.length] = 0x80
  const view = new DataView(padded.buffer)
  const low = (input.length * 8) >>> 0, high = Math.floor(input.length / 0x20000000)
  view.setUint32(padded.length - 8, little ? low : high, little)
  view.setUint32(padded.length - 4, little ? high : low, little)
  const state = algorithm === 'sha256'
    ? [0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19]
    : algorithm === 'sha1' ? [0x67452301, 0xefcdab89, 0x98badcfe, 0x10325476, 0xc3d2e1f0]
      : [0x67452301, 0xefcdab89, 0x98badcfe, 0x10325476]
  for (let offset = 0; offset < padded.length; offset += 64) {
    const words = new Uint32Array(algorithm === 'sha1' ? 80 : algorithm === 'sha256' ? 64 : 16)
    for (let index = 0; index < 16; index++) words[index] = view.getUint32(offset + index * 4, little)
    if (algorithm === 'sha256') {
      for (let index = 16; index < 64; index++) {
        const x = words[index - 15], y = words[index - 2]
        words[index] = words[index - 16] + (right(x, 7) ^ right(x, 18) ^ (x >>> 3)) + words[index - 7] + (right(y, 17) ^ right(y, 19) ^ (y >>> 10))
      }
      let [a, b, c, d, e, f, g, h] = state
      for (let index = 0; index < 64; index++) {
        const first = (h + (right(e, 6) ^ right(e, 11) ^ right(e, 25)) + ((e & f) ^ (~e & g)) + sha256Constants[index] + words[index]) | 0
        const second = ((right(a, 2) ^ right(a, 13) ^ right(a, 22)) + ((a & b) ^ (a & c) ^ (b & c))) | 0
        h = g; g = f; f = e; e = (d + first) | 0; d = c; c = b; b = a; a = (first + second) | 0
      }
      for (const [index, word] of [a, b, c, d, e, f, g, h].entries()) state[index] = (state[index] + word) >>> 0
    } else if (algorithm === 'sha1') {
      for (let index = 16; index < 80; index++) words[index] = left(words[index - 3] ^ words[index - 8] ^ words[index - 14] ^ words[index - 16], 1)
      let [a, b, c, d, e] = state
      for (let index = 0; index < 80; index++) {
        const fn = index < 20 ? (b & c) | (~b & d) : index < 40 ? b ^ c ^ d : index < 60 ? (b & c) | (b & d) | (c & d) : b ^ c ^ d
        const constant = index < 20 ? 0x5a827999 : index < 40 ? 0x6ed9eba1 : index < 60 ? 0x8f1bbcdc : 0xca62c1d6
        const next = (left(a, 5) + fn + e + constant + words[index]) | 0
        e = d; d = c; c = left(b, 30); b = a; a = next
      }
      for (const [index, word] of [a, b, c, d, e].entries()) state[index] = (state[index] + word) >>> 0
    } else {
      let [a, b, c, d] = state
      for (let index = 0; index < 64; index++) {
        const group = index >>> 4
        const fn = group === 0 ? (b & c) | (~b & d) : group === 1 ? (b & d) | (c & ~d) : group === 2 ? b ^ c ^ d : c ^ (b | ~d)
        const position = group === 0 ? index : group === 1 ? (5 * index + 1) % 16 : group === 2 ? (3 * index + 5) % 16 : (7 * index) % 16
        const next = (b + left((a + fn + md5Constants[index] + words[position]) | 0, md5Shifts[group][index % 4])) | 0
        a = d; d = c; c = b; b = next
      }
      for (const [index, word] of [a, b, c, d].entries()) state[index] = (state[index] + word) >>> 0
    }
  }
  const output = new Uint8Array(state.length * 4), result = new DataView(output.buffer)
  state.forEach((word, index) => result.setUint32(index * 4, word, little))
  return output
}
export const digestHex = (algorithm, value) => hex(digestBytes(algorithm, value))
export function hmacBytes(algorithm, key, value) {
  let secret = bytes(key)
  if (secret.length > 64) secret = digestBytes(algorithm, secret)
  const input = bytes(value), inner = new Uint8Array(64 + input.length), outer = new Uint8Array(64 + digestBytes(algorithm, '').length)
  for (let index = 0; index < 64; index++) { inner[index] = (secret[index] ?? 0) ^ 0x36; outer[index] = (secret[index] ?? 0) ^ 0x5c }
  inner.set(input, 64)
  outer.set(digestBytes(algorithm, inner), 64)
  return digestBytes(algorithm, outer)
}
