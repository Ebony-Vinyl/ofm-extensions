import { createGuard } from './rpc.mjs'
export const G = createGuard('HARNESSWEIGHT')
export const PACKAGE_ID = 'page-harnessweight', VERSION = '0.1.0', PORT = 'harnessReadModel'
export const PAGE = { id: 'harnessweight', title: 'HarnessWeight', entry: 'page/index.html', rpcMethods: ['harness.query'], csp: { connectSrc: ["'none'"], scriptSrc: ["'self'"] } }
export const MUTATIONS = []
export function prepareRequest(method, input = {}, context = {}) {
  if (context.owner !== true) G.fail('SCOPE_DENIED')
  if (!PAGE.rpcMethods.includes(method)) G.fail('METHOD_DENIED')
  G.safe(input); G.keys(input, ['period'])
  return { pageId: PAGE.id, method, operation: 'query', input: { period: G.one(input.period, ['today', '7d', '30d']) } }
}
function median(rows) {
  if (!rows.length) return null
  const sorted = [...rows].sort((a, b) => a - b), mid = Math.floor(sorted.length / 2)
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2
}
function agentOf(row) {
  G.keys(row, ['id', 'name', 'calls', 'failed', 'input', 'output', 'cacheRead', 'cacheWrite', 'latencies', 'toolSamples', 'inFlight', 'sessionDurations', 'protocols'])
  const result = { id: G.id(row.id), name: G.text(row.name, 200) }
  for (const key of ['calls', 'failed', 'input', 'output', 'cacheRead', 'cacheWrite', 'inFlight']) result[key] = G.count(row[key])
  if (result.calls !== null && result.failed !== null && result.failed > result.calls) G.fail('INPUT_INVALID')
  const latencies = G.array(row.latencies, 10000).map(value => G.number(value, false)), durations = G.array(row.sessionDurations, 10000).map(value => G.number(value, false)).filter(value => value <= 21600000)
  const samples = G.array(row.toolSamples, 10000).map(sample => { G.keys(sample, ['count', 'bytes']); return { count: G.count(sample.count, false), bytes: G.count(sample.bytes, false) } })
  result.prompt = G.sum([result.input, result.cacheRead, result.cacheWrite])
  result.fullPriceTokens = G.sum([result.input, result.cacheWrite])
  result.cacheRate = result.prompt > 0 && result.cacheRead !== null ? result.cacheRead / result.prompt : null
  result.errorRate = result.calls > 0 && result.failed !== null ? result.failed / result.calls : null
  result.p50ms = median(latencies)
  result.tools = samples.length ? { samples: samples.length, averageCount: G.sum(samples.map(sample => sample.count)) / samples.length, averageBytes: G.sum(samples.map(sample => sample.bytes)) / samples.length, estimatedTokens: G.sum(samples.map(sample => sample.bytes)) / samples.length / 3.5, estimated: true, bytesPerToken: 3.5 } : null
  result.session = { measured: durations.length, p50ms: median(durations) }
  result.protocols = G.unique(G.array(row.protocols, 10).map(value => G.one(value, ['chat', 'responses', 'messages', 'unknown'])), value => value)
  return result
}
export function project(_method, value, input) {
  G.keys(value, ['asOf', 'timeZone', 'range', 'agents'])
  return { ...G.range(value), period: input.period, agents: G.unique(G.array(value.agents, 500).map(agentOf)).sort((a, b) => (b.prompt ?? -1) - (a.prompt ?? -1) || a.id.localeCompare(b.id)) }
}
