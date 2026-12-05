import { createHash, randomUUID } from 'node:crypto'
import os from 'node:os'
import { generateRuntimeAuthFields } from './wasm.mjs'
import { COSY_VERSION, fail } from './protocol.mjs'

const ALPHABET = '_doRTgHZBKcGVjlvpC,@aFSx#DPuNJme&i*MzLOEn)sUrthbf%Y^w.(kIQyXqWA!'
const swap = value => { const n = Math.floor(value.length / 3); return n ? value.slice(-n) + value.slice(n, -n) + value.slice(0, n) : value }
export function encodeBody(value) {
  const standard = Buffer.from(value, 'utf8').toString('base64'), ordinary = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'
  return swap([...standard].map(c => c === '=' ? '$' : ALPHABET[ordinary.indexOf(c)]).join(''))
}
export function decodeBody(value) {
  const ordinary = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'
  const encoded = [...swap(value)].map(c => { if (c === '$') return '='; const i = ALPHABET.indexOf(c); if (i < 0) fail('QODER_INVALID_CODEC'); return ordinary[i] }).join('')
  return Buffer.from(encoded, 'base64').toString('utf8')
}
/** The retained binary supplies the account envelope; signing stays host-private. */
export async function signCosy(draft, { credential, accountRef, signal }, site, now) {
  if (signal?.aborted) fail('QODER_CANCELLED')
  let secrets = credential?.secrets
  if (secrets?.accountData) { try { secrets = { ...JSON.parse(secrets.accountData), ...secrets } } catch { fail('QODER_CREDENTIAL_FIELDS_REQUIRED') } }
  if (!secrets || secrets.providerId !== accountRef.providerId || !secrets.userId || !secrets.accessToken || !secrets.machineId) fail('QODER_CREDENTIAL_FIELDS_REQUIRED')
  const fields = await generateRuntimeAuthFields({ uid: secrets.userId, securityOauthToken: secrets.accessToken, organizationId: secrets.organizationId ?? '' })
  if (signal?.aborted) fail('QODER_CANCELLED')
  const body = draft.body ? encodeBody(Buffer.from(draft.body).toString('utf8')) : ''
  const version = site.cosyVersion ?? COSY_VERSION, timestamp = Math.floor(now / 1000)
  const payload = Buffer.from(JSON.stringify({ version: 'v1', requestId: randomUUID(), info: fields.encrypt_user_info, cosyVersion: version, ideVersion: '' })).toString('base64')
  const path = new URL(draft.url).pathname.replace(/^\/algo(?=\/)/, '')
  const signature = createHash('md5').update([payload, fields.key, String(timestamp), body, path].join('\n')).digest('hex')
  const arch = ({ x64: 'x86_64', arm64: 'aarch64' })[os.arch()] ?? os.arch()
  const headers = { ...draft.headers, accept: body ? 'text/event-stream' : 'application/json', 'accept-encoding': 'identity', 'content-type': 'application/json', authorization: `Bearer COSY.${payload}.${signature}`, 'cosy-business-product': site.businessProduct ?? 'app', 'cosy-business-type': 'agent', 'cosy-clienttype': site.clientType ?? '10', 'cosy-data-policy': 'disagree', 'cosy-date': String(timestamp), 'cosy-key': fields.key, 'cosy-machineid': secrets.machineId, 'cosy-machineos': `${arch}_${os.platform()}`, 'cosy-scene': site.scene ?? 'app', 'cosy-user': secrets.userId, 'cosy-version': version, 'login-version': 'v2' }
  if (body) { headers['cache-control'] = 'no-cache'; headers['cosy-machinehostname'] = os.hostname().replace(/[^\x21-\x7e]/g, '-').slice(0, 128); if (secrets.machineToken) headers['cosy-machinetoken'] = secrets.machineToken; if (secrets.machineType) headers['cosy-machinetype'] = secrets.machineType }
  else { headers['cosy-clientip'] = secrets.machineId; headers['cosy-machinetoken'] = secrets.machineId; headers['cosy-machinetype'] = '5' }
  return { ...draft, headers, ...(draft.body ? { body: Buffer.from(body) } : {}) }
}
