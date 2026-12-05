import { mount, countText, percentText, dateText, table } from './view.mjs'
const $ = id => document.getElementById(id)
const app = mount({ packageId: 'page-harnessweight', pageId: 'harnessweight', method: 'harness.query', input: () => ({ period: $('period').value }), render(value) {
  $('range').textContent = dateText(value.range.from) + ' — ' + dateText(value.range.to) + ' / ' + value.timeZone
  table($('agents'), ['Agent', '调用 / 失败率', '输入含缓存', '缓存命中率', '全价输入 Token', '输出', '延迟 p50 ms', '工具估算 Token / 样本数', '进行中', '会话跨度 p50 ms', '记录的协议'], value.agents.map(row => [row.name, countText(row.calls) + ' / ' + percentText(row.errorRate), countText(row.prompt), percentText(row.cacheRate), countText(row.fullPriceTokens), countText(row.output), countText(row.p50ms), row.tools ? countText(row.tools.estimatedTokens) + ' / ' + row.tools.samples + '（估算）' : '未知', countText(row.inFlight), countText(row.session.p50ms), row.protocols.join(' / ') || '未知']))
} })
$('period').addEventListener('change', () => app.refresh())
