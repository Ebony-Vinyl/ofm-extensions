import test from 'node:test'
import assert from 'node:assert/strict'
import { assertContract } from '../../../sdk/index.mjs'
import { parseModels, prepare, selectOrigins, upstreamFailure, usageFromPages } from '../protocol.mjs'
import { createTraeHostServices } from '../host.mjs'
import { adapters } from './host-adapters.mjs'

const cn = { packageId: 'trae', providerId: 'trae-cn', accountId: 'c13-account' }
const credentialRef = { id: 'c13-credential', revision: 1 }
const origins = selectOrigins('trae-cn')

test('Trae refusals that mean "not now" carry the 429 the client reads (magpie 0.2.66)', () => {
  for (const code of [4008, 1005, 4011]) {
    const failure = upstreamFailure({ code }, { status: 200 })
    assert.equal(failure.details.status, 429)
    assert.equal(failure.details.upstreamCode, code)
  }
  const limited = upstreamFailure({ code: 4011 }, { status: 200 })
  assert.equal(limited.code, 'TRAE_RATE_LIMIT_4011')
  assert.equal(limited.retryable, true)
  // A real HTTP status still wins, and a lapsed sign-in never re-labels as a rate limit.
  assert.equal(upstreamFailure({ code: 'unused' }, { status: 503 }).details.status, 503)
  const expired = upstreamFailure({ code: 401 }, { status: 401 })
  assert.equal(expired.code, 'TRAE_AUTH_EXPIRED')
  assert.equal(expired.details.status, 401)
  // An unknown refusal stays private: no raw code leaks into a client status.
  const unknown = upstreamFailure({ code: 7777 }, { status: 200 })
  assert.equal(unknown.code, 'TRAE_UPSTREAM_7777')
  assert.equal(unknown.details.status, undefined)
})

test('a chat request names the IDE conversation beside its session (magpie 0.2.81)', () => {
  const catalog = { function_configs: [{ function: 'solo_coder', config_info_list: [{ config_name: 'conversation-model', model_detail_list: [{ model_name: 'conversation-model__dev', max_tokens: 4096 }], context_window_tokens: { dev: 128000 } }] }] }
  const model = parseModels(catalog, cn, origins, 1000)[0]
  const prepared = prepare({ requestId: 'c13-request', kind: 'chat', modelId: model.id, accountRef: cn, sessionId: 'conversation-1', input: { messages: [{ role: 'user', content: 'hello' }] }, extensions: { ofmCredentialRef: credentialRef, ofmModelMetadata: model.extensions } })
  assertContract('PreparedRequest', prepared)
  assert.equal(prepared.body.session_id, 'conversation-1')
  assert.equal(prepared.body.conversation_id, 'conversation-1')
})

test('the credits window resets at the soonest pack that still holds credits, and says what outlasts it (magpie 0.2.91)', () => {
  const now = 1_800_000_000_000
  const pages = { usage: { is_credits_billing: true, user_entitlement_pack_list: [
    { entitlement_base_info: { quota: { credits_limit: 100 }, end_time: now + 86_400_000, charge_amount: 0 }, usage: { credits_amount: 97.49 } },
    { entitlement_base_info: { quota: { credits_limit: 400 }, end_time: now + 30 * 86_400_000, charge_amount: 20 }, usage: { credits_amount: 100 } },
    // spent pack and a pack already past its end name no reset
    { entitlement_base_info: { quota: { credits_limit: 50 }, end_time: now + 3_600_000 }, usage: { credits_amount: 50 } },
    { entitlement_base_info: { quota: { credits_limit: 80 }, end_time: now - 3_600_000 }, usage: { credits_amount: 0 } },
  ] } }
  const snapshot = usageFromPages(cn, origins, pages, now)
  assertContract('UsageSnapshot', snapshot)
  assert.equal(snapshot.state, 'known')
  assert.equal(snapshot.windows[0].id, 'credits')
  assert.equal(snapshot.windows[0].resetsAt, now + 86_400_000)
  // Every pack's limit is counted, as the IDE shows the account: the pack past its end
  // still names 80 of the account's balance until Trae drops it.
  assert.equal(snapshot.windows[0].remaining, 382.51)
  assert.equal(snapshot.credits, 382.51)
  assert.deepEqual(snapshot.extensions.credits, { lapsing: 2.51, outlasts: 300, free: false, unlimited: false })
  // An account whose whole live balance was given for nothing reads free.
  const gifted = usageFromPages(cn, origins, { usage: { is_credits_billing: true, user_entitlement_pack_list: [{ entitlement_base_info: { quota: { credits_limit: 100 }, end_time: now + 86_400_000, charge_amount: 0 }, usage: { credits_amount: 1 } }] } }, now)
  assert.equal(gifted.extensions.credits.free, true)
  assert.equal(gifted.extensions.credits.outlasts, 0)
  // An unlimited pack keeps the window unknown for a limit and never counts as dated.
  const unlimited = usageFromPages(cn, origins, { usage: { user_entitlement_pack_list: [{ entitlement_base_info: { quota: { credits_limit: -1 }, end_time: now + 86_400_000 }, usage: { credits_amount: 10 } }] } }, now)
  assert.equal(unlimited.extensions.credits.unlimited, true)
  assert.equal(unlimited.windows[0].resetsAt, null)
  // No pack at all is a free account with an unknown window, not a missing snapshot.
  const empty = usageFromPages(cn, origins, { usage: { user_entitlement_pack_list: [] } }, now)
  assertContract('UsageSnapshot', empty)
  assert.equal(empty.plan, 'Free')
  assert.equal(empty.windows[0].state, 'unknown')
})

test('an empty model read keeps the account\'s last good list, an expired sign-in does not (magpie 0.2.64)', async t => {
  let empty = false, lapsed = false
  const host = createTraeHostServices({ clock: () => 1000, authPorts: { async withCredential(_ref, operation) { return operation({ credential: { secrets: { providerId: 'trae-cn' } } }) } }, adapters })
  t.after(() => host.close())
  const context = { accountRef: cn, providerId: 'trae-cn', credentialRef, expectedRevision: 1, artifactDigest: 'a'.repeat(64), transport: { async requestJson() {
    if (lapsed) return { code: 401, message: 'lapsed' }
    if (empty) return { code: 0, data: { function_configs: [] } }
    return { code: 0, data: { function_configs: [{ function: 'solo_coder', config_info_list: [{ config_name: 'kept-model', model_detail_list: [{ model_name: 'kept-model__dev', max_tokens: 4096 }], context_window_tokens: { dev: 128000 } }] }] } }
  } } }
  const list = (refresh = false) => host.services.read.methods[refresh ? 'models.refresh' : 'models.list']({ accountRef: cn, extensions: {} }, context)
  assert.deepEqual((await list())[0].id, 'kept-model')
  empty = true
  assert.deepEqual((await list(true))[0].id, 'kept-model')
  lapsed = true
  await assert.rejects(list(true), { code: 'TRAE_AUTH_EXPIRED' })
})
