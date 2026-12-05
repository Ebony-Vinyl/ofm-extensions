import { mount, element, countText, dateText, metrics, table, chart } from './view.mjs'
const $ = id => document.getElementById(id)
const sum = rows => rows.some(value => value === null) ? null : rows.reduce((a, b) => a + b, 0)
const app = mount({ packageId: 'page-usage-board', pageId: 'usage-board', method: 'board.query', input: () => ({ period: $('period').value }), render(value) {
  const total = value.gateway
  metrics($('metrics'), [['本机网关调用', countText(total.calls)], ['网关错误', countText(total.errors)], ['输入 Token', countText(total.input)], ['网关记账费用', total.costs.map(row => row.currency + ' ' + countText(row.amount)).join(' / ') || '未知', '不同币种分列；不是实际支付金额']])
  $('range').textContent = dateText(value.range.from) + ' — ' + dateText(value.range.to) + ' / ' + value.timeZone
  $('remote').textContent = ({ disabled: '远端归因未启用', ready: '远端归因已提供，来源范围由宿主控制', error: '远端来源读取失败，不能解释为零用量', unknown: '远端归因状态未知' })[value.remote.state]
  $('quotas').replaceChildren(...value.quotas.map(row => { const card = element('article', undefined, 'card expiry-' + row.expiry); card.append(element('small', row.providerId + ' / ' + row.expiry), element('h3', row.label), element('strong', countText(row.remaining) + ' ' + row.unit), element('p', '已用 ' + countText(row.used) + ' / 上限 ' + countText(row.limit)), element('small', '重置 ' + dateText(row.resetsAt))); return card }))
  if (!value.quotas.length) $('quotas').append(element('p', '没有额度卡；不代表无限额度。', 'muted'))
  table($('providers'), ['归因 Provider', '调用', '输入', '输出', '缓存读', '缓存写'], value.providers.map(row => [row.id, ...['calls', 'input', 'output', 'cacheRead', 'cacheWrite'].map(key => countText(row[key]))]))
  const days = [...new Set(value.days.map(row => row.day))].sort()
  chart($('daily'), days, [{ label: '归因后的每日 Token', values: days.map(day => sum(value.days.filter(row => row.day === day).map(row => row.tokens))) }])
  const hourly = [...value.hourly].sort((a, b) => a.at - b.at)
  chart($('hourly'), hourly.map(row => new Date(row.at).toISOString().slice(5, 16).replace('T', ' ')), [{ label: '输入 Token（宿主口径）', values: hourly.map(row => row.input) }, { label: '缓存读 Token', values: hourly.map(row => row.cacheRead) }])
} })
$('period').addEventListener('change', () => app.refresh())
