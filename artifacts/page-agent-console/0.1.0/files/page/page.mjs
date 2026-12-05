import { mount, element } from './view.mjs'
const $ = id => document.getElementById(id)
let selected, busy = false, generation = 0, sequence = 0
function options(id, rows) { const value = $(id).value; $(id).replaceChildren(...rows.map(row => { const option = element('option', row.name); option.value = row.id; option.disabled = row.available === false; return option })); if (rows.some(row => row.id === value)) $(id).value = value }
function controls() { $('send').disabled = busy || !selected; $('cancel').disabled = busy || !selected; $('start').disabled = busy || !$('agent').value || !$('project').value }
function show(session) {
  $('session-title').textContent = session.title + ' / ' + session.state
  $('timeline').replaceChildren(...session.events.map(event => { const row = element('article', undefined, 'event'); row.append(element('small', event.kind + ' / ' + event.state), element('pre', event.text)); if (event.kind === 'permission') row.append(element('p', '此页不会自动批准。请在宿主的受控审批界面处理。', 'warning')); return row }))
}
async function select(id) {
  selected = id; const current = ++generation; controls(); $('timeline').replaceChildren(); $('session-title').textContent = '正在读取会话…'
  try { const value = await app.rpc('sessions.read', { sessionId: id }); if (!app.disposed && generation === current) show(value) }
  catch { if (!app.disposed && current === generation) $('session-title').textContent = '会话读取失败，请刷新。' }
}
const app = mount({ packageId: 'page-agent-console', pageId: 'agent-console', method: 'sessions.list', render(value) {
  options('agent', value.agents); options('project', value.projects)
  $('sessions').replaceChildren(...value.sessions.map(session => { const button = element('button', session.title + ' · ' + session.state); button.type = 'button'; button.addEventListener('click', () => select(session.id)); return button }))
  if (!value.sessions.length) $('sessions').append(element('p', '没有已授权的会话。'))
  if (selected && value.sessions.some(session => session.id === selected)) select(selected)
  else { selected = undefined; generation++; $('timeline').replaceChildren(); $('session-title').textContent = '选择或创建会话' }
  controls()
}, dispose() { generation++; $('prompt').value = ''; $('timeline').replaceChildren() } })
$('start-form').addEventListener('submit', async event => {
  event.preventDefault(); if (busy) return
  busy = true; controls(); $('action-status').textContent = '正在申请会话…'
  try { const value = await app.rpc('sessions.start', { agentId: $('agent').value, projectId: $('project').value, modelId: $('model').value.trim() }); if (app.disposed) return; selected = value.id; show(value); $('action-status').textContent = '会话已建立，权限模式固定为逐次询问。'; await app.refresh() }
  catch { if (!app.disposed) $('action-status').textContent = '创建结果未确认。请先刷新会话列表，不要自动重试。' }
  finally { busy = false; if (!app.disposed) controls() }
})
$('send-form').addEventListener('submit', async event => {
  event.preventDefault(); if (!selected || busy || !$('prompt').value.trim()) return
  const sessionId = selected, text = $('prompt').value, clientMessageId = 'message-' + Date.now() + '-' + (++sequence)
  busy = true; controls(); $('action-status').textContent = '正在提交消息…'
  try { await app.rpc('sessions.send', { sessionId, clientMessageId, text }); if (app.disposed) return; $('prompt').value = ''; $('action-status').textContent = '宿主已接收；点击刷新读取后续事件。'; if (selected === sessionId) await select(sessionId) }
  catch { if (!app.disposed) $('action-status').textContent = '消息结果未确认，可能已接收。先刷新核对，不自动重发。' }
  finally { busy = false; if (!app.disposed) controls() }
})
$('cancel').addEventListener('click', async () => {
  if (!selected || busy) return
  const sessionId = selected; busy = true; controls()
  try { const value = await app.rpc('sessions.cancel', { sessionId }); if (!app.disposed) { $('action-status').textContent = '会话状态：' + value.state; if (selected === sessionId) await select(sessionId) } }
  catch { if (!app.disposed) $('action-status').textContent = '中断结果未知；请刷新确认。' }
  finally { busy = false; if (!app.disposed) controls() }
})
