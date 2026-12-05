export const upstream = { package: '@magpie-community/page-day-card', version: '0.3.5', license: 'MIT' }
export const probe = { method: 'card.read', input: { date: '2026-11-29', span: 'day' } }
export const totals = () => ({ calls: 2, errors: 0, tokens: { input: 10, output: 5, cacheRead: 30, cacheWrite: 10, cacheUnknown: 0 }, costs: [{ currency: 'USD', amount: .02 }, { currency: 'CNY', amount: 1 }], unknownCostCalls: 1 })
export const snapshot = () => ({ asOf: 1000, today: '2026-11-29', timeZone: 'UTC', historyComplete: true, totals: totals(), agents: [{ id: 'amp', name: 'Amp', totals: totals(), models: [{ id: 'model-a', totals: totals() }] }], days: [{ date: '2026-11-27', calls: 2, tokens: 10 }, { date: '2026-11-28', calls: 1, tokens: 20 }, { date: '2026-11-29', calls: 2, tokens: 55 }], vaultKey: 'fixture-secret' })
export function ports() { return { dayUsage: { async read() { return snapshot() } } } }
export function verify(assert, result) { assert.equal(result.date, '2026-11-29'); assert.equal(result.streak, 3); assert.equal(result.totalTokens, 55); assert.equal(result.cacheHitRate, .6); assert.equal(result.averageTokens, 15); assert.equal(result.totals.costs.length, 2); assert.equal(result.agents[0].id, 'amp') }
export function behaviorTests(test, assert, load, hostFor, rpc) {
  test('card ranges follow calendar days and validate leap dates', async () => {
    const { prepareRequest } = await load('protocol.mjs')
    assert.equal(prepareRequest('card.read', { date: '2024-03-01', span: 'week' }).from, '2024-02-24')
    assert.equal(prepareRequest('card.read', { date: '2026-11-29', span: 'month' }).from, '2026-10-31')
    assert.equal(prepareRequest('card.read', { date: '2026-11-29', span: 'all' }).from, 'all')
    assert.throws(() => prepareRequest('card.read', { date: '2025-02-29', span: 'day' }), /PAGE_INPUT_INVALID/)
  })
  test('receipt preserves unknown price/tokens and does not sum currencies', async () => {
    const { cardOf } = await load('protocol.mjs'), raw = snapshot(); raw.totals.tokens.input = null
    const value = cardOf(raw, { ...probe.input, from: probe.input.date })
    assert.equal(value.totalTokens, null); assert.equal(value.cacheHitRate, null); assert.equal(value.relativeTokens, null)
    assert.deepEqual(value.totals.costs, totals().costs); assert.equal(value.totals.unknownCostCalls, 1)
  })
  test('streak preserves yesterday on an empty today and incomplete history stays unknown', async () => {
    const { cardOf } = await load('protocol.mjs'), raw = snapshot(); raw.days.pop(); raw.totals.calls = 0
    assert.equal(cardOf(raw, { ...probe.input, from: probe.input.date }).streak, 2)
    raw.historyComplete = false
    assert.equal(cardOf(raw, { ...probe.input, from: probe.input.date }).streak, null)
  })
  test('PNG export needs an explicit image capability and returns only completion', async () => {
    let received
    const host = await hostFor({ ...ports(), images: { async export(value) { received = value; return { completed: true } } } })
    try {
      const value = await rpc(host, 'image.export', { action: 'save', png: 'data:image/png;base64,iVBORw0KGgo=' })
      assert.deepEqual(value, { completed: true }); assert.equal(received.mimeType, 'image/png'); assert.equal(received.action, 'save')
      await assert.rejects(rpc(host, 'image.export', { action: 'save', png: 'https://invalid.test' }), /PAGE_INPUT_INVALID/)
    } finally { await host.close() }
  })
  test('cacheUnknown removes non-cache-metered prompts and missing cache evidence stays unknown', async () => {
    const { cardOf } = await load('protocol.mjs'), raw = snapshot(), query = { ...probe.input, from: probe.input.date }
    raw.totals.tokens.cacheUnknown = 10
    assert.equal(cardOf(raw, query).cacheHitRate, .75)
    delete raw.totals.tokens.cacheUnknown
    assert.equal(cardOf(raw, query).cacheHitRate, null)
    assert.equal(cardOf(raw, query).totalTokens, 55)
  })
  test('card refuses absent and invalid read models instead of displaying a zero receipt', async () => {
    const host = await hostFor({}), bad = await hostFor({ dayUsage: { async read() { return {} } } })
    try { await assert.rejects(rpc(host), /PAGE_PORT_UNAVAILABLE/); await assert.rejects(rpc(bad), /PAGE_RESULT_INVALID/) }
    finally { await host.close(); await bad.close() }
  })
}
