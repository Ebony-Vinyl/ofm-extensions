import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { PACKAGE_ID, VERSION } from '../protocol.mjs'
import { createPlugin } from '../main.mjs'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

test('manifest is API 3, declares exact event handlers, and keeps conversation capture off by default', () => {
  const manifest = JSON.parse(fs.readFileSync(path.join(root, 'ofm-plugin.json'), 'utf8'))
  assert.equal(manifest.id, PACKAGE_ID)
  assert.equal(manifest.version, VERSION)
  assert.equal(manifest.schemaVersion, 3)
  assert.equal(manifest.providerApi, 3)
  assert.equal(manifest.kind, 'enhancement')
  assert.equal(manifest.config.find(field => field.key === 'capture').default, false)
  assert.deepEqual(new Set(manifest.contributes.enhancements.map(row => row.event)), new Set(['messages', 'response', 'tool-before', 'tool-after', 'turn-end', 'session-end']))
})

test('factory enforces package identity and exports every declared hook', async () => {
  await assert.rejects(createPlugin({}), /POWERCONTEXT_FACTORY_IDENTITY_MISMATCH/)
  const plugin = await createPlugin({ contract: 'ofm-native-mechanism/1', packageId: PACKAGE_ID, version: VERSION })
  assert.deepEqual(Object.keys(plugin.enhancements).sort(), ['capture-messages', 'capture-response', 'capture-session-end', 'capture-tool-after', 'capture-tool-before', 'capture-turn-end', 'recall'].sort())
})
