const page = { title: 'Fixture', url: 'https://example.com/article?q=one', text: '说明 😀', age: '2026-11-28' }
export const expectedPage = page
const standard = { title: page.title, url: page.url, snippet: page.text, date: page.age }
export const vectors = [
  { id: 'anysearch', url: 'https://api.anysearch.com/v1/search', body: { query: 'search fixture', max_results: 3, format: 'markdown' }, reply: { code: 0, data: { results: [{ title: page.title, url: page.url, content: page.text }] } }, age: '' },
  { id: 'bocha', url: 'https://api.bochaai.com/v1/web-search', body: { query: 'search fixture', count: 3, summary: false }, reply: { code: 200, data: { webPages: { value: [{ name: page.title, url: page.url, snippet: page.text, datePublished: page.age }] } } } },
  { id: 'jina', url: 'https://s.jina.ai/search', body: { q: 'search fixture', num: 3 }, reply: { code: 200, data: [{ title: page.title, url: page.url, description: page.text, publishedTime: page.age }] } },
  { id: 'kagi', url: 'https://kagi.com/api/v1/search', body: { query: 'search fixture', workflow: 'search', limit: 3 }, reply: { data: { search: [{ ...standard, time: page.age }] } } },
  { id: 'keenable', url: 'https://api.keenable.ai/v1/search', body: { query: 'search fixture', max_results: 3 }, reply: { results: [{ ...standard, published_at: page.age }] } },
  { id: 'linkup', url: 'https://api.linkup.so/v1/search', body: { q: 'search fixture', depth: 'fast', outputType: 'searchResults', maxResults: 3 }, reply: { results: [{ name: page.title, url: page.url, content: page.text }] }, age: '' },
  { id: 'metaso', url: 'https://metaso.cn/api/v1/search', body: { q: 'search fixture', scope: 'webpage', size: 3, concise: true }, reply: { webpages: [{ title: page.title, link: page.url, snippet: page.text, date: page.age }] } },
  { id: 'moonshot', url: 'https://api.moonshot.ai/v1/tools/search', body: { text_query: 'search fixture', limit: 3 }, reply: { search_results: [standard] } },
  { id: 'moonshot-cn', url: 'https://api.moonshot.cn/v1/tools/search', body: { text_query: 'search fixture', limit: 3 }, reply: { search_results: [standard] } },
  { id: 'ollama', url: 'https://ollama.com/api/web_search', body: { query: 'search fixture', max_results: 3 }, reply: { results: [{ title: page.title, url: page.url, content: page.text }] }, age: '' },
  { id: 'parallel', url: 'https://api.parallel.ai/v1/search', body: { objective: 'search fixture', search_queries: ['search fixture'], mode: 'fast', advanced_settings: { max_results: 3, excerpt_settings: { max_chars_per_result: 4000 } } }, reply: { results: [{ title: page.title, url: page.url, excerpts: [page.text], publish_date: page.age }] } },
  { id: 'perplexity', url: 'https://api.perplexity.ai/search', body: { query: 'search fixture', max_results: 3, search_type: 'web' }, reply: { results: [standard] } },
  { id: 'querit', url: 'https://api.querit.ai/v1/search', body: { query: 'search fixture', count: 3 }, reply: { error_code: 200, results: { result: [{ ...standard, page_age: page.age }] } } },
  { id: 'serpapi', url: 'https://serpapi.com/search?engine=google&output=json&q=search+fixture', method: 'GET', reply: { search_metadata: { status: 'Success' }, organic_results: [{ title: page.title, link: page.url, snippet: page.text, date: page.age }] } },
  { id: 'serper', url: 'https://google.serper.dev/search', body: { q: 'search fixture', num: 10 }, reply: { organic: [{ title: page.title, link: page.url, snippet: page.text, date: page.age }] } },
  { id: 'stepfun', url: 'https://api.stepfun.com/v1/search', body: { query: 'search fixture', n: 3 }, reply: { results: [{ ...standard, time: page.age }] } },
  { id: 'tinyfish', url: 'https://api.search.tinyfish.ai/?query=search+fixture&domain_type=web', method: 'GET', reply: { results: [standard] } },
  { id: 'zai', url: 'https://api.z.ai/api/paas/v4/web_search', body: { search_query: 'search fixture', search_engine: 'search-prime', count: 3 }, reply: { search_result: [{ title: page.title, link: page.url, content: page.text, publish_date: page.age }] } },
  { id: 'zhipu', url: 'https://open.bigmodel.cn/api/paas/v4/web_search', body: { search_query: 'search fixture', search_engine: 'search_std', search_intent: false, count: 3 }, reply: { search_result: [{ title: page.title, link: page.url, content: page.text, publish_date: page.age }] } },
  ...['zai-coding','zhipu-coding'].map(id => ({ id, url: id === 'zai-coding' ? 'https://api.z.ai/api/mcp/web_search_prime/mcp' : 'https://open.bigmodel.cn/api/mcp/web_search_prime/mcp', session: true, reply: { structuredContent: { search_result: [{ title: page.title, link: page.url, content: page.text, publish_date: page.age }] } } })),
]
export const anonymousVectors = [
  { ...vectors.find(row => row.id === 'anysearch'), id: 'anysearch-public' },
  { ...vectors.find(row => row.id === 'keenable'), id: 'keenable-public', url: 'https://api.keenable.ai/v1/search/public' },
  { ...vectors.find(row => row.id === 'parallel'), id: 'parallel-public', url: 'https://mcp.parallel.ai/mcp', body: { jsonrpc: '2.0', id: 'web-test', method: 'tools/call', params: { name: 'web_search', arguments: { objective: 'search fixture', search_queries: ['search fixture'] } } }, reply: { structuredContent: vectors.find(row => row.id === 'parallel').reply } },
  { ...vectors.find(row => row.id === 'tinyfish'), id: 'tinyfish-public', method: 'POST', url: 'https://agent.tinyfish.ai/mcp', body: { jsonrpc: '2.0', id: 'web-test', method: 'tools/call', params: { name: 'search', arguments: { query: 'search fixture', domain_type: 'web' } } }, reply: { content: [{ type: 'text', text: JSON.stringify(vectors.find(row => row.id === 'tinyfish').reply) }] } },
]
export const allVectors = [...vectors, ...anonymousVectors]
