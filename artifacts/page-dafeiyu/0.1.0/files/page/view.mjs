export function platformOf(value) {
  return value === 'macos-arm64' ? 'macOS 12+ · Apple Silicon（M 系列），不支持 Intel Mac' : 'Windows 10+ · x64'
}
export function usageText() { return '未知 · 本页不读取额度' }

// Same MessageChannel contract as the native OFM settings-page resource bridge.
// The frame accepts a single port from its parent; no window RPC or URL tokens.
export function createRpcClient({ timeoutMs = 12000 } = {}) {
  let port, sequence = 0, closed = false
  const pending = new Map()
  function close() {
    closed = true
    for (const request of pending.values()) { clearTimeout(request.timer); request.reject(new Error('PAGE_CLOSED')) }
    pending.clear(); port?.close()
  }
  return {
    connect(next) {
      if (port || closed) return false
      port = next
      port.onmessage = event => {
        const message = event.data, request = pending.get(message?.id)
        if (!request) return
        pending.delete(message.id); clearTimeout(request.timer)
        if (message.error) request.reject(new Error('PAGE_HOST_REJECTED'))
        else if (!Object.hasOwn(message, 'result') || message.result == null) request.reject(new Error('PAGE_RESPONSE_INVALID'))
        else request.resolve(message.result)
      }
      port.onmessageerror = close
      port.start(); return true
    },
    rpc(method, input = {}) {
      if (!port || closed) return Promise.reject(new Error('PAGE_DISCONNECTED'))
      const id = String(++sequence)
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => { pending.delete(id); reject(new Error('PAGE_TIMEOUT')) }, timeoutMs)
        pending.set(id, { resolve, reject, timer })
        try { port.postMessage({ id, method, input }) }
        catch { pending.delete(id); clearTimeout(timer); reject(new Error('PAGE_DISCONNECTED')) }
      })
    }, close
  }
}
