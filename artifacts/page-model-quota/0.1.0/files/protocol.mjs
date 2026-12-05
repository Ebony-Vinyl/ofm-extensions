import { createGuard } from './rpc.mjs'
export const G = createGuard('MODEL_QUOTA')
export const PACKAGE_ID = 'page-model-quota', VERSION = '0.1.0', PORT = 'quotaReadModel'
export const PAGE = { id: 'model-quota', title: '模型剩余额度', entry: 'page/index.html', rpcMethods: ['quota.query'], csp: { connectSrc: ["'none'"], scriptSrc: ["'self'"] } }
export const MUTATIONS = []
export function prepareRequest(method, input = {}, context = {}) {
  if (context.owner !== true) G.fail('SCOPE_DENIED')
  if (!PAGE.rpcMethods.includes(method)) G.fail('METHOD_DENIED')
  G.safe(input); G.keys(input, [])
  return { pageId: PAGE.id, method, operation: 'query', input: {} }
}
function modelKey(value) {
  const clean = G.text(value).trim().replace(/@\d+(?:\.\d+)?[km]$/i, '').replace(/\[\d+(?:\.\d+)?[km]\]$/i, '').replace(/[-_]\d+k$/i, '').trim().toLowerCase()
  return G.text(clean)
}
function poolOf(value) {
  G.keys(value, ['id', 'accountKey', 'providerId', 'label', 'kind', 'durationHours', 'remainingPercent', 'resetsAt', 'rounds'])
  const kind = G.one(value.kind, ['rate', 'credit', 'aggregate', 'token', 'unsupported']), durationHours = G.number(value.durationHours)
  if (kind === 'rate' && !(durationHours > 0)) G.fail('INPUT_INVALID')
  return { id: G.id(value.id), accountKey: G.id(value.accountKey), providerId: G.id(value.providerId), label: G.text(value.label, 200), kind, durationHours, remainingPercent: G.number(value.remainingPercent, true, 100), resetsAt: G.time(value.resetsAt, true),
    rounds: G.array(value.rounds, 100).map(round => {
      G.keys(round, ['calls', 'percentDrop', 'models'])
      return { calls: G.count(round.calls, false), percentDrop: G.number(round.percentDrop, false, 100), models: G.unique(G.array(round.models, 200).map(row => { G.keys(row, ['modelId', 'tokens']); return { modelId: G.text(row.modelId), tokens: G.count(row.tokens) } }), row => row.modelId) }
    }) }
}
function estimate(pool) {
  const base = { id: pool.id, accountKey: pool.accountKey, providerId: pool.providerId, label: pool.label, remainingPercent: pool.remainingPercent, resetsAt: pool.resetsAt, estimated: true }
  if (pool.kind === 'unsupported') return { ...base, state: 'unknown', estimatedTokens: null, confidence: 'unknown', reason: 'unsupported-unit', models: [] }
  if (pool.remainingPercent === 0) return { ...base, state: 'known', estimatedTokens: 0, confidence: 'unknown', reason: 'exhausted', models: [] }
  const rounds = pool.rounds.filter(round => round.calls >= 5 && round.percentDrop >= 3 && round.models.length && round.models.every(row => row.tokens !== null)).map(round => ({ ...round, total: G.sum(round.models.map(row => row.tokens)) })).filter(round => round.total > 0)
  if (pool.remainingPercent === null || !rounds.length) return { ...base, state: 'unknown', estimatedTokens: null, confidence: 'unknown', reason: 'insufficient-history', models: [] }
  const ratios = rounds.map(round => round.total / round.percentDrop).sort((a, b) => a - b), mid = Math.floor(ratios.length / 2)
  const ratio = ratios.length % 2 ? ratios[mid] : (ratios[mid - 1] + ratios[mid]) / 2
  const estimatedTokens = G.number(pool.remainingPercent * ratio, false), weights = new Map()
  for (const round of rounds) for (const row of round.models) { const id = modelKey(row.modelId); weights.set(id, G.sum([weights.get(id) ?? 0, row.tokens])) }
  const denominator = G.sum([...weights.values()])
  const models = [...weights].map(([id, tokens]) => ({ id, estimatedTokens: G.number(estimatedTokens * tokens / denominator, false) }))
  return { ...base, state: 'known', estimatedTokens, confidence: ratios.length > 1 ? 'median' : 'single', reason: 'historical-estimate', models }
}
export function project(_method, value) {
  G.keys(value, ['asOf', 'pools'])
  const asOf = G.time(value.asOf), pools = G.unique(G.array(value.pools, 1000).map(poolOf)), groups = new Map()
  for (const pool of pools) { const key = JSON.stringify([pool.providerId, pool.accountKey]); if (!groups.has(key)) groups.set(key, []); groups.get(key).push(pool) }
  const selected = []
  for (const group of groups.values()) {
    const rates = group.filter(pool => pool.kind === 'rate').sort((a, b) => b.durationHours - a.durationHours || (a.remainingPercent ?? -1) - (b.remainingPercent ?? -1) || a.id.localeCompare(b.id))
    if (rates.length) selected.push(rates[0])
    const aggregate = group.filter(pool => pool.kind === 'aggregate')
    if (aggregate.length > 1) G.fail('INPUT_INVALID')
    selected.push(...(aggregate.length ? aggregate : group.filter(pool => pool.kind === 'credit')), ...group.filter(pool => ['token', 'unsupported'].includes(pool.kind)))
  }
  const report = selected.map(estimate), models = new Map()
  for (const pool of report) for (const model of pool.models) {
    const current = models.get(model.id) ?? { id: model.id, estimatedTokens: 0, poolIds: [] }
    current.estimatedTokens = G.sum([current.estimatedTokens, model.estimatedTokens]); current.poolIds.push(pool.id); models.set(model.id, current)
  }
  const known = report.filter(pool => pool.estimatedTokens !== null), state = known.length === 0 ? 'unknown' : known.length === report.length ? 'known' : 'partial'
  const knownTokens = G.sum(known.map(pool => pool.estimatedTokens))
  return { asOf, state, estimated: true, totalTokens: state === 'known' ? knownTokens : null, knownTokens, models: [...models.values()].sort((a, b) => b.estimatedTokens - a.estimatedTokens || a.id.localeCompare(b.id)), pools: report }
}
