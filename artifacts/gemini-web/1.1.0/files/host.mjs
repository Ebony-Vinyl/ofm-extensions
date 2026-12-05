import { randomUUID, createHash } from 'node:crypto'
import { ID, APP, GENERATE_PATH, MODELS_PATH, fail, scope, pageTokens, pickerModels, describeModels, innerRequest, modelHeader, transformFrames } from './protocol.mjs'
const COOKIE_NAMES = ['__Secure-1PSID', '__Secure-1PSIDTS']
const COOKIE_FIELDS = { '__Secure-1PSID': 'psid', '__Secure-1PSIDTS': 'psidts' }
const BASE_HEADERS = { 'user-agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/146.0.0.0 Safari/537.36', 'accept-language': 'en-US,en;q=0.9' }
const safeCookie = value => { if (typeof value !== 'string' || !value || value.length > 16384 || /[;\s\u0000-\u001f\u007f]/.test(value)) fail('GEMINI_WEB_COOKIE_INVALID'); return value }
const jarOf = credential => credential?.secrets?.mode === 'visitor' ? {} : Object.fromEntries(COOKIE_NAMES.flatMap(name => credential?.secrets?.[COOKIE_FIELDS[name]] ? [[name, safeCookie(credential.secrets[COOKIE_FIELDS[name]])]] : []))
const credentialOf = jar => ({ secrets: Object.keys(jar).length ? { mode: 'signed-in', ...Object.fromEntries(Object.entries(jar).map(([name, value]) => [COOKIE_FIELDS[name], value])) } : { mode: 'visitor' } })
export function createGeminiWebHostServices({ authPorts = {}, clock = () => Date.now() } = {}) {
  const pages = new Map(), catalogs = new Map(), requests = new Map(), refreshed = new Map()
  const keyOf = credential => createHash('sha256').update(JSON.stringify(credential.secrets)).digest('hex')
  const text = async (endpointId, credential, signal, body) => {
    if (typeof authPorts.bootstrapText !== 'function') fail('GEMINI_WEB_TEXT_PORT_UNAVAILABLE')
    const result = await authPorts.bootstrapText({ endpointId, ...(body === undefined ? {} : { body }) }, { credential, signal })
    if (signal?.aborted) fail('CANCELLED')
    if (result?.status < 200 || result?.status >= 300 || typeof result?.text !== 'string') fail(result?.status === 401 ? 'GEMINI_WEB_AUTH_EXPIRED' : 'GEMINI_WEB_HTTP_REJECTED')
    return result
  }
  async function page(credential, signal, force = false) {
    const key = keyOf(credential), cached = pages.get(key)
    if (!force && cached && clock() - cached.at < 15 * 60000) return cached.tokens
    const result = await text('gemini.app', credential, signal), tokens = pageTokens(result.text)
    if (credential.secrets.mode === 'signed-in' && !tokens.at) fail('GEMINI_WEB_AUTH_EXPIRED')
    pages.set(key, { at: clock(), tokens }); return tokens
  }
  async function catalog(credential, signal) {
    if (credential.secrets.mode === 'visitor') return []
    await page(credential, signal)
    const result = await text('gemini.models', credential, signal, {}), rows = pickerModels(result.text)
    if (!rows.length) fail('GEMINI_WEB_CATALOG_EMPTY')
    catalogs.set(keyOf(credential), rows); return rows
  }
  const signer = async (draft, { credential, signal }) => {
    if (signal?.aborted) fail('CANCELLED')
    const url = new URL(draft.url), jar = jarOf(credential)
    if (!credential?.secrets?.mode || credential.secrets.mode === 'signed-in' && !jar['__Secure-1PSID']) fail('GEMINI_WEB_CREDENTIAL_INVALID')
    const headers = { ...BASE_HEADERS, ...draft.headers, ...(Object.keys(jar).length ? { cookie: Object.entries(jar).map(([name, value]) => `${name}=${value}`).join('; ') } : {}) }
    if (url.origin === 'https://accounts.google.com' && url.pathname === '/RotateCookies' && draft.method === 'POST') return { ...draft, headers: { ...headers, 'content-type': 'application/json', origin: url.origin }, body: Buffer.from('[000,"-0000000000000000000"]') }
    if (url.origin !== APP || !['/app', MODELS_PATH, GENERATE_PATH].includes(url.pathname)) fail('GEMINI_WEB_SIGNER_SCOPE_DENIED')
    if (url.pathname === '/app' && draft.method === 'GET') return { ...draft, headers: { ...headers, accept: 'text/html' } }
    if (draft.method !== 'POST') fail('GEMINI_WEB_SIGNER_SCOPE_DENIED')
    const tokens = await page(credential, signal), uuid = randomUUID().toUpperCase()
    url.searchParams.set('bl', tokens.build); url.searchParams.set('f.sid', tokens.session); url.searchParams.set('hl', 'en'); url.searchParams.set('_reqid', String(10000 + Math.floor(Math.random() * 90000))); url.searchParams.set('rt', 'c')
    const form = {}
    if (url.pathname === MODELS_PATH) { url.searchParams.set('rpcids', 'otAQ7b'); url.searchParams.set('source-path', '/app'); form['f.req'] = JSON.stringify([[['otAQ7b', '[]', null, 'generic']]]) }
    else {
      const input = JSON.parse(Buffer.from(draft.body ?? []).toString('utf8'))
      if (typeof input.prompt !== 'string' || input.prompt.length > 600000 || typeof input.ofmRequestId !== 'string' || !Array.isArray(input.tools)) fail('GEMINI_WEB_REQUEST_INVALID')
      let model = { hex: '' }
      if (input.model !== 'gemini-auto') {
        const rows = catalogs.get(keyOf(credential)) ?? await catalog(credential, signal)
        model = rows.find(row => row.id === input.model)
        if (!model) fail('GEMINI_WEB_MODEL_NOT_AVAILABLE')
      }
      for (const [id, entry] of requests) if (clock() - entry.at > 10 * 60000) requests.delete(id)
      if (requests.has(input.ofmRequestId)) fail('GEMINI_WEB_REQUEST_ALREADY_ACTIVE')
      if (requests.size >= 1024) fail('GEMINI_WEB_REQUEST_LIMIT')
      requests.set(input.ofmRequestId, { tools: input.tools.filter(name => typeof name === 'string'), at: clock() })
      form['f.req'] = JSON.stringify([null, JSON.stringify(innerRequest(input.prompt, model, uuid))])
      const selector = modelHeader(model, uuid); if (selector) headers['x-goog-ext-525001261-jspb'] = selector
      headers['x-goog-ext-525005358-jspb'] = JSON.stringify([uuid, 1])
    }
    if (tokens.at) form.at = tokens.at
    return { ...draft, url: url.href, headers: { ...headers, 'content-type': 'application/x-www-form-urlencoded;charset=UTF-8', 'x-same-domain': '1', origin: APP, referer: APP + '/' }, body: Buffer.from(new URLSearchParams(form).toString()) }
  }
  async function refreshCredential(credential, signal) {
    if (credential?.secrets?.mode === 'visitor') { await page(credential, signal, true); return credential }
    const jar = jarOf(credential), rotated = await text('gemini.rotate', credential, signal, {})
    for (const value of rotated.headers?.['set-cookie'] ?? []) {
      const first = value.split(';')[0], index = first.indexOf('='), name = first.slice(0, index), cookie = first.slice(index + 1)
      if (COOKIE_NAMES.includes(name) && cookie && cookie !== 'EXPIRED' && !/max-age=0/i.test(value)) jar[name] = safeCookie(cookie)
    }
    const next = credentialOf(jar); await page(next, signal, true); return next
  }
  const complete = async ({ method, input, signal }) => {
    let credential
    if (method.id === 'visitor') credential = credentialOf({})
    else if (method.id === 'manual-cookies') credential = credentialOf({ '__Secure-1PSID': safeCookie(input?.psid), ...(input?.psidts ? { '__Secure-1PSIDTS': safeCookie(input.psidts) } : {}) })
    else fail('GEMINI_WEB_AUTH_METHOD_UNAVAILABLE')
    await page(credential, signal, true); return { state: 'completed', credential }
  }
  const models = async (_input, context) => {
    scope(context.accountRef)
    if (typeof authPorts.withCredential !== 'function') fail('GEMINI_WEB_CREDENTIAL_PORT_UNAVAILABLE')
    return authPorts.withCredential(context.accountRef, async ({ credential, signal }) => describeModels(await catalog(credential, signal), context.accountRef), { signal: context.signal, expectedRevision: context.expectedRevision })
  }
  const profile = (path, method = 'POST') => ({ origin: APP, path, method, signerId: 'gemini-web-session' })
  return {
    adapter: { async begin(context) { if (context.method.id === 'manual-cookies' && !context.input?.psid) return { state: 'waiting', privateState: null }; return complete(context) }, step: complete, refresh: ({ credential, signal }) => refreshCredential(credential, signal) },
    credentialBindings: [],
    requestProfiles: { 'gemini.app': profile('/app', 'GET'), 'gemini.models': profile(MODELS_PATH), 'gemini.generate': { ...profile(GENERATE_PATH), responseTransformId: 'gemini-web-frames' }, 'gemini.rotate': { origin: 'https://accounts.google.com', path: '/RotateCookies', method: 'POST', signerId: 'gemini-web-session' } },
    signers: { 'gemini-web-session': signer },
    responseTransforms: { 'gemini-web-frames': async function* (source, options) { const entry = requests.get(options.requestId); try { yield* transformFrames(source, { ...options, tools: entry?.tools ?? [] }) } finally { requests.delete(options.requestId) } } },
    services: { async beforeRequest({ accountRef }, context) { const key = JSON.stringify(accountRef), at = refreshed.get(key) ?? 0; if (clock() - at >= 10 * 60000 && typeof authPorts.refreshAccount === 'function') { await authPorts.refreshAccount(accountRef, { expectedRevision: context.expectedRevision, signal: context.signal }); refreshed.set(key, clock()) } }, read: { methods: { 'models.list': models, 'models.refresh': models, 'usage.read': async (_input, context) => ({ accountRef: context.accountRef, fetchedAt: clock(), state: 'unknown', windows: [], plan: null, credits: null, calls: null, extensions: { reason: 'Gemini web does not expose a verified quota endpoint' } }) } } },
    async close() { pages.clear(); catalogs.clear(); requests.clear(); refreshed.clear() },
  }
}
