import test from 'node:test'
import assert from 'node:assert/strict'
import { createCursorHostServices } from '../host.mjs'

const accountRef = { packageId: 'cursor', providerId: 'cursor', accountId: 'c13-account' }
const credentialRef = { id: 'c13-cred', revision: 1 }
const picker = { models: [{ name: 'model-a', clientDisplayName: 'Model A', supportsAgent: true, contextTokenLimit: 128000 }, { name: 'model-b', clientDisplayName: 'Model B', supportsAgent: true, contextTokenLimit: 128000 }] }
const autoPicker = { models: [{ name: 'auto-smart', clientDisplayName: 'Auto', supportsAgent: true, contextTokenLimit: 128000 }] }
const usable = { models: [{ modelId: 'model-a' }, { modelId: 'model-b' }] }
const catalog = { models: [{ name: 'model-c', supportsAgent: true }] }

function setup(t, respond) {
  let at = 1900000000000
  const calls = []
  const host = createCursorHostServices({ clock: () => at })
  t.after(() => host.close())
  const context = { accountRef, providerId: 'cursor', credentialRef, expectedRevision: 1, artifactDigest: 'a'.repeat(64), transport: { async requestJson(plan) { calls.push(plan.url); return respond(plan.url) } } }
  const list = (fresh = false) => host.services.read.methods[fresh ? 'models.refresh' : 'models.list']({ accountRef }, context)
  return { host, calls, list, advance: ms => { at += ms } }
}

test('a secondary RPC failure never silently degrades the model list (magpie cursor 0.2.85)', async t => {
  let failUsable = false, pickerNow = picker
  const { calls, list, advance } = setup(t, url => {
    if (url.endsWith('/GetUsableModels')) { if (failUsable) throw new Error('timeout'); return usable }
    if (url.endsWith('/AvailableModels')) return pickerNow
    return {}
  })
  const full = await list()
  assert.deepEqual(full.map(m => m.id).sort(), ['model-a', 'model-b'])
  // once a fuller list is cached, a degraded read that would drop models fails instead
  failUsable = true; pickerNow = autoPicker
  await assert.rejects(list(true), { code: 'CURSOR_MODELS_DEGRADED' })
  // the earlier fuller list is kept on the cache
  advance(1000)
  assert.deepEqual((await list()).map(m => m.id).sort(), ['model-a', 'model-b'])
})

test('a fresh start left with only Auto entries when a secondary RPC failed is refused, and partial lists are not pinned', async t => {
  let failUsable = true, pickerNow = autoPicker
  const { calls, list } = setup(t, url => {
    if (url.endsWith('/GetUsableModels')) { if (failUsable) throw new Error('timeout'); return usable }
    if (url.endsWith('/AvailableModels')) return pickerNow
    return {}
  })
  await assert.rejects(list(), { code: 'CURSOR_MODELS_DEGRADED' })
  // a partial read that does not shrink the list is returned but not pinned for ten minutes
  pickerNow = picker
  const partial = await list()
  assert.deepEqual(partial.map(m => m.id).sort(), ['model-a', 'model-b'])
  const asked = calls.length
  failUsable = false
  const full = await list()
  assert.equal(calls.length > asked, true)
  assert.deepEqual(full.map(m => m.id).sort(), ['model-a', 'model-b'])
})

test('a manual refresh bypasses the cached list and a complete read is cached', async t => {
  const { calls, list } = setup(t, url => {
    if (url.endsWith('/GetUsableModels')) return usable
    if (url.endsWith('/AvailableModels')) return picker
    return {}
  })
  await list()
  const asked = calls.length
  await list()
  assert.equal(calls.length, asked)
  await list(true)
  assert.equal(calls.length > asked, true)
})
