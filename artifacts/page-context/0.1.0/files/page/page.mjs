import { createRpcClient, countText, compositionOf, searchTurns, chartOf, IMPORT_TEMPLATE } from './view.mjs'
const $ = id => document.getElementById(id), client = createRpcClient()
let revision = 0, sessions = [], selected, current, generation = 0, disposed = false, ready = false, writing = false, confirmRemove = false
const labels = { compaction: '压缩', injection: '注入', prune: '裁剪' }
function element(tag, value, className) {
  const node = document.createElement(tag)
  if (value !== undefined) node.textContent = value
  if (className) node.className = className
  return node
}
function controls() {
  $('import').disabled = !ready || writing || !$('consent').checked
  $('remove').disabled = !current || writing || !ready
  $('refresh').disabled = !ready || writing
  $('document').disabled = writing
  $('remove').textContent = confirmRemove ? '再次点击确认删除' : '删除'
}
function clearDetail() {
  current = undefined; confirmRemove = false
  $('session-title').textContent = '选择一个会话'
  for (const id of ['used', 'limit', 'remaining', 'compactions']) $(id).textContent = '未知'
  $('chart').replaceChildren(); $('composition').replaceChildren(); $('turns').replaceChildren()
  $('session-source').textContent = 'EXPLICIT IMPORT / LOCAL LIBRARY'
  $('chart-note').textContent = '无数据。未知点不会按零绘制。'
  controls()
}
function renderIndex() {
  $('session-count').textContent = String(sessions.length); $('empty').hidden = sessions.length > 0
  $('sessions').replaceChildren(...sessions.map(row => {
    const button = element('button'); button.type = 'button'; button.disabled = writing
    button.setAttribute('aria-current', String(row.id === selected))
    button.append(element('strong', row.title), element('small', `${row.agent} / ${row.turnCount} 轮 / ${countText(row.usage.used)} tokens`))
    button.addEventListener('click', () => select(row.id)); return button
  }))
}
function svg(tag, attributes) {
  const node = document.createElementNS('http://www.w3.org/2000/svg', tag)
  for (const [key, value] of Object.entries(attributes)) node.setAttribute(key, String(value))
  return node
}
function renderChart() {
  const chart = chartOf(current.session.turns), nodes = [svg('line', { x1: 0, x2: 600, y1: 150, y2: 150, class: 'chart-axis' })]
  let segment = []
  function flush() {
    if (segment.length) nodes.push(svg('polyline', { points: segment.map(point => `${point.x},${point.y}`).join(' '), class: 'chart-line' }))
    segment = []
  }
  for (const point of chart.points) {
    if (segment.length && point.index !== segment.at(-1).index + 1) flush()
    segment.push(point)
    nodes.push(svg('circle', { cx: point.x, cy: point.y, r: 2, class: 'chart-dot' }))
  }
  flush()
  for (const marker of chart.markers) {
    const node = svg('circle', { cx: marker.x, cy: marker.y, r: 5, class: `marker-${marker.event}` })
    const title = svg('title', {}); title.textContent = `第 ${marker.index + 1} 轮 · ${labels[marker.event]}`; node.append(title); nodes.push(node)
  }
  $('chart').replaceChildren(...nodes)
  $('chart-note').textContent = chart.points.length ? `纵轴峰值 ${countText(chart.max)} tokens · 横轴为导入轮次，未知点断开 · 数值来自导入文件，非宿主实测。` : '没有可用的 contextTokens；未将未知值绘制为零。'
}
function renderTurns() {
  if (!current) return
  const rows = searchTurns(current.session.turns, $('search').value)
  $('turns').replaceChildren(...rows.map(turn => {
    const node = element('details', undefined, 'turn')
    node.append(element('summary', `${turn.id} / ${turn.role} · ${countText(turn.tokens)} tokens · context ${countText(turn.contextTokens)}`))
    if (turn.event) node.append(element('small', labels[turn.event]))
    node.append(element('pre', turn.content))
    return node
  }))
  if (!rows.length) $('turns').append(element('p', '没有匹配的轮次。', 'muted'))
}
function renderDetail() {
  const { session, usage } = current
  $('session-title').textContent = session.title
  $('session-source').textContent = `${session.agent} / ${session.modelId || '模型未知'} / 显式导入，未核实`
  $('used').textContent = countText(usage.used); $('limit').textContent = countText(usage.limit); $('remaining').textContent = countText(usage.remaining)
  $('compactions').textContent = String(session.turns.filter(turn => turn.event === 'compaction').length)
  const composition = compositionOf(session.turns)
  $('composition').replaceChildren(...Object.entries(composition).map(([role, tokens]) => {
    const tile = element('div', role); tile.append(element('strong', countText(tokens))); return tile
  }))
  renderChart(); renderTurns(); controls()
}
async function select(id) {
  const active = ++generation; selected = id; clearDetail(); renderIndex()
  $('status').textContent = '正在读取会话内容…'
  try {
    const result = await client.rpc('sessions.read', { sessionId: id })
    if (disposed || active !== generation) return
    current = result; revision = result.revision; renderDetail(); $('status').textContent = '内容已载入 · 仅来自你显式导入的文件。'
  } catch { if (!disposed && active === generation) $('status').textContent = '读取失败；未将空响应当作成功，请刷新重试。' }
}
async function refresh(preferred = selected) {
  const active = ++generation
  $('status').textContent = '正在读取会话索引…'
  try {
    const result = await client.rpc('sessions.list')
    if (disposed || active !== generation) return
    revision = result.revision; sessions = result.sessions; ready = true
    const next = sessions.find(row => row.id === preferred)?.id
    selected = next; clearDetail(); renderIndex(); controls()
    $('status').textContent = `已读取 ${sessions.length} 个导入会话 · 没有扫描本机日志。`
    if (next) await select(next)
  } catch { if (!disposed && active === generation) { ready = false; controls(); $('refresh').disabled = false; $('status').textContent = '索引不可用；内容可能过期。请重试刷新，不会伪造空库。' } }
}
$('refresh').addEventListener('click', () => refresh())
$('search').addEventListener('input', renderTurns)
$('template').addEventListener('click', () => {
  if ($('document').value.trim()) { $('import-status').textContent = '请先清空编辑区，再填入模板，以免覆盖你的内容。'; return }
  $('document').value = IMPORT_TEMPLATE; $('document').focus()
})
$('consent').addEventListener('change', controls)
$('import').addEventListener('click', async () => {
  if (!ready || writing || !$('consent').checked) return
  if (new TextEncoder().encode($('document').value).length > 524288) { $('import-status').textContent = '文件超过 512 KiB。'; return }
  writing = true; generation++; controls(); renderIndex()
  let id
  try {
    const result = await client.rpc('sessions.import', { expectedRevision: revision, document: $('document').value })
    if (disposed) return
    id = result.session.id; revision = result.revision; $('document').value = ''; $('consent').checked = false
    $('import-status').textContent = '已保存到本包私有库。'
  } catch { if (!disposed) $('import-status').textContent = '导入失败：格式、大小或版本冲突。请核对模板并刷新；编辑内容已保留。' }
  finally { writing = false; if (!disposed) { controls(); await refresh(id) } }
})
$('remove').addEventListener('click', async () => {
  if (!current || writing || !ready) return
  if (!confirmRemove) { confirmRemove = true; controls(); return }
  const id = current.session.id
  writing = true; generation++; controls(); renderIndex()
  try {
    const result = await client.rpc('sessions.remove', { expectedRevision: revision, sessionId: id })
    if (!disposed) { revision = result.revision; selected = undefined }
  } catch { if (!disposed) $('import-status').textContent = '删除失败或版本冲突，正在重新读取。' }
  finally { writing = false; confirmRemove = false; if (!disposed) { controls(); await refresh() } }
})
window.addEventListener('message', event => {
  if (event.source !== window.parent || event.data?.type !== 'ofm:page:connect' || event.ports.length !== 1 || disposed) return
  if (client.connect(event.ports[0])) refresh()
})
window.addEventListener('pagehide', () => { disposed = true; generation++; client.close(); $('document').value = ''; current = undefined }, { once: true })
window.parent.postMessage({ type: 'ofm:page:ready', packageId: 'page-context', pageId: 'context' }, '*')
