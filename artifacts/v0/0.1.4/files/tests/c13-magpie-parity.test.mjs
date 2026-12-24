import assert from 'node:assert/strict'
import test from 'node:test'
import { assertContract } from '../../../sdk/index.mjs'
import {
  PACKAGE_ID, SOURCE_COMMIT, SOURCE_VERSION, VERSION,
  billingFailure, usageFromBilling,
} from '../protocol.mjs'
import { createV0HostServices } from '../host.mjs'
import { createV0ProviderRegistration } from '../main.mjs'

const accountRef = { packageId: PACKAGE_ID, providerId: PACKAGE_ID, accountId: 'acct-1' }
const credentialRef = { id: 'vault-ref', revision: 2 }
const digest = 'a'.repeat(64)
const context = overrides => ({
  packageId: PACKAGE_ID,
  providerId: PACKAGE_ID,
  artifactDigest: digest,
  accountRef,
  credentialRef,
  expectedRevision: credentialRef.revision,
  signal: new AbortController().signal,
  transport: { requestJson: async () => ({ status: 200, data: {} }) },
  ...overrides,
})
const billingBody = () => ({
  billingType: 'token',
  data: {
    plan: 'premium',
    role: 'owner',
    balance: { remaining: 12, total: 20 },
    billingCycle: { start: 1796083200, end: 1798761600 },
    onDemand: {
      balance: 4,
      blocks: [
        { effectiveDate: 946684800000, originalBalance: 1, currentBalance: 1, expirationDate: 978307200000 },
        { effectiveDate: 946684800000, originalBalance: 1, currentBalance: 0, expirationDate: 4102444800000 },
        { effectiveDate: 946684800000, originalBalance: 3, currentBalance: 2 },
        { effectiveDate: 946684800000, originalBalance: 3, currentBalance: 1, expirationDate: 4133980800000 },
        { effectiveDate: 946684800000, originalBalance: 2, currentBalance: 1, expirationDate: 4165516800000 },
      ],
    },
  },
})

test('v0 0.1.4 metadata and artifact-bound registration pass host ports through', async () => {
  assert.equal(VERSION, '0.1.4')
  assert.equal(SOURCE_VERSION, '0.1.4')
  assert.equal(SOURCE_COMMIT, '545c080afdd20d38bc42181e1708f13b64064b82')
  const registration = createV0ProviderRegistration({ artifactDigest: digest, clock: () => 4321 })
  assert.equal(registration.requestProfiles.billing.origin, 'https://api.v0.dev')
  assert.equal(registration.requestProfiles.billing.path, '/v1/user/billing')
  assert.equal(registration.requestProfiles.billing.method, 'GET')
  const snapshot = await registration.services.read.methods['usage.read']({ accountRef }, context({
    transport: { requestJson: async () => ({ status: 200, data: billingBody() }) },
  }))
  assert.equal(snapshot.fetchedAt, 4321)
  assert.equal(snapshot.state, 'known')
  await registration.close()
  assert.throws(() => createV0ProviderRegistration({ artifactDigest: 'bad', clock: () => 4321 }), { code: 'V0_ARTIFACT_BINDING_REQUIRED' })
})

test('token billing maps monthly and Gift credits into separate usage windows', () => {
  const at = Date.parse('2027-01-02T00:00:00.000Z')
  const snapshot = usageFromBilling(billingBody(), accountRef, at)
  assertContract('UsageSnapshot', snapshot)
  for (const window of snapshot.windows) assertContract('UsageWindow', window)
  assert.equal(snapshot.fetchedAt, at)
  assert.equal(snapshot.state, 'known')
  assert.equal(snapshot.plan, 'Vercel v0')
  assert.equal(snapshot.credits, null)
  assert.equal(snapshot.calls, null)
  assert.equal(snapshot.extensions.billingType, 'token')
  assert.deepEqual(snapshot.windows[0], {
    id: 'monthly', state: 'known', unit: 'currency', currency: 'USD',
    used: 8, limit: 20, remaining: 12, resetsAt: 1798761600000,
  })
  assert.deepEqual(snapshot.windows[1], {
    id: 'gift', state: 'known', unit: 'currency', currency: 'USD',
    used: 5, limit: 9, remaining: 4, resetsAt: 4133980800000,
  })
  assert.deepEqual(snapshot.extensions.windowApplicability, {
    monthly: { aside: true, label: 'Monthly credits' },
    gift: { aside: true, label: 'Gift credits', runsOutAt: 4133980800000, runsOut: 1 },
  })
})

test('expired Gift grants hide the total and expiration', () => {
  const billing = billingBody()
  billing.data.onDemand = {
    balance: 0,
    blocks: [{ effectiveDate: 946684800000, originalBalance: 5, currentBalance: 0, expirationDate: 978307200000 }],
  }
  const snapshot = usageFromBilling(billing, accountRef, Date.parse('2027-01-02T00:00:00.000Z'))
  assertContract('UsageSnapshot', snapshot)
  assert.deepEqual(snapshot.windows[1], {
    id: 'gift', state: 'known', unit: 'currency', currency: 'USD',
    used: null, limit: null, remaining: 0, resetsAt: null,
  })
  assert.deepEqual(snapshot.extensions.windowApplicability.gift, { aside: true, label: 'Gift credits' })
})

