export const countText = value => value == null ? '未知' : new Intl.NumberFormat('zh-CN', { maximumFractionDigits: 1 }).format(value)
export const percentText = value => value == null ? '未知' : new Intl.NumberFormat('zh-CN', { style: 'percent', maximumFractionDigits: 1 }).format(value)
export const dateText = value => value == null ? '未知' : new Date(value).toISOString()
export function element(tag, text, className) { const node = document.createElement(tag); if (text !== undefined) node.textContent = text; if (className) node.className = className; return node }
export function createRpcClient({ timeoutMs = 15000 } = {}) {
  let port, sequence = 0, closed = false
  const waiting = new Map()
  function close() {
    if (closed) return
    closed = true
    for (const item of waiting.values()) { clearTimeout(item.timer); item.reject(new Error('PAGE_CLOSED')) }
    waiting.clear(); port?.close()
  }
  return {
    connect(next) {
      if (closed || port || typeof next?.postMessage !== 'function' || typeof next.start !== 'function') return false
      port = next
      port.onmessage = event => {
        const message = event.data, item = waiting.get(message?.id)
        if (!item) return
        waiting.delete(message.id); clearTimeout(item.timer)
        if (message.error) item.reject(new Error('PAGE_HOST_REJECTED'))
        else if (!Object.hasOwn(message, 'result') || message.result === null || typeof message.result !== 'object') item.reject(new Error('PAGE_RESPONSE_INVALID'))
        else item.resolve(message.result)
      }
      port.onmessageerror = close; port.start(); return true
    },
    rpc(method, input = {}) {
      if (closed || !port) return Promise.reject(new Error('PAGE_DISCONNECTED'))
      if (waiting.size >= 32) return Promise.reject(new Error('PAGE_BUSY'))
      const id = String(++sequence)
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => { waiting.delete(id); reject(new Error('PAGE_TIMEOUT')) }, timeoutMs)
        waiting.set(id, { resolve, reject, timer })
        try { port.postMessage({ id, method, input }) } catch { clearTimeout(timer); waiting.delete(id); reject(new Error('PAGE_DISCONNECTED')) }
      })
    }, close
  }
}
export function mount({ packageId, pageId, method, input = () => ({}), render, dispose = () => {} }) {
  const client = createRpcClient(), status = document.getElementById('status'), refresh = document.getElementById('refresh')
  let connected = false, disposed = false, generation = 0, loaded = false
  async function load() {
    if (!connected || disposed) return
    const current = ++generation; refresh.disabled = true; status.textContent = '正在读取宿主快照…'
    try {
      const value = await client.rpc(method, input())
      if (disposed || current !== generation) return
      render(value); loaded = true; status.textContent = '快照时间 ' + dateText(value.asOf) + ' · 非真实上游验收'
    } catch { if (!disposed && current === generation) status.textContent = loaded ? '刷新失败；以下保留上次快照，数据可能已过期。' : '数据不可用或宿主端口未就绪；未将错误当作零用量。' }
    finally { if (!disposed && current === generation) refresh.disabled = false }
  }
  refresh.addEventListener('click', load)
  window.addEventListener('message', event => {
    if (disposed || event.source !== window.parent || event.data?.type !== 'ofm:page:connect' || event.ports.length !== 1) return
    if (client.connect(event.ports[0])) { connected = true; load() }
  })
  window.addEventListener('pagehide', () => { disposed = true; generation++; connected = false; client.close(); dispose() }, { once: true })
  window.parent.postMessage({ type: 'ofm:page:ready', packageId, pageId }, '*')
  return { rpc: (name, value) => client.rpc(name, value), refresh: load, get disposed() { return disposed } }
}
export function table(target, headings, rows) {
  const grid = element('table'), head = element('thead'), header = element('tr'), body = element('tbody')
  for (const label of headings) { const cell = element('th', label); cell.scope = 'col'; header.append(cell) }
  head.append(header)
  for (const row of rows) { const tr = element('tr'); for (const value of row) tr.append(element('td', value)); body.append(tr) }
  grid.append(head, body); target.replaceChildren(grid)
  if (!rows.length) target.append(element('p', '没有记录；不代表额度或成本为零。', 'muted'))
}
export function metrics(target, values) {
  target.replaceChildren(...values.map(([label, value, note]) => { const tile = element('div', undefined, 'metric'); tile.append(element('span', label), element('strong', value)); if (note) tile.append(element('small', note)); return tile }))
}
function svg(tag, attrs) { const node = document.createElementNS('http://www.w3.org/2000/svg', tag); for (const [key, value] of Object.entries(attrs)) node.setAttribute(key, String(value)); return node }
export function chart(target, labels, series, unit = 'tokens') {
  target.replaceChildren()
  if (!labels.length) { target.append(element('p', '没有可绘制的数据。未知值不会画成零。', 'muted')); return }
  const values = series.flatMap(row => row.values).filter(value => value != null), max = Math.max(1, ...values)
  const image = svg('svg', { viewBox: '0 0 800 260', role: 'img', 'aria-label': series.map(row => row.label).join(' / ') + ' · ' + unit })
  for (const y of [20, 110, 200]) { image.append(svg('line', { x1: 60, x2: 770, y1: y, y2: y, class: 'gridline' })); const label = svg('text', { x: 4, y: y + 5 }); label.textContent = countText(max * (200 - y) / 180); image.append(label) }
  for (const index of [...new Set([0, Math.floor((labels.length - 1) / 2), labels.length - 1])]) { const label = svg('text', { x: 60 + index / Math.max(1, labels.length - 1) * 710, y: 230, 'text-anchor': index === 0 ? 'start' : index === labels.length - 1 ? 'end' : 'middle' }); label.textContent = labels[index]; image.append(label) }
  series.forEach((row, index) => {
    let points = []
    const flush = () => { if (points.length) image.append(svg('polyline', { points: points.join(' '), class: 'series s' + index })); points = [] }
    row.values.forEach((value, i) => { if (value == null) { flush(); return }; const x = 60 + i / Math.max(1, labels.length - 1) * 710, y = 200 - value / max * 180; points.push(x + ',' + y); const dot = svg('circle', { cx: x, cy: y, r: 3, class: 'dot s' + index }), title = svg('title', {}); title.textContent = labels[i] + ' / ' + row.label + ': ' + countText(value) + ' ' + unit; dot.append(title); image.append(dot) }); flush()
  })
  target.append(image, element('p', series.map(row => row.label).join(' / ') + ' · ' + unit + ' · 纵轴含零，未知点断开', 'muted'))
}
