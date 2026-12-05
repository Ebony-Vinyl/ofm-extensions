import { $, node, numberText, mount } from './client.mjs'
let revision = 0, current, activeRequest, sequence = 0, disposed = false, attached = []
function draft() { return { id: 'chat-' + Date.now() + '-' + ++sequence, title: '新对话', pinned: false, modelId: $('model').value || 'unselected', messages: [] } }
function controls() {
  const busy = !!activeRequest
  for (const id of ['send', 'new', 'save', 'remove', 'refresh', 'title', 'pinned', 'model', 'prompt', 'images', 'system', 'instructions', 'skills', 'mcp']) $(id).disabled = busy
  $('cancel').disabled = !busy
}
function render() {
  $('title').value = current.title; $('pinned').checked = current.pinned
  if ([...$('model').options].some(option => option.value === current.modelId)) $('model').value = current.modelId
  $('messages').replaceChildren(...current.messages.map(message => {
    const article = node('article', undefined, 'message ' + message.role); article.append(node('h3', message.role === 'user' ? '你' : '模型'), node('pre', message.content))
    if (message.images?.length) article.append(node('small', message.images.length + ' 张已授权图片（随历史发送）'))
    return article
  }))
  controls()
}
async function refreshList() {
  const value = await client.rpc('conversations.list'); if (disposed) return
  revision = value.revision
  $('conversations').replaceChildren(...value.conversations.toSorted((a, b) => Number(b.pinned) - Number(a.pinned) || a.title.localeCompare(b.title)).map(row => {
    const button = node('button', (row.pinned ? '[固定] ' : '') + row.title); button.disabled = !!activeRequest
    button.addEventListener('click', async () => {
      if (activeRequest) return
      try { const value = await client.rpc('conversations.read', { id: row.id }); if (!disposed && !activeRequest) { revision = value.revision; current = value.conversation; attached = []; $('attachments').textContent = ''; render() } }
      catch { if (!disposed) $('status').textContent = '对话读取失败，未覆盖当前草稿。' }
    }); return button
  }))
}
async function save() {
  current.title = $('title').value.trim() || '未命名对话'; current.pinned = $('pinned').checked; current.modelId = $('model').value
  const value = await client.rpc('conversations.save', { expectedRevision: revision, conversation: current }); if (disposed) return
  revision = value.revision; await refreshList()
}
$('new').addEventListener('click', () => { if (current.messages.length && !window.confirm('当前对话如有未保存改动将被放下，继续新建？')) return; current = draft(); attached = []; $('attachments').textContent = ''; render() })
$('save').addEventListener('click', async () => { try { await save(); if (!disposed) $('status').textContent = '对话已保存。' } catch { if (!disposed) $('status').textContent = '保存失败或版本冲突；草稿仍在，请先刷新列表。' } })
$('refresh').addEventListener('click', async () => { try { await refreshList(); if (!disposed) $('status').textContent = '索引已更新。' } catch { if (!disposed) $('status').textContent = '私有存储端口不可用。' } })
$('remove').addEventListener('click', async () => {
  if (!window.confirm('确认删除已保存的当前对话？')) return
  try { const value = await client.rpc('conversations.remove', { expectedRevision: revision, id: current.id }); if (!disposed) { revision = value.revision; current = draft(); render(); await refreshList() } }
  catch { if (!disposed) $('status').textContent = '删除失败、未保存或版本冲突；没有声称已删除。' }
})
$('images').addEventListener('change', async () => {
  const files = [...$('images').files]
  if (files.length > 4 || files.some(file => file.size > 700000 || !['image/png', 'image/jpeg', 'image/webp'].includes(file.type))) { $('status').textContent = '最多 4 张 PNG/JPEG/WebP，每张不超过 700KB。'; return }
  try {
    const images = await Promise.all(files.map(file => new Promise((resolve, reject) => { const reader = new FileReader(); reader.onerror = reject; reader.onload = () => resolve(String(reader.result)); reader.readAsDataURL(file) })))
    if (!disposed && !activeRequest) { attached = images; $('attachments').textContent = '本轮附带 ' + images.length + ' 张图片。' }
  } catch { if (!disposed) $('status').textContent = '图片读取失败。' }
})
$('send').addEventListener('click', async () => {
  if (activeRequest || !$('prompt').value.trim() && !attached.length) return
  const requestId = 'request-' + Date.now() + '-' + ++sequence
  current.modelId = $('model').value; current.messages.push({ role: 'user', content: $('prompt').value, ...(attached.length ? { images: attached } : {}) }); activeRequest = requestId
  $('prompt').value = ''; attached = []; $('images').value = ''; $('attachments').textContent = ''; render()
  $('status').textContent = '原生宿主正在生成。工具调用由宿主授权；本页等待完整终止确认。'
  const selected = id => [...$(id).selectedOptions].map(option => option.value)
  try {
    const value = await client.rpc('chat.send', { requestId, modelId: current.modelId, messages: current.messages, system: $('system').value, instructionIds: selected('instructions'), skillIds: selected('skills'), mcpIds: selected('mcp') })
    if (disposed) return
    current.messages.push({ role: 'assistant', content: value.text }); $('reasoning').textContent = value.reasoning; $('tools').textContent = value.tools.map(tool => tool.name + ' / ' + tool.status).join('\n'); render()
    try { await save(); if (!disposed) $('status').textContent = '回答完成并已保存。' } catch { if (!disposed) $('status').textContent = '回答已完成，但保存失败或冲突。请手动保存；未丢弃草稿。' }
  } catch { if (!disposed) $('status').textContent = '生成失败、取消或无有效结束事件。未把片段当作成功；当前草稿可手动保存。' }
  finally { activeRequest = undefined; if (!disposed) { render(); try { await refreshList() } catch { /* The visible status already retains persistence failure. */ } } }
})
$('cancel').addEventListener('click', async () => { if (activeRequest) { try { await client.rpc('chat.cancel', { requestId: activeRequest }) } catch { if (!disposed) $('status').textContent = '取消未获确认。' } } })
const client = mount('page-chat', 'chat', async () => {
  try {
    const value = await client.rpc('models.list'); if (disposed) return
    $('model').replaceChildren(...value.models.map(model => { const option = node('option', model.name + ' / 窗口 ' + numberText(model.contextWindow)); option.value = model.id; return option }))
    current = draft(); render()
    const library = await client.rpc('library.list'); if (disposed) return
    for (const kind of ['instructions', 'skills', 'mcp']) $(kind).replaceChildren(...library[kind].map(row => { const option = node('option', row.title); option.value = row.id; return option }))
    await refreshList(); if (!disposed) $('status').textContent = '已连接原生模型、库和私有对话存储。'
  } catch { if (!disposed) $('status').textContent = '部分宿主端口未接入。不会读取用户配置或启动本地服务作为回退。' }
})
window.addEventListener('pagehide', () => { if (activeRequest) client.rpc('chat.cancel', { requestId: activeRequest }).catch(() => {}); disposed = true; current = undefined; attached = [] }, { once: true })
