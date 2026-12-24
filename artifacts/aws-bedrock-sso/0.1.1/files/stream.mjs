// Restricted-worker byte streams. No transport or private credentials live here.
export function streamFailure(prefix, suffix) {
  const code = `${prefix}_${suffix}`
  return Object.assign(new Error(code), { code })
}
export function checkAbort(signal, prefix) { if (signal?.aborted) throw streamFailure(prefix, 'CANCELLED') }
export function abortable(promise, signal, prefix) {
  checkAbort(signal, prefix)
  if (!signal) return Promise.resolve(promise)
  return new Promise((resolve, reject) => {
    const abort = () => { signal.removeEventListener('abort', abort); reject(streamFailure(prefix, 'CANCELLED')) }
    signal.addEventListener('abort', abort, { once: true })
    Promise.resolve(promise).then(value => { signal.removeEventListener('abort', abort); resolve(value) }, error => { signal.removeEventListener('abort', abort); reject(error) })
    if (signal.aborted) abort()
  })
}
export async function* byteChunks(source, { signal, prefix }) {
  const iterator = source?.[Symbol.asyncIterator]?.() ?? source?.[Symbol.iterator]?.()
  if (!iterator) throw streamFailure(prefix, 'STREAM_INVALID')
  let ended = false
  try {
    for (;;) {
      const next = await abortable(iterator.next(), signal, prefix)
      if (next.done) { ended = true; break }
      const bytes = typeof next.value === 'string' ? new TextEncoder().encode(next.value) : next.value
      if (!(ArrayBuffer.isView(bytes) && bytes.BYTES_PER_ELEMENT === 1)) throw streamFailure(prefix, 'STREAM_INVALID')
      checkAbort(signal, prefix)
      yield bytes
    }
  } finally {
    if (!ended) { try { Promise.resolve(iterator.return?.()).catch(() => {}) } catch {} }
  }
}
export async function* ssePayloads(source, options) {
  const decoder = new TextDecoder('utf-8', { fatal: true })
  let text = '', data = [], event = '', sawData = false
  const consume = line => {
    if (line === '') {
      if (!sawData) { event = ''; return null }
      const frame = { event, data: data.join('\n') }; data = []; event = ''; sawData = false; return frame
    }
    if (line.startsWith(':')) return null
    const colon = line.indexOf(':'), name = colon < 0 ? line : line.slice(0, colon)
    const raw = colon < 0 ? '' : line.slice(colon + 1), value = raw.startsWith(' ') ? raw.slice(1) : raw
    if (name === 'data') { data.push(value); sawData = true }
    if (name === 'event') event = value
    if (data.reduce((sum, row) => sum + row.length, 0) > 1048576) throw streamFailure(options.prefix, 'FRAME_TOO_LARGE')
    return null
  }
  for await (const bytes of byteChunks(source, options)) {
    text += decoder.decode(bytes, { stream: true })
    let end
    while ((end = text.search(/[\r\n]/)) >= 0) {
      if (text[end] === '\r' && end === text.length - 1) break
      const width = text[end] === '\r' && text[end + 1] === '\n' ? 2 : 1
      const frame = consume(text.slice(0, end)); text = text.slice(end + width)
      if (frame) yield frame
    }
    if (text.length > 1048576) throw streamFailure(options.prefix, 'FRAME_TOO_LARGE')
  }
  text += decoder.decode()
  // A trailing lone CR is a valid SSE line ending. If the CR was the blank
  // line after a complete data line, dispatch it now; otherwise fail closed.
  if (text === '\r') { const frame = consume(''); if (frame) yield frame; text = '' }
  if (text.trim() || sawData) throw streamFailure(options.prefix, 'STREAM_TRUNCATED')
}
