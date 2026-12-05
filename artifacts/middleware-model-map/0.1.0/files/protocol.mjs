export const ID = 'middleware-model-map'
export const VERSION = '0.1.0'
export const record = value => !!value && typeof value === 'object' && !Array.isArray(value)
export const fail = code => { throw Object.assign(new Error(code), { code }) }
export function boundedJson(value, limit = 2 * 1024 * 1024) {
  let count = 0
  const walk = (node, depth) => {
    if (++count > 100000 || depth > 64) fail('MODEL_MAP_JSON_TOO_COMPLEX')
    if (node === null || typeof node === 'string' || typeof node === 'boolean' || typeof node === 'number' && Number.isFinite(node)) return
    if (!node || typeof node !== 'object' || !Array.isArray(node) && Object.getPrototypeOf(node) !== Object.prototype && Object.getPrototypeOf(node) !== null) fail('MODEL_MAP_JSON_INVALID')
    for (const key of Object.keys(node)) walk(node[key], depth + 1)
  }
  walk(value, 0)
  if (Buffer.byteLength(JSON.stringify(value)) > limit) fail('MODEL_MAP_JSON_TOO_LARGE')
  return value
}
export function optionsOf(raw = {}) {
  if (!record(raw)) fail('MODEL_MAP_OPTIONS_INVALID')
  boundedJson(raw, 256 * 1024)
  if (raw.mapping !== undefined && !record(raw.mapping) || raw.keep_upstream_name !== undefined && typeof raw.keep_upstream_name !== 'boolean') fail('MODEL_MAP_OPTIONS_INVALID')
  const mapping = raw.mapping ?? raw
  if (Object.keys(mapping).length > 512) fail('MODEL_MAP_TOO_MANY_RULES')
  for (const [from, to] of Object.entries(mapping)) {
    if (from === 'keep_upstream_name') continue
    // Like the source, non-string or empty mapping values are inert.
    if (typeof to !== 'string' || !to) continue
    if (!from || from.length > 2048 || to.length > 2048 || /[\u0000-\u001f\u007f]/.test(from + to)) fail('MODEL_MAP_RULE_INVALID')
    const pattern = /^\/(.+)\/([a-z]*)$/.exec(from)
    if (pattern) try { new RegExp(pattern[1], pattern[2].replace('g', '')) } catch { fail('MODEL_MAP_REGEX_INVALID') }
  }
  return structuredClone(raw)
}
export function requestKey(ctx) {
  if (typeof ctx.requestId !== 'string' || !ctx.requestId || ctx.requestId.length > 256) return null
  return JSON.stringify([ctx.origin ?? '', ctx.sessionId ?? '', ctx.requestId])
}
