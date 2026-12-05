import { fail, object, result, text, count, list, sumKnown, hitRate } from './guard.mjs'
export const PACKAGE_ID = 'page-amp-usage', VERSION = '0.1.0'
export const PAGE = { id: 'amp-usage', title: 'Amp usage', entry: 'page/index.html', group: 'Observability', order: 43, rpcMethods: ['usage.query', 'usage.sync'], csp: { connectSrc: ["'none'"], scriptSrc: ["'self'"] } }
export function prepareRequest(method, input) {
  object(input, method === 'usage.sync' ? ['from', 'to', 'bucket', 'confirmed'] : ['from', 'to', 'bucket'])
  const from = count(input.from), to = count(input.to)
  if (from >= to || to > 8640000000000000 || !['hour', 'day'].includes(input.bucket) || method === 'usage.sync' && input.confirmed !== true) fail('PAGE_INPUT_INVALID')
  return { from, to, bucket: input.bucket }
}
export function recordsOf(raw) {
  result(raw); count(raw.asOf, false, 'PAGE_RESULT_INVALID')
  const records = new Map()
  for (const row of list(raw.records, 10000)) {
    result(row)
    const value = { id: text(row.id, 256, false, 'PAGE_RESULT_INVALID'), at: count(row.at, false, 'PAGE_RESULT_INVALID'), modelId: text(row.modelId, 256, false, 'PAGE_RESULT_INVALID') }
    if (value.at > 8640000000000000) fail('PAGE_RESULT_INVALID')
    for (const key of ['input', 'output', 'cacheRead', 'cacheWrite']) value[key] = count(row[key], true, 'PAGE_RESULT_INVALID')
    const previous = records.get(value.id)
    if (previous && JSON.stringify(previous) !== JSON.stringify(value)) fail('AMP_ID_CONFLICT')
    records.set(value.id, value)
  }
  return [...records.values()]
}
function aggregate(records) {
  const tokens = Object.fromEntries(['input', 'output', 'cacheRead', 'cacheWrite'].map(key => [key, sumKnown(records.map(row => row[key]))]))
  return { calls: records.length, tokens, totalTokens: sumKnown(Object.values(tokens)), cacheHitRate: hitRate(tokens), cost: null }
}
export function usageOf(raw, range) {
  const records = recordsOf(raw).filter(row => row.at >= range.from && row.at < range.to)
  const groups = new Map(), models = new Map(), step = range.bucket === 'hour' ? 3600000 : 86400000
  for (const row of records) {
    const at = Math.floor(row.at / step) * step
    if (!groups.has(at)) groups.set(at, [])
    groups.get(at).push(row)
    if (!models.has(row.modelId)) models.set(row.modelId, [])
    models.get(row.modelId).push(row)
  }
  const issues = list(raw.issues ?? [], 100).map(row => { result(row); return { code: text(row.code, 80, false, 'PAGE_RESULT_INVALID'), count: count(row.count, false, 'PAGE_RESULT_INVALID') } })
  return { asOf: raw.asOf, range, timeZone: 'UTC', ...aggregate(records), buckets: [...groups].sort((a, b) => a[0] - b[0]).map(([at, rows]) => ({ at, ...aggregate(rows) })), models: [...models].sort((a, b) => a[0].localeCompare(b[0])).map(([modelId, rows]) => ({ modelId, ...aggregate(rows) })), issues }
}
