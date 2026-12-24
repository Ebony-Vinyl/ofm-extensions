import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { itemIDs, rewriteResponses } from '../protocol.mjs'
import { createGrokHostServices } from '../host.mjs'

// C13 parity with Magpie grok 0.2.16 (plugins#2150): a replayed
// custom_tool_call or tool search item without an id gets one from call_id.

test('C13 grok 0.2.16: replayed custom_tool_call and tool search items without an id get one from call_id', () => {
  const out = rewriteResponses({ input: [
    { type: 'custom_tool_call', call_id: 'call_abc123', name: 'apply_patch' },
    { type: 'function_call', call_id: 'call_1', name: 'f' },
    { type: 'tool_search_call', call_id: 'call_s1', arguments: '{}' },
    { type: 'tool_search_output', call_id: 'call_s1', output: 'x' },
    { type: 'custom_tool_call', id: 'kept', call_id: 'call_z' },
  ] })
  assert.equal(out.input[0].id, 'ctc_abc123')
  assert.equal(out.input[0].call_id, 'call_abc123')
  assert.equal(out.input[1].id, undefined)
  assert.equal(out.input[2].id, 'tsc_s1')
  assert.equal(out.input[3].id, 'tso_s1')
  assert.equal(out.input[4].id, 'kept')
})

test('C13 grok 0.2.16: an unusable or duplicate call_id gives a hash id instead and stays unique in the request', () => {
  const items = [
    { type: 'custom_tool_call', call_id: 'bad call!', name: 'apply_patch' },
    { type: 'custom_tool_call', call_id: 'call_abc', name: 'first' },
    { type: 'custom_tool_call', call_id: 'call_abc', name: 'second' },
    { type: 'custom_tool_call', id: 'ctc_fixed', call_id: 'call_fixed' },
    { type: 'custom_tool_call', call_id: 'call_fixed', name: 'collides' },
  ]
  const hash = (text) => createHash('sha256').update(text).digest('hex')
  assert.equal(itemIDs(items, hash), true)
  const bad = 'ctc_' + hash('custom_tool_call\0bad call!').slice(0, 24)
  const dup = 'ctc_' + hash('custom_tool_call\0call_abc').slice(0, 24)
  const collided = 'ctc_' + hash('custom_tool_call\0call_fixed').slice(0, 24)
  assert.equal(items[0].id, bad)
  assert.equal(items[1].id, 'ctc_abc')
  assert.equal(items[2].id, dup)
  assert.equal(items[3].id, 'ctc_fixed')
  assert.notEqual(items[2].id, items[0].id)
  assert.notEqual(items[4].id, 'ctc_fixed')
  assert.equal(items[4].id, collided)
  const ids = items.map((item) => item.id)
  assert.equal(new Set(ids).size, ids.length)
})

test('C13 grok 0.2.16: host signing gives the missing ids with the sha256 digest', async t => {
  const host = createGrokHostServices(); t.after(() => host.close())
  const draft = { url: 'https://cli-chat-proxy.grok.com/v1/responses', method: 'POST', headers: {}, body: Buffer.from(JSON.stringify({
    model: 'grok-model',
    input: [
      { type: 'custom_tool_call', call_id: 'call_abc123', name: 'apply_patch' },
      { type: 'tool_search_output', call_id: 'bad call!', output: 'x' },
    ],
  })) }
  const signed = await host.signers['grok-cli'](draft, { credential: { secrets: { accessToken: 'fixture-access' } }, accountRef: { packageId: 'grok', providerId: 'grok', accountId: 'fixture' } })
  const input = JSON.parse(signed.body).input
  assert.equal(input[0].id, 'ctc_abc123')
  assert.match(input[1].id, /^tso_[0-9a-f]{24}$/)
})
