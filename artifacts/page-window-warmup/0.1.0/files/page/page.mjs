import { mount, element, dateText } from './view.mjs'
const $ = id => document.getElementById(id)
let snapshot, busy = false, sequence = 0
const confirms = new Set()
function choice(label, value) { const option = element('option', label); option.value = value; return option }
function targetChanged() {
  const target = snapshot?.targets.find(row => row.id === $('target').value)
  $('model').replaceChildren(choice('自动（由宿主按账号选择）', ''), ...(target?.models ?? []).map(id => choice(id, id)))
  $('window').replaceChildren(...(target?.windows ?? []).map(id => choice(id, id)))
}
function status(message) { if (!app.disposed) $('action-status').textContent = message }
async function action(method, input) {
  if (busy) return
  busy = true; $('save').disabled = true
  try { const value = await app.rpc(method, input); if (!app.disposed) { status(value.state === 'unknown' ? '结果未知，可能已消耗额度。不会自动重试。' : '宿主已确认：' + (value.state ?? '已更新')); await app.refresh() } }
  catch { status('操作结果未确认，可能已执行。先刷新核对，不自动重试；冲突时重新读取版本。') }
  finally { busy = false; if (!app.disposed) $('save').disabled = !snapshot }
}
function edit(task) {
  $('task-id').value = task.id; $('task-name').value = task.name; $('enabled').checked = task.enabled; $('target').value = task.targetId; targetChanged(); $('model').value = task.modelId; $('kind').value = task.trigger.kind
  if (task.trigger.kind === 'every') { $('hours').value = task.trigger.hours; $('anchor').value = dateText(task.trigger.anchor) }
  if (task.trigger.kind === 'daily') { $('time').value = task.trigger.time; $('zone').value = task.trigger.timeZone }
  if (task.trigger.kind === 'window') $('window').value = task.trigger.windowId
  $('consent').checked = false; $('editor').scrollIntoView({ block: 'nearest' })
}
const app = mount({ packageId: 'page-window-warmup', pageId: 'window-warmup', method: 'tasks.query', render(value) {
  snapshot = value; confirms.clear(); const previous = $('target').value
  $('target').replaceChildren(...value.targets.map(row => choice(row.label, row.id))); if (value.targets.some(row => row.id === previous)) $('target').value = previous
  targetChanged(); $('save').disabled = busy || !value.targets.length
  $('tasks').replaceChildren(...value.tasks.map(task => {
    const row = element('article', undefined, 'card'); row.append(element('h3', task.name), element('p', task.targetId + ' / ' + (task.modelId || '自动模型')), element('p', JSON.stringify(task.trigger)), element('small', (task.enabled ? '已启用' : '未启用') + ' · hi / 最多 16 输出 token'))
    for (const [label, handler] of [['编辑', () => edit(task)], ['立即发送一次', () => { if (!$('consent').checked) { status('请先确认下方的真实额度消耗风险。'); return }; action('tasks.run', { taskId: task.id, requestId: 'run-' + Date.now() + '-' + (++sequence), consent: true }) }]]) { const button = element('button', label); button.type = 'button'; button.disabled = busy; button.addEventListener('click', handler); row.append(button) }
    const remove = element('button', '删除'); remove.type = 'button'; remove.addEventListener('click', () => { if (!confirms.has(task.id)) { confirms.add(task.id); remove.textContent = '再次点击确认删除'; return }; action('tasks.remove', { expectedRevision: snapshot.revision, taskId: task.id }) }); row.append(remove); return row
  }))
  if (!value.tasks.length) $('tasks').append(element('p', '尚无调度任务。新建任务默认关闭。'))
  $('runs').replaceChildren(...value.runs.map(run => element('p', dateText(run.at) + ' · ' + run.taskId + ' / ' + run.state + ' / ' + run.modelId)))
  if (!value.runs.length) $('runs').append(element('p', '尚无执行记录；不代表发送成功。'))
} })
$('target').addEventListener('change', targetChanged)
$('editor').addEventListener('submit', event => {
  event.preventDefault(); if (!snapshot || busy) return
  const kind = $('kind').value
  const trigger = kind === 'every' ? { kind, hours: Number($('hours').value), anchor: Date.parse($('anchor').value) } : kind === 'daily' ? { kind, time: $('time').value, timeZone: $('zone').value.trim() } : { kind, windowId: $('window').value }
  const task = { id: $('task-id').value.trim(), name: $('task-name').value.trim(), enabled: $('enabled').checked, targetId: $('target').value, modelId: $('model').value, trigger }
  action('tasks.save', { expectedRevision: snapshot.revision, task, consent: $('consent').checked })
})
