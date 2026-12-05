import { createGuard } from './rpc.mjs'
export const G = createGuard('AGENT_CONSOLE')
export const PACKAGE_ID = 'page-agent-console', VERSION = '0.1.0', PORT = 'agentConsole'
export const PAGE = { id: 'agent-console', title: 'Agent 控制台', entry: 'page/index.html', rpcMethods: ['sessions.list', 'sessions.read', 'sessions.start', 'sessions.send', 'sessions.cancel'], csp: { connectSrc: ["'none'"], scriptSrc: ["'self'"] } }
export const MUTATIONS = ['sessions.start', 'sessions.send', 'sessions.cancel']
const STATES = ['idle', 'running', 'waiting', 'closed', 'failed', 'cancelled']
export function prepareRequest(method, input = {}, context = {}) {
  if (context.owner !== true) G.fail('SCOPE_DENIED')
  if (!PAGE.rpcMethods.includes(method)) G.fail('METHOD_DENIED')
  G.safe(input)
  let data, operation
  if (method === 'sessions.list') { G.keys(input, []); data = {}; operation = 'query' }
  else if (method === 'sessions.start') {
    G.keys(input, ['agentId', 'projectId', 'modelId'])
    data = { agentId: G.id(input.agentId), projectId: G.id(input.projectId), modelId: G.text(input.modelId, 256), permissionMode: 'ask' }; operation = 'start'
  } else {
    G.keys(input, method === 'sessions.send' ? ['sessionId', 'clientMessageId', 'text'] : ['sessionId'])
    data = { sessionId: G.id(input.sessionId) }
    if (method === 'sessions.send') { data.clientMessageId = G.id(input.clientMessageId); data.text = G.text(input.text, 16384, false, true) }
    operation = method.split('.')[1]
  }
  return { pageId: PAGE.id, method, operation, input: data }
}
function session(value, detail = false) {
  G.keys(value, ['id', 'agentId', 'projectId', 'modelId', 'title', 'state', ...(detail ? ['events'] : [])])
  const result = { id: G.id(value.id), agentId: G.id(value.agentId), projectId: G.id(value.projectId), modelId: G.text(value.modelId), title: G.text(value.title, 200), state: G.one(value.state, STATES) }
  if (detail) result.events = G.unique(G.array(value.events, 1000).map(event => {
    G.keys(event, ['id', 'kind', 'text', 'state'])
    return { id: G.id(event.id), kind: G.one(event.kind, ['user', 'assistant', 'thinking', 'tool', 'permission', 'error', 'notice']), text: G.text(event.text, 65536, true, true), state: G.one(event.state, ['pending', 'running', 'done', 'failed', 'cancelled']) }
  }))
  return result
}
export function project(method, value, input) {
  if (method === 'sessions.list') {
    G.keys(value, ['asOf', 'agents', 'projects', 'sessions'])
    return { asOf: G.time(value.asOf), agents: G.unique(G.array(value.agents, 100).map(row => { G.keys(row, ['id', 'name', 'available']); return { id: G.id(row.id), name: G.text(row.name, 128), available: G.bool(row.available) } })),
      projects: G.unique(G.array(value.projects, 100).map(row => { G.keys(row, ['id', 'name']); return { id: G.id(row.id), name: G.text(row.name, 200) } })), sessions: G.unique(G.array(value.sessions, 500).map(row => session(row))) }
  }
  if (method === 'sessions.read' || method === 'sessions.start') {
    const result = session(value, true)
    if (method === 'sessions.read' && result.id !== input.sessionId) G.fail('RESULT_INVALID')
    if (method === 'sessions.start' && ['agentId', 'projectId', 'modelId'].some(key => result[key] !== input[key])) G.fail('RESULT_INVALID')
    return result
  }
  if (method === 'sessions.send') {
    G.keys(value, ['sessionId', 'clientMessageId', 'state'])
    if (value.sessionId !== input.sessionId || value.clientMessageId !== input.clientMessageId) G.fail('RESULT_INVALID')
    return { sessionId: G.id(value.sessionId), clientMessageId: G.id(value.clientMessageId), state: G.one(value.state, ['queued', 'accepted']) }
  }
  G.keys(value, ['sessionId', 'state'])
  if (value.sessionId !== input.sessionId) G.fail('RESULT_INVALID')
  return { sessionId: G.id(value.sessionId), state: G.one(value.state, STATES) }
}
