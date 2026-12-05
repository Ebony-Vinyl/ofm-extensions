// One parent-transferred capability, no global host object or HTTP endpoint.
export function createClient({ timeoutMs = 240000 } = {}) {
  let port, closed = false, sequence = 0
  const requests = new Map()
  const close = () => {
    if (closed) return
    closed = true
    for (const entry of requests.values()) { clearTimeout(entry.timer); entry.reject(new Error('PAGE_CLOSED')) }
    requests.clear(); port?.close()
  }
  return {
    connect(next) {
      if (closed || port) return false
      port = next
      port.onmessage = ({ data }) => {
        const entry = requests.get(data?.id)
        if (!entry) return
        requests.delete(data.id); clearTimeout(entry.timer)
        if (data.error) entry.reject(new Error('PAGE_HOST_REJECTED'))
        else if (data.result === null || typeof data.result !== 'object' || Array.isArray(data.result)) entry.reject(new Error('PAGE_RESULT_INVALID'))
        else entry.resolve(data.result)
      }
      port.onmessageerror = close; port.start(); return true
    },
    rpc(method, input = {}) {
      if (!port || closed) return Promise.reject(new Error('PAGE_DISCONNECTED'))
      if (requests.size >= 16) return Promise.reject(new Error('PAGE_BUSY'))
      const id = String(++sequence)
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => { requests.delete(id); reject(new Error('PAGE_TIMEOUT')) }, timeoutMs)
        requests.set(id, { resolve, reject, timer })
        try { port.postMessage({ id, method, input }) } catch { clearTimeout(timer); requests.delete(id); reject(new Error('PAGE_DISCONNECTED')) }
      })
    }, close
  }
}
export function mount(packageId, pageId, onReady) {
  const client = createClient()
  let disposed = false
  window.addEventListener('message', event => {
    if (disposed || event.source !== window.parent || event.data?.type !== 'ofm:page:connect' || event.ports.length !== 1) return
    if (client.connect(event.ports[0])) onReady(client)
  })
  window.addEventListener('pagehide', () => { disposed = true; client.close() }, { once: true })
  window.parent.postMessage({ type: 'ofm:page:ready', packageId, pageId }, '*')
  return client
}
export const $ = id => document.getElementById(id)
export function node(tag, value, className) { const item = document.createElement(tag); if (value !== undefined) item.textContent = value; if (className) item.className = className; return item }
export const numberText = value => value === null || value === undefined ? '未知' : new Intl.NumberFormat('zh-CN', { maximumFractionDigits: 3 }).format(value)
export function table(headers, rows) {
  const element = node('table'), head = node('thead'), tr = node('tr'), body = node('tbody')
  for (const title of headers) tr.append(node('th', title))
  head.append(tr)
  for (const row of rows) { const tr = node('tr'); for (const value of row) tr.append(node('td', value)); body.append(tr) }
  element.append(head, body); return element
}
export function jsonDownload(value, filename) {
  const url = URL.createObjectURL(new Blob([JSON.stringify(value, null, 2)], { type: 'application/json' })), link = node('a')
  link.href = url; link.download = filename; link.click(); setTimeout(() => URL.revokeObjectURL(url), 1000)
}
