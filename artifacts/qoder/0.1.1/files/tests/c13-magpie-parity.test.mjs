import test from 'node:test'
import assert from 'node:assert/strict'
import { assertContract } from '../../../sdk/index.mjs'
import { SITES, configuredSites, declaredModels, descriptor, parseModels, pickSite, usageFromEnvelope } from '../protocol.mjs'
import { createQoderHostServices } from '../host.mjs'
import { classifyFailure, transformQoderStream } from '../stream.mjs'

const accountRef = { packageId: 'qoder', providerId: 'qwenwork-intl', accountId: 'c13-account' }
const credentialRef = { id: 'c13-credential', revision: 1 }
const variants = configuredSites()
const intl = pickSite(variants, 'qwenwork-intl')
const bytes = async function* (text) { yield new TextEncoder().encode(text) }
async function transformed(text) { let output = ''; for await (const part of transformQoderStream(bytes(text), { requestId: 'c13-request' })) output += new TextDecoder().decode(part); return output }

test('QwenWork Intl is its own provider with the wrapper\'s client and deeplink (magpie qoder 0.2.112)', () => {
  assert.equal(SITES['qwenwork-intl'].web, 'https://qwenwork.ai')
  assert.equal(intl.api, 'https://gateway.qwenwork.ai')
  assert.equal(intl.deviceClientId, 'cc65e5fc-05bd-4f5d-a4e8-0df19aa3d75a')
  assert.equal(intl.deviceRedirect, 'qwenwork://')
  assert.equal(intl.freePricing, false)
  assert.equal(intl.deviceWeb, 'https://gateway.qwenwork.ai')
  const described = descriptor('qwenwork-intl')
  assertContract('DescribeResult', { packageId: 'qoder', version: '0.1.1', providers: [described], contributes: { providers: [described] } })
  assert.deepEqual(described.authMethods.map(m => m.id), ['qwenwork-intl-device', 'qwenwork-intl-import'])
  assert.equal(described.actions.length, 0)
  // the three tiers are the declared catalog, and price_factor 0 never makes them free here
  const declared = declaredModels(intl, accountRef, 1000)
  assert.deepEqual(declared.map(m => m.id), ['qwork-auto', 'qwork-advanced', 'qwork-ultimate'])
  assert.equal(declared.every(m => m.extensions.free === false), true)
  assert.equal(declared.every(m => m.inputModalities.includes('image')), true)
  for (const model of declared) assertContract('ModelDescriptor', model)
  // a Qoder site still reads price_factor 0 as free when it is not a freePricing: false site
  const cnModel = parseModels({ app: [{ key: 'free-model', enable: true, price_factor: 0 }] }, { ...accountRef, providerId: 'qoder-cn' }, pickSite(variants, 'qoder-cn'), 1000)[0]
  assert.equal(cnModel.extensions.free, true)
  const intlFree = parseModels({ qwork: [{ key: 'qwork-auto', display_name: 'Standard', is_vl: true, price_factor: 0 }] }, accountRef, intl, 1000)[0]
  assert.equal(intlFree.extensions.free, false)
  const intlGift = parseModels({ qwork: [{ key: 'qwork-auto', display_name: 'Standard', is_vl: true, price_factor: 0, is_free: true }] }, accountRef, intl, 1000)[0]
  assert.equal(intlGift.extensions.free, true)
})

