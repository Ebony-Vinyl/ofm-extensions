import test from 'node:test'
import assert from 'node:assert/strict'
import { CONTRACT, createPowerContextHandlers } from '../protocol.mjs'

const prepared = content => ({ schema: 'powercontext.prepared-context.v1', status: 'ready', content, content_bytes: Buffer.byteLength(content) })
const event = (type, payload, extra = {}) => ({ eventId: `event-${type}`, sessionId: 'session-a', type, occurredAt: '2026-11-28T00:00:00.000Z', payload, ...extra })

test('messages hook resolves a scope, prepares context and preserves non-user entries', async () => {
  const seen = []
  const handlers = createPowerContextHandlers({ config: { serverUrl: 'https://memory.example', scopeId: 'scope-fixed' }, origin: 'local', service: {
    contract: CONTRACT,
    async request(request) {
      seen.push(request)
      if (request.url.endsWith('/v1/scope-bindings/resolve')) return { status: 200, body: { scope_id: 'scope-fixed' } }
      if (request.url.endsWith('/v1/context/prepare')) return { status: 200, body: prepared('remembered fact') }
      if (request.url.endsWith('/v1/handoff/hint')) return { status: 404, body: {} }
      throw new Error('unexpected endpoint')
    },
  } })
  const input = [{ role: 'user', content: 'question' }, { role: 'assistant', content: 'earlier' }, { role: 'user', content: 'current question' }]
  const result = await handlers.recall.handle(event('messages', input, { turnId: 'turn-a' }), { signal: new AbortController().signal })
  assert.equal(result.payload[0], input[0])
  assert.equal(result.payload[1], input[1])
  assert.match(result.payload[2].content, /remembered fact/)
  assert.equal(seen.filter(request => request.url.endsWith('/v1/context/prepare')).length, 1)
  assert.equal(seen.some(request => JSON.stringify(request).includes('session-a')), false)
})

test('unknown origins and missing host service ports fail open without network calls', async () => {
  let calls = 0
  const service = { contract: CONTRACT, async request() { calls++; throw new Error('should not run') } }
  const blocked = createPowerContextHandlers({ config: { serverUrl: 'https://memory.example' }, origin: 'unknown', service })
  const input = [{ role: 'user', content: 'question' }]
  assert.deepEqual((await blocked.recall.handle(event('messages', input))).payload, input)
  assert.equal(calls, 0)
  const noPort = createPowerContextHandlers({ config: { serverUrl: 'https://memory.example' }, origin: 'local' })
  assert.deepEqual((await noPort.recall.handle(event('messages', input))).payload, input)
})

test('explicit cancellation propagates while remote protocol errors keep inference unchanged', async () => {
  const controller = new AbortController()
  const cancelled = createPowerContextHandlers({ config: { serverUrl: 'https://memory.example' }, origin: 'local', service: { contract: CONTRACT, async request() { controller.abort(); return { status: 200, body: { scope_id: 'scope-a' } } } } })
  await assert.rejects(cancelled.recall.handle(event('messages', [{ role: 'user', content: 'question' }]), { signal: controller.signal }), error => error?.code === 'CANCELLED')
  const broken = createPowerContextHandlers({ config: { serverUrl: 'https://memory.example' }, origin: 'local', service: { contract: CONTRACT, async request() { return { status: 500, body: {} } } } })
  const input = [{ role: 'user', content: 'question' }]
  assert.deepEqual((await broken.recall.handle(event('messages', input), { signal: new AbortController().signal })).payload, input)
})

test('successful capture is opt-in, complete, credential screened, and session local', async () => {
  const writes = []
  const service = { contract: CONTRACT, async request(request) {
    if (request.url.endsWith('/v1/scope-bindings/resolve')) return { status: 200, body: { scope_id: 'scope-a' } }
    if (request.url.endsWith('/v1/context/prepare')) return { status: 200, body: { schema: 'powercontext.prepared-context.v1', status: 'empty', content: null, content_bytes: 0 } }
    if (request.url.endsWith('/v1/sources/content')) { writes.push(request.body); return { status: 201, body: { source_id: request.body.source_id } } }
    if (request.url.endsWith('/v1/handoff/hint')) return { status: 404, body: {} }
    throw new Error('unexpected endpoint')
  } }
  const handlers = createPowerContextHandlers({ config: { serverUrl: 'https://memory.example', scopeId: 'scope-a', capture: true }, origin: 'local', service })
  await handlers['capture-messages'].handle(event('messages', [{ role: 'user', content: 'question' }], { turnId: 'turn-a' }))
  await handlers['capture-response'].handle(event('response', { message: { role: 'assistant', content: 'answer' }, toolCalls: [] }, { turnId: 'turn-a' }))
  await handlers['capture-turn-end'].handle(event('turn-end', { state: 'succeeded' }, { turnId: 'turn-a' }))
  assert.equal(writes.length, 1)
  assert.match(writes[0].content, /question[\s\S]*answer/)
  assert.equal(writes[0].metadata.origin, 'ofm')

  await handlers['capture-messages'].handle(event('messages', [{ role: 'user', content: 'authorization: Bearer abcdefghijklmnop' }], { turnId: 'turn-b' }))
  await handlers['capture-response'].handle(event('response', { message: { role: 'assistant', content: 'answer' } }, { turnId: 'turn-b' }))
  await handlers['capture-turn-end'].handle(event('turn-end', { state: 'succeeded' }, { turnId: 'turn-b' }))
  await handlers['capture-turn-end'].handle(event('turn-end', { state: 'failed' }, { turnId: 'turn-a' }))
  assert.equal(writes.length, 1)
})
