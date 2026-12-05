import { fail, object, result, text, count, list, flag, identifier } from './guard.mjs'
export const PACKAGE_ID = 'page-agent-office', VERSION = '0.1.0'
export const PAGE = { id: 'agent-office', title: 'Agent office', entry: 'page/index.html', group: 'Workspace', order: 48, rpcMethods: ['activity.read'], csp: { connectSrc: ["'none'"], scriptSrc: ["'self'"] } }
const excluded = agent => /(?:workbuddy|codebuddy|huawei|codearts|officeace|agentarts)/i.test(agent)
export function prepareRequest(_method, input) {
  object(input, ['includeText', 'showDone', 'showIdle', 'agent', 'since'])
  const agent = text(input.agent, 128, true)
  if (excluded(agent)) fail('PAGE_INPUT_INVALID')
  return { includeText: flag(input.includeText), showDone: flag(input.showDone), showIdle: flag(input.showIdle), agent, since: count(input.since) }
}
const groupOf = phase => ['approval', 'ask'].includes(phase) ? 'needYou' : ['thinking', 'tool', 'replying'].includes(phase) ? 'working' : ['done', 'aborted', 'error'].includes(phase) ? 'finished' : phase === 'idle' ? 'idle' : 'unknown'
export function activityOf(raw, input, allowText) {
  result(raw)
  const asOf = count(raw.asOf, false, 'PAGE_RESULT_INVALID'), seen = new Set(), sessions = []
  for (const row of list(raw.sessions, 2000)) {
    result(row)
    const id = identifier(row.id, 'PAGE_RESULT_INVALID'), agent = text(row.agent, 128, false, 'PAGE_RESULT_INVALID')
    if (excluded(agent)) continue
    const key = agent + ':' + id
    if (seen.has(key)) fail('PAGE_RESULT_INVALID'); seen.add(key)
    const phase = text(row.phase, 40, false, 'PAGE_RESULT_INVALID'), updatedAt = count(row.updatedAt, false, 'PAGE_RESULT_INVALID'), group = groupOf(phase)
    if (updatedAt < input.since || input.agent && agent !== input.agent || !input.showDone && group === 'finished' || !input.showIdle && group === 'idle') continue
    const contextTokens = count(row.contextTokens, true, 'PAGE_RESULT_INVALID'), contextWindow = count(row.contextWindow, true, 'PAGE_RESULT_INVALID')
    sessions.push({ id, agent, phase: group === 'unknown' ? 'unknown' : phase, group, modelId: text(row.modelId ?? '', 256, true, 'PAGE_RESULT_INVALID'), updatedAt,
      tokensToday: count(row.tokensToday, true, 'PAGE_RESULT_INVALID'), turnsToday: count(row.turnsToday, true, 'PAGE_RESULT_INVALID'), contextTokens, contextWindow,
      contextRatio: contextTokens !== null && contextWindow > 0 ? contextTokens / contextWindow : null,
      task: allowText && input.includeText ? text(row.task ?? '', 4096, true, 'PAGE_RESULT_INVALID') : '', reply: allowText && input.includeText ? text(row.reply ?? '', 8192, true, 'PAGE_RESULT_INVALID') : '' })
  }
  sessions.sort((a, b) => b.updatedAt - a.updatedAt || a.agent.localeCompare(b.agent) || a.id.localeCompare(b.id))
  const groups = Object.fromEntries(['needYou', 'working', 'finished', 'idle', 'unknown'].map(group => [group, sessions.filter(row => row.group === group).map(row => ({ id: row.id, agent: row.agent }))]))
  return { asOf, textEnabled: allowText && input.includeText, sessions, groups }
}