test('reported Gift balance above unexpired grants hides the total but keeps earliest expiry', () => {
  const billing = billingBody()
  billing.data.onDemand = {
    balance: 8,
    blocks: [
      { originalBalance: 5, currentBalance: 5, expirationDate: 978307200000 },
      { originalBalance: 3, currentBalance: 3, expirationDate: 4102444800000 },
    ],
  }
  const snapshot = usageFromBilling(billing, accountRef, Date.parse('2027-01-02T00:00:00.000Z'))
  assert.deepEqual(snapshot.windows[1], {
    id: 'gift', state: 'known', unit: 'currency', currency: 'USD',
    used: null, limit: null, remaining: 8, resetsAt: 4102444800000,
  })
  assert.deepEqual(snapshot.extensions.windowApplicability.gift, {
    aside: true, label: 'Gift credits', runsOutAt: 4102444800000, runsOut: 3,
  })
})

test('Gift total stays visible when balance and grant sum format to the same amount', () => {
  const billing = billingBody()
  billing.data.onDemand = {
    balance: 0.90,
    blocks: [
      { originalBalance: 0.30, currentBalance: 0.30 },
      { originalBalance: 0.60, currentBalance: 0.60 },
    ],
  }
  const gift = usageFromBilling(billing, accountRef, 1).windows[1]
  assert.equal(gift.used, 0)
  assert.equal(gift.remaining, 0.9)
  assert.ok(Math.abs(gift.limit - 0.9) < 1e-12)
  assert.equal(gift.resetsAt, null)
})

test('legacy billing remains one credits window without inventing Gift credits', () => {
  const snapshot = usageFromBilling({
    billingType: 'legacy',
    data: { remaining: 0, limit: 20, reset: 1798761600 },
  }, accountRef, 1234)
  assertContract('UsageSnapshot', snapshot)
  assert.equal(snapshot.windows.length, 1)
  assert.deepEqual(snapshot.windows[0], {
    id: 'legacy', state: 'known', unit: 'credits',
    used: 20, limit: 20, remaining: 0, resetsAt: 1798761600000,
  })
  assert.equal(snapshot.extensions.billingType, 'legacy')
  assert.deepEqual(snapshot.extensions.windowApplicability, {
    legacy: { aside: true, label: 'Legacy allowance' },
  })
})

test('malformed billing fails explicitly and error snapshots never leak upstream bodies', () => {
  assert.throws(() => usageFromBilling(null, accountRef), { code: 'V0_BILLING_INVALID' })
  assert.throws(() => usageFromBilling({ billingType: 'unknown' }, accountRef), { code: 'V0_BILLING_TYPE_UNKNOWN' })
  assert.throws(() => usageFromBilling({ billingType: 'legacy', data: { limit: 20 } }, accountRef), { code: 'V0_BILLING_AMOUNT_MISSING' })
  assert.throws(() => usageFromBilling({ billingType: 'legacy', data: { remaining: 21, limit: 20 } }, accountRef), { code: 'V0_BILLING_INVALID' })
  assert.throws(() => usageFromBilling({ billingType: 'legacy', data: { remaining: -1, limit: 20 } }, accountRef), { code: 'V0_BILLING_AMOUNT_INVALID' })
  assert.throws(() => usageFromBilling({ billingType: 'legacy', data: { remaining: 0, limit: 20, reset: 1e30 } }, accountRef), { code: 'V0_BILLING_DATE_INVALID' })
  const unavailable = billingFailure(accountRef, 503, 99)
  assertContract('UsageSnapshot', unavailable)
  assert.deepEqual(unavailable, {
    accountRef, fetchedAt: 99, state: 'error', windows: [], plan: 'Vercel v0', credits: null, calls: null,
    error: { code: 'V0_BILLING_UNAVAILABLE', message: 'v0 billing HTTP 503', stage: 'usage', retryable: true, details: { status: 503 } },
    extensions: { billingType: null },
  })
  assert.equal(billingFailure(accountRef, 401, 99).error.retryable, false)
  assert.equal(billingFailure(accountRef, 429, 99).error.retryable, true)
  assert.deepEqual(billingFailure(accountRef, 0, 99).error, {
    code: 'V0_BILLING_UNAVAILABLE', message: 'Unable to read v0 billing', stage: 'usage', retryable: true,
  })
})

