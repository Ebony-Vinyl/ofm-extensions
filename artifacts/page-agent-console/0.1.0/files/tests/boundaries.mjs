import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const f = JSON.parse(fs.readFileSync(path.join(root, 'tests/fixtures.json'), 'utf8'))
const factory = async port => (await import('../host.mjs'))[f.factory]({ [f.port]: port, timeoutMs: 25 })
const rpc = (host, method = f.method, input = f.input) => host.services.pages.rpc({ pageId: f.pageId, method, input }, { owner: true })

test('explicit null input is invalid, not silently replaced by an empty query', async () => {
  let calls = 0
  const host = await factory({ async query() { calls++; return f.raw } })
  try { await assert.rejects(rpc(host, f.method, null), new RegExp(f.prefix + '_INPUT_INVALID')); assert.equal(calls, 0) } finally { await host.close() }
})

test('response injection and malformed UTF-8 fail closed without disclosing private fields', async () => {
  for (const raw of [{ ...f.raw, apiKey: 'private-secret' }, new Uint8Array([255, 254])]) {
    const host = await factory({ async query() { return raw } })
    try { await assert.rejects(rpc(host), { message: f.prefix + '_RESULT_INVALID' }) } finally { await host.close() }
  }
})

test('a bounded pending-call set rejects overload and cleanup releases all readers', async () => {
  const host = await factory({ query() { return new Promise(() => {}) } }), pending = []
  for (let i = 0; i < 16; i++) pending.push(assert.rejects(rpc(host), new RegExp(f.prefix + '_CLOSED')))
  await assert.rejects(rpc(host), new RegExp(f.prefix + '_BUSY'))
  await host.close(); await Promise.all(pending)
})

const protocol = await import('../protocol.mjs')
for (const sample of f.actions ?? []) {
  if (!protocol.MUTATIONS.includes(sample.method)) continue
  test('uncertain mutation is not retried or reported successful: ' + sample.method, async () => {
    let calls = 0
    const host = await factory({ async query() { return f.raw }, async [sample.portMethod]() { calls++; throw new Error('private-token') } })
    try { await assert.rejects(rpc(host, sample.method, sample.input), { message: f.prefix + '_OUTCOME_UNKNOWN' }); assert.equal(calls, 1) } finally { await host.close() }
    const absent = await factory({ async query() { return f.raw } })
    try { await assert.rejects(rpc(absent, sample.method, sample.input), { message: f.prefix + '_NOT_READY' }) } finally { await absent.close() }
  })
}
