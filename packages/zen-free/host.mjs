import { descriptor, ENDPOINTS, modelsFromCatalog, usage, fail, USER_AGENT } from './protocol.mjs'

const bearer = [{ target: 'header', name: 'authorization', secret: 'publicKey', prefix: 'Bearer ' }]
const apiKey = [{ target: 'header', name: 'x-api-key', secret: 'publicKey' }]
const headers = { 'content-type': 'application/json', 'user-agent': USER_AGENT, 'x-opencode-client': 'cli' }

export function createZenFreeHostServices({ clock = () => Date.now(), authPorts = {}, adapters = {} } = {}) {
  let closed = false
  const cache = new Map()
  const requestProfiles = Object.fromEntries(Object.entries(ENDPOINTS).map(([id, url]) => {
    const target = new URL(url), read = ['models', 'catalog'].includes(id)
    return [`zen-free.${id}`, { origin: target.origin, path: target.pathname, method: read ? 'GET' : 'POST', providerId: descriptor.id,
      credentialBindings: id === 'catalog' ? [] : id === 'messages' ? apiKey : bearer,
      fixedHeaders: { ...headers, ...(id === 'messages' ? { 'anthropic-version': '2023-06-01' } : {}) },
      ...(read ? {} : { dynamicHeaders: { 'x-opencode-session': 'sessionId', 'x-opencode-session-id': 'sessionId', 'x-session-affinity': 'sessionId', 'x-session-id': 'sessionId' }, responsePolicy: 'trusted-json-error-classifier' }) }]
  }))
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
      const result = modelsFromCatalog(listing, catalog, input.accountRef, clock(), adapters.models?.normalize)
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
    services: { read: { methods: { 'models.list': models, 'models.refresh': (input, context) => models(input, context, true), 'usage.read': async (input, context) => { check(input, context); return usage(input.accountRef, clock()) } } } },
    onHttpFailure({ status, diagnostic }) {
      const text = typeof diagnostic === 'string' ? diagnostic : JSON.stringify(diagnostic ?? {})
      const shared = [401, 403, 429].includes(status)
        ? adapters.errors?.map?.(Object.assign(new Error('HTTP status'), { status }), { status })
        : null
      const categoryCodes = { AUTH_EXPIRED: 'ZEN_FREE_AUTH', PERMISSION_DENIED: 'ZEN_FREE_UPSTREAM', RATE_LIMITED: 'ZEN_FREE_RATE_LIMIT' }
      const code = /FreeUsageLimitError|GoUsageLimitError|quota|credit/i.test(text) ? 'ZEN_FREE_QUOTA'
        : /FreeTierError/i.test(text) ? 'ZEN_FREE_CLIENT_REQUIRED'
          : categoryCodes[shared?.code] ?? (status === 401 ? 'ZEN_FREE_AUTH' : status === 429 ? 'ZEN_FREE_RATE_LIMIT' : 'ZEN_FREE_UPSTREAM')
      return { code, message: code, stage: 'request', retryable: status >= 500, details: { status } }
    },
    close() { closed = true; cache.clear() },
  }
}