test('host usage forwards the fixed billing request and credential reference', async () => {
  const host = createV0HostServices({ clock: () => 777 })
  const calls = []
  const snapshot = await host.services.read.methods['usage.read']({ accountRef }, context({
    transport: {
      async requestJson(plan, options) {
        calls.push({ plan, options })
        return { status: 200, data: billingBody() }
      },
    },
  }))
  assertContract('UsageSnapshot', snapshot)
  assert.equal(snapshot.fetchedAt, 777)
  assert.equal(calls.length, 1)
  assert.deepEqual(calls[0].plan, {
    requestId: 'v0-billing', transport: 'http', url: 'https://api.v0.dev/v1/user/billing',
    method: 'GET', headers: { accept: 'application/json' }, credentialRef,
  })
  assert.equal(calls[0].options.timeoutMs, 15000)
  assert.deepEqual(calls[0].options.retry, { maxAttempts: 1 })
  assert.equal(calls[0].options.maxJsonBytes, 1048576)
  assert.ok(calls[0].options.signal instanceof AbortSignal)
  await host.close()
})

test('host usage turns HTTP, network and parse failures into safe error snapshots', async () => {
  const host = createV0HostServices({ clock: () => 555 })
  const read = transport => host.services.read.methods['usage.read']({ accountRef }, context({ transport }))
  const http = await read({ requestJson: async () => ({ status: 503, data: { secret: 'must-not-leak' } }) })
  assert.equal(http.state, 'error')
  assert.equal(http.fetchedAt, 555)
  assert.equal(http.error.message, 'v0 billing HTTP 503')
  assert.equal(JSON.stringify(http).includes('must-not-leak'), false)
  const thrown = await read({ requestJson: async () => { throw Object.assign(new Error('secret upstream detail'), { status: 401 }) } })
  assert.equal(thrown.state, 'error')
  assert.equal(thrown.error.message, 'v0 billing HTTP 401')
  assert.equal(thrown.error.retryable, false)
  assert.equal(JSON.stringify(thrown).includes('secret upstream detail'), false)
  const network = await read({ requestJson: async () => { throw new Error('offline') } })
  assert.equal(network.state, 'error')
  assert.equal(network.error.message, 'Unable to read v0 billing')
  assert.equal(network.error.retryable, true)
  const malformed = await read({ requestJson: async () => ({ status: 200, data: { billingType: 'legacy', data: { remaining: 21, limit: 20 } } }) })
  assert.equal(malformed.state, 'error')
  assert.equal(malformed.error.message, 'Unable to read v0 billing')
  await host.close()
})

test('host usage enforces account, credential and cancellation boundaries before and during I/O', async () => {
  const host = createV0HostServices()
  const read = host.services.read.methods['usage.read']
  let calls = 0
  const transport = { requestJson: async () => { calls++; return { status: 200, data: billingBody() } } }
  await assert.rejects(read({ accountRef: { ...accountRef, accountId: 'other' } }, context({ transport })), { code: 'V0_ACCOUNT_SCOPE_MISMATCH' })
  await assert.rejects(read({ accountRef }, context({ transport, credentialRef: undefined })), { code: 'V0_CREDENTIAL_REFERENCE_REQUIRED' })
  await assert.rejects(read({ accountRef }, context({ transport: undefined })), { code: 'V0_JSON_PORT_REQUIRED' })
  const aborted = new AbortController(); aborted.abort()
  await assert.rejects(read({ accountRef }, context({ transport, signal: aborted.signal })), { code: 'V0_CANCELLED' })
  assert.equal(calls, 0)
  await host.close()
  await assert.rejects(read({ accountRef }, context({ transport })), { code: 'V0_HOST_CLOSED' })
  assert.equal(calls, 0)
})

test('closing the host aborts an in-flight billing read and denies later reads', async () => {
  const host = createV0HostServices()
  let entered = false
  let aborted = false
  const pending = host.services.read.methods['usage.read']({ accountRef }, context({
    transport: {
      requestJson: async (_plan, { signal }) => {
        entered = true
        return new Promise((_resolve, reject) => {
          signal.addEventListener('abort', () => { aborted = true; reject(new Error('aborted')) }, { once: true })
        })
      },
    },
  }))
  await new Promise(resolve => setTimeout(resolve, 5))
  assert.equal(entered, true)
  await host.close()
  await assert.rejects(pending, { code: 'V0_HOST_CLOSED' })
  assert.equal(aborted, true)
})

test('host usage accepts response data, body and raw billing envelopes', async () => {
  const host = createV0HostServices({ clock: () => 321 })
  for (const response of [
    { status: 200, data: { billingType: 'legacy', data: { remaining: 5, limit: 10 } } },
    { status: 200, body: { billingType: 'legacy', data: { remaining: 5, limit: 10 } } },
    { billingType: 'legacy', data: { remaining: 5, limit: 10 } },
  ]) {
    const snapshot = await host.services.read.methods['usage.read']({ accountRef }, context({
      transport: { requestJson: async () => response },
    }))
    assert.equal(snapshot.state, 'known')
    assert.equal(snapshot.windows[0].remaining, 5)
  }
  await host.close()
})
