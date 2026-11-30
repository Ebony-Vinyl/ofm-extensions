import test from 'node:test'
import assert from 'node:assert/strict'
import {
  CHAT_ORIGIN, CHAT_PATH, PACKAGE_ID, classifyChatFailure, isModelAvailable,
  modelWireId, normalizeChatBody, parseModels, prepareChat, unknownUsage,
} from '../protocol.mjs'
import { normalizeModels } from '../../../../dsh-our-free-model/src/plugin-platform/adapters/models.mjs'

const accountRef = { packageId: 'gumloop', providerId: 'gumloop', accountId: 'account-1' }
const catalog = options => ({ model_groups: [{ groupLabel: 'Chat', options }] })
const model = (value, overrides = {}) => ({
  value, label: value, status: 'active', metadata: { capabilities: ['functions'], context_window: 131072 }, ...overrides,
})

test('dynamic model parsing includes only active tool-capable chat entries and preserves unknown limits', () => {
  const rows = parseModels(catalog([
    model('claude-sonnet-5'),
    model('gemini-4-argon', { metadata: { capabilities: ['functions', 'vision'], short_context_window: 32768, context_window: 1000000 } }),
    model('hidden', { restricted: true }),
    model('image-only', { is_image_generation: true }),
    model('no-tools', { metadata: { capabilities: ['vision'] } }),
    model('minimax-m3'),
    model('gumloop-chew'),
    model('claude-sonnet-5'),
  ]), accountRef, normalizeModels)
  assert.equal(rows.length, 2)
  assert.equal(rows[0].id, 'gumloop/claude-sonnet-5')
  assert.equal(rows[0].contextWindow, 131072)
  assert.equal(rows[0].maxOutput, null)
  assert.deepEqual(rows[0].inputModalities, ['text'])
  assert.equal(rows[0].tools, true)
  assert.equal(rows[1].contextWindow, 32768)
  assert.deepEqual(rows[1].inputModalities, ['text', 'image'])
})

test('mixed Gumloop catalog skips a row whose final package model ID exceeds 256 characters', () => {
  const rows = parseModels(catalog([model('glm-5.3'), model('g'.repeat(256))]), accountRef, normalizeModels)
  assert.deepEqual(rows.map(row => [row.id, row.upstreamId]), [['gumloop/glm-5.3', 'glm-5.3']])
})

test('model routes use the frozen known alias and exclude the observed broken route', () => {
  assert.equal(modelWireId('glm-5.3'), 'accounts/fireworks/models/glm-5p3')
  assert.equal(modelWireId('future-model'), 'future-model')
  assert.equal(isModelAvailable('minimax-m3'), false)
  assert.throws(() => parseModels(catalog([model('only-restricted', { restricted: true })]), accountRef, normalizeModels), { code: 'GUMLOOP_NO_USABLE_MODELS' })
})

test('chat normalization maps token/reasoning fields and requests streamed usage', () => {
  const body = normalizeChatBody({
    model: 'glm-5.3', messages: [{ role: 'user', content: 'hello' }], stream: true,
    stream_options: { include_obfuscation: false }, max_completion_tokens: 400, reasoning_effort: 'high',
  })
  assert.equal(body.model, 'accounts/fireworks/models/glm-5p3')
  assert.equal(body.max_tokens, 400)
  assert.equal('max_completion_tokens' in body, false)
  assert.deepEqual(body.reasoning, { effort: 'high' })
  assert.equal('reasoning_effort' in body, false)
  assert.deepEqual(body.stream_options, { include_obfuscation: false, include_usage: true })
})

test('stream fields are removed for non-streaming requests; source-specific models get a nonempty instruction', () => {
  const body = normalizeChatBody({ model: 'muse-spark-1.3', messages: [{ role: 'system', content: '  ' }, { role: 'user', content: 'hi' }], stream_options: { include_usage: true } })
  assert.equal('stream_options' in body, false)
  assert.equal(body.messages[0].content, 'You are a helpful assistant.')
  assert.equal(body.messages.some(row => (row.role === 'system' || row.role === 'developer') && !row.content.trim()), false)
  const preserved = normalizeChatBody({ model: 'minimax-m3.1-flash', messages: [{ role: 'developer', content: 'Keep this instruction' }, { role: 'user', content: 'hi' }] })
  assert.equal(preserved.messages[0].content, 'Keep this instruction')
  assert.equal(preserved.messages.filter(row => row.role === 'system' || row.role === 'developer').length, 1)
})

test('prepareChat binds the approved endpoint and credential reference without exposing secrets', () => {
  const request = prepareChat({
    requestId: 'request-1', kind: 'chat', accountRef, modelId: 'gumloop/glm-5.3',
    input: { model: 'gumloop/glm-5.3', messages: [{ role: 'user', content: 'hello' }] },
    extensions: { ofmCredentialRef: { id: 'credential-1', revision: 2 } },
  }, { accountRef, signal: new AbortController().signal })
  assert.equal(request.url, `${CHAT_ORIGIN}${CHAT_PATH}`)
  assert.equal(request.method, 'POST')
  assert.equal(request.body.model, 'accounts/fireworks/models/glm-5p3')
  assert.deepEqual(request.credentialRef, { id: 'credential-1', revision: 2 })
  assert.equal('authorization' in request.headers, false)
  assert.equal('x-auth-key' in request.headers, false)
})

test('chat preparation rejects cross-account, mismatched model and unverified input fields', () => {
  const base = {
    requestId: 'request-1', kind: 'chat', accountRef, modelId: 'glm-5.3',
    input: { model: 'glm-5.3', messages: [{ role: 'user', content: 'hello' }] },
    extensions: { ofmCredentialRef: { id: 'credential-1', revision: 2 } },
  }
  assert.throws(() => prepareChat({ ...base, accountRef: { ...accountRef, accountId: 'other' } }, { accountRef }), { code: 'GUMLOOP_ACCOUNT_SCOPE_MISMATCH' })
  assert.throws(() => prepareChat({ ...base, input: { ...base.input, model: 'different' } }, { accountRef }), { code: 'GUMLOOP_MODEL_MISMATCH' })
  assert.throws(() => normalizeChatBody({ model: 'glm-5.3', messages: [{ role: 'user', content: 'x' }], mystery: true }), { code: 'GUMLOOP_PARAMETER_UNVERIFIED' })
})

test('usage remains explicitly unknown and HTTP 402 never means Gumloop credits are exhausted', () => {
  const snapshot = unknownUsage(accountRef, 1234)
  assert.equal(snapshot.state, 'unknown')
  assert.equal(snapshot.credits, null)
  assert.equal(snapshot.calls, null)
  assert.equal(snapshot.windows[0].remaining, null)
  assert.equal(classifyChatFailure(402, { error: { code: 'credit_limit_exceeded' } }), 'GUMLOOP_CHAT_REFUSED')
  assert.equal(classifyChatFailure(403, { error: { code: 'credit_limit_exceeded' } }), 'GUMLOOP_CREDITS_EXHAUSTED')
  assert.equal(classifyChatFailure(403, { error: { code: 'other' } }), 'GUMLOOP_CHAT_REFUSED')
})
