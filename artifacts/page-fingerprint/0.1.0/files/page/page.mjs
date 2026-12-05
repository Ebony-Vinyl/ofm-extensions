import { $, node, table, numberText, mount, jsonDownload } from './client.mjs'
let disposed = false, activeRun, sequence = 0, latest, history = []
function renderRun(value) {
  latest = value; $('export').disabled = false
  $('results').replaceChildren(...value.results.map(result => {
    const article = node('article', undefined, 'panel'); article.append(node('h2', result.modelId + ' / ' + result.state))
    article.append(table(['参考模型', '归一化 L1 距离（不是概率）'], result.ranking.map(row => [row.modelId, numberText(row.distance)])))
    for (const sample of result.samples) { const detail = node('details'); detail.append(node('summary', sample.challengeId + ' / ' + (sample.complete && sample.routeMatches ? '完整且路由一致' : '不可评分')), node('pre', sample.text)); article.append(detail) }
    return article
  }))
}
async function readHistory() {
  try {
    const value = await client.rpc('history.list'); if (disposed) return
    history = value.runs; $('history').replaceChildren(...history.map(run => { const button = node('button', run.runId + ' / ' + run.bankVersion); button.addEventListener('click', () => renderRun(run)); return button }))
  } catch { if (!disposed) $('history').textContent = '历史不可用；私有持久化端口未接入。' }
}
async function status() {
  try { const value = await client.rpc('bank.status'); if (!disposed) $('bank').textContent = value.available ? '参考库：' + value.version : '没有参考库。下载必须由你明确发起。' }
  catch { if (!disposed) $('bank').textContent = '参考库端口未接入。' }
}
$('download').addEventListener('click', async () => {
  if (!$('download-consent').checked) { $('status').textContent = '请先确认参考库下载。'; return }
  $('download').disabled = true
  try { await client.rpc('bank.refresh', { confirmed: true }); await status() }
  catch { if (!disposed) $('status').textContent = '参考库未更新；没有静默回退到未知来源。' }
  finally { if (!disposed) $('download').disabled = false }
})
$('run').addEventListener('click', async () => {
  if (activeRun || !$('consent').checked) { $('status').textContent = '采样消耗模型额度并保存原始证据，需要明确确认。'; return }
  const targets = [...$('models').selectedOptions].map(option => option.value)
  const runId = 'run-' + Date.now() + '-' + ++sequence; activeRun = runId; $('run').disabled = true; $('cancel').disabled = false
  $('status').textContent = '正在共享挑战采样…'
  try { const result = await client.rpc('runs.start', { runId, targets, confirmed: true }); if (!disposed) { renderRun(result); $('status').textContent = '已记录证据。排名不证明模型身份；部分/路由不符的样本不评分。'; await readHistory() } }
  catch { if (!disposed) $('status').textContent = '采样未完成、已取消或服务不可用；没有显示伪造排名。' }
  finally { if (activeRun === runId) activeRun = undefined; if (!disposed) { $('run').disabled = false; $('cancel').disabled = true } }
})
$('cancel').addEventListener('click', async () => { if (activeRun) { try { await client.rpc('runs.cancel', { runId: activeRun }) } catch { if (!disposed) $('status').textContent = '取消未获确认。' } } })
$('export').addEventListener('click', () => { if (latest) jsonDownload(latest, 'ofm-fingerprint-evidence.json') })
const client = mount('page-fingerprint', 'fingerprint', async () => {
  $('download').disabled = false; await status(); await readHistory()
  try {
    const value = await client.rpc('models.list'); if (disposed) return
    $('models').replaceChildren(...value.models.map(model => { const option = node('option', model.name + ' / ' + model.id); option.value = model.id; return option })); $('run').disabled = false
  } catch { if (!disposed) $('status').textContent = '模型目录端口未接入。' }
})
window.addEventListener('pagehide', () => { if (activeRun) client.rpc('runs.cancel', { runId: activeRun }).catch(() => {}); disposed = true; latest = undefined; history = [] }, { once: true })
