import { parentPort } from 'node:worker_threads'
import { onRequest } from './engine.mjs'
parentPort.once('message', ({ body, options }) => {
  try {
    const state = {}, result = onRequest(body, { options, state })
    parentPort.postMessage({ ok: true, body: result === undefined ? body : result, state })
  } catch { parentPort.postMessage({ ok: false }) }
  finally { parentPort.close() }
})
