import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { assertContract } from '../../../sdk/index.mjs'
import {
  PACKAGE_ID, VERSION, hookDescriptors, normalizeOptions,
  transformWholeResponse, filterStreamEvent, createEmptyReplyHandlers,
} from '../protocol.mjs'
import { createPlugin } from '../main.mjs'
import { createEmptyReplyHostServices } from '../host.mjs'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const manifest = JSON.parse(fs.readFileSync(path.join(root, 'ofm-plugin.json'), 'utf8'))
const build = JSON.parse(fs.readFileSync(path.join(root, 'ofm-build.json'), 'utf8'))
const accountRef = { packageId: PACKAGE_ID, providerId: 'provider', accountId: 'acct-1' }
const context = (overrides = {}) => ({ hostDerived: true, protocol: 'anthropic', phase: 'response', accountRef, sessionId: 's1', requestId: 't1', ...overrides })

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
  await assert.rejects(() => createPlugin({ contract: 'ofm-native-mechanism/1', packageId: 'other', version: VERSION }), /EMPTY_REPLY_FACTORY_IDENTITY/)
  await assert.rejects(() => createPlugin({ contract: 'ofm-native-mechanism/1', packageId: PACKAGE_ID, version: '9.9.9' }), /EMPTY_REPLY_FACTORY_IDENTITY/)
  await assert.rejects(() => createPlugin({ contract: 'other-contract', packageId: PACKAGE_ID, version: VERSION }), /EMPTY_REPLY_FACTORY_IDENTITY/)
})

test('unknown configuration keys are rejected instead of silently ignored', () => {
  assert.deepEqual(normalizeOptions({}), {})
  assert.throws(() => normalizeOptions({ retries: 3 }), /EMPTY_REPLY_OPTIONS_INVALID/)
  assert.throws(() => normalizeOptions(null), /EMPTY_REPLY_OPTIONS_INVALID/)
})

test('an Anthropic end_turn message without an answer becomes a retryable error', () => {
  const empty = { type: 'message', stop_reason: 'end_turn', content: [{ type: 'thinking', thinking: 'reasoning only' }] }
  const transformed = transformWholeResponse(empty, 'messages')
  assert.equal(transformed.type, 'error')
  assert.equal(transformed.error.type, 'api_error')
  assert.match(transformed.error.message, /empty reply/)
})

test('an Anthropic message that carries text or a tool block is left untouched', () => {
  assert.equal(transformWholeResponse({ type: 'message', stop_reason: 'end_turn', content: [{ type: 'text', text: 'hi' }] }, 'messages'), undefined)
  assert.equal(transformWholeResponse({ type: 'message', stop_reason: 'tool_use', content: [{ type: 'tool_use', id: 'x' }] }, 'messages'), undefined)
  assert.equal(transformWholeResponse({ type: 'message', stop_reason: 'max_tokens', content: [] }, 'messages'), undefined)
})

test('a Responses completion without output becomes failed, an incomplete one does not', () => {
  const failed = transformWholeResponse({ status: 'completed', output: [{ type: 'reasoning', summary: [] }] }, 'openai-responses')
  assert.equal(failed.status, 'failed')
  assert.equal(failed.error.code, 'empty_reply')
  assert.equal(transformWholeResponse({ status: 'completed', output: [{ type: 'message', content: [{ type: 'output_text', text: 'ok' }] }] }, 'openai-responses'), undefined)
  assert.equal(transformWholeResponse({ status: 'incomplete', output: [] }, 'openai-responses'), undefined)
})

test('stream filtering suppresses the empty completion marker only after no answer appeared', () => {
  const emptyState = { answered: false }
  assert.equal(filterStreamEvent({ type: 'content_block_start', content_block: { type: 'thinking' } }, { protocol: 'messages' }, emptyState), undefined)
  assert.equal(filterStreamEvent({ type: 'message_delta', delta: { stop_reason: 'end_turn' } }, { protocol: 'messages' }, emptyState), null)
  assert.equal(filterStreamEvent({ type: 'message_stop' }, { protocol: 'messages' }, emptyState), null)

  const answeredState = { answered: false }
  assert.equal(filterStreamEvent({ type: 'content_block_delta', delta: { type: 'text_delta', text: 'hello' } }, { protocol: 'messages' }, answeredState), undefined)
  assert.equal(answeredState.answered, true)
  assert.equal(filterStreamEvent({ type: 'message_delta', delta: { stop_reason: 'end_turn' } }, { protocol: 'messages' }, answeredState), undefined)
  assert.equal(filterStreamEvent({ type: 'message_stop' }, { protocol: 'messages' }, answeredState), undefined)
})

test('a Responses stream that ends completed without output is suppressed, a tool delta counts as an answer', () => {
  const empty = { answered: false }
  assert.equal(filterStreamEvent({ type: 'response.completed', response: { status: 'completed', output: [] } }, { protocol: 'openai-responses' }, empty), null)
  const tool = { answered: false }
  assert.equal(filterStreamEvent({ type: 'response.function_call_arguments.delta', delta: '{}' }, { protocol: 'openai-responses' }, tool), undefined)
  assert.equal(tool.answered, true)
  assert.equal(filterStreamEvent({ type: 'response.completed', response: { status: 'completed', output: [] } }, { protocol: 'openai-responses' }, tool), undefined)
})

