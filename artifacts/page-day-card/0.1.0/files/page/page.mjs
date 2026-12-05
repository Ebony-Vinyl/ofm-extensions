import { $, node, table, numberText, mount } from './client.mjs'
let generation = 0, disposed = false, current
$('date').value = new Date().toISOString().slice(0, 10)
const currencyText = value => value.costs.map(row => row.currency + ' ' + numberText(row.amount)).join(' · ') + (value.unknownCostCalls === 0 ? '' : ' / 部分费用未知')
function paint(card) {
  const canvas = $('receipt'), context = canvas.getContext('2d'), lines = [
    'OFM / DAILY FIELD NOTES', card.span.toUpperCase() + ' · ' + card.date, card.from === card.date ? card.timeZone : card.from + ' — ' + card.date,
    '──────────────────────────────────', currencyText(card.totals), '请求 ' + numberText(card.totals.calls) + ' / 错误 ' + numberText(card.totals.errors),
    '连续天数 ' + numberText(card.streak) + ' / 活跃天数 ' + numberText(card.activeDays), '总 Token ' + numberText(card.totalTokens),
    '日均 Token ' + numberText(card.averageTokens) + ' / 倍数 ' + numberText(card.relativeTokens), '缓存命中 ' + (card.cacheHitRate === null ? '未知' : (card.cacheHitRate * 100).toFixed(1) + '%'), '──────────────────────────────────'
  ]
  for (const agent of card.agents) { lines.push(agent.name + ' / ' + numberText(agent.totals.calls) + ' calls'); for (const model of agent.models) lines.push('  ' + model.id + ' · ' + currencyText(model.totals)) }
  lines.push('──────────────────────────────────', 'UNKNOWN IS NOT ZERO', '费用按原币种分别列示，未做汇率转换。')
  canvas.width = 960; canvas.height = Math.max(1000, 140 + lines.length * 42)
  context.fillStyle = '#f8f3e6'; context.fillRect(0, 0, canvas.width, canvas.height)
  context.fillStyle = '#173d38'; context.font = '26px Consolas, monospace'; context.textBaseline = 'top'
  lines.forEach((line, index) => context.fillText(line, 48, 55 + index * 42, 864))
  $('receipt').setAttribute('aria-label', lines.join('\n'))
  $('accessible').replaceChildren(table(['项目', '值'], [['日期', card.date], ['调用', numberText(card.totals.calls)], ['费用', currencyText(card.totals)], ['Token', numberText(card.totalTokens)], ['连续天数', numberText(card.streak)]]))
}
async function refresh() {
  const active = ++generation; current = undefined; $('save').disabled = true; $('copy').disabled = true; $('status').textContent = '正在读取日用量…'
  try {
    const value = await client.rpc('card.read', { date: $('date').value, span: $('span').value })
    if (!disposed && active === generation) { current = value; paint(value); $('save').disabled = false; $('copy').disabled = false; $('status').textContent = '卡片已生成 · 数据时区 ' + value.timeZone + ' · 导出依赖宿主图像端口' }
  } catch { if (!disposed && active === generation) { const canvas = $('receipt'); canvas.width = canvas.width; $('accessible').replaceChildren(); $('status').textContent = '读取失败或日用量端口未接入；没有生成零费用卡片。' } }
}
for (const action of ['save', 'copy']) $(action).addEventListener('click', async () => {
  if (!current) return
  $('save').disabled = true; $('copy').disabled = true
  try { await client.rpc('image.export', { action, png: $('receipt').toDataURL('image/png') }); if (!disposed) $('status').textContent = action === 'copy' ? '宿主确认已复制 PNG。' : '宿主确认已保存 PNG。' }
  catch { if (!disposed) $('status').textContent = 'PNG 未导出：宿主图像端口不可用、拒绝或图片过大。' }
  finally { if (!disposed && current) { $('save').disabled = false; $('copy').disabled = false } }
})
$('refresh').addEventListener('click', refresh)
const client = mount('page-day-card', 'day-card', () => { $('refresh').disabled = false; refresh() })
window.addEventListener('pagehide', () => { disposed = true; generation++; current = undefined }, { once: true })
