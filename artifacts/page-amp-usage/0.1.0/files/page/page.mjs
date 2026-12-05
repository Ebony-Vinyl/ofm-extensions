import { $, node, table, numberText, mount } from './client.mjs'
let generation = 0, disposed = false, timer, saving = false
const today = new Date().toISOString().slice(0, 10)
$('from').value = today; $('to').value = today
function query() { return { from: Date.parse($('from').value + 'T00:00:00Z'), to: Date.parse($('to').value + 'T00:00:00Z') + 86400000, bucket: $('bucket').value } }
function show(value) {
  $('metrics').replaceChildren(...[['请求', value.calls], ['输入', value.tokens.input], ['输出', value.tokens.output], ['缓存命中率', value.cacheHitRate === null ? null : (value.cacheHitRate * 100).toFixed(1) + '%']].map(([label, number]) => { const item = node('div', undefined, 'metric'); item.append(node('span', label), node('strong', typeof number === 'string' ? number : numberText(number))); return item }))
  $('buckets').replaceChildren(table(['UTC 时段', '请求', '输入', '输出', '缓存读', '缓存写'], value.buckets.map(row => [new Date(row.at).toISOString(), numberText(row.calls), numberText(row.tokens.input), numberText(row.tokens.output), numberText(row.tokens.cacheRead), numberText(row.tokens.cacheWrite)])))
  $('models').replaceChildren(table(['模型', '请求', '总 Token'], value.models.map(row => [row.modelId, numberText(row.calls), numberText(row.totalTokens)])))
  $('issues').replaceChildren(...value.issues.map(row => node('p', row.code + ' · ' + numberText(row.count))))
  if (!value.calls) $('buckets').append(node('p', '此范围没有已报告记录。未合成空时段。'))
}
async function refresh() {
  const current = ++generation
  $('status').textContent = '正在读取 Amp 计量记录…'
  try { const value = await client.rpc('usage.query', query()); if (!disposed && current === generation) { show(value); $('status').textContent = '已更新 · ' + new Date(value.asOf).toISOString() + ' · 费用未知' } }
  catch { if (!disposed && current === generation) { $('metrics').replaceChildren(); $('buckets').replaceChildren(); $('models').replaceChildren(); $('status').textContent = '读取失败或宿主采集端口未接入；没有将失败显示为零。' } }
}
function schedule() { clearTimeout(timer); const seconds = Number($('auto').value); if (seconds > 0 && !disposed) timer = setTimeout(async () => { if (!document.hidden) await refresh(); schedule() }, seconds * 1000) }
$('refresh').addEventListener('click', refresh)
$('auto').addEventListener('change', schedule)
$('sync').addEventListener('click', async () => {
  if (saving || !$('confirm').checked) { $('status').textContent = '同步需要明确勾选确认。'; return }
  saving = true; $('sync').disabled = true
  try { const value = await client.rpc('usage.sync', { ...query(), confirmed: true }); if (!disposed) $('status').textContent = `同步结果：接受 ${value.accepted} / 重复 ${value.duplicates} / 拒绝 ${value.rejected}` }
  catch { if (!disposed) $('status').textContent = '同步未成功：导入端口、身份冲突或服务不可用。未声称已写入。' }
  finally { saving = false; if (!disposed) $('sync').disabled = false }
})
const client = mount('page-amp-usage', 'amp-usage', () => { $('refresh').disabled = false; $('sync').disabled = false; refresh(); schedule() })
window.addEventListener('pagehide', () => { disposed = true; generation++; clearTimeout(timer) }, { once: true })
