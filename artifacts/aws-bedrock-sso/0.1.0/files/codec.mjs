// SHA-256 and HMAC-SHA256 over explicit bytes. Worker-compatible and deterministic.
const utf8 = value => typeof value === 'string' ? new TextEncoder().encode(value) : value
export const hex = bytes => Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('')
const words = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
])
const rotate = (word, bits) => (word >>> bits) | (word << (32 - bits))
export function sha256Bytes(input) {
  const bytes = utf8(input)
  if (!(ArrayBuffer.isView(bytes) && bytes.BYTES_PER_ELEMENT === 1)) throw new TypeError('BYTES_REQUIRED')
  const padded = new Uint8Array(Math.ceil((bytes.length + 9) / 64) * 64)
  padded.set(bytes); padded[bytes.length] = 128
  const view = new DataView(padded.buffer), bitLength = bytes.length * 8
  view.setUint32(padded.length - 8, Math.floor(bitLength / 4294967296)); view.setUint32(padded.length - 4, bitLength >>> 0)
  const state = new Uint32Array([0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19])
  const schedule = new Uint32Array(64)
  for (let block = 0; block < padded.length; block += 64) {
    for (let i = 0; i < 16; i++) schedule[i] = view.getUint32(block + i * 4)
    for (let i = 16; i < 64; i++) {
      const x = schedule[i - 15], y = schedule[i - 2]
      schedule[i] = (schedule[i - 16] + (rotate(x, 7) ^ rotate(x, 18) ^ (x >>> 3)) + schedule[i - 7] + (rotate(y, 17) ^ rotate(y, 19) ^ (y >>> 10))) >>> 0
    }
    let [a, b, c, d, e, f, g, h] = state
    for (let i = 0; i < 64; i++) {
      const first = (h + (rotate(e, 6) ^ rotate(e, 11) ^ rotate(e, 25)) + ((e & f) ^ (~e & g)) + words[i] + schedule[i]) >>> 0
      const second = ((rotate(a, 2) ^ rotate(a, 13) ^ rotate(a, 22)) + ((a & b) ^ (a & c) ^ (b & c))) >>> 0
      h = g; g = f; f = e; e = (d + first) >>> 0; d = c; c = b; b = a; a = (first + second) >>> 0
    }
    for (const [i, value] of [a, b, c, d, e, f, g, h].entries()) state[i] = (state[i] + value) >>> 0
  }
  const digest = new Uint8Array(32), output = new DataView(digest.buffer)
  state.forEach((value, index) => output.setUint32(index * 4, value))
  return digest
}
export const sha256 = input => hex(sha256Bytes(input))
function join(first, second) { const bytes = new Uint8Array(first.length + second.length); bytes.set(first); bytes.set(second, first.length); return bytes }
export function hmacSha256(key, input) {
  let bytes = utf8(key)
  if (!(ArrayBuffer.isView(bytes) && bytes.BYTES_PER_ELEMENT === 1)) throw new TypeError('BYTES_REQUIRED')
  if (bytes.length > 64) bytes = sha256Bytes(bytes)
  const inner = new Uint8Array(64).fill(0x36), outer = new Uint8Array(64).fill(0x5c)
  for (let i = 0; i < bytes.length; i++) { inner[i] ^= bytes[i]; outer[i] ^= bytes[i] }
  return sha256Bytes(join(outer, sha256Bytes(join(inner, utf8(input)))))
}
export function signingKey(secret, date, region, service) {
  return hmacSha256(hmacSha256(hmacSha256(hmacSha256('AWS4' + secret, date), region), service), 'aws4_request')
}
const encode = value => encodeURIComponent(value).replace(/[!'()*]/g, char => '%' + char.charCodeAt(0).toString(16).toUpperCase())
export function signRequest(request, credentials, { region, service, timestamp }) {
  if (!/^[0-9]{8}T[0-9]{6}Z$/.test(timestamp) || !/^[a-z0-9-]+$/.test(region) || !/^[a-z0-9-]+$/.test(service)) throw new Error('SIGV4_SCOPE_INVALID')
  for (const value of [credentials?.accessKeyId, credentials?.secretAccessKey, credentials?.sessionToken ?? 'optional']) if (typeof value !== 'string' || !value || /[\u0000-\u0020\u007f]/.test(value)) throw new Error('SIGV4_CREDENTIAL_INVALID')
  const url = new URL(request.url), payloadHash = sha256(request.body ?? '')
  const headers = {}
  for (const [key, value] of Object.entries(request.headers ?? {})) {
    const name = key.toLowerCase()
    if (name === 'authorization' || name === 'x-amz-security-token') continue
    if (typeof value !== 'string' || /[\r\n]/.test(value) || headers[name] !== undefined) throw new Error('SIGV4_HEADER_INVALID')
    headers[name] = value
  }
  headers.host = url.host; headers['x-amz-date'] = timestamp; headers['x-amz-content-sha256'] = payloadHash
  if (credentials.sessionToken) headers['x-amz-security-token'] = credentials.sessionToken
  const names = Object.keys(headers).filter(name => ['host', 'content-type', 'x-amz-target', 'x-amz-date', 'x-amz-content-sha256', 'x-amz-security-token'].includes(name)).sort()
  const normalized = names.map(name => name + ':' + headers[name].trim().replace(/\s+/g, ' ') + '\n').join('')
  const path = url.pathname.split('/').map(encode).join('/') || '/'
  const query = [...url.searchParams].map(([key, value]) => [encode(key), encode(value)])
    .sort(([a, x], [b, y]) => a < b ? -1 : a > b ? 1 : x < y ? -1 : x > y ? 1 : 0).map(([key, value]) => key + '=' + value).join('&')
  const canonical = [request.method.toUpperCase(), path, query, normalized, names.join(';'), payloadHash].join('\n')
  const date = timestamp.slice(0, 8), scope = `${date}/${region}/${service}/aws4_request`
  const toSign = ['AWS4-HMAC-SHA256', timestamp, scope, sha256(canonical)].join('\n')
  headers.authorization = `AWS4-HMAC-SHA256 Credential=${credentials.accessKeyId}/${scope}, SignedHeaders=${names.join(';')}, Signature=${hex(hmacSha256(signingKey(credentials.secretAccessKey, date, region, service), toSign))}`
  delete headers.host
  return headers
}
