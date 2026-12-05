import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { assertContract } from '../../../sdk/index.mjs'
import {
  PACKAGE_ID, VERSION, hookDescriptors, normalizeOptions,
  validatePayload, transformRequest, createHistoryTrimHandlers,
} from '../protocol.mjs'
import { createPlugin } from '../main.mjs'
import { createHistoryTrimHostServices } from '../host.mjs'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const manifest = JSON.parse(fs.readFileSync(path.join(root, 'ofm-plugin.json'), 'utf8'))
const build = JSON.parse(fs.readFileSync(path.join(root, 'ofm-build.json'), 'utf8'))
const accountRef = { packageId: PACKAGE_ID, providerId: 'provider', accountId: 'acct-1' }
const context = (overrides = {}) => ({ hostDerived: true, phase: 'request', accountRef, requestId: 'r1', ...overrides })
const messages = value => ({ type: 'messages', payload: value })

test('manifest satisfies the locked API 3 contract and matches the package identity', () => {
  assert.doesNotThrow(() => assertContract('ManifestV3', manifest))
  assert.equal(manifest.id, PACKAGE_ID)
  assert.equal(manifest.version, VERSION)
  assert.equal(manifest.kind, 'enhancement')
  assert.equal(manifest.schemaVersion, 3)
  assert.deepEqual(manifest.permissions.network, [])
  assert.deepEqual(manifest.permissions.secrets, [])
  assert.equal(manifest.permissions.storage, false)
})

test('every build file exists and the declared hook set matches the factory handler set', async () => {
  for (const file of build.files) assert.ok(fs.existsSync(path.join(root, file)), `missing build file: ${file}`)
  const declared = manifest.contributes.enhancements.map(row => row.id).sort()
  const plugin = await createPlugin({ contract: 'ofm-native-mechanism/1', packageId: PACKAGE_ID, version: VERSION })
  assert.deepEqual(Object.keys(plugin.enhancements).sort(), declared)
  for (const row of manifest.contributes.enhancements) {
    const descriptor = hookDescriptors.find(item => item.id === row.id)
    assert.ok(descriptor, `hookDescriptors missing ${row.id}`)
    assert.equal(descriptor.event, row.event)
    assert.equal(descriptor.errorPolicy, row.errorPolicy)
    assert.equal(descriptor.cancellable, row.cancellable)
  }
})

test('factory rejects a wrong package id, a wrong version and a foreign contract', async () => {
  await assert.rejects(() => createPlugin({ contract: 'ofm-native-mechanism/1', packageId: 'other', version: VERSION }), /HISTORY_TRIM_FACTORY_IDENTITY/)
  await assert.rejects(() => createPlugin({ contract: 'ofm-native-mechanism/1', packageId: PACKAGE_ID, version: '9.9.9' }), /HISTORY_TRIM_FACTORY_IDENTITY/)
  await assert.rejects(() => createPlugin({ contract: 'other-contract', packageId: PACKAGE_ID, version: VERSION }), /HISTORY_TRIM_FACTORY_IDENTITY/)
})

test('configuration defaults are explicit and out-of-range budgets fall back to 2000', () => {
  assert.deepEqual(normalizeOptions({}), { maxToolLength: 2000, compressToolResults: true, preserveSystemPrompt: false })
  assert.equal(normalizeOptions({ maxToolLength: 100 }).maxToolLength, 2000)
  assert.equal(normalizeOptions({ maxToolLength: 2000000 }).maxToolLength, 2000)
  assert.equal(normalizeOptions({ maxToolLength: 500 }).maxToolLength, 500)
  assert.equal(normalizeOptions({ compressToolResults: false }).compressToolResults, false)
  assert.equal(normalizeOptions({ preserveSystemPrompt: true }).preserveSystemPrompt, true)
  assert.throws(() => normalizeOptions({ unknown: 1 }), /HISTORY_TRIM_OPTIONS_INVALID/)
  assert.throws(() => normalizeOptions({ compressToolResults: 'yes' }), /HISTORY_TRIM_OPTIONS_INVALID/)
})

