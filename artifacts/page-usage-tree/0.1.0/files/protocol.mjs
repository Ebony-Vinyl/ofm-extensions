export const PACKAGE_ID = 'page-usage-tree'
export const VERSION = '0.1.0'
export const PAGE_ID = 'usage-tree'
export const PERIODS = ['today', '7d', '30d']
export const SORTS = ['tokens', 'calls', 'cost']
export const DEFAULTS = { period: 'today', sort: 'tokens', currency: '', includeCache: true }
export const record = value => value !== null && typeof value === 'object' && !Array.isArray(value)
export const fail = code => { throw new Error(code) }
export function preferencesOf(value) {
  if (!record(value) || Object.keys(value).some(key => !Object.hasOwn(DEFAULTS, key))) fail('USAGE_PREFERENCES_INVALID')
  const next = { ...DEFAULTS, ...value }
  if (!PERIODS.includes(next.period) || !SORTS.includes(next.sort) || !/^(?:[A-Z]{3})?$/.test(next.currency) || typeof next.includeCache !== 'boolean') fail('USAGE_PREFERENCES_INVALID')
  return next
}
function label(value, optional = false) {
  if (optional && value == null) return ''
  if (typeof value !== 'string' || !value.trim() || value.length > 256 || /[\u0000-\u001f\u007f]/.test(value)) fail('USAGE_RESULT_INVALID')
  return value
}
function count(value) {
  if (value == null) return null
  if (!Number.isSafeInteger(value) || value < 0) fail('USAGE_RESULT_INVALID')
  return value
}
function list(value, max) {
  if (!Array.isArray(value) || value.length > max) fail('USAGE_RESULT_INVALID')
  return value
}
export function totalsOf(value) {
  if (!record(value) || !record(value.tokens)) fail('USAGE_RESULT_INVALID')
  const tokens = {}
  for (const key of ['input', 'output', 'total', 'cacheRead', 'cacheWrite', 'unknownCalls']) tokens[key] = count(value.tokens[key])
  const seen = new Set()
  const costs = list(value.costs, 50).map(row => {
    if (!record(row) || !/^[A-Z]{3}$/.test(row.currency) || seen.has(row.currency) || typeof row.amount !== 'number' || !Number.isFinite(row.amount) || row.amount < 0) fail('USAGE_RESULT_INVALID')
    seen.add(row.currency)
    return { currency: row.currency, amount: row.amount }
  })
  return { calls: count(value.calls), errors: count(value.errors), tokens, costs, unknownCostCalls: count(value.unknownCostCalls) }
}
const plus = (left, right) => left == null || right == null ? null : left + right
export function mergeTotals(left, right) {
  const tokens = {}, costs = new Map(left.costs.map(row => [row.currency, row.amount]))
  for (const key of Object.keys(left.tokens)) tokens[key] = plus(left.tokens[key], right.tokens[key])
  for (const row of right.costs) costs.set(row.currency, (costs.get(row.currency) ?? 0) + row.amount)
  const result = { calls: plus(left.calls, right.calls), errors: plus(left.errors, right.errors), tokens, costs: [...costs].map(([currency, amount]) => ({ currency, amount })), unknownCostCalls: plus(left.unknownCostCalls, right.unknownCostCalls) }
  return totalsOf(result)
}
export function modelsOf(value) {
  const rows = new Map()
  for (const row of list(value, 10000)) {
    if (!record(row)) fail('USAGE_RESULT_INVALID')
    const modelId = label(row.modelId), totals = totalsOf(row.totals ?? row)
    const previous = rows.get(modelId)
    rows.set(modelId, { modelId, name: label(row.name, true) || modelId, totals: previous ? mergeTotals(previous.totals, totals) : totals })
  }
  return [...rows.values()]
}
function timestamp(value) {
  if (!Number.isSafeInteger(value) || value < 0 || value > 8640000000000000) fail('USAGE_RESULT_INVALID')
  return value
}
export function snapshotOf(value, period) {
  if (!record(value) || !record(value.range)) fail('USAGE_RESULT_INVALID')
  const timeZone = label(value.timeZone)
  try { new Intl.DateTimeFormat('en', { timeZone }) } catch { fail('USAGE_RESULT_INVALID') }
  const range = { from: timestamp(value.range.from), to: timestamp(value.range.to) }
  const asOf = timestamp(value.asOf)
  if (range.from > range.to || range.to !== asOf) fail('USAGE_RESULT_INVALID')
  let accountCount = 0, modelCount = 0
  const providerIds = new Set()
  const providers = list(value.providers, 500).map(provider => {
    if (!record(provider)) fail('USAGE_RESULT_INVALID')
    const providerId = label(provider.providerId)
    if (providerIds.has(providerId)) fail('USAGE_RESULT_INVALID')
    providerIds.add(providerId)
    const accountIds = new Set()
    const accounts = list(provider.accounts, 5000).map(account => {
      if (!record(account) || ++accountCount > 5000) fail('USAGE_RESULT_INVALID')
      let accountRef = null
      if (account.accountRef !== null) {
        const ref = account.accountRef
        if (!record(ref) || !/^[a-z][a-z0-9-]{1,47}$/.test(ref.packageId) || !/^[a-z][a-z0-9-]{1,47}$/.test(ref.providerId) || ref.providerId !== providerId || !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(ref.accountId)) fail('USAGE_RESULT_INVALID')
        accountRef = { packageId: ref.packageId, providerId: ref.providerId, accountId: ref.accountId }
      }
      const identity = JSON.stringify(accountRef)
      if (accountIds.has(identity)) fail('USAGE_RESULT_INVALID')
      accountIds.add(identity)
      const models = modelsOf(account.models)
      modelCount += models.length
      if (modelCount > 20000) fail('USAGE_RESULT_INVALID')
      return { accountRef, label: label(account.label), totals: totalsOf(account.totals), models, modelsIncomplete: account.modelsIncomplete === true || models.length === 0 && account.totals.calls !== 0 }
    })
    return { providerId, name: label(provider.name, true) || providerId, totals: totalsOf(provider.totals), accounts }
  })
  return { period, asOf, timeZone, range, totals: totalsOf(value.totals), models: modelsOf(value.models), providers }
}
