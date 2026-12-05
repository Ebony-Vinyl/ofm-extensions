export const ID = 'tools-search-mix'
export const VERSION = '0.1.0'
export const NETWORK_ORIGINS = Object.freeze({
  tavily: 'https://api.tavily.com',
  brave: 'https://api.search.brave.com',
  exa: 'https://api.exa.ai',
  firecrawl: 'https://api.firecrawl.dev',
  deepseek: 'https://api.deepseek.com',
  you: 'https://ydc-index.io',
})
const vendorNames = Object.freeze({ tavily: 'Tavily', brave: 'Brave Search', exa: 'Exa', firecrawl: 'Firecrawl', deepseek: 'DeepSeek', you: 'You.com' })
const fail = (code) => { throw Object.assign(new Error(code), { code }) }
const isRecord = value => value !== null && typeof value === 'object' && !Array.isArray(value)
const text = value => typeof value === 'string' ? value : ''
const clip = (value, max = 1500) => [...value].slice(0, max).join('')

export const TOOL = Object.freeze({
  id: 'search', name: 'search',
  description: 'Search multiple configured web-search providers concurrently and merge duplicate pages.',
  inputSchema: {
    type: 'object',
    properties: {
      query: { type: 'string', minLength: 1, maxLength: 20000 },
      maxResults: { type: 'integer', minimum: 1, maximum: 20 },
    },
    required: ['query'], additionalProperties: false,
  },
  outputSchema: { type: 'array', items: { type: 'object', additionalProperties: { type: 'string' } } },
  permissions: ['network'], accountRequired: false, idempotent: true,
  source: { version: VERSION, source: 'magpie-search-mix 0.2.0 protocol, independently reimplemented', verifiedAt: null },
})

export function toolPlan(input) {
  if (!isRecord(input) || typeof input.query !== 'string' || !input.query.trim() || input.query.length > 20000 || Object.keys(input).some(key => !['query', 'maxResults'].includes(key)) || input.maxResults !== undefined && (!Number.isInteger(input.maxResults) || input.maxResults < 1 || input.maxResults > 20)) fail('SEARCH_MIX_INPUT_INVALID')
  return { query: input.query.trim(), count: input.maxResults ?? 6 }
}

export function parseSources(sourceText) {
  if (typeof sourceText !== 'string' || !sourceText.trim()) fail('SEARCH_MIX_SOURCES_INVALID')
  const sources = []
  for (const entry of sourceText.split('+')) {
    const match = /^([a-z][a-z0-9-]*)=([^+\s]+)$/i.exec(entry.trim())
    const vendor = match?.[1]?.toLowerCase(), key = match?.[2]?.trim()
    if (!vendor || !Object.hasOwn(NETWORK_ORIGINS, vendor) || !key || key.length > 4096 || /[\u0000-\u001f\u007f]/.test(key)) fail('SEARCH_MIX_SOURCES_INVALID')
    sources.push({ vendor, name: vendorNames[vendor], key })
  }
  if (sources.length < 2 || sources.length > 8) fail('SEARCH_MIX_SOURCES_INVALID')
  return sources
}

function requestFor(source, query, count) {
  const { vendor, key } = source
  const jsonHeaders = { accept: 'application/json', 'content-type': 'application/json' }
  if (vendor === 'tavily') return { url: NETWORK_ORIGINS.tavily + '/search', method: 'POST', headers: { ...jsonHeaders, authorization: `Bearer ${key}` }, body: { query, max_results: count, search_depth: 'basic' } }
  if (vendor === 'brave') return { url: NETWORK_ORIGINS.brave + '/res/v1/web/search?' + new URLSearchParams({ q: query, count: String(count) }), method: 'GET', headers: { accept: 'application/json', 'x-subscription-token': key } }
  if (vendor === 'exa') return { url: NETWORK_ORIGINS.exa + '/search', method: 'POST', headers: { ...jsonHeaders, 'x-api-key': key }, body: { query, numResults: count, contents: { text: { maxCharacters: 1500 } } } }
  if (vendor === 'firecrawl') return { url: NETWORK_ORIGINS.firecrawl + '/v2/search', method: 'POST', headers: { ...jsonHeaders, authorization: `Bearer ${key}` }, body: { query, limit: count } }
  if (vendor === 'deepseek') return { url: NETWORK_ORIGINS.deepseek + '/v1/tools/search', method: 'POST', headers: { ...jsonHeaders, authorization: `Bearer ${key}` }, body: { query: [...query].slice(0, 128).join(''), count } }
  return { url: NETWORK_ORIGINS.you + '/v1/search', method: 'POST', headers: { ...jsonHeaders, 'x-api-key': key }, body: { query, count } }
}

function rowsFor(vendor, response) {
  if (!isRecord(response)) fail('SEARCH_MIX_RESPONSE_INVALID')
  let rows
  if (vendor === 'brave') rows = response.web?.results
  else if (vendor === 'firecrawl') rows = Array.isArray(response.data) ? response.data : response.data?.web
  else if (vendor === 'you') rows = response.results?.web ?? response.results
  else rows = response.results
  if (!Array.isArray(rows)) fail('SEARCH_MIX_RESPONSE_INVALID')
  return rows.flatMap(row => {
    if (!isRecord(row)) return []
    const url = text(row.url)
    let parsed
    try { parsed = new URL(url) } catch { return [] }
    if (!['https:', 'http:'].includes(parsed.protocol) || parsed.username || parsed.password) return []
    const title = text(row.title) || url
    const body = text(row.content) || text(row.description) || text(row.snippet) || text(row.text) || text(row.summary) || text(row.markdown)
    const age = text(row.publishedDate) || text(row.published_date) || text(row.date) || text(row.age)
    return [{ title: clip(title, 500), url: parsed.href, text: clip(body), age: clip(age, 128) }]
  })
}

export function mergePages(lists, maximum) {
  const output = [], seen = new Map(), depth = Math.max(0, ...lists.map(list => list.length))
  for (let rank = 0; rank < depth && output.length < maximum; rank++) for (const list of lists) {
    const page = list[rank]
    if (!page) continue
    const url = new URL(page.url); url.hash = ''; url.hostname = url.hostname.toLowerCase().replace(/^www\./, ''); url.pathname = url.pathname.replace(/\/+$/, '') || '/'
    const key = url.href
    const index = seen.get(key)
    if (index !== undefined) { if (!output[index].text && page.text) output[index] = { ...output[index], text: page.text }; continue }
    seen.set(key, output.length); output.push(page)
    if (output.length >= maximum) break
  }
  return output
}

export function buildRequest(source, query, count) { return requestFor(source, query, count) }
export function parseResponse(vendor, response) { return rowsFor(vendor, response) }
