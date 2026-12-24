import test from 'node:test'
import assert from 'node:assert/strict'
import { gunzipSync } from 'node:zlib'
import { MODELS_PATH, parseModels, responseEvents } from '../protocol.mjs'
import { createDevinHostServices } from '../host.mjs'

const accountRef = { packageId: 'devin', providerId: 'devin', accountId: 'c13-account' }
const credentialRef = { id: 'c13-cred', revision: 1 }
const uint = number => { let n = BigInt(number); const out = []; do { const b = Number(n & 127n); n >>= 7n; out.push(b | (n ? 128 : 0)) } while (n); return Buffer.from(out) }
const vint = (id, n) => Buffer.concat([uint(id * 8), uint(n)])
const blob = (id, value) => { const bytes = typeof value === 'string' ? Buffer.from(value) : value; return Buffer.concat([uint(id * 8 + 2), uint(bytes.length), bytes]) }
const message = (...parts) => Buffer.concat(parts)
const frame = (payload, flags = 0) => { const b = flags & 1 ? gunzipSync(payload) : payload; const size = Buffer.alloc(5); size[0] = flags; size.writeUInt32BE(b.length, 1); return Buffer.concat([size, b]) }
const end = (value = {}) => frame(Buffer.from(JSON.stringify(value)), 2)
const chunks = async function* (bytes, size = 5) { for (let i = 0; i < bytes.length; i += size) yield bytes.subarray(i, i + size) }
const collect = async iterable => { const out = []; for await (const item of iterable) out.push(item); return out }
const config = (id, disabled = false) => blob(1, message(blob(1, 'Fixture ' + id), blob(22, id), blob(23, message(vint(4, 262144), vint(13, 65536), blob(23, 'swe-2-1'))), vint(24, 4), ...(disabled ? [vint(4, 1), blob(33, 'Upgrade to Pro to access this model')] : [])))

test('a model the account\'s plan does not serve is not offered, and an all-disabled reply is a list of none (magpie devin 0.1.57)', () => {
  const served = parseModels(message(config('swe-2-flash-medium'), config('swe-2-1-high', true)), accountRef, 1000)
  assert.deepEqual(served.map(m => m.id), ['devin/swe-2-flash-medium'])
  // every config disabled: an empty list, not an unread catalog
  assert.deepEqual(parseModels(message(config('swe-2-flash-medium', true), config('swe-2-1-high', true)), accountRef, 1000), [])
  // no config at all is still an unread reply
  assert.throws(() => parseModels(new Uint8Array(), accountRef, 1000), { code: 'DEVIN_EMPTY_MODEL_CATALOG' })
})

test('a clean Connect end with no token count after content is a reply broken off (magpie devin 0.1.55)', async () => {
  const noCount = message(frame(blob(3, 'cut mid sentence')), end())
  await assert.rejects(collect(responseEvents(chunks(noCount))), error => error.code === 'DEVIN_STREAM_TRUNCATED' && error.status === 502)
  // a counted reply finishes as before
  const counted = message(frame(blob(3, 'whole reply')), frame(blob(7, message(vint(2, 11), vint(3, 5)))), end())
  const events = await collect(responseEvents(chunks(counted)))
  assert.deepEqual(events.find(row => row.type === 'tokens').tokens, { input: 11, output: 5, cacheWrite: 0, cacheRead: 0 })
  assert.equal(events.at(-1).type, 'finish')
})

test('an upstream call id longer than 64 characters reaches the client bounded (magpie devin 0.1.54)', async t => {
  const longId = 'call_' + 'a'.repeat(40) + '#' + 'b'.repeat(32)
  const reply = message(frame(blob(6, message(blob(1, longId), blob(2, 'lookup'), blob(3, '{}')))), frame(blob(7, message(vint(2, 11), vint(3, 5)))), end())
  const host = createDevinHostServices({ authPorts: {
    async withCredential(_ref, operation, options) { return operation({ credential: { secrets: { sessionToken: 'cog_fixture' } }, signal: options.signal }) },
    async bootstrapJson() { return {} }, async prepareLoopback() { return { navigateUri: 'http://127.0.0.1:23456/callback' } }, async authorizeLoopback(input) { return { state: input.expectedState, code: 'code' } },
  }, clock: () => 1000 })
  t.after(() => host.close())
  const modelsBody = config('swe-2-1-medium')
  const context = { accountRef, credentialRef, expectedRevision: 1, artifactDigest: 'a'.repeat(64), transport: {
    async requestStream(plan) { return { body: chunks(plan.url.endsWith(MODELS_PATH) ? modelsBody : reply), completion: Promise.resolve(), async cancel() {} } },
  } }
  const request = { requestId: 'c13-request', accountRef, kind: 'chat', modelId: 'devin/swe-2-1-medium', input: { messages: [{ role: 'user', content: 'hello' }] }, extensions: { ofmCredentialRef: credentialRef } }
  const events = []
  for await (const event of host.services.execute(request, context)) events.push(event)
  const call = events.find(event => event.type === 'tool-call' && event.payload.name)
  assert.ok(call)
  assert.ok(call.payload.id.length <= 64, 'call id must fit 64 characters')
  assert.match(call.payload.id, /^dh_[0-9a-f]{40}$/)
  // the same upstream id always maps to the same client id
  const again = []
  for await (const event of host.services.execute(request, context)) again.push(event)
  assert.equal(again.find(event => event.type === 'tool-call' && event.payload.name).payload.id, call.payload.id)
})
