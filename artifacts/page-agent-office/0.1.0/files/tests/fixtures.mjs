export const upstream = { package: '@magpie-community/page-agent-office', version: '0.3.6', license: 'MIT' }
export const probe = { method: 'activity.read', input: { includeText: false, showDone: true, showIdle: true, agent: '', since: 0 } }
export const session = (extra = {}) => ({ id: 'session-1', agent: 'codex', phase: 'approval', modelId: 'model-a', updatedAt: 1000, tokensToday: null, turnsToday: 2, contextTokens: null, contextWindow: null, task: 'private task', reply: 'private reply', ...extra })
export function ports() { return { activity: { async read() { return { asOf: 1000, sessions: [session(), session({ id: 'excluded', agent: 'workbuddy' })], vaultKey: 'fixture-secret' } } } } }
export function verify(assert, result) { assert.equal(result.sessions.length, 1); assert.equal(result.groups.needYou.length, 1); assert.equal(result.sessions[0].phase, 'approval'); assert.equal(result.sessions[0].task, ''); assert.equal(result.sessions[0].tokensToday, null); assert.equal(result.sessions[0].contextRatio, null) }
export function behaviorTests(test, assert, load, hostFor, rpc) {
  test('office groups explicit phases and does not guess activity from elapsed time', async () => {
    const { activityOf } = await load('protocol.mjs')
    const phases = ['approval', 'ask', 'thinking', 'tool', 'replying', 'done', 'aborted', 'error', 'idle', 'unknown']
    const value = activityOf({ asOf: 999999999, sessions: phases.map((phase, i) => session({ id: 's' + i, phase })) }, probe.input, false)
    assert.equal(value.groups.needYou.length, 2); assert.equal(value.groups.working.length, 3); assert.equal(value.groups.finished.length, 3); assert.equal(value.groups.idle.length, 1); assert.equal(value.groups.unknown.length, 1)
  })
  test('text requires both owner request and trusted host consent, credentials and paths never project', async () => {
    const options = ports(), host = await hostFor(options), permitted = await hostFor(options, { allowText: true })
    try {
      assert.equal((await rpc(host, undefined, { ...probe.input, includeText: true })).sessions[0].task, '')
      assert.equal((await rpc(permitted, undefined, { ...probe.input, includeText: true })).sessions[0].task, 'private task')
      assert.equal((await rpc(permitted)).sessions[0].task, '')
    } finally { await host.close(); await permitted.close() }
  })
  test('filters and context percentages preserve null and reject invalid/duplicate session identities', async () => {
    const { activityOf } = await load('protocol.mjs')
    const raw = { asOf: 1000, sessions: [session({ phase: 'done' }), session({ id: 'two', phase: 'idle', agent: 'claude' })] }
    assert.equal(activityOf(raw, { ...probe.input, showDone: false, showIdle: false }, false).sessions.length, 0)
    assert.equal(activityOf(raw, { ...probe.input, agent: 'claude' }, false).sessions[0].id, 'two')
    assert.equal(activityOf({ asOf: 1000, sessions: [session({ contextTokens: 85, contextWindow: 100 })] }, probe.input, false).sessions[0].contextRatio, .85)
    assert.throws(() => activityOf({ asOf: 1000, sessions: [session(), session()] }, probe.input, false), /PAGE_RESULT_INVALID/)
  })
  test('excluded vendor families and missing activity port are not silently revived', async () => {
    const { activityOf } = await load('protocol.mjs')
    const agents = ['workbuddy', 'codebuddy', 'huawei', 'codearts', 'officeace', 'agentarts']
    assert.deepEqual(activityOf({ asOf: 1000, sessions: agents.map((agent, i) => session({ id: 's' + i, agent })) }, probe.input, false).sessions, [])
    const host = await hostFor({})
    try { await assert.rejects(rpc(host), /PAGE_PORT_UNAVAILABLE/) } finally { await host.close() }
  })
}
