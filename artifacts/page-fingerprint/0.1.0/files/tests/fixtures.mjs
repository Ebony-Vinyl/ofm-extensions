export const upstream = { package: '@magpie-community/page-fingerprint', version: '0.2.3', license: 'MIT' }
export const probe = { method: 'bank.status', input: {} }
export const bank = () => ({ version: 'fixture-bank-1', challenges: [1, 2, 3].map(n => ({ id: 'challenge-' + n, prompt: 'Return two numbers as JSON array ' + n, expectedCount: 2 })), references: [{ modelId: 'near', vector: [1, 2, 1, 2, 1, 2] }, { modelId: 'far', vector: [10, 20, 10, 20, 10, 20] }] })
export function storage() { let saved = { revision: 0, value: null }; return { async read() { return structuredClone(saved) }, async compareAndSwap(revision, value, { signal } = {}) { if (signal?.aborted) throw new Error('cancelled'); if (revision !== saved.revision) throw new Error('conflict'); saved = { revision: revision + 1, value: structuredClone(value) }; return { revision: saved.revision } } } }
export function ports() { return { bank: { async status() { return { available: true, version: 'fixture-bank-1', vaultKey: 'fixture-secret' } }, async read() { return bank() }, async refresh() { return { available: true, version: 'fixture-bank-1' } } }, modelCatalog: { async list() { return [{ id: 'model-a', name: 'Model A' }, { id: 'model-b', name: 'Model B' }] } }, sampler: { async sample({ modelId }) { return { modelId, complete: true, text: '[1,2]' } } }, settings: storage() } }
export function verify(assert, result) { assert.equal(result.available, true); assert.equal(result.version, 'fixture-bank-1'); assert.equal(result.identityProof, false) }
export function behaviorTests(test, assert, load, hostFor, rpc) {
  test('independent numeric scoring ranks known external vector distance and rejects nonnumeric replies', async () => {
    const { rankVector, numericReply } = await load('protocol.mjs')
    assert.deepEqual(numericReply('[1,2]', 2), [1, 2]); assert.equal(rankVector([1, 2], [{ modelId: 'same', vector: [1, 2] }, { modelId: 'other', vector: [3, 4] }])[0].distance, 0)
    assert.equal(rankVector([1], [{ modelId: 'ref', vector: [3] }])[0].distance, .5)
    for (const raw of ['1,2', '[1,"2"]', '[1,2,3]', '[null,2]']) assert.throws(() => numericReply(raw, 2), /FINGERPRINT_UNSCORABLE/)
  })
  test('all targets receive exactly the same three challenges; runs persist raw evidence and version', async () => {
    const options = ports(), calls = []; options.sampler.sample = async input => { calls.push(input); return { modelId: input.modelId, complete: true, text: '[1,2]' } }
    const host = await hostFor(options)
    try {
      const result = await rpc(host, 'runs.start', { runId: 'first', targets: ['model-a', 'model-b'], confirmed: true })
      assert.equal(calls.length, 6); assert.deepEqual(calls.slice(0, 3).map(x => x.challenge), calls.slice(3).map(x => x.challenge))
      assert.equal(result.bankVersion, 'fixture-bank-1'); assert.equal(result.results[0].ranking[0].modelId, 'near'); assert.equal(result.results[0].ranking[0].distance, 0)
      assert.equal(result.identityProof, false); assert.equal(result.results[0].samples[0].text, '[1,2]')
      const restarted = await hostFor(options)
      try { assert.equal((await rpc(restarted, 'history.list', {})).runs[0].runId, 'first') } finally { await restarted.close() }
    } finally { await host.close() }
  })
  test('substituted route, incomplete or malformed samples cannot be scored', async () => {
    for (const sample of [{ modelId: 'other', complete: true, text: '[1,2]' }, { modelId: 'model-a', complete: false, text: '[1,2]' }, { modelId: 'model-a', complete: true, text: 'hello' }]) {
      const options = ports(); options.sampler.sample = async () => sample; const host = await hostFor(options)
      try { const result = await rpc(host, 'runs.start', { runId: 'first', targets: ['model-a'], confirmed: true }); assert.equal(result.results[0].state, 'unscorable'); assert.deepEqual(result.results[0].ranking, []) } finally { await host.close() }
    }
  })
  test('sampling is explicit, declared models only, and never triggered by status/history', async () => {
    const options = ports(); let samples = 0, downloads = 0; options.sampler.sample = async () => { samples++; return {} }; options.bank.refresh = async () => { downloads++; return { available: true, version: 'updated' } }
    const host = await hostFor(options)
    try {
      await rpc(host); await rpc(host, 'history.list', {}); assert.equal(samples, 0); assert.equal(downloads, 0)
      await assert.rejects(rpc(host, 'runs.start', { runId: 'one', targets: ['unknown'], confirmed: true }), /FINGERPRINT_MODEL_DENIED/)
      await assert.rejects(rpc(host, 'runs.start', { runId: 'one', targets: ['model-a'], confirmed: false }), /PAGE_INPUT_INVALID/)
      assert.equal((await rpc(host, 'bank.refresh', { confirmed: true })).version, 'updated'); assert.equal(downloads, 1)
    } finally { await host.close() }
  })
  test('cancel a named sampling run; late port completion cannot commit history', async () => {
    const options = ports(); let began, signal; const started = new Promise(resolve => { began = resolve })
    options.sampler.sample = async (_input, ctx) => { signal = ctx.signal; began(); return new Promise(() => {}) }
    const host = await hostFor(options)
    try {
      const pending = rpc(host, 'runs.start', { runId: 'cancel-me', targets: ['model-a'], confirmed: true }), rejected = assert.rejects(pending, /CANCELLED/)
      await started; assert.deepEqual(await rpc(host, 'runs.cancel', { runId: 'cancel-me' }), { cancelled: true }); await rejected; assert.equal(signal.aborted, true)
      assert.deepEqual((await rpc(host, 'history.list', {})).runs, [])
    } finally { await host.close() }
  })
}
