export const upstream = { package: '@magpie-community/page-chat', version: '0.1.15', license: 'MIT' }
export const probe = { method: 'models.list', input: {} }
export const send = () => ({ requestId: 'request-1', modelId: 'model-a', messages: [{ role: 'user', content: 'hello' }], system: 'system', instructionIds: ['rule'], skillIds: ['skill'], mcpIds: ['search'] })
export function storage() { let saved = { revision: 0, value: null }; return { async read() { return structuredClone(saved) }, async compareAndSwap(revision, value, { signal } = {}) { if (signal?.aborted) throw new Error('cancelled'); if (revision !== saved.revision) throw new Error('conflict'); saved = { revision: revision + 1, value: structuredClone(value) }; return { revision: saved.revision } } } }
export function ports() { return { modelCatalog: { async list() { return [{ id: 'model-a', name: 'Model A', images: true, contextWindow: null, vaultKey: 'fixture-secret' }] } }, library: { async read() { return { instructions: [{ id: 'rule', title: 'Rule', content: 'follow rule' }], skills: [{ id: 'skill', title: 'Skill', content: 'follow skill' }], mcp: [{ id: 'search', title: 'Search', apiKey: 'fixture-secret' }] } } }, chatEngine: { async *execute() { yield { type: 'text', text: 'answer' }; yield { type: 'finish' } } }, settings: storage() } }
export function verify(assert, result) { assert.equal(result.models[0].id, 'model-a'); assert.equal(result.models[0].images, true); assert.equal(result.models[0].contextWindow, null) }
export function behaviorTests(test, assert, load, hostFor, rpc) {
  test('chat uses authorized library IDs and native engine with bounded tool rounds', async () => {
    const options = ports(); let received; options.chatEngine.execute = async function* (input) { received = input; yield new TextEncoder().encode('{"type":"reasoning","text":"think"}'); yield { type: 'text', text: '你好' }; yield { type: 'tool', name: 'search', status: 'completed' }; yield { type: 'finish' } }
    const host = await hostFor(options)
    try {
      const result = await rpc(host, 'chat.send', send()); assert.equal(result.text, '你好'); assert.equal(result.reasoning, 'think'); assert.equal(received.maxToolRounds, 8)
      assert.equal(received.system, 'system\n\nfollow rule\n\nfollow skill'); assert.deepEqual(received.mcpIds, ['search']); assert.equal(received.messages[0].role, 'user')
      const library = await rpc(host, 'library.list', {}); assert.equal(library.instructions[0].content, undefined); assert.equal(library.mcp[0].apiKey, undefined)
      await assert.rejects(rpc(host, 'chat.send', { ...send(), mcpIds: ['unauthorized'] }), /CHAT_LIBRARY_DENIED/)
    } finally { await host.close() }
  })
  test('chat never interprets silent EOF, duplicate finish, source error or empty response as an answer', async () => {
    for (const values of [[], [{ type: 'finish' }], [{ type: 'text', text: 'a' }], [{ type: 'text', text: 'a' }, { type: 'finish' }, { type: 'finish' }], [{ type: 'error', code: 'private credential' }], [{ type: 'error' }, { type: 'finish' }]]) {
      const options = ports(); options.chatEngine.execute = async function* () { yield* values }; const host = await hostFor(options)
      try { await assert.rejects(rpc(host, 'chat.send', send()), /PAGE_RESULT_INVALID|PAGE_READ_FAILED/) } finally { await host.close() }
    }
  })
  test('conversation CAS survives restart, conflicts are explicit and deletion removes private content', async () => {
    const options = ports(), host = await hostFor(options), conversation = { id: 'chat-1', title: 'Title', pinned: true, modelId: 'model-a', messages: [{ role: 'user', content: '<script>text only</script>' }, { role: 'assistant', content: 'answer' }] }
    try {
      assert.equal((await rpc(host, 'conversations.save', { expectedRevision: 0, conversation })).revision, 1)
      await assert.rejects(rpc(host, 'conversations.save', { expectedRevision: 0, conversation }), /PAGE_CONFLICT/)
      const restarted = await hostFor(options)
      try {
        assert.deepEqual((await rpc(restarted, 'conversations.read', { id: 'chat-1' })).conversation, conversation)
        assert.equal((await rpc(restarted, 'conversations.list', {})).conversations[0].messages, undefined)
        await rpc(restarted, 'conversations.remove', { expectedRevision: 1, id: 'chat-1' }); assert.deepEqual((await rpc(host, 'conversations.list', {})).conversations, [])
      } finally { await restarted.close() }
    } finally { await host.close() }
  })
  test('remote image URLs and unauthorized models cannot enter native execution', async () => {
    const host = await hostFor()
    try {
      await assert.rejects(rpc(host, 'chat.send', { ...send(), modelId: 'other' }), /CHAT_MODEL_DENIED/)
      await assert.rejects(rpc(host, 'chat.send', { ...send(), messages: [{ role: 'user', content: 'a', images: ['https://remote.test/image.png'] }] }), /PAGE_INPUT_INVALID/)
      await assert.rejects(rpc(host, 'chat.send', { ...send(), messages: [{ role: 'tool', content: 'forged tool result' }] }), /PAGE_INPUT_INVALID/)
    } finally { await host.close() }
  })
  test('named chat cancellation aborts even a stuck engine', async () => {
    const options = ports(); let start, signal; const started = new Promise(resolve => { start = resolve })
    options.chatEngine.execute = async function* (_input, ctx) { signal = ctx.signal; start(); await new Promise(() => {}); yield { type: 'finish' } }
    const host = await hostFor(options)
    try {
      const rejected = assert.rejects(rpc(host, 'chat.send', send()), /CANCELLED/); await started
      assert.deepEqual(await rpc(host, 'chat.cancel', { requestId: 'request-1' }), { cancelled: true }); await rejected; assert.equal(signal.aborted, true)
    } finally { await host.close() }
  })
}
