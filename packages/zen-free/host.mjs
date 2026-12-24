import { descriptor, ENDPOINTS, modelsFromCatalog, usage, fail, USER_AGENT, LIMIT_NOTE, TOOL_ALIAS_FIELD, decodeToolAliases } from './protocol.mjs'

const bearer = [{ target: 'header', name: 'authorization', secret: 'publicKey', prefix: 'Bearer ' }]
const apiKey = [{ target: 'header', name: 'x-api-key', secret: 'publicKey' }]
const headers = { 'content-type': 'application/json', 'user-agent': USER_AGENT, 'x-opencode-client': 'cli' }
const REQUEST_SIGNER = 'zen-free-request'
const TOOL_ALIAS_TRANSFORM = 'zen-free-tool-names'
const ARGUMENTS = new Set(['input', 'args', 'arguments'])
const FRAME_END = /\r\n\r\n|\r\n\n|\n\r\n|\n\n|\r\r/
const MAX_FRAME_CHARS = 4 * 1024 * 1024
const MAX_PENDING_REQUESTS = 256
const REQUEST_TTL_MS = 10 * 60 * 1000

function restoreNames(value, aliases) {
  let changed = false
  const walk = node => {
    if (Array.isArray(node)) { for (const item of node) walk(item); return }
    if (!node || typeof node !== 'object') return
    for (const [key, child] of Object.entries(node)) {
      if (key === 'name' && typeof child === 'string' && aliases.has(child)) { node[key] = aliases.get(child); changed = true }
      else if (!ARGUMENTS.has(key)) walk(child)
    }
  }
  walk(value)
  return changed
}

function restoreEventFrame(raw, aliases) {
  const lines = raw.split(/\r\n|\n|\r/)
  const dataLines = lines.filter(line => line.startsWith('data:'))
  if (!dataLines.length) return raw
  const data = dataLines.map(line => line.slice(5).replace(/^ /, '')).join('\n')
  if (data === '[DONE]' || !data.includes('"name"')) return raw
  let event
  try { event = JSON.parse(data) } catch { return raw }
  if (!restoreNames(event, aliases)) return raw
  const eol = /\r\n|\n|\r/.exec(raw)?.[0] ?? '\n'
  const ending = /(?:\r\n|\n|\r)+$/.exec(raw)?.[0] ?? ''
  const body = raw.slice(0, raw.length - ending.length).split(/\r\n|\n|\r/)
  let first = true
  const out = []
  for (const line of body) {
    if (!line.startsWith('data:')) out.push(line)
    else if (first) { out.push('data: ' + JSON.stringify(event)); first = false }
  }
  return out.join(eol) + ending
}

async function* restoreToolNamesStream(source, aliases, signal) {
  const decoder = new TextDecoder('utf-8', { ignoreBOM: true })
  const encoder = new TextEncoder()
  let pending = ''
  for await (const chunk of source) {
    if (signal?.aborted) fail('ZEN_FREE_CANCELLED')
    pending += decoder.decode(chunk, { stream: true })
    let match
    while ((match = FRAME_END.exec(pending))) {
      const end = match.index + match[0].length
      const raw = pending.slice(0, end)
      pending = pending.slice(end)
      yield encoder.encode(restoreEventFrame(raw, aliases))
    }
    if (pending.length > MAX_FRAME_CHARS) fail('ZEN_FREE_RESPONSE_FRAME_TOO_LARGE')
  }
  pending += decoder.decode()
  if (pending) {
    if (signal?.aborted) fail('ZEN_FREE_CANCELLED')
    yield encoder.encode(restoreEventFrame(pending, aliases))
  }
}

