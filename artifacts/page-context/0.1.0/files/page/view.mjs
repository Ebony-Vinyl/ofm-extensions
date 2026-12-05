export function countText(value) { return value == null ? '未知' : new Intl.NumberFormat('zh-CN').format(value) }
export function compositionOf(turns) {
  const result = { system: 0, user: 0, assistant: 0, tool: 0 }
  for (const turn of turns) {
    if (result[turn.role] == null || turn.tokens == null) result[turn.role] = null
    else {
      const next = result[turn.role] + turn.tokens
      result[turn.role] = Number.isSafeInteger(next) ? next : null
    }
  }
  return result
}
export function searchTurns(turns, query) {
  const needle = query.trim().toLocaleLowerCase()
  return turns.filter(turn => !needle || `${turn.role}\n${turn.content}`.toLocaleLowerCase().includes(needle))
}
export function chartOf(turns) {
  const max = Math.max(1, ...turns.map(turn => turn.contextTokens ?? 0))
  const points = turns.flatMap((turn, index) => turn.contextTokens == null ? [] : [{ x: turns.length < 2 ? 0 : index / (turns.length - 1) * 600, y: 150 - turn.contextTokens / max * 140, index }])
  const markers = points.filter(point => turns[point.index].event).map(point => ({ ...point, event: turns[point.index].event }))
  return { points, markers, max }
}
export const IMPORT_TEMPLATE = JSON.stringify({
  id: 'my-session', title: '我的会话', agent: 'manual', modelId: '', contextWindow: null,
  turns: [{ id: 'turn-1', role: 'user', content: '在此填写你明确授权导入的内容', tokens: null, contextTokens: null, timestamp: null, event: null }]
}, null, 2)

// Parent-owned one-time MessageChannel; pending calls are bounded and disposed.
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