test('the handler returns the payload unchanged when the host did not derive the event', async () => {
  const plugin = await createPlugin({ contract: 'ofm-native-mechanism/1', packageId: PACKAGE_ID, version: VERSION })
  const payload = { response: { type: 'message', stop_reason: 'end_turn', content: [] } }
  const result = await plugin.enhancements['empty-reply'].handle({ type: 'response', payload }, { hostDerived: false })
  assert.deepEqual(result, { payload })
})

test('the handler rewrites a whole empty response and keeps the wrapper shape', async () => {
  const plugin = await createPlugin({ contract: 'ofm-native-mechanism/1', packageId: PACKAGE_ID, version: VERSION })
  const result = await plugin.enhancements['empty-reply'].handle(
    { type: 'response', payload: { response: { type: 'message', stop_reason: 'end_turn', content: [] } } },
    context(),
  )
  assert.equal(result.payload.response.type, 'error')
  assert.match(result.payload.response.error.message, /empty reply/)
})

test('an account scope mismatch is refused before any transformation', async () => {
  const plugin = await createPlugin({ contract: 'ofm-native-mechanism/1', packageId: PACKAGE_ID, version: VERSION })
  await assert.rejects(
    () => plugin.enhancements['empty-reply'].handle(
      { type: 'response', accountRef: { ...accountRef, accountId: 'other' }, payload: {} },
      context(),
    ),
    /EMPTY_REPLY_ACCOUNT_SCOPE_MISMATCH/,
  )
})

test('an aborted signal cancels the hook', async () => {
  const plugin = await createPlugin({ contract: 'ofm-native-mechanism/1', packageId: PACKAGE_ID, version: VERSION })
  const controller = new AbortController()
  controller.abort()
  await assert.rejects(
    () => plugin.enhancements['empty-reply'].handle({ type: 'response', payload: {} }, { ...context(), signal: controller.signal }),
    /CANCELLED/,
  )
})

test('a native empty finish is rejected through the host port instead of being rewritten', async () => {
  const plugin = await createPlugin({ contract: 'ofm-native-mechanism/1', packageId: PACKAGE_ID, version: VERSION })
  const rejections = []
  await assert.rejects(
    () => plugin.enhancements['empty-reply'].handle(
      { type: 'response', sessionId: 's1', payload: { executeEvent: { type: 'finish', reason: 'stop' } } },
      { ...context(), phase: 'stream', reject: payload => rejections.push(payload) },
    ),
    /EMPTY_REPLY/,
  )
  assert.equal(rejections.length, 1)
  assert.equal(rejections[0].status, 502)
})

test('a native finish that reports a token limit is a real outcome and passes through', async () => {
  const plugin = await createPlugin({ contract: 'ofm-native-mechanism/1', packageId: PACKAGE_ID, version: VERSION })
  const payload = { executeEvent: { type: 'finish', reason: 'max_tokens' } }
  const result = await plugin.enhancements['empty-reply'].handle({ type: 'response', sessionId: 's1', payload }, { ...context(), phase: 'stream' })
  assert.deepEqual(result.payload, payload)
})

test('cleanup releases stream state so the same key can be reused', async () => {
  const plugin = await createPlugin({ contract: 'ofm-native-mechanism/1', packageId: PACKAGE_ID, version: VERSION })
  const streamEvent = { type: 'response', sessionId: 's1', payload: { executeEvent: { type: 'text', payload: { text: 'hi' } } } }
  await plugin.enhancements['empty-reply'].handle(streamEvent, { ...context(), phase: 'stream' })
  await plugin.enhancements['empty-reply'].handle({ type: 'response', payload: {} }, { ...context(), phase: 'cleanup' })
  const result = await plugin.enhancements['empty-reply'].handle(streamEvent, { ...context(), phase: 'stream' })
  assert.deepEqual(result.payload, streamEvent.payload)
})

test('the host service requires configuration and refuses use after close', async () => {
  assert.throws(() => createEmptyReplyHostServices({}), /EMPTY_REPLY_CONFIGURATION_REQUIRED/)
  const host = createEmptyReplyHostServices({ configuration: {} })
  assert.equal(host.integrationStatus.realUpstream, 'NOT_RUN')
  assert.equal(host.integrationStatus.productionRegistration, 'NOT_CONNECTED')
  assert.equal(host.adapter, null)
  assert.deepEqual(host.credentialBindings, [])
  await host.close()
  await assert.rejects(() => host.services.hooks.handle({ type: 'response', payload: {} }, context()), /EMPTY_REPLY_HOST_CLOSED/)
})

test('the package declares no provider, model, network or credential surface', () => {
  assert.equal(manifest.contributes.providers, undefined)
  assert.deepEqual(manifest.requires, [])
  assert.deepEqual(manifest.runtimeDependencies, [])
  assert.deepEqual(manifest.config, [])
  assert.equal(manifest.extensions.acceptance.realUpstream, 'NOT_RUN')
})
