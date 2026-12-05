export const text = language => String(language).toLowerCase().startsWith('zh') ? {
  title: '账号用量', today: '今天', '7d': '7 天', '30d': '30 天', calls: '调用', errors: '错误', tokens: 'Token', cost: '费用', models: '模型', refresh: '刷新', sort: '排序', currency: '费用排序币种', all: '选择币种', cache: 'Token 含缓存', empty: '这段时间没有模型调用记录。', unknown: '未知', tokenUnknown: '次调用 Token 未知', unpriced: '次调用费用未知', noPrice: '费用未知', partial: '部分数据未知', waiting: '等待安全宿主连接。', loading: '正在读取用量…', failed: '无法读取用量，请重试。', stale: '显示上次读取；刷新失败。', saved: '偏好已保存。', unsaved: '偏好仅在当前页面生效。', conflict: '偏好未保存；请重新打开页面后重试。', range: '统计范围', updated: '更新于', input: '输入', output: '输出', cacheRead: '缓存读', cacheWrite: '缓存写', costSort: '多币种费用需要先选择排序币种。', errorRate: '错误率', asOf: '数据时间', incomplete: '模型明细不完整。', account: '账号', provider: '供应商', expand: '全部展开', collapse: '全部收起'
} : {
  title: 'Account usage', today: 'Today', '7d': '7 days', '30d': '30 days', calls: 'Calls', errors: 'Errors', tokens: 'Tokens', cost: 'Cost', models: 'Models', refresh: 'Refresh', sort: 'Sort', currency: 'Cost sort currency', all: 'Choose currency', cache: 'Include cache in tokens', empty: 'No model calls in this period.', unknown: 'Unknown', tokenUnknown: 'calls with unknown tokens', unpriced: 'calls with unknown cost', noPrice: 'Cost unknown', partial: 'Some data is unknown', waiting: 'Waiting for secure host connection.', loading: 'Reading usage…', failed: 'Could not read usage. Try again.', stale: 'Showing the last read; refresh failed.', saved: 'Preferences saved.', unsaved: 'Preferences apply to this page only.', conflict: 'Preferences were not saved; reopen this page before retrying.', range: 'Range', updated: 'Updated', input: 'Input', output: 'Output', cacheRead: 'Cache read', cacheWrite: 'Cache write', costSort: 'Choose a currency before sorting costs from multiple currencies.', errorRate: 'Error rate', asOf: 'As of', incomplete: 'Model details are incomplete.', account: 'Account', provider: 'Provider', expand: 'Expand all', collapse: 'Collapse all'
}
export function count(value, words) { return value == null ? words.unknown : new Intl.NumberFormat(undefined, { maximumFractionDigits: 0 }).format(value) }
export function tokenCount(totals, includeCache) {
  const tokens = totals.tokens
  if (tokens.total == null || includeCache && (tokens.cacheRead == null || tokens.cacheWrite == null)) return null
  return tokens.total + (includeCache ? tokens.cacheRead + tokens.cacheWrite : 0)
}
export function costText(totals, words) {
  const parts = totals.costs.map(row => `${row.currency} ${new Intl.NumberFormat(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 6 }).format(row.amount)}`)
  if (totals.unknownCostCalls == null) parts.push(words.noPrice)
  else if (totals.unknownCostCalls > 0) parts.push(`${count(totals.unknownCostCalls, words)} ${words.unpriced}`)
  return parts.join(' · ') || (totals.calls === 0 && totals.unknownCostCalls === 0 ? '—' : words.noPrice)
}
export function currenciesOf(snapshot) {
  const values = new Set(snapshot.totals.costs.map(row => row.currency))
  function visit(totals) { for (const row of totals.costs) values.add(row.currency) }
  for (const row of snapshot.models) visit(row.totals)
  for (const provider of snapshot.providers ?? []) {
    visit(provider.totals)
    for (const account of provider.accounts) { visit(account.totals); for (const model of account.models) visit(model.totals) }
  }
  return [...values].sort()
}
export function sortRows(rows, preferences, currencies) {
  const currency = currencies.includes(preferences.currency) ? preferences.currency : currencies.length === 1 ? currencies[0] : ''
  const metric = row => {
    const totals = row.totals
    if (preferences.sort === 'calls') return totals.calls
    if (preferences.sort === 'cost') return currency ? totals.costs.find(cost => cost.currency === currency)?.amount ?? null : null
    return tokenCount(totals, preferences.includeCache)
  }
  return [...rows].sort((left, right) => {
    const a = metric(left), b = metric(right)
    return (a == null && b == null ? 0 : a == null ? 1 : b == null ? -1 : b - a) || String(left.name ?? left.label ?? left.modelId).localeCompare(String(right.name ?? right.label ?? right.modelId))
  })
}

export function tokenText(totals, includeCache, words) {
  let value = count(tokenCount(totals, includeCache), words)
  if (totals.tokens.unknownCalls == null) value += ' · ' + words.partial
  else if (totals.tokens.unknownCalls > 0) value += ' · ' + count(totals.tokens.unknownCalls, words) + ' ' + words.tokenUnknown
  return value
}
