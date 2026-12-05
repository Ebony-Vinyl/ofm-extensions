export const ID = 'tools-specstream'
export const VERSION = '0.1.0'
export const ORIGIN = 'https://api.specstream.ai'
export const fail = code => { throw Object.assign(new Error(code), { code }) }
const record = v => v !== null && typeof v === 'object' && !Array.isArray(v)
function descriptor(id, description, properties, required, outputSchema) {
  return { id, name: id, description, inputSchema: { type: 'object', properties, required, additionalProperties: false }, outputSchema, permissions: ['network'], accountRequired: false, idempotent: true, source: { version: VERSION, source: '@magpie-community/tools-specstream 0.1.0 protocol; independent OFM implementation', verifiedAt: null } }
}
export const TOOLS = [
  descriptor('web_search', 'Search the live web and return answers, evidence rows and ranked sources. Calls may consume credits.', { query: { type: 'string', minLength: 1, maxLength: 2000 }, count: { type: 'integer', minimum: 1, maximum: 100 } }, ['query'], { type: 'object' }),
  descriptor('extract', 'Extract markdown or text from one to twenty HTTP(S) pages. Calls may consume credits.', { urls: { type: 'array', minItems: 1, maxItems: 20, items: { type: 'string' } }, format: { type: 'string', enum: ['markdown', 'text'] } }, ['urls'], { type: 'object' }),
]
export function toolPlan(id, input) {
  const tool = TOOLS.find(tool => tool.id === id)
  if (!tool) fail('SPECSTREAM_TOOL_UNKNOWN')
  if (!record(input) || Object.keys(input).some(key => !Object.hasOwn(tool.inputSchema.properties, key))) fail('SPECSTREAM_INPUT_INVALID')
  if (id === 'web_search') {
    if (typeof input.query !== 'string' || !input.query.trim() || input.query.length > 2000 || input.count !== undefined && (!Number.isInteger(input.count) || input.count < 1 || input.count > 100)) fail('SPECSTREAM_INPUT_INVALID')
    const query = new URLSearchParams({ q: input.query })
    if (input.count !== undefined) query.set('num', String(input.count))
    return { method: 'GET', url: ORIGIN + '/v1/web-search?' + query }
  }
  if (!Array.isArray(input.urls) || !input.urls.length || input.urls.length > 20 || input.format !== undefined && !['markdown', 'text'].includes(input.format)) fail('SPECSTREAM_INPUT_INVALID')
  for (const value of input.urls) {
    let url
    try { url = new URL(value) } catch { fail('SPECSTREAM_INPUT_INVALID') }
    if (typeof value !== 'string' || /[\u0000-\u0020\u007f]/.test(value) || !['http:', 'https:'].includes(url.protocol) || url.username || url.password) fail('SPECSTREAM_INPUT_INVALID')
  }
  return { method: 'POST', url: ORIGIN + '/v1/extract', body: JSON.stringify({ urls: input.urls, format: input.format ?? 'markdown' }) }
}
export function parseResult(id, response) {
  if (!Number.isInteger(response?.status)) fail('SPECSTREAM_RESPONSE_INVALID')
  if (response.redirected || response.status >= 300 && response.status < 400) fail('SPECSTREAM_REDIRECT_DENIED')
  if (response.status < 200 || response.status >= 300) fail('SPECSTREAM_HTTP_ERROR')
  if (typeof response.text !== 'string' || new TextEncoder().encode(response.text).length > 8 * 1024 * 1024) fail('SPECSTREAM_RESPONSE_INVALID')
  let data
  try { data = JSON.parse(response.text)?.data } catch { fail('SPECSTREAM_RESPONSE_INVALID') }
  if (!record(data)) fail('SPECSTREAM_RESPONSE_INVALID')
  for (const key of id === 'web_search' ? ['rows', 'sources'] : ['results']) if (data[key] != null && !Array.isArray(data[key])) fail('SPECSTREAM_RESPONSE_INVALID')
  return id === 'web_search' ? { answer: data.answer ?? null, rows: data.rows ?? [], sources: data.sources ?? [] } : { results: data.results ?? [] }
}