test('QwenWork Intl device sign-in and renewal send the wrapper\'s client and redirect to its gateway', async t => {
  const bootstraps = []
  const host = createQoderHostServices({ clock: () => 1000, authPorts: {
    async bootstrapJson(request, options) { bootstraps.push({ request, options }); return { token: 'fixture-token', refresh_token: 'fixture-refresh', user_id: 'fixture-user' } },
    async withCredential(_ref, operation) { return operation({ credential: { secrets: { providerId: 'qwenwork-intl', apiOrigin: 'https://gateway.qwenwork.ai', openApiOrigin: 'https://gateway.qwenwork.ai', machineId: 'fixture-machine', accessToken: 'old-access', refreshToken: 'old-refresh', deviceRefresh: 'old-refresh' } } }) },
  } }); t.after(() => host.close())
  const opened = []
  const started = await host.adapter.begin({ method: { id: 'qwenwork-intl-device' }, input: {}, transactionId: 'c13-tx', nonce: 'n'.repeat(16), host: { browser: { async open(url) { opened.push(url) } } } })
  assert.equal(started.state, 'waiting')
  const url = new URL(opened[0])
  assert.equal(url.origin + url.pathname, 'https://gateway.qwenwork.ai/device/selectAccounts')
  assert.equal(url.searchParams.get('client_id'), 'cc65e5fc-05bd-4f5d-a4e8-0df19aa3d75a')
  assert.equal(url.searchParams.get('redirect_uri'), 'qwenwork://')
  // a pending poll is a wait, not a failure
  const polled = await host.adapter.step({ method: { id: 'qwenwork-intl-device' }, privateState: started.privateState })
  assert.equal(polled.state, 'completed')
  assert.equal(bootstraps[0].request.endpointId.startsWith('qoder.'), true)
  // the device refresh carries the wrapper pair, not the issuer's
  await host.adapter.refresh({ credential: { secrets: { providerId: 'qwenwork-intl', apiOrigin: 'https://gateway.qwenwork.ai', openApiOrigin: 'https://gateway.qwenwork.ai', machineId: 'fixture-machine', accessToken: 'old-access', refreshToken: 'old-refresh', deviceRefresh: 'old-refresh' } } })
  const refresh = bootstraps.at(-1).request
  assert.equal(refresh.body.client_id, 'cc65e5fc-05bd-4f5d-a4e8-0df19aa3d75a')
  assert.equal(refresh.body.redirect_uri, 'qwenwork://')
  assert.equal(refresh.body.refresh_token, 'old-refresh')
})

test('a renewal handing the same token back leaves the stored credential unchanged (magpie qoder 0.2.80)', async t => {
  const host = createQoderHostServices({ clock: () => 1000, authPorts: { async bootstrapJson() { return { token: 'same-access', refresh_token: 'same-refresh' } } } }); t.after(() => host.close())
  const storedCredential = { secrets: { providerId: 'qoder-cn', accessToken: 'same-access', refreshToken: 'same-refresh', machineId: 'fixture-machine' }, expiresAt: 5000 }
  const renewed = await host.adapter.refresh({ credential: storedCredential })
  assert.equal(renewed.expiresAt, 5000)
  assert.equal(renewed.secrets.accessToken, 'same-access')
})

test('406 Session blocked is a content filter, 403 daily allowance is quota, and queueCount counts itself (magpie qoder 0.2.82/0.95/0.109)', async () => {
  const blocked = classifyFailure(406, { message: 'Session blocked, Please clear context try again' })
  assert.equal(blocked.code, 'QODER_CONTENT_FILTER')
  assert.equal(blocked.retryable, false)
  assert.equal(blocked.details.status, 406)
  const blockedCode = classifyFailure(400, { code: 406, message: 'Session blocked' })
  assert.equal(blockedCode.code, 'QODER_CONTENT_FILTER')
  // inside the stream: statusCodeValue 406 and a code 406 in an OK frame
  await assert.rejects(transformed('data: {"statusCodeValue":406,"body":{"message":"Session blocked"}}\n\n'), { code: 'QODER_CONTENT_FILTER' })
  await assert.rejects(transformed('data: {"body":{"code":406,"message":"Session blocked"}}\n\n'), { code: 'QODER_CONTENT_FILTER' })
  // other request rejections stay plain rejections
  assert.equal(classifyFailure(400, { code: 416, message: 'too many media' }).code, 'QODER_REQUEST_REJECTED')
  // a 403 whose words say the allowance is used up is a quota, not a lapsed sign-in
  const allowance = classifyFailure(403, { message: 'Daily allowance exhausted. Confirm to continue at 0.8 times the normal model price using credits.' })
  assert.equal(allowance.code, 'QODER_QUOTA')
  assert.equal(allowance.details.status, 429)
  assert.equal(classifyFailure(401, { message: 'Billing daily count exceeded' }).code, 'QODER_QUOTA')
  assert.equal(classifyFailure(401, { message: 'User quota exhausted' }).code, 'QODER_QUOTA')
  // code 105 still wins, and an ordinary 401/403 with no code is a lapsed sign-in
  assert.equal(classifyFailure(401, { code: '105', message: 'Daily allowance exhausted' }).code, 'QODER_AUTH_EXPIRED')
  assert.equal(classifyFailure(403, { message: 'forbidden' }).code, 'QODER_AUTH_EXPIRED')
  // queueCount counts the request itself: 1 means nothing ahead
  const queued = classifyFailure(503, { code: '10605', message: 'busy', queue: { isQueued: true, queueCount: 1, retryAfterSeconds: 12 } })
  assert.equal(queued.code, 'QODER_QUEUED')
  assert.equal(queued.details.ahead, 0)
  assert.equal(queued.details.retryAfterSeconds, 12)
  assert.equal(classifyFailure(503, { code: '10605', queue: { isQueued: true, queueCount: 5 } }).details.ahead, 4)
})

