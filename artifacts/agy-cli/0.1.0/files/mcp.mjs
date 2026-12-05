import http from 'node:http'
import { randomBytes, timingSafeEqual } from 'node:crypto'
import { fail } from './protocol.mjs'

const same = (left, right) => typeof left === 'string' && Buffer.byteLength(left) === Buffer.byteLength(right) && timingSafeEqual(Buffer.from(left), Buffer.from(right))
/** The trusted package owns the protocol; the worker receives no listener, token or file access. */
export async function openToolServer(tools, onCall, { onListed = () => {}, signal } = {}) {
  const token = randomBytes(32).toString('base64url'), pathname = `/${randomBytes(24).toString('hex')}/mcp`, calls = new Map(), sockets = new Set()
  let closed = false
  const server = http.createServer({ maxHeaderSize: 16384 }, async (request, response) => {
    const result = (status, value) => { if (!response.destroyed) { response.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' }); response.end(value === null ? '' : JSON.stringify(value)) } }
    if (closed || signal?.aborted || request.url !== pathname || request.method !== 'POST' || !same(request.headers.authorization, `Bearer ${token}`) || request.headers.origin || !['127.0.0.1', '::ffff:127.0.0.1'].includes(request.socket.remoteAddress)) { result(403, { error: 'Denied' }); return }
    let requestId = null
    try {
      const chunks = []; let size = 0
      for await (const chunk of request) { size += chunk.length; if (size > 4 * 1024 * 1024) fail('AGY_MCP_FRAME_TOO_LARGE'); chunks.push(chunk) }
      const message = JSON.parse(Buffer.concat(chunks, size).toString('utf8'))
      if (message?.jsonrpc !== '2.0' || typeof message.method !== 'string' || message.id !== undefined && typeof message.id !== 'string' && !Number.isSafeInteger(message.id)) fail('AGY_MCP_PROTOCOL_ERROR')
      if (message.id === undefined) { result(202, null); return }
      requestId = message.id
      let value
      if (message.method === 'initialize') value = { protocolVersion: ['2025-11-25', '2025-06-18', '2025-03-26'].includes(message.params?.protocolVersion) ? message.params.protocolVersion : '2025-03-26', capabilities: { tools: { listChanged: false } }, serverInfo: { name: 'ofm-agy-tools', version: '0.1.0' } }
      else if (message.method === 'ping') value = {}
      else if (message.method === 'tools/list') { onListed(); value = { tools: structuredClone(tools) } }
      else if (message.method === 'tools/call') {
        const params = message.params
        const arguments_ = params?.arguments ?? {}
        if (!tools.some(tool => tool.name === params?.name) || !arguments_ || typeof arguments_ !== 'object' || Array.isArray(arguments_)) fail('AGY_MCP_TOOL_DENIED')
        const key = String(message.id), signature = JSON.stringify([params.name, arguments_])
        let entry = calls.get(key)
        if (entry && entry.signature !== signature) fail('AGY_MCP_DUPLICATE_ID')
        if (!entry) { if (calls.size >= 512) fail('AGY_MCP_CALL_LIMIT'); entry = { signature, promise: Promise.resolve().then(() => onCall({ name: params.name, arguments: structuredClone(arguments_), requestId: message.id })) }; calls.set(key, entry) }
        value = await entry.promise
      } else { result(200, { jsonrpc: '2.0', id: message.id, error: { code: -32601, message: 'Unsupported MCP operation' } }); return }
      result(200, { jsonrpc: '2.0', id: message.id, result: value })
    } catch { result(200, { jsonrpc: '2.0', id: requestId, error: { code: -32603, message: 'AGY_MCP_REQUEST_FAILED' } }) }
  })
  server.requestTimeout = 600000
  server.on('connection', socket => { sockets.add(socket); socket.on('close', () => sockets.delete(socket)) })
  server.on('clientError', (_error, socket) => socket.destroy())
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve) })
  server.unref()
  const close = async () => { if (closed) return; closed = true; signal?.removeEventListener('abort', abort); for (const socket of sockets) socket.destroy(); await new Promise(resolve => server.close(resolve)) }
  const abort = () => { void close() }
  signal?.addEventListener('abort', abort, { once: true }); if (signal?.aborted) { await close(); fail('AGY_CANCELLED') }
  return { declaration: { type: 'http', name: 'ofm-tools', url: `http://127.0.0.1:${server.address().port}${pathname}`, headers: [{ name: 'Authorization', value: `Bearer ${token}` }] }, close }
}
