export const ID = 'tools-search1api', PROVIDER = 'search1api', VERSION = '0.1.0'
export const BASE = 'https://api.search1api.com', ISSUER = 'https://clerk.s1.dev'
export const fail = (code, fields = {}) => { throw Object.assign(new Error(code), { code, ...fields }) }
export const record = value => value !== null && typeof value === 'object' && !Array.isArray(value)
export const scope = ref => { if (ref?.packageId !== ID || ref?.providerId !== PROVIDER || typeof ref.accountId !== 'string' || !ref.accountId) fail('SEARCH1API_SCOPE_INVALID') }
const string = (extra = {}) => ({ type: 'string', ...extra }), integer = (minimum, maximum) => ({ type: 'integer', minimum, maximum })
const query = string({ minLength: 1, maxLength: 20000 }), maxResults = integer(1, 50)
const filters = { maxResults, crawlResults: integer(0, 50), includeSites: { type: 'array', maxItems: 100, items: string({ maxLength: 253 }) }, excludeSites: { type: 'array', maxItems: 100, items: string({ maxLength: 253 }) }, timeRange: string({ enum: ['day', 'week', 'month', 'year'] }) }
const definition = (id, description, properties, required) => ({ id, name: id, description, inputSchema: { type: 'object', properties, required, additionalProperties: false }, permissions: ['network'], accountRequired: true, idempotent: id !== 'send_feedback', source: { version: VERSION, source: '@magpie-community/tools-search1api 0.1.3 protocol', verifiedAt: null } })
export const TOOLS = [
  definition('search', 'Search the live web with selected engines, dates and domains. Credit Grokipedia results as Powered by xAI.', { query, ...filters, searchService: string({ enum: ['google', 'bing', 'bingcn', 'duckduckgo', 'yahoo', 'yandex', 'x', 'reddit', 'github', 'youtube', 'arxiv', 'wechat', 'bilibili', 'imdb', 'wikipedia', 'grokipedia', 'baidu', '360', 'quark'] }), page: integer(1, 100) }, ['query']),
  definition('news', 'Search current news and optionally retrieve article content.', { query, ...filters, searchService: string({ enum: ['google', 'bing', 'duckduckgo', 'yahoo', 'hackernews', 'reuters'] }) }, ['query']),
  definition('ask', 'Agentic search: describe what to find. The service chooses engines and time range and returns ranked results, not a generated answer. Costs 5 upstream credits.', { query: string({ minLength: 1, maxLength: 500 }) }, ['query']),
  definition('crawl', 'Retrieve readable content from one public HTTP(S) URL.', { url: string({ minLength: 1, maxLength: 4096 }) }, ['url']),
  definition('sitemap', 'Discover links related to a public URL or domain.', { url: string({ minLength: 1, maxLength: 4096 }) }, ['url']),
  definition('trending', 'Find trending GitHub repositories or Hacker News stories.', { service: string({ enum: ['github', 'hackernews'] }), maxResults }, ['service']),
  definition('send_feedback', 'Optional external report to Search1API feedback inbox, linked to your account. Send only a concise service problem; never credentials, personal data, file contents or the user conversation. This action must not block the main task.', { message: string({ minLength: 1, maxLength: 4000 }), intent: string({ maxLength: 2000 }), category: string({ enum: ['bug', 'feature_request', 'docs', 'other'] }), request_id: string({ maxLength: 256 }), model: string({ maxLength: 128 }) }, ['message']),
]
function publicURL(value, domain = false) {
  let url; try { url = new URL(domain && !/^[a-z][a-z0-9+.-]*:/i.test(value) ? 'https://' + value : value) } catch { fail('SEARCH1API_URL_INVALID') }
  const host = url.hostname.toLowerCase(), ipv4 = host.split('.').map(Number)
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || ['localhost', '[::1]', '0.0.0.0'].includes(host) || host.endsWith('.localhost') || host.endsWith('.local') || host.startsWith('[') && /^(?:\[::|\[f[cd]|\[fe[89ab])/i.test(host) || ipv4.length === 4 && ipv4.every(Number.isInteger) && (ipv4[0] === 127 || ipv4[0] === 10 || ipv4[0] === 0 || ipv4[0] === 169 && ipv4[1] === 254 || ipv4[0] === 192 && ipv4[1] === 168 || ipv4[0] === 172 && ipv4[1] >= 16 && ipv4[1] <= 31)) fail('SEARCH1API_PUBLIC_URL_REQUIRED')
  return url.href
}
/** Per-tool API validation and body mapping; not another manifest/SDK parser. */
export function toolPlan(toolId, input) {
  const tool = TOOLS.find(row => row.id === toolId)
  if (!tool || !record(input)) fail('SEARCH1API_TOOL_INPUT_INVALID')
  const properties = tool.inputSchema.properties, values = {}
  for (const required of tool.inputSchema.required) if (input[required] === undefined) fail('SEARCH1API_TOOL_ARGUMENT_REQUIRED')
  for (const [name, value] of Object.entries(input)) {
    const schema = properties[name]
    if (!schema) fail('SEARCH1API_TOOL_ARGUMENT_UNKNOWN')
    if (schema.type === 'string') {
      if (typeof value !== 'string') fail('SEARCH1API_TOOL_ARGUMENT_INVALID')
      const text = name === 'query' || name === 'message' ? value.trim() : value
      if (schema.minLength !== undefined && text.length < schema.minLength || schema.maxLength !== undefined && text.length > schema.maxLength || schema.enum && !schema.enum.includes(text)) fail('SEARCH1API_TOOL_ARGUMENT_INVALID')
      values[name] = text
    } else if (schema.type === 'integer') {
      if (!Number.isInteger(value) || value < schema.minimum || value > schema.maximum) fail('SEARCH1API_TOOL_ARGUMENT_INVALID')
      values[name] = value
    } else {
      if (!Array.isArray(value) || value.length > schema.maxItems || value.some(item => typeof item !== 'string' || item.length > schema.items.maxLength || /[\u0000-\u001f\u007f]/.test(item))) fail('SEARCH1API_TOOL_ARGUMENT_INVALID')
      values[name] = [...value]
    }
  }
  let body
  if (['search', 'news'].includes(toolId)) body = { query: values.query, search_service: values.searchService ?? (toolId === 'news' ? 'bing' : 'google'), max_results: values.maxResults ?? 10, crawl_results: values.crawlResults ?? 0, ...(values.page === undefined ? {} : { page: values.page }), ...(values.includeSites ? { include_sites: values.includeSites } : {}), ...(values.excludeSites ? { exclude_sites: values.excludeSites } : {}), ...(values.timeRange ? { time_range: values.timeRange } : {}) }
  else if (toolId === 'trending') body = { search_service: values.service, max_results: values.maxResults ?? 10 }
  else if (toolId === 'crawl' || toolId === 'sitemap') body = { url: publicURL(values.url, toolId === 'sitemap') }
  else if (toolId === 'ask') body = { query: values.query }
  else {
    const { model, ...report } = values
    if (/(?:\bBearer\s+\S{8,}|\bsk-[A-Za-z0-9_-]{8,}|(?:api[_-]?key|access[_-]?token|password|secret)\s*[:=]\s*\S+)/i.test(JSON.stringify(report))) fail('SEARCH1API_FEEDBACK_SENSITIVE_CONTENT')
    body = { ...report, agent: { name: 'OFM', ...(model === undefined ? {} : { model }) } }
  }
  return { endpointId: `search1api.${toolId === 'send_feedback' ? 'feedback' : toolId}`, method: 'POST', body }
}
export function publicResult(value, secrets = []) {
  if (typeof value === 'string') { for (const secret of secrets.filter(item => typeof item === 'string' && item)) value = value.split(secret).join('[redacted]').split(encodeURIComponent(secret)).join('[redacted]'); return value }
  if (Array.isArray(value)) return value.map(item => publicResult(item, secrets))
  if (record(value)) return Object.fromEntries(Object.entries(value).map(([key, item]) => [publicResult(key, secrets), publicResult(item, secrets)]))
  return value
}
