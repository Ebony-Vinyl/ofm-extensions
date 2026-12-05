import { fail, object, result, text, count, list, metrics, sumKnown, dayCardHitRate } from './guard.mjs'
export const PACKAGE_ID = 'page-day-card', VERSION = '0.1.0'
export const PAGE = { id: 'day-card', title: 'Day card', entry: 'page/index.html', group: 'Observability', order: 44, rpcMethods: ['card.read', 'image.export'], csp: { connectSrc: ["'none'"], scriptSrc: ["'self'"] } }
function dateOf(value, code = 'PAGE_INPUT_INVALID') {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value) || value < '1900-01-01' || value > '9999-12-31') fail(code)
  const time = Date.parse(value + 'T00:00:00Z')
  if (!Number.isFinite(time) || new Date(time).toISOString().slice(0, 10) !== value) fail(code)
  return value
}
const shifted = (date, delta) => new Date(Date.parse(date + 'T00:00:00Z') + delta * 86400000).toISOString().slice(0, 10)
export function prepareRequest(method, input) {
  if (method === 'image.export') {
    object(input, ['action', 'png'])
    if (!['copy', 'save'].includes(input.action) || typeof input.png !== 'string' || input.png.length > 1800000 || !/^data:image\/png;base64,iVBORw0KGgo[A-Za-z0-9+/]*={0,2}$/.test(input.png)) fail('PAGE_INPUT_INVALID')
    return { action: input.action, png: input.png }
  }
  object(input, ['date', 'span'])
  const date = dateOf(input.date)
  if (!['day', 'week', 'month', 'all'].includes(input.span)) fail('PAGE_INPUT_INVALID')
  const from = input.span === 'all' ? 'all' : shifted(date, input.span === 'week' ? -6 : input.span === 'month' ? -29 : 0)
  return { date, span: input.span, from }
}
export function cardOf(raw, query) {
  result(raw)
  const asOf = count(raw.asOf, false, 'PAGE_RESULT_INVALID'), today = dateOf(raw.today, 'PAGE_RESULT_INVALID'), timeZone = text(raw.timeZone, 80, false, 'PAGE_RESULT_INVALID')
  try { new Intl.DateTimeFormat('en', { timeZone }) } catch { fail('PAGE_RESULT_INVALID') }
  if (query.date > today) fail('PAGE_INPUT_INVALID')
  const totals = metrics(raw.totals), ids = new Set()
  const agents = list(raw.agents, 100).map(row => {
    result(row); const id = text(row.id, 128, false, 'PAGE_RESULT_INVALID')
    if (ids.has(id)) fail('PAGE_RESULT_INVALID'); ids.add(id)
    const models = new Set()
    return { id, name: text(row.name ?? id, 128, false, 'PAGE_RESULT_INVALID'), totals: metrics(row.totals), models: list(row.models, 200).map(model => {
      result(model); const id = text(model.id, 256, false, 'PAGE_RESULT_INVALID')
      if (models.has(id)) fail('PAGE_RESULT_INVALID'); models.add(id)
      return { id, totals: metrics(model.totals) }
    }) }
  })
  const dates = new Map()
  for (const day of list(raw.days, 10000)) {
    result(day); const date = dateOf(day.date, 'PAGE_RESULT_INVALID')
    if (dates.has(date)) fail('PAGE_RESULT_INVALID')
    dates.set(date, { date, calls: count(day.calls, true, 'PAGE_RESULT_INVALID'), tokens: count(day.tokens, true, 'PAGE_RESULT_INVALID') })
  }
  const days = [...dates.values()].filter(row => row.date <= query.date), complete = raw.historyComplete === true
  let streak = null
  if (complete) {
    let end = query.date
    if (end === today && !(dates.get(end)?.calls > 0)) end = shifted(end, -1)
    streak = 0
    while (dates.get(end)?.calls > 0) { streak++; end = shifted(end, -1) }
  }
  const baseline = days.filter(row => query.from !== 'all' && row.date < query.from && row.calls > 0)
  const sum = sumKnown(baseline.map(row => row.tokens)), averageTokens = complete && baseline.length && sum !== null ? sum / baseline.length : null
  const totalTokens = sumKnown([totals.tokens.input, totals.tokens.output, totals.tokens.cacheRead, totals.tokens.cacheWrite])
  return { date: query.date, from: query.from, span: query.span, today, asOf, timeZone, totals, agents, totalTokens, cacheHitRate: dayCardHitRate(totals.tokens), streak, activeDays: complete ? days.filter(row => (query.from === 'all' || row.date >= query.from) && row.calls > 0).length : null, averageTokens, relativeTokens: totalTokens !== null && averageTokens > 0 ? totalTokens / averageTokens : null }
}
