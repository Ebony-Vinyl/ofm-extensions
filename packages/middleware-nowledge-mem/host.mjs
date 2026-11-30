import { createHash } from 'node:crypto'
import { ID, VERSION, OPEN, CLOSE, DEFAULTS, fail, optionsOf, agentKey, turnsOf, memoryBlock, captureMessages, record } from './protocol.mjs'
const hash = value => createHash('sha256').update(typeof value === 'string' ? value : JSON.stringify(value)).digest('hex')
const ALLOWED = ['http://127.0.0.1:14242', 'http://localhost:14242', 'http://[::1]:14242', 'https://mem.nowledge.co']
const MAX_RESPONSE_BYTES = 4 * 1024 * 1024
export function createNowledgeMemHostServices({ configuration = {}, settings, packageSecrets, adapters, clock = () => Date.now(), approvedOrigins = ALLOWED } = {}) {
  let live = optionsOf(configuration, approvedOrigins), revision = 0, rebindRequired = false, saveTail = Promise.resolve()
  let endpoint = live.serverUrl
  const sessions = new Map(), backoff = new Map(), imported = new Map(), reports = new Map()
  const secret = async operation => {
    if (typeof packageSecrets?.withValue !== 'function') fail('NOWLEDGE_SECRETS_PORT_UNAVAILABLE')
    return packageSecrets.withValue('apiKey', async raw => {
      const value = record(raw) ? raw.value : raw
      let key = ''
      if (typeof value === 'string' && value) {
        let connection; try { connection = JSON.parse(value) } catch { fail('NOWLEDGE_KEY_BINDING_REQUIRED') }
        if (connection?.endpoint === endpoint && typeof connection.key === 'string') key = connection.key.replace(/^Bearer\s+/i, '').trim()
      }
      if (key && /[\s\u0000-\u001f\u007f]/.test(key)) fail('NOWLEDGE_KEY_INVALID')
      return operation(key)
    })
  }
  const credential = key => ({ secrets: key ? { apiKey: key } : { mode: 'anonymous' } })
  const call = async (name, body, query, signal, timeoutMs = live.requestTimeoutMs) => {
    if (rebindRequired) fail('NOWLEDGE_REBIND_REQUIRED')
    if (typeof adapters?.http?.json !== 'function') fail('NOWLEDGE_TRANSPORT_PORT_UNAVAILABLE')
    if (typeof adapters?.errors?.map !== 'function') fail('NOWLEDGE_ERROR_ADAPTER_UNAVAILABLE')
    const controller = new AbortController(), abort = () => controller.abort(); signal?.addEventListener('abort', abort, { once: true }); if (signal?.aborted) abort()
    const timer = setTimeout(abort, timeoutMs); timer.unref?.()
    try { return await secret(async key => {
      const profile = requestProfiles[`nmem.${name}`]
      if (!profile) fail('NOWLEDGE_ENDPOINT_PROFILE_UNAVAILABLE')
      const target = new URL(profile.path, profile.origin)
      if (query !== undefined) {
        if (!record(query)) fail('NOWLEDGE_QUERY_INVALID')
        for (const [key, value] of Object.entries(query)) {
          if (!profile.queryKeys.includes(key) || typeof value !== 'string' || !value || value.length > 4096 || /[\u0000-\u001f\u007f]/.test(value)) fail('NOWLEDGE_QUERY_INVALID')
          target.searchParams.set(key, value)
        }
      }
      const draft = { method: profile.method, url: target.href, ...(body === undefined ? {} : { body: JSON.stringify(body) }) }
      const signed = signer(draft, { credential: credential(key) })
      let response
      try {
        response = await adapters.http.json(signed.url, {
          method: signed.method,
          headers: signed.headers,
          ...(signed.body === undefined ? {} : { body: signed.body }),
          signal: controller.signal,
          timeoutMs,
          maxResponseBytes: MAX_RESPONSE_BYTES,
        })
      } catch (error) { throw adapters.errors.map(error) }
      if (controller.signal.aborted) fail('CANCELLED')
      if (!response || !Number.isInteger(response.status) || response.status < 200 || response.status >= 300 || !Object.hasOwn(response, 'body')) fail('NOWLEDGE_RESPONSE_INVALID')
      if (Buffer.byteLength(JSON.stringify(response.body) ?? '') > MAX_RESPONSE_BYTES) fail('NOWLEDGE_RESPONSE_TOO_LARGE')
      return response.body
    }) }
    finally { clearTimeout(timer); signal?.removeEventListener('abort', abort) }
  }
  const report = (ctx, state) => { reports.set(ctx.sessionId ?? 'no-session', { state, at: clock() }); while (reports.size > 256) reports.delete(reports.keys().next().value) }
  const allowed = (ctx, operation) => {
    if (ctx.hostDerived !== true || live.skipAgents.some(value => agentKey(value) === agentKey(ctx.agent))) return false
    const local = ctx.origin === 'local' || ctx.origin === 'ofm-key', remote = ['remote', 'gateway-key'].includes(ctx.origin)
    return local || remote && (operation === 'recall' ? live.recallRemote : live.captureRemote)
  }
  const serviceKey = ctx => hash([endpoint, live.spaceId, live.agentId, live.hostAgentId || `ofm:${ctx.agent ?? 'unknown'}`, ctx.origin, ctx.sessionId ?? '', ctx.cwd ? hash(ctx.cwd) : ''])
  async function sessionContext(ctx) {
    const query = { source_app: 'ofm', include_working_memory: 'true', ...(live.spaceId ? { space_id: live.spaceId } : {}), ...(live.agentId ? { agent_id: live.agentId } : {}), host_agent_id: live.hostAgentId || `ofm:${ctx.agent ?? 'unknown'}` }
    try { const result = await call('bundle', undefined, query, ctx.signal); if (typeof result?.rendered_markdown === 'string' && result.rendered_markdown.trim()) return { title: 'Context bundle', text: result.rendered_markdown } }
    catch { if (ctx.signal?.aborted) fail('CANCELLED') }
    try { const result = await call('working', undefined, live.spaceId ? { space_id: live.spaceId } : undefined, ctx.signal); return typeof result?.content === 'string' && result.content.trim() ? { title: 'Working Memory', text: result.content } : null }
    catch { if (ctx.signal?.aborted) fail('CANCELLED'); return null }
  }
  async function recall(event, ctx) {
    const payload = structuredClone(event.payload), body = payload?.request ?? payload?.body ?? payload
    if (!live.recall || !allowed(ctx, 'recall') || rebindRequired || !record(body)) { report(ctx, 'skipped'); return { payload } }
    const protocol = ctx.protocol ?? 'chat', turns = turnsOf(body, protocol), target = turns.findLast(row => row.role === 'user')
    if (!target || !target.text.trim() || JSON.stringify(body).includes('<nowledge_context_bundle>') || target.text.includes(OPEN)) { report(ctx, 'skipped'); return { payload } }
    const key = serviceKey(ctx), turnKey = row => hash([row.index, row.text]), cache = sessions.get(key) ?? new Map(); sessions.delete(key); sessions.set(key, cache)
    while (sessions.size > 256) sessions.delete(sessions.keys().next().value)
    const targetKey = turnKey(target)
    for (const row of turns) if (row.role === 'user' && row !== target && !row.text.includes(OPEN) && cache.get(turnKey(row))) row.append(cache.get(turnKey(row)))
    if (cache.has(targetKey)) { const block = cache.get(targetKey); if (block) target.append(block); report(ctx, block ? 'ready' : 'empty'); return { payload } }
    if ((backoff.get(key) ?? 0) > clock()) { report(ctx, 'backoff'); return { payload } }
    const query = Array.from(typeof ctx.query === 'string' && ctx.query.trim() ? ctx.query.trim() : target.text.trim()).slice(0, 2000).join('')
    const [found, context] = await Promise.allSettled([call('search', { query, limit: live.maxMemories, ...(live.spaceId ? { space_id: live.spaceId } : {}) }, undefined, ctx.signal), live.contextBundle && !turns.some(row => row.role === 'assistant') ? sessionContext(ctx) : null])
    if (ctx.signal?.aborted) fail('CANCELLED')
    if (found.status === 'rejected') backoff.set(key, clock() + live.recallBackoffMs)
    const hits = found.status === 'fulfilled' && Array.isArray(found.value) ? found.value.slice(0, live.maxMemories) : []
    const block = memoryBlock(hits, context.status === 'fulfilled' ? context.value : null, live.maxBytes)
    cache.set(targetKey, block); while (cache.size > 128) cache.delete(cache.keys().next().value)
    let bytes = [...sessions.values()].reduce((sum, map) => sum + [...map.values()].reduce((n, value) => n + Buffer.byteLength(value), 0), 0)
    while (bytes > 8 * 1024 * 1024 && sessions.size > 1) { const first = sessions.keys().next().value; bytes -= [...sessions.get(first).values()].reduce((n, value) => n + Buffer.byteLength(value), 0); sessions.delete(first) }
    if (block) target.append(block); report(ctx, block ? 'ready' : found.status === 'rejected' ? 'unavailable' : 'empty'); return { payload }
  }
  async function capture(event, ctx) {
    if (!live.capture || !allowed(ctx, 'capture') || ctx.success !== true || rebindRequired) { report(ctx, 'skipped'); return { payload: event.payload } }
    const payload = event.payload, body = payload?.request, reply = payload?.response
    let messages; try { messages = captureMessages(body, reply, ctx.protocol ?? 'chat', live) } catch { report(ctx, 'skipped'); return { payload } }
    if (!messages) { report(ctx, 'skipped'); return { payload } }
    const thread = `ofm-${hash([serviceKey(ctx), ctx.sessionId ?? messages.find(row => row.role === 'user')?.content]).slice(0, 32)}`, digest = hash(messages)
    if (imported.get(thread) === digest) { report(ctx, 'already-saved'); return { payload } }
    const data = { thread_id: thread, title: messages.find(row => row.role === 'user').content.slice(0, 80), source: 'ofm', messages, metadata: { source_app: 'ofm', protocol: ctx.protocol ?? 'chat', host_agent_id: live.hostAgentId || `ofm:${ctx.agent ?? 'unknown'}`, ...(ctx.sessionId ? { session_id: hash(ctx.sessionId) } : {}), ...(ctx.cwd ? { cwd: hash(ctx.cwd) } : {}), ...(live.agentId ? { agent_id: live.agentId } : {}) }, tool_version: `ofm-nowledge-mem/${VERSION}`, ...(live.spaceId ? { space_id: live.spaceId } : {}) }
    try {
      const result = await call('import', data, undefined, ctx.signal, 10000)
      if (result?.success !== true || Number(result.failed_count ?? 0) > 0 || result.results?.some(row => row.success === false)) fail('NOWLEDGE_CAPTURE_REJECTED')
      imported.set(thread, digest); while (imported.size > 256) imported.delete(imported.keys().next().value); report(ctx, 'saved')
    } catch { if (ctx.signal?.aborted) fail('CANCELLED'); report(ctx, 'unavailable') }
    return { payload }
  }
  const handle = async (event, ctx = {}) => {
    if (ctx.signal?.aborted) fail('CANCELLED')
    if (!record(event) || !['messages', 'response'].includes(event.type)) fail('NOWLEDGE_HOOK_INVALID')
    try { return event.type === 'messages' ? await recall(event, ctx) : await capture(event, ctx) }
    catch { if (ctx.signal?.aborted) fail('CANCELLED'); report(ctx, 'unavailable'); return { payload: event.payload } }
  }
  async function rpc({ pageId, method, input = {} }, ctx = {}) {
    if (ctx.owner !== true || pageId !== 'settings') fail('NOWLEDGE_PAGE_SCOPE_DENIED')
    if (ctx.signal?.aborted) fail('CANCELLED')
    if (method === 'settings.load') {
      if (typeof settings?.read === 'function') { const current = await settings.read(); revision = current.revision; if (current.value) { const configured = optionsOf(current.value, approvedOrigins); if (configured.serverUrl === endpoint) live = configured; else rebindRequired = true } }
      return { revision, options: structuredClone(live), rebindRequired, keyConfigured: await secret(key => !!key), reports: [...reports.values()].slice(-10) }
    }
    if (method === 'settings.save') {
      const previous = saveTail; let release; saveTail = new Promise(resolve => { release = resolve }); await previous
      try {
      if (!record(input) || Object.keys(input).some(key => !['expectedRevision', 'options', 'apiKey', 'clearKey'].includes(key))) fail('NOWLEDGE_SETTINGS_INVALID')
      const next = optionsOf(input.options, approvedOrigins)
      if (typeof settings?.compareAndSwap !== 'function') fail('NOWLEDGE_SETTINGS_PORT_UNAVAILABLE')
      let nextSecret
      if (input.apiKey !== undefined || input.clearKey === true) {
        if (typeof packageSecrets?.set !== 'function') fail('NOWLEDGE_SECRETS_PORT_UNAVAILABLE')
        const value = input.clearKey === true ? null : typeof input.apiKey === 'string' ? input.apiKey.replace(/^Bearer\s+/i, '').trim() : fail('NOWLEDGE_KEY_INVALID')
        if (value && /[\s\u0000-\u001f\u007f]/.test(value)) fail('NOWLEDGE_KEY_INVALID')
        nextSecret = value ? JSON.stringify({ endpoint: next.serverUrl, key: value }) : null
      }
      const saved = await settings.compareAndSwap(input.expectedRevision, next); revision = saved.revision
      if (nextSecret !== undefined) await packageSecrets.set('apiKey', nextSecret)
      rebindRequired = next.serverUrl !== endpoint
      if (!rebindRequired) live = next
      sessions.clear(); backoff.clear(); imported.clear(); return { saved: true, revision, rebindRequired }
      } finally { release() }
    }
    if (method === 'connection.test') {
      const start = clock()
      try {
        const health = await call('health', undefined, undefined, ctx.signal, 5000)
        if (health === null || health === undefined) fail('NOWLEDGE_CONNECTION_UNAVAILABLE')
        const working = await call('working', undefined, live.spaceId ? { space_id: live.spaceId } : undefined, ctx.signal, 5000)
        if (working === null || working === undefined) fail('NOWLEDGE_CONNECTION_UNAVAILABLE')
        return { ok: true, durationMs: clock() - start, version: typeof health?.version === 'string' ? health.version.slice(0, 128) : null }
      }
      catch { if (ctx.signal?.aborted) fail('CANCELLED'); return { ok: false, code: rebindRequired ? 'NOWLEDGE_REBIND_REQUIRED' : 'NOWLEDGE_CONNECTION_UNAVAILABLE', durationMs: clock() - start } }
    }
    fail('NOWLEDGE_PAGE_METHOD_DENIED')
  }
  const paths = { search: ['POST', '/memories/search'], bundle: ['GET', '/context/bundle'], working: ['GET', '/agent/working-memory'], import: ['POST', '/threads/import'], health: ['GET', '/health'] }
  const profilesFor = endpoint => { const target = new URL(endpoint), base = target.pathname.replace(/\/$/, ''); return Object.fromEntries(Object.entries(paths).map(([name, [method, route]]) => [`nmem.${name}`, { origin: target.origin, path: base + route, method, queryKeys: ['source_app', 'include_working_memory', 'space_id', 'agent_id', 'host_agent_id'], signerId: 'nowledge-memory-auth' }])) }
  const requestProfiles = profilesFor(endpoint)
  async function initialize() {
    if (typeof settings?.read !== 'function') return
    const saved = await settings.read()
    if (!saved || !Number.isSafeInteger(saved.revision) || saved.revision < 0) fail('NOWLEDGE_SETTINGS_INVALID')
    revision = saved.revision
    if (saved.value !== null && saved.value !== undefined) live = optionsOf(saved.value, approvedOrigins)
    endpoint = live.serverUrl; rebindRequired = false
    Object.assign(requestProfiles, profilesFor(endpoint))
    sessions.clear(); backoff.clear(); imported.clear()
  }
  const signer = (draft, { credential }) => {
    const url = new URL(draft.url)
    if (!Object.values(requestProfiles).some(profile => profile.origin === url.origin && profile.path === url.pathname && profile.method === draft.method)) fail('NOWLEDGE_SIGNER_SCOPE_DENIED')
    const key = credential?.secrets?.apiKey
    return { ...draft, headers: { accept: 'application/json', 'user-agent': `ofm-nowledge-mem/${VERSION}`, ...(draft.body ? { 'content-type': 'application/json' } : {}), ...(key ? { authorization: 'Bearer ' + key } : {}) } }
  }
  return { initialize, requestProfiles, signers: { 'nowledge-memory-auth': signer }, services: { hooks: { handle }, pages: { rpc } }, async close() { sessions.clear(); backoff.clear(); imported.clear(); reports.clear() } }
}
