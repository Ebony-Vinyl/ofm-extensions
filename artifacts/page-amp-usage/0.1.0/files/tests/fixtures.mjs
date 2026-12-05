export const upstream = { package: '@magpie-community/page-amp-usage', version: '0.1.2', license: 'MIT' }
export const probe = { method: 'usage.query', input: { from: 0, to: 86400000, bucket: 'hour' } }
export const record = (extra = {}) => ({ id: 'amp:thread:message', at: 1000, modelId: 'model-a', input: 10, output: 5, cacheRead: 30, cacheWrite: 10, ...extra })
export function ports() { return { ampUsage: { async read() { return { asOf: 86400000, records: [record(), record()], issues: [{ code: 'settling', count: 1 }], vaultKey: 'fixture-secret' } } } } }
export function verify(assert, result) { assert.equal(result.calls, 1); assert.equal(result.tokens.input, 10); assert.equal(result.cacheHitRate, .6); assert.equal(result.models[0].modelId, 'model-a'); assert.equal(result.buckets[0].at, 0); assert.equal(result.timeZone, 'UTC') }
export function behaviorTests(test, assert, load, hostFor, rpc) {
  test('Amp duplicates collapse by stable identity, conflicting revisions fail instead of double counting', async () => {
    const { usageOf } = await load('protocol.mjs')
    assert.equal(usageOf({ asOf: 2, records: [record(), record()] }, probe.input).calls, 1)
    assert.throws(() => usageOf({ asOf: 2, records: [record(), record({ output: 9 })] }, probe.input), /AMP_ID_CONFLICT/)
  })
  test('Amp unknown counts stay null and missing time is rejected rather than invented', async () => {
    const { usageOf } = await load('protocol.mjs')
    const value = usageOf({ asOf: 2, records: [record({ input: null })] }, probe.input)
    assert.equal(value.tokens.input, null); assert.equal(value.cacheHitRate, null); assert.equal(value.cost, null)
    assert.throws(() => usageOf({ asOf: 2, records: [record({ at: null })] }, probe.input), /PAGE_RESULT_INVALID/)
  })
  test('Amp buckets cover hour/day boundaries and custom ranges without interpolation', async () => {
    const { usageOf } = await load('protocol.mjs')
    const raw = { asOf: 90000000, records: [record(), record({ id: 'second', at: 3600000 }), record({ id: 'outside', at: 86400000 })] }
    assert.equal(usageOf(raw, probe.input).buckets.length, 2)
    assert.equal(usageOf(raw, { ...probe.input, bucket: 'day' }).buckets.length, 1)
    assert.equal(usageOf(raw, { ...probe.input, from: 3600000 }).calls, 1)
  })
  test('Amp sync requires explicit consent and delegates stable IDs and duplicate policy to the ledger', async () => {
    let saved
    const host = await hostFor({ ...ports(), usageImporter: { async import(value) { saved = value; return { accepted: 1, duplicates: 0, rejected: 0 } } } })
    try {
      await assert.rejects(rpc(host, 'usage.sync', { ...probe.input, confirmed: false }), /PAGE_INPUT_INVALID/)
      const result = await rpc(host, 'usage.sync', { ...probe.input, confirmed: true })
      assert.equal(result.accepted, 1); assert.equal(saved.records.length, 1); assert.equal(saved.records[0].id, record().id); assert.equal(saved.duplicatePolicy, 'reject-revisions'); assert.equal(saved.source, 'amp'); assert.equal(saved.records[0].cost, null)
    } finally { await host.close() }
  })
  test('Amp missing collector/importer and malformed source never pretend to be empty usage', async () => {
    const absent = await hostFor({}), broken = await hostFor({ ampUsage: { async read() { return { records: [] } } } })
    try { await assert.rejects(rpc(absent), /PAGE_PORT_UNAVAILABLE/); await assert.rejects(rpc(broken), /PAGE_RESULT_INVALID/); await assert.rejects(rpc(absent, 'usage.sync', { ...probe.input, confirmed: true }), /PAGE_PORT_UNAVAILABLE/) }
    finally { await absent.close(); await broken.close() }
  })
}
