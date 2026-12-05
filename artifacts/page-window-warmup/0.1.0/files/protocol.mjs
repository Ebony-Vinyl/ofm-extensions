import { createGuard } from './rpc.mjs'
export const G = createGuard('WARMUP')
export const PACKAGE_ID = 'page-window-warmup', VERSION = '0.1.0', PORT = 'warmup'
export const PAGE = { id: 'window-warmup', title: '窗口预热', entry: 'page/index.html', rpcMethods: ['tasks.query', 'tasks.save', 'tasks.remove', 'tasks.run'], csp: { connectSrc: ["'none'"], scriptSrc: ["'self'"] } }
export const MUTATIONS = ['tasks.save', 'tasks.remove', 'tasks.run']
function triggerOf(value) {
  G.keys(value, ['kind', 'hours', 'anchor', 'time', 'timeZone', 'windowId'])
  if (value.kind === 'every') {
    G.keys(value, ['kind', 'hours', 'anchor']); const hours = G.number(value.hours, false, 168)
    if (hours < 1) G.fail('INPUT_INVALID')
    return { kind: 'every', hours, anchor: G.time(value.anchor) }
  }
  if (value.kind === 'daily') {
    G.keys(value, ['kind', 'time', 'timeZone'])
    if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(value.time)) G.fail('INPUT_INVALID')
    const timeZone = G.text(value.timeZone, 80)
    try { new Intl.DateTimeFormat('en', { timeZone }) } catch { G.fail('INPUT_INVALID') }
    return { kind: 'daily', time: value.time, timeZone }
  }
  G.keys(value, ['kind', 'windowId']); G.one(value.kind, ['window'])
  return { kind: 'window', windowId: G.id(value.windowId) }
}
export function taskOf(value, fromHost = false) {
  G.keys(value, ['id', 'name', 'enabled', 'targetId', 'modelId', 'trigger', ...(fromHost ? ['message', 'maxOutputTokens'] : [])])
  if (fromHost && (value.message !== undefined && value.message !== 'hi' || value.maxOutputTokens !== undefined && value.maxOutputTokens !== 16)) G.fail('INPUT_INVALID')
  return { id: G.id(value.id), name: G.text(value.name, 80), enabled: G.bool(value.enabled), targetId: G.id(value.targetId), modelId: G.text(value.modelId, 256, true), trigger: triggerOf(value.trigger), message: 'hi', maxOutputTokens: 16 }
}
export function prepareRequest(method, input = {}, context = {}) {
  if (context.owner !== true) G.fail('SCOPE_DENIED')
  if (!PAGE.rpcMethods.includes(method)) G.fail('METHOD_DENIED')
  G.safe(input)
  let data, operation = method.split('.')[1]
  if (method === 'tasks.query') { G.keys(input, []); data = {}; operation = 'query' }
  else if (method === 'tasks.save') {
    G.keys(input, ['expectedRevision', 'task', 'consent']); if (input.consent !== true) G.fail('INPUT_INVALID')
    data = { expectedRevision: G.count(input.expectedRevision, false), task: taskOf(input.task) }
  } else if (method === 'tasks.remove') {
    G.keys(input, ['expectedRevision', 'taskId']); data = { expectedRevision: G.count(input.expectedRevision, false), taskId: G.id(input.taskId) }
  } else {
    G.keys(input, ['taskId', 'requestId', 'consent']); if (input.consent !== true) G.fail('INPUT_INVALID')
    data = { taskId: G.id(input.taskId), requestId: G.id(input.requestId), message: 'hi', maxOutputTokens: 16 }
  }
  return { pageId: PAGE.id, method, operation, input: data }
}
function runOf(value) {
  G.keys(value, ['taskId', 'requestId', 'state', 'at', 'modelId'])
  return { taskId: G.id(value.taskId), requestId: G.id(value.requestId), state: G.one(value.state, ['sent', 'failed', 'unknown', 'skipped']), at: G.time(value.at), modelId: G.text(value.modelId, 256, true) }
}
export function project(method, value, input) {
  if (method === 'tasks.query') {
    G.keys(value, ['asOf', 'revision', 'targets', 'tasks', 'runs'])
    return { asOf: G.time(value.asOf), revision: G.count(value.revision, false), targets: G.unique(G.array(value.targets, 500).map(row => {
      G.keys(row, ['id', 'label', 'models', 'windows'])
      return { id: G.id(row.id), label: G.text(row.label, 200), models: G.unique(G.array(row.models, 500).map(model => G.text(model)), row => row), windows: G.unique(G.array(row.windows, 50).map(id => G.id(id)), row => row) }
    })), tasks: G.unique(G.array(value.tasks, 100).map(row => taskOf(row, true))), runs: G.array(value.runs, 500).map(runOf) }
  }
  if (method === 'tasks.run') {
    const result = runOf(value)
    if (result.taskId !== input.taskId || result.requestId !== input.requestId) G.fail('RESULT_INVALID')
    return result
  }
  G.keys(value, method === 'tasks.save' ? ['revision', 'task'] : ['revision', 'removed'])
  if (value.revision !== input.expectedRevision + 1) G.fail('RESULT_INVALID')
  if (method === 'tasks.save') {
    const task = taskOf(value.task, true)
    if (JSON.stringify(task) !== JSON.stringify(input.task)) G.fail('RESULT_INVALID')
    return { revision: value.revision, task }
  }
  if (value.removed !== input.taskId) G.fail('RESULT_INVALID')
  return { revision: value.revision, removed: G.id(value.removed) }
}
