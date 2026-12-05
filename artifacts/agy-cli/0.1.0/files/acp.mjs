import { CLIENT_INFO, catalogRows, fail } from './protocol.mjs'

const error = code => Object.assign(new Error(code), { code })
export class AcpConnection {
  constructor(handle, { onNotification = () => {}, onRequest = async () => { throw error('AGY_UNSUPPORTED_CLIENT_REQUEST') }, signal, timeoutMs = 45000 } = {}) {
    Object.assign(this, { handle, onNotification, onRequest, signal, timeoutMs, pending: new Map(), nextId: 0, closed: false, buffer: '', decoder: new TextDecoder('utf-8', { fatal: true }) })
    this.abort = () => { this.failAll(error('AGY_CANCELLED')); void handle.close().catch(() => {}) }
    signal?.addEventListener('abort', this.abort, { once: true })
    this.pump = this.read().catch(cause => this.failAll(cause?.code ? cause : error('AGY_ACP_PROTOCOL_ERROR')))
    Promise.resolve(handle.exit).then(() => this.failAll(error('AGY_PROCESS_EXITED')), () => this.failAll(error('AGY_PROCESS_FAILED')))
    if (signal?.aborted) this.abort()
  }
  async send(value) { if (this.closed) throw this.closedError ?? error('AGY_ACP_CLOSED'); const bytes = new TextEncoder().encode(`${JSON.stringify(value)}\n`); if (bytes.byteLength > 32 * 1024 * 1024) fail('AGY_ACP_FRAME_TOO_LARGE'); await this.handle.write(bytes) }
  async notify(method, params) { await this.send({ jsonrpc: '2.0', method, params }) }
  request(method, params, timeoutMs = this.timeoutMs) {
    if (this.closed) return Promise.reject(this.closedError ?? error('AGY_ACP_CLOSED'))
    if (this.pending.size >= 64) return Promise.reject(error('AGY_TOO_MANY_PENDING_REQUESTS'))
    const id = ++this.nextId
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => { this.pending.delete(id); reject(error('AGY_ACP_TIMEOUT')) }, timeoutMs); timer.unref?.()
      this.pending.set(id, { resolve, reject, timer })
      this.send({ jsonrpc: '2.0', id, method, params }).catch(cause => { const entry = this.pending.get(id); if (entry) { clearTimeout(entry.timer); this.pending.delete(id); reject(cause) } })
    })
  }
  async read() {
    for await (const bytes of this.handle.output) {
      if (this.closed) return
      this.buffer += this.decoder.decode(bytes, { stream: true })
      if (this.buffer.length > 32 * 1024 * 1024) fail('AGY_ACP_FRAME_TOO_LARGE')
      for (;;) {
        const end = this.buffer.indexOf('\n'); if (end < 0) break
        const line = this.buffer.slice(0, end).trim(); this.buffer = this.buffer.slice(end + 1)
        if (!line) continue
        let message; try { message = JSON.parse(line) } catch { fail('AGY_ACP_INVALID_JSON') }
        if (message?.jsonrpc !== '2.0') fail('AGY_ACP_PROTOCOL_ERROR')
        if (typeof message.method === 'string') {
          if (message.id !== undefined) {
            Promise.resolve().then(() => this.onRequest(message.method, message.params)).then(result => this.send({ jsonrpc: '2.0', id: message.id, result }), () => this.send({ jsonrpc: '2.0', id: message.id, error: { code: -32601, message: 'Unsupported client operation' } })).catch(() => {})
          } else this.onNotification(message.method, message.params)
        } else if (message.id !== undefined) {
          const entry = this.pending.get(message.id)
          if (!entry) continue
          this.pending.delete(message.id); clearTimeout(entry.timer)
          if (message.error) entry.reject(Object.assign(error(classifyAcpFailure(message.error)), { rpcCode: message.error.code })); else if (Object.hasOwn(message, 'result')) entry.resolve(message.result); else entry.reject(error('AGY_ACP_PROTOCOL_ERROR'))
        } else fail('AGY_ACP_PROTOCOL_ERROR')
      }
    }
    this.buffer += this.decoder.decode()
    if (this.buffer.trim()) fail('AGY_ACP_TRUNCATED')
    this.failAll(error('AGY_ACP_EOF'))
  }
  failAll(cause) { if (this.closed) return; this.closed = true; this.closedError = cause; this.signal?.removeEventListener('abort', this.abort); for (const item of this.pending.values()) { clearTimeout(item.timer); item.reject(cause) }; this.pending.clear() }
  async close() { this.failAll(error('AGY_ACP_CLOSED')); await this.handle.close() }
}
export function classifyAcpFailure(value) {
  const text = JSON.stringify(value ?? {})
  return /USAGE_LIMIT|quota|exhaust|rate.?limit|capacity/i.test(text) ? 'AGY_QUOTA' : /3501|valid license|not eligible/i.test(text) ? 'AGY_ACCOUNT_INELIGIBLE' : /verification required|VALIDATION_REQUIRED/i.test(text) ? 'AGY_VERIFICATION_REQUIRED' : /invalid_grant|unauthenticated|sign.?in|oauth/i.test(text) ? 'AGY_AUTH_REQUIRED' : 'AGY_ACP_REJECTED'
}
export async function initialize(connection) {
  const result = await connection.request('initialize', { protocolVersion: 1, clientInfo: CLIENT_INFO, clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false } })
  if (result?.protocolVersion !== 1) fail('AGY_ACP_VERSION_UNSUPPORTED')
  const version = /^(\d+)\.(\d+)\.(\d+)/.exec(result.agentInfo?.version ?? '')
  if (!version || Number(version[1]) < 1 || Number(version[1]) === 1 && Number(version[2]) < 5) fail('AGY_CLI_VERSION_UNSUPPORTED')
  return result
}
export async function selectModel(connection, session, modelId, effort) {
  const model = catalogRows(session).find(row => row.id === modelId)
  if (!model) fail('AGY_MODEL_NOT_AVAILABLE')
  let options = session.configOptions ?? [], selected = false
  if (model.configId) {
    try {
      const result = await connection.request('session/set_config_option', { sessionId: session.sessionId, configId: model.configId, value: model.id })
      if (!Array.isArray(result?.configOptions) || result.configOptions.find(option => option.id === model.configId)?.currentValue !== model.id) fail('AGY_MODEL_SELECTION_NOT_APPLIED')
      options = result.configOptions; selected = true
    } catch (cause) { if (cause.rpcCode !== -32601) throw cause }
  }
  if (!selected && session.models?.currentModelId !== model.id) await connection.request('session/set_model', { sessionId: session.sessionId, modelId: model.id })
  if (effort) {
    const config = options.find(option => option.type === 'select' && (option.category === 'thought_level' || option.id === 'thought_level'))
    if (!config || !config.options?.some(option => option.value === effort)) fail('AGY_REASONING_EFFORT_UNSUPPORTED')
    const result = await connection.request('session/set_config_option', { sessionId: session.sessionId, configId: config.id, value: effort })
    if (result?.configOptions?.find(option => option.id === config.id)?.currentValue !== effort) fail('AGY_EFFORT_SELECTION_NOT_APPLIED')
  }
}