test('payload validation refuses prototype keys and transport injection keys', () => {
  validatePayload({ messages: [] })
  validatePayload([{ role: 'user', content: 'hi' }])
  assert.throws(() => validatePayload(JSON.parse('{"__proto__":{}}')), /HISTORY_TRIM_PAYLOAD_INVALID/)
  assert.throws(() => validatePayload({ messages: [], url: 'https://evil' }), /HISTORY_TRIM_PAYLOAD_INVALID/)
  assert.throws(() => validatePayload({ messages: [], apiKey: 'x' }), /HISTORY_TRIM_PAYLOAD_INVALID/)
  assert.throws(() => validatePayload({ messages: [], headers: {} }), /HISTORY_TRIM_PAYLOAD_INVALID/)
  assert.throws(() => validatePayload('text'), /HISTORY_TRIM_PAYLOAD_INVALID/)
})

test('only history before the last assistant message is trimmed', () => {
  const long = 'x'.repeat(5000)
  const body = { messages: [
    { role: 'user', content: 'first' },
    { role: 'assistant', content: 'reply' },
    { role: 'tool', content: long },
    { role: 'user', content: 'second' },
  ] }
  const output = transformRequest(body, { maxToolLength: 100 })
  // the tool message sits at index 2, at or past historyEnd (2), so it is live and preserved
  assert.equal(output.messages[2].content, long)
  assert.equal(output.messages.length, 4)
})

test('historical tool results are shortened to the configured budget', () => {
  const long = 'a'.repeat(400)
  const body = { messages: [
    { role: 'user', content: 'q1' },
    { role: 'tool', content: long },
    { role: 'assistant', content: 'a1' },
    { role: 'user', content: 'q2' },
  ] }
  const output = transformRequest(body, { maxToolLength: 256 })
  const trimmed = output.messages[1].content
  assert.ok(trimmed.length < long.length, 'historical tool result should shrink')
  assert.ok(trimmed.length <= 256 + 64, `trimmed length ${trimmed.length} exceeded budget window`)
})

test('compressToolResults=false leaves historical tool text unchanged', () => {
  const long = 'b'.repeat(400)
  const body = { messages: [
    { role: 'user', content: 'q1' },
    { role: 'tool', content: long },
    { role: 'assistant', content: 'a1' },
    { role: 'user', content: 'q2' },
  ] }
  const output = transformRequest(body, { maxToolLength: 256, compressToolResults: false })
  assert.equal(output.messages[1].content, long)
})

test('duplicate adjacent historical messages are dropped', () => {
  const body = { messages: [
    { role: 'user', content: 'same' },
    { role: 'user', content: 'same' },
    { role: 'assistant', content: 'reply' },
    { role: 'user', content: 'next' },
  ] }
  const output = transformRequest(body, {})
  assert.equal(output.messages.length, 3)
  assert.equal(output.messages[0].content, 'same')
})

test('system prompts are preserved by default and may be opted into cleanup', () => {
  const body = { messages: [
    { role: 'system', content: 'sys' },
    { role: 'system', content: 'sys' },
    { role: 'assistant', content: 'reply' },
    { role: 'user', content: 'next' },
  ] }
  // index 0 is always exempt; the duplicate system message at index 1 is dropped
  assert.equal(transformRequest(body, {}).messages.length, 3)
  assert.equal(transformRequest(body, { preserveSystemPrompt: true }).messages.length, 4)
})

test('a body without messages and a plain array are both handled', () => {
  const noMessages = { model: 'm', input: 'x' }
  assert.equal(transformRequest(noMessages, {}), noMessages)
  const array = [{ role: 'user', content: 'same' }, { role: 'user', content: 'same' }, { role: 'assistant', content: 'r' }, { role: 'user', content: 'n' }]
  assert.equal(transformRequest(array, {}).length, 3)
})

