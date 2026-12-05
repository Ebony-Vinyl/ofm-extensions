import { authMethods } from './descriptors.mjs'
import { token } from './protocol.mjs'

const sha256Constants = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
])
const rotateRight = (word, bits) => (word >>> bits) | (word << (32 - bits))

// Preserve the existing UTF-8 SHA-256 identity without a host import or async API.
function sha256(value) {
  const bytes = new TextEncoder().encode(value)
  const padded = new Uint8Array(Math.ceil((bytes.length + 9) / 64) * 64)
  padded.set(bytes)
  padded[bytes.length] = 0x80
  const view = new DataView(padded.buffer)
  view.setUint32(padded.length - 8, Math.floor(bytes.length / 0x20000000))
  view.setUint32(padded.length - 4, bytes.length * 8)
  const hash = new Uint32Array([0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19])
  const words = new Uint32Array(64)
  for (let offset = 0; offset < padded.length; offset += 64) {
    for (let index = 0; index < 16; index++) words[index] = view.getUint32(offset + index * 4)
    for (let index = 16; index < 64; index++) {
      const x = words[index - 15], y = words[index - 2]
      const s0 = rotateRight(x, 7) ^ rotateRight(x, 18) ^ (x >>> 3)
      const s1 = rotateRight(y, 17) ^ rotateRight(y, 19) ^ (y >>> 10)
      words[index] = words[index - 16] + s0 + words[index - 7] + s1
    }
    let [a, b, c, d, e, f, g, h] = hash
    for (let index = 0; index < 64; index++) {
      const sum1 = rotateRight(e, 6) ^ rotateRight(e, 11) ^ rotateRight(e, 25)
      const choice = (e & f) ^ (~e & g)
      const temp1 = (h + sum1 + choice + sha256Constants[index] + words[index]) >>> 0
      const sum0 = rotateRight(a, 2) ^ rotateRight(a, 13) ^ rotateRight(a, 22)
      const majority = (a & b) ^ (a & c) ^ (b & c)
      const temp2 = (sum0 + majority) >>> 0
      h = g; g = f; f = e; e = (d + temp1) >>> 0
      d = c; c = b; b = a; a = (temp1 + temp2) >>> 0
    }
    const state = [a, b, c, d, e, f, g, h]
    for (let index = 0; index < 8; index++) hash[index] += state[index]
  }
  return Array.from(hash, word => word.toString(16).padStart(8, '0')).join('')
}

const fail = code => { throw Object.assign(new Error(code), { code }) }
export const legacyMappings = [{ sourceKind: 'accounts', provider: 'zcode', packageId: 'zcode', providerId: 'zcode' }]
export function prepareLegacyImport(input, { signal, scope = input?.target } = {}) {
  if (signal?.aborted) fail('CANCELLED')
  if (input?.sourceKind !== 'accounts' || input.provider !== 'zcode' || input.account?.provider !== 'zcode' || scope && (scope.packageId !== 'zcode' || scope.providerId !== 'zcode')) fail('ZCODE_LEGACY_SCOPE_DENIED')
  let raw
  try { if (typeof input.credentialRaw !== 'string' || new TextEncoder().encode(input.credentialRaw).byteLength > 192 * 1024) fail('ZCODE_LEGACY_CREDENTIAL_INVALID'); raw = JSON.parse(input.credentialRaw) } catch { fail('ZCODE_LEGACY_CREDENTIAL_INVALID') }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) fail('ZCODE_LEGACY_CREDENTIAL_INVALID')
  // These are the actual old OFM fields. Do not substitute API/coding-plan keys
  // for its session JWT, and retain the existing stable device fingerprint.
  if (typeof raw.zcode_jwt !== 'string' || typeof raw.device_mid !== 'string' || !raw.device_mid || raw.device_mid.length > 256 || /[\u0000-\u001f\u007f]/.test(raw.device_mid)) fail('ZCODE_LEGACY_CREDENTIAL_INCOMPLETE')
  if (raw.bigmodel_access_token && raw.zai_access_token && !['zai', 'bigmodel'].includes(raw.provider)) fail('ZCODE_LEGACY_PROVIDER_REVIEW_REQUIRED')
  const provider = raw.provider === 'bigmodel' || raw.bigmodel_access_token && !raw.zai_access_token ? 'bigmodel' : 'zai'
  const value = { token: token(raw.zcode_jwt), deviceMid: raw.device_mid, provider }
  const methodId = 'token-import'
  if (!authMethods.some(row => row.id === methodId)) fail('ZCODE_LEGACY_METHOD_UNAVAILABLE')
  const stable = typeof raw.user_id === 'string' && raw.user_id ? raw.user_id : raw.zcode_jwt
  return { kind: 'auth-input', value, methodId, identity: sha256(JSON.stringify(['zcode', stable])), identityKind: stable === raw.zcode_jwt ? 'credential' : 'account' }
}