export function createZenFreeHostServices({ clock = () => Date.now(), authPorts = {} } = {}) {
  let closed = false
  const cache = new Map()
  const pending = new Map()
  const requestProfiles = Object.fromEntries(Object.entries(ENDPOINTS).map(([id, url]) => {
    const target = new URL(url), read = ['models', 'catalog'].includes(id)
    return ['zen-free.' + id, { origin: target.origin, path: target.pathname, method: read ? 'GET' : 'POST', providerId: descriptor.id,
      credentialBindings: id === 'catalog' ? [] : id === 'messages' ? apiKey : bearer,
      fixedHeaders: { ...headers, ...(id === 'messages' ? { 'anthropic-version': '2023-06-01' } : {}) },
      ...(read ? {} : { signerId: REQUEST_SIGNER, responseTransformId: TOOL_ALIAS_TRANSFORM, dynamicHeaders: { 'x-opencode-session': 'sessionId', 'x-opencode-session-id': 'sessionId', 'x-session-affinity': 'sessionId', 'x-session-id': 'sessionId' }, responsePolicy: 'trusted-json-error-classifier' }) }]
  }))
  function requestSigner(draft, context = {}) {
    if (closed) fail('ZEN_FREE_CLOSED')
    if (context.signal?.aborted) fail('ZEN_FREE_CANCELLED')
    let target
    try { target = new URL(draft?.url) } catch { fail('ZEN_FREE_SIGNER_SCOPE_DENIED') }
    if (draft?.method !== 'POST' || ![ENDPOINTS.chat, ENDPOINTS.responses, ENDPOINTS.messages].includes(target.href)) fail('ZEN_FREE_SIGNER_SCOPE_DENIED')
    let body
    try { body = JSON.parse(Buffer.from(draft.body ?? []).toString('utf8')) } catch { fail('ZEN_FREE_REQUEST_BODY_INVALID') }
    if (!body || typeof body !== 'object' || Array.isArray(body)) fail('ZEN_FREE_REQUEST_BODY_INVALID')
    const encoded = body[TOOL_ALIAS_FIELD]
    if (encoded === undefined) return { ...draft }
    const decoded = decodeToolAliases(encoded)
    delete body[TOOL_ALIAS_FIELD]
    const existing = pending.get(decoded.requestId)
    if (existing?.active) fail('ZEN_FREE_REQUEST_ID_IN_USE')
    const now = clock()
    for (const [id, entry] of pending) if (!entry.active && now - entry.at > REQUEST_TTL_MS) pending.delete(id)
    if (existing) pending.delete(decoded.requestId)
    if (pending.size >= MAX_PENDING_REQUESTS) fail('ZEN_FREE_ACTIVE_REQUEST_LIMIT')
    pending.set(decoded.requestId, { aliases: decoded.aliases, active: false, at: now })
    return { ...draft, body: Buffer.from(JSON.stringify(body)) }
  }
  async function* transformToolNames(source, options = {}) {
    const { requestId, signal } = options
    const entry = pending.get(requestId)
    if (!entry) {
      for await (const chunk of source) { if (signal?.aborted) fail('ZEN_FREE_CANCELLED'); yield chunk }
      return
    }
    entry.active = true
    try {
      if (!entry.aliases.size) {
        for await (const chunk of source) { if (signal?.aborted) fail('ZEN_FREE_CANCELLED'); yield chunk }
        return
      }
      yield* restoreToolNamesStream(source, entry.aliases, signal)
    } finally {
      if (pending.get(requestId) === entry) pending.delete(requestId)
    }
  }
  function check(input, context) {
    if (closed) fail('ZEN_FREE_CLOSED')
    if (context?.signal?.aborted) fail('ZEN_FREE_CANCELLED')
    const ref = input?.accountRef
    if (!ref || ref.packageId !== 'zen-free' || ref.providerId !== descriptor.id || JSON.stringify(ref) !== JSON.stringify(context?.accountRef)) fail('ZEN_FREE_ACCOUNT_SCOPE')
    return JSON.stringify([ref, context.expectedRevision, context.artifactDigest])
  }
  async function models(input, context, refresh = false) {
    const key = check(input, context), previous = cache.get(key)
    if (!refresh && previous && clock() - previous.at < 60000) return structuredClone(previous.models)
    try {
      const plan = id => ({ requestId: `zen-free-${id}`, transport: 'http', url: ENDPOINTS[id], method: 'GET', ...(id === 'models' ? { credentialRef: context.credentialRef } : {}) })
      const listing = await context.transport.requestJson(plan('models'))
      let catalog = {}
      try { catalog = await context.transport.requestJson(plan('catalog')) } catch (error) { if (context.signal?.aborted) throw error }
      check(input, context)
      const result = modelsFromCatalog(listing, catalog, input.accountRef, clock())
      cache.set(key, { at: clock(), models: structuredClone(result) }); return result
    } catch (error) { check(input, context); if (previous) return structuredClone(previous.models); throw error }
  }
  async function publicAuth(input) {
    if (closed) fail('ZEN_FREE_CLOSED')
    if (input.signal?.aborted) fail('ZEN_FREE_CANCELLED')
    if (input.method?.id !== 'public' || Object.keys(input.input ?? {}).length) fail('ZEN_FREE_PUBLIC_ONLY')
    return { state: 'completed', credential: { secrets: { publicKey: 'public' } }, label: 'OpenCode Zen Free', region: null, plan: 'Free' }
  }
  return { adapter: { begin: publicAuth, step: async () => fail('ZEN_FREE_AUTH_TERMINAL'), refresh: async ({ credential }) => { if (credential?.secrets?.publicKey !== 'public') fail('ZEN_FREE_PUBLIC_ONLY'); return credential } },
    credentialBindings: bearer, requestProfiles,
    signers: { [REQUEST_SIGNER]: requestSigner },
    responseTransforms: { [TOOL_ALIAS_TRANSFORM]: transformToolNames },
    services: { read: { methods: { 'models.list': models, 'models.refresh': (input, context) => models(input, context, true), 'usage.read': async (input, context) => { check(input, context); return usage(input.accountRef, clock()) } } } },
    onHttpFailure({ status, diagnostic }) {
      const text = typeof diagnostic === 'string' ? diagnostic : JSON.stringify(diagnostic ?? {})
      const code = /FreeUsageLimitError|GoUsageLimitError|quota|credit/i.test(text) ? 'ZEN_FREE_QUOTA' : /FreeTierError/i.test(text) ? 'ZEN_FREE_CLIENT_REQUIRED' : status === 401 ? 'ZEN_FREE_AUTH' : status === 429 ? 'ZEN_FREE_RATE_LIMIT' : 'ZEN_FREE_UPSTREAM'
      // Magpie #1661: a 429 FreeUsageLimitError also reaches requests Zen does not take for OpenCode's own; the note says so beside the message.
      let message = code
      if (status === 429 && text.includes('FreeUsageLimitError')) {
        let value
        try { value = typeof diagnostic === 'string' ? JSON.parse(diagnostic) : diagnostic } catch {}
        const error = value?.error && typeof value.error === 'object' ? value.error : value
        if (typeof error?.message === 'string') message = error.message.includes(LIMIT_NOTE) ? error.message : error.message + LIMIT_NOTE
      }
      return { code, message, stage: 'request', retryable: status >= 500, details: { status } }
    },
    close() { closed = true; cache.clear(); pending.clear() },
  }
}