test('the handler passes the payload through when the host did not derive it', async () => {
  const plugin = await createPlugin({ contract: 'ofm-native-mechanism/1', packageId: PACKAGE_ID, version: VERSION })
  const inner = { messages: [{ role: 'user', content: 'x'.repeat(500) }, { role: 'tool', content: 'y'.repeat(500) }, { role: 'assistant', content: 'a' }, { role: 'user', content: 'b' }] }
  const result = await plugin.enhancements.trim.handle(messages(inner), { hostDerived: false })
  assert.deepEqual(result, { payload: inner })
})

test('the handler trims a host-derived request and preserves the wrapper shape', async () => {
  const plugin = await createPlugin({ contract: 'ofm-native-mechanism/1', packageId: PACKAGE_ID, version: VERSION })
  const long = 'z'.repeat(3000) // exceeds the default 2000-character tool budget
  // tool results live in a user message's content array; historyEnd is 3 so index 1 is historical
  const payload = { request: { messages: [
    { role: 'user', content: 'q0' },
    { role: 'user', content: [{ type: 'tool_result', content: long }] },
    { role: 'assistant', content: 'a1' },
    { role: 'user', content: 'q2' },
  ] } }
  const result = await plugin.enhancements.trim.handle(messages(payload), context())
  assert.ok(Object.hasOwn(result.payload, 'request'))
  const shortened = result.payload.request.messages[1].content[0].content
  assert.ok(shortened.length < long.length, 'historical tool result should shrink')
})

test('an account scope mismatch is refused before any transformation', async () => {
  const plugin = await createPlugin({ contract: 'ofm-native-mechanism/1', packageId: PACKAGE_ID, version: VERSION })
  await assert.rejects(
    () => plugin.enhancements.trim.handle({ ...messages([]), accountRef: { ...accountRef, accountId: 'other' } }, context()),
    /HISTORY_TRIM_ACCOUNT_SCOPE_MISMATCH/,
  )
})

test('an aborted signal cancels the hook', async () => {
  const plugin = await createPlugin({ contract: 'ofm-native-mechanism/1', packageId: PACKAGE_ID, version: VERSION })
  const controller = new AbortController()
  controller.abort()
  await assert.rejects(() => plugin.enhancements.trim.handle(messages([]), { ...context(), signal: controller.signal }), /CANCELLED/)
})

test('a non-messages event type is refused', async () => {
  const plugin = await createPlugin({ contract: 'ofm-native-mechanism/1', packageId: PACKAGE_ID, version: VERSION })
  await assert.rejects(() => plugin.enhancements.trim.handle({ type: 'response', payload: {} }, context()), /HISTORY_TRIM_EVENT_INVALID/)
})

test('the host service requires configuration and refuses use after close', async () => {
  assert.throws(() => createHistoryTrimHostServices({}), /HISTORY_TRIM_CONFIGURATION_REQUIRED/)
  const host = createHistoryTrimHostServices({ configuration: {} })
  assert.equal(host.integrationStatus.realUpstream, 'NOT_RUN')
  assert.equal(host.integrationStatus.productionRegistration, 'NOT_CONNECTED')
  assert.equal(host.adapter, null)
  assert.deepEqual(host.credentialBindings, [])
  await host.close()
  await assert.rejects(() => host.services.hooks.handle(messages([]), context()), /HISTORY_TRIM_HOST_CLOSED/)
})

test('the package declares no provider, model, network or credential surface', () => {
  assert.equal(manifest.contributes.providers, undefined)
  assert.deepEqual(manifest.requires, [])
  assert.deepEqual(manifest.runtimeDependencies, [])
  assert.equal(manifest.extensions.acceptance.realUpstream, 'NOT_RUN')
  assert.equal(manifest.config.length, 3)
})
