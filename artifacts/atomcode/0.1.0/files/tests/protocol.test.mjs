import assert from 'node:assert/strict'
import test from 'node:test'
import { readFile } from 'node:fs/promises'
import {
  accountKey, atomInstant, endpointUrl, modelsFromResponse, planNeedsClaim,
  prepareChat, usageFromStatus, validateLoginUrl,
} from '../protocol.mjs'

const accountRef = { packageId: 'atomcode', providerId: 'atomcode', accountId: 'acct-1' }

test('normalizes AtomCode dates and rejects unsafe endpoint origins', () => {
  assert.equal(atomInstant('2030-01-02'), Date.parse('2030-01-02T23:59:59.999+08:00'))
  assert.equal(atomInstant(1700000000), 1700000000000)
  assert.equal(endpointUrl('https://api.gitcode.com', '/api/v5/coding-plan/status-v2'), 'https://api.gitcode.com/api/v5/coding-plan/status-v2')
  assert.throws(() => endpointUrl('https://evil.example', '/x'), /ATOMCODE_ORIGIN_DENIED/)
})

test('account scope is stable and plan claim is idempotently gated', () => {
  assert.equal(accountKey(accountRef), '["atomcode","atomcode","acct-1"]')
  assert.equal(planNeedsClaim({ codingplan_free: { plan_name: 'CodingPlan Pro', remaining_days: 2 } }, Date.now()), false)
  assert.equal(planNeedsClaim({ codingplan_free: { plan_name: 'CodingPlan Pro', remaining_days: 0 } }), true)
  assert.equal(planNeedsClaim({}), true)
})

test('model catalog filters unavailable rows and rejects conflicting duplicates', () => {
  const rows = [
    { display_model_name: 'atom-1', context_window: 8192, max_output_tokens: 1024, supports_vision: true, tool_call: true, reasoning_effort_levels: ['low', 'high', 'low'] },
    { display_model_name: 'disabled', plan_available: false },
  ]
  const models = modelsFromResponse(rows, accountRef, 1700000000000)
  assert.equal(models.length, 1)
  assert.deepEqual(models[0].inputModalities, ['text', 'image'])
  assert.deepEqual(models[0].extensions.atomcode.reasoningEffortLevels, ['low', 'high'])
  assert.throws(() => modelsFromResponse([{ display_model_name: 'x', context_window: 1 }, { display_model_name: 'x', context_window: 2 }], accountRef, 1), /ATOMCODE_CONFLICTING_MODEL_ROW/)
})

test('usage maps token windows and preserves unknown observations', () => {
  const usage = usageFromStatus({ codingplan_free: { plan_name: 'CodingPlan Lite', plan_type: 'Lite', remaining_days: 4 }, rate_limit_windows: [{ unit: 'tokens', tokens_used: 30, token_limit: 100, reset_at: '2030-01-03T00:00:00Z' }] }, accountRef, 1700000000000)
  assert.equal(usage.plan, 'CodingPlan Lite')
  assert.equal(usage.windows[0].remaining, 70)
  assert.equal(usage.windows[0].unit, 'tokens')
  assert.equal(usage.extensions.atomcode.remainingDays, 4)
  const unknown = usageFromStatus({}, accountRef, 1)
  assert.equal(unknown.windows[0].state, 'unknown')
})

test('prepareChat creates a credential-bound OpenAI request and denies origin overrides', () => {
  const prepared = prepareChat({
    kind: 'chat', requestId: 'req-1', accountRef, modelId: 'atom-1',
    input: { model: 'atom-1', messages: [{ role: 'user', content: 'hi' }], stream: true },
    extensions: { ofmCredentialRef: { id: 'cred-1', revision: 2 } },
  })
  assert.equal(prepared.transport, 'sse')
  assert.equal(prepared.body.stream_options.include_usage, true)
  assert.equal(prepared.credentialRef.revision, 2)
  assert.throws(() => prepareChat({ kind: 'chat', requestId: 'req-1', accountRef, modelId: 'atom-1', input: { model: 'atom-1', base_url: 'https://evil.example', messages: [{}] }, extensions: { ofmCredentialRef: { id: 'cred-1', revision: 1 } } }), /ATOMCODE_MODEL_ORIGIN_OVERRIDE_DENIED/)
})

test('login URL validation accepts only AtomGit HTTPS hosts', () => {
  assert.equal(validateLoginUrl('https://acs.atomgit.com/auth/login?force_login=1'), 'https://acs.atomgit.com/auth/login')
  assert.throws(() => validateLoginUrl('http://acs.atomgit.com/auth/login'), /ATOMCODE_LOGIN_URL_UNTRUSTED/)
  assert.throws(() => validateLoginUrl('https://evil.atomgit.com.evil.example/'), /ATOMCODE_LOGIN_URL_UNTRUSTED/)
})

test('package source and build metadata are present', async () => {
  const manifest = JSON.parse(await readFile(new URL('../ofm-plugin.json', import.meta.url)))
  const build = JSON.parse(await readFile(new URL('../ofm-build.json', import.meta.url)))
  assert.equal(manifest.id, 'atomcode')
  assert.equal(manifest.extensions.npmIntegrity, null)
  assert.ok(build.files.includes('LICENSE'))
  assert.ok(build.files.includes('tests/host.test.mjs'))
})