test('dedicated packages are named and dated as Qoder\'s panel does, add-on credits read free, and both stay out of routing (magpie qoder 0.2.91/0.98)', () => {
  const envelope = { displayMode: 'qoder', qoderUsage: {
    userType: 'personal_ultra',
    userQuota: { total: 1000, used: 200, unit: 'credits' },
    addOnQuota: { total: 500, used: 100, unit: 'credits' },
    orgResourcePackage: { total: 2000, used: 0, unit: 'credits' },
    dedicatedResourcePackages: [
      { name: 'act-20261203-307', total: 10000, used: 100, unit: 'credits', expiresAt: '2026-12-07T15:58:59Z', displayLabels: [{ dimension: 'title', valueI18n: { 'zh-CN': 'SOTA 专属额度', 'en-US': 'SOTA Exclusive Credits' } }] },
      { name: 'act-20261201-170', total: 1000, used: 1000, unit: 'credits', expiresAt: '2026-12-17T15:58:59Z', displayLabels: [{ dimension: 'title', valueI18n: { 'zh-CN': 'QBot 专属额度', 'en-US': 'QBot Exclusive Credits' } }] },
      { name: 'plain-package', total: 300, used: 0, unit: 'credits' },
    ],
  } }
  const snapshot = usageFromEnvelope({ packageId: 'qoder', providerId: 'qoder', accountId: 'c13-account' }, SITES.qoder, envelope, null, 1000)
  assertContract('UsageSnapshot', snapshot)
  const ids = snapshot.windows.map(w => w.id)
  assert.deepEqual(ids.slice(0, 3), ['plan', 'addon', 'shared'])
  const sota = snapshot.windows.find(w => w.id.includes('sota-exclusive-credits'))
  const qbot = snapshot.windows.find(w => w.id.includes('qbot-exclusive-credits'))
  const plain = snapshot.windows.find(w => w.id.includes('plain-package'))
  assert.ok(sota && qbot && plain)
  assert.equal(sota.resetsAt, Date.parse('2026-12-07T15:58:59Z'))
  assert.equal(sota.extensions, undefined)
  const meta = snapshot.extensions.windows
  assert.equal(meta['plan'], undefined)
  assert.equal(meta['addon'].free, true)
  assert.equal(meta['shared'], undefined)
  assert.deepEqual(meta[sota.id], { name: 'SOTA Exclusive Credits', aside: true, runsOutAt: Date.parse('2026-12-07T15:58:59Z'), runsOut: 9900 })
  // a spent package says nothing about what outlasts it, and is still set aside
  assert.deepEqual(meta[qbot.id], { name: 'QBot Exclusive Credits', aside: true })
  assert.equal(meta[plain.id].name, 'plain-package')
  // routing total counts only the plan, add-on and shared pools
  assert.equal(snapshot.credits, 800 + 400 + 2000)
})
