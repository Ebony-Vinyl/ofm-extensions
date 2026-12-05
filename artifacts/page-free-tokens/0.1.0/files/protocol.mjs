import { createGuard } from './rpc.mjs'
export const G = createGuard('FREE_TOKENS')
export const PACKAGE_ID = 'page-free-tokens', VERSION = '0.1.0', PORT = 'freeTokensReadModel'
export const PAGE = { id: 'free-tokens', title: 'Token 羊毛', entry: 'page/index.html', rpcMethods: ['deals.query'], csp: { connectSrc: ["'none'"], scriptSrc: ["'self'"] } }
export const MUTATIONS = []
export function prepareRequest(method, input = {}, context = {}) {
  if (context.owner !== true) G.fail('SCOPE_DENIED')
  if (!PAGE.rpcMethods.includes(method)) G.fail('METHOD_DENIED')
  G.safe(input); G.keys(input, [])
  return { pageId: PAGE.id, method, operation: 'query', input: {} }
}
function publicLink(value) {
  if (value === null) return null
  G.text(value, 2048)
  let url
  try { url = new URL(value) } catch { G.fail('INPUT_INVALID') }
  if (url.protocol !== 'https:' || url.username || url.password || url.hash || url.search) G.fail('INPUT_INVALID')
  const host = url.hostname.toLowerCase()
  if (host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local') || host.includes(':') || /^\d+(?:\.\d+){3}$/.test(host) || !host.includes('.')) G.fail('INPUT_INVALID')
  return url.href
}
export function project(_method, value) {
  G.keys(value, ['asOf', 'source', 'deals']); G.keys(value.source, ['state', 'fetchedAt'])
  const asOf = G.time(value.asOf), state = G.one(value.source.state, ['fresh', 'stale', 'unavailable']), fetchedAt = G.time(value.source.fetchedAt, true)
  if (state !== 'unavailable' && fetchedAt === null || fetchedAt !== null && fetchedAt > asOf) G.fail('INPUT_INVALID')
  const deals = G.unique(G.array(value.deals, 1000).map(row => {
    G.keys(row, ['id', 'title', 'provider', 'official', 'kind', 'detail', 'url', 'expiresAt', 'packageId', 'installed', 'signedIn'])
    const official = G.bool(row.official), packageId = row.packageId === null ? null : G.id(row.packageId), installed = G.bool(row.installed, true), signedIn = G.bool(row.signedIn, true)
    let availability, action
    if (packageId === null) { availability = 'none'; action = 'source' }
    else if (installed === null || installed && signedIn === null) { availability = 'unknown'; action = 'unknown' }
    else if (!installed || !signedIn) { availability = 'setup'; action = installed ? 'login' : 'install' }
    else { availability = 'ready'; action = 'use' }
    return { id: G.id(row.id), title: G.text(row.title, 200), provider: G.text(row.provider, 128), official, kind: G.one(row.kind, ['daily', 'weekly', 'monthly', 'once', 'limited', 'free', 'other']), detail: G.text(row.detail, 2000, true, true), url: publicLink(row.url), expiresAt: G.time(row.expiresAt, true), packageId, availability, action }
  })).filter(row => row.official)
  if (state === 'unavailable' && deals.length) G.fail('INPUT_INVALID')
  return { asOf, source: { name: 'AIHOT', url: 'https://aihot.news/free-tokens', state, fetchedAt }, deals }
}
