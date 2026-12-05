import { createGuard } from './rpc.mjs'
export const G = createGuard('USAGE_BOARD')
export const PACKAGE_ID = 'page-usage-board', VERSION = '0.1.0', PORT = 'usageBoardReadModel'
export const PAGE = { id: 'usage-board', title: '用量看板', entry: 'page/index.html', rpcMethods: ['board.query'], csp: { connectSrc: ["'none'"], scriptSrc: ["'self'"] } }
export const MUTATIONS = []
export function prepareRequest(method, input = {}, context = {}) {
  if (context.owner !== true) G.fail('SCOPE_DENIED')
  if (!PAGE.rpcMethods.includes(method)) G.fail('METHOD_DENIED')
  G.safe(input); G.keys(input, ['period'])
  return { pageId: PAGE.id, method, operation: 'query', input: { period: G.one(input.period, ['today', '7d', '30d']) } }
}
function costsOf(rows) {
  return G.unique(G.array(rows, 20).map(row => {
    G.keys(row, ['currency', 'amount'])
    if (!/^[A-Z]{3}$/.test(row.currency)) G.fail('INPUT_INVALID')
    return { currency: row.currency, amount: G.number(row.amount) }
  }), row => row.currency)
}
function totals(value, gateway = false) {
  G.keys(value, gateway ? ['calls', 'errors', 'input', 'output', 'cacheRead', 'cacheWrite', 'costs'] : ['id', 'calls', 'input', 'output', 'cacheRead', 'cacheWrite'])
  const result = {}
  for (const key of ['calls', 'input', 'output', 'cacheRead', 'cacheWrite']) result[key] = G.count(value[key])
  if (gateway) {
    result.errors = G.count(value.errors); result.costs = costsOf(value.costs)
    if (result.calls !== null && result.errors !== null && result.errors > result.calls) G.fail('INPUT_INVALID')
  } else result.id = G.id(value.id)
  return result
}
export function project(_method, value, input) {
  G.keys(value, ['asOf', 'range', 'timeZone', 'gateway', 'providers', 'days', 'hourly', 'quotas', 'remote'])
  const range = G.range(value)
  G.keys(value.remote, ['state'])
  const quotas = G.unique(G.array(value.quotas, 1000).map(row => {
    G.keys(row, ['subscriptionId', 'accountId', 'label', 'providerId', 'used', 'limit', 'unit', 'resetsAt'])
    const used = G.number(row.used), limit = G.number(row.limit), resetsAt = G.time(row.resetsAt, true)
    return { subscriptionId: G.id(row.subscriptionId), accountId: G.id(row.accountId), label: G.text(row.label, 200), providerId: G.id(row.providerId), used, limit, unit: G.text(row.unit, 80), resetsAt, remaining: used === null || limit === null ? null : Math.max(0, limit - used),
      expiry: resetsAt === null ? 'unknown' : resetsAt <= range.asOf ? 'expired' : resetsAt - range.asOf <= 86400000 ? 'urgent' : resetsAt - range.asOf <= 604800000 ? 'soon' : 'later' }
  }), row => JSON.stringify([row.subscriptionId, row.accountId]))
  return { ...range, period: input.period, gateway: totals(value.gateway, true), providers: G.unique(G.array(value.providers, 500).map(row => totals(row))),
    days: G.unique(G.array(value.days, 16000).map(row => {
      G.keys(row, ['day', 'providerId', 'tokens']); const day = G.text(row.day, 10)
      if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || !Number.isFinite(Date.parse(day)) || new Date(day).toISOString().slice(0, 10) !== day) G.fail('INPUT_INVALID')
      return { day, providerId: G.id(row.providerId), tokens: G.count(row.tokens) }
    }), row => JSON.stringify([row.day, row.providerId])),
    hourly: G.unique(G.array(value.hourly, 24).map(row => { G.keys(row, ['at', 'input', 'cacheRead']); return { at: G.time(row.at), input: G.count(row.input), cacheRead: G.count(row.cacheRead) } }), row => row.at),
    quotas, remote: { state: G.one(value.remote.state, ['disabled', 'ready', 'error', 'unknown']) } }
}
