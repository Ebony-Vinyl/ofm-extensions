import { parentPort } from 'node:worker_threads'
import { onRequest } from './engine.mjs'
parentPort.once('message', ({ body, options, context }) => {
  try {
    let rejection
    const result = onRequest(body, { ...context, options, reject(status, message) { rejection = { status: Number.isInteger(status) && status >= 400 && status <= 599 ? status : 400, message: String(message).slice(0, 4096) } } })
    parentPort.postMessage({ ok: true, body: result === undefined ? body : result, ...(rejection ? { rejection } : {}) })
  } catch { parentPort.postMessage({ ok: false }) }
  finally { parentPort.close() }
})
