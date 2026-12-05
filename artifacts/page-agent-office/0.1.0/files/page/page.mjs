import { $, node, table, numberText, mount } from './client.mjs'
let disposed = false, generation = 0, timer
const names = { needYou: '需要你', working: '工作中', finished: '已结束', idle: '空闲', unknown: '状态未知' }
function draw(value) {
  $('office').replaceChildren(...Object.keys(names).map(group => {
    const room = node('section', undefined, 'room ' + group); room.append(node('h2', names[group] + ' / ' + value.groups[group].length))
    for (const row of value.sessions.filter(row => row.group === group)) {
      const card = node('button', undefined, 'worker'); card.append(node('strong', row.agent), node('span', row.phase), node('small', row.id))
      const meter = node('meter'); meter.min = 0; meter.max = 1; meter.value = row.contextRatio === null ? 0 : Math.min(1, row.contextRatio); meter.setAttribute('aria-label', row.contextRatio === null ? '上下文未知' : '上下文 ' + numberText(row.contextRatio * 100) + '%'); card.append(meter)
      card.addEventListener('click', () => {
        $('detail').replaceChildren(node('h2', row.agent + ' / ' + row.id), table(['指标', '值'], [['状态', row.phase], ['模型', row.modelId || '未知'], ['今日轮次', numberText(row.turnsToday)], ['今日 Token', numberText(row.tokensToday)], ['上下文', numberText(row.contextTokens) + ' / ' + numberText(row.contextWindow)], ['最近活动', new Date(row.updatedAt).toISOString()]]), node('pre', row.task || '任务文本未授权或不可用。'), node('pre', row.reply || '回复文本未授权或不可用。'))
      }); room.append(card)
    }
    if (!value.groups[group].length) room.append(node('p', '没有符合条件的会话。', 'muted'))
    return room
  }))
  $('privacy').textContent = value.textEnabled ? '文本已由宿主授权并经本次选择开启；未读取路径、凭据或命令参数。' : '文本关闭：只显示显式状态与计量；未知用量不按零显示。'
}
async function refresh() {
  const current = ++generation
  try {
    const value = await client.rpc('activity.read', { includeText: $('text').checked, showDone: $('done').checked, showIdle: $('idle').checked, agent: $('agent').value.trim(), since: 0 })
    if (!disposed && current === generation) { draw(value); $('status').textContent = '快照时间 ' + new Date(value.asOf).toISOString() }
  } catch { if (!disposed && current === generation) { $('office').replaceChildren(); $('detail').replaceChildren(); $('status').textContent = '活动端口不可用或读取失败；没有假造空办公室。' } }
}
function schedule() { clearTimeout(timer); if (!disposed) timer = setTimeout(async () => { if (!document.hidden && $('auto').checked) await refresh(); schedule() }, 15000) }
$('refresh').addEventListener('click', refresh)
for (const id of ['text', 'done', 'idle']) $(id).addEventListener('change', () => { $('detail').replaceChildren(); $('office').replaceChildren(); refresh() })
const client = mount('page-agent-office', 'agent-office', () => { $('refresh').disabled = false; refresh(); schedule() })
window.addEventListener('pagehide', () => { disposed = true; generation++; clearTimeout(timer); $('detail').replaceChildren(); $('office').replaceChildren() }, { once: true })
