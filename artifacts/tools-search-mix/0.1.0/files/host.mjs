import { ID, VERSION, TOOL, NETWORK_ORIGINS, toolPlan, parseSources, buildRequest, parseResponse, mergePages } from './protocol.mjs'

const fail = code => { throw Object.assign(new Error(code), { code }) }
const sameAccount = (a, b) => a && b && a.packageId === b.packageId && a.providerId === b.providerId && a.accountId === b.accountId

export function createSearchMixHostServices({ configuration = {}, transport = {}, requestJson } = {}) {
  const send = requestJson ?? transport.requestJson
  const requestProfiles = Object.fromEntries(Object.entries(NETWORK_ORIGINS).map(([vendor, origin]) => [`search-mix.${vendor}`, { origin, method: vendor === 'brave' ? 'GET' : 'POST' }]))
  async function call({ toolId, input }, context = {}) {
    if (toolId !== TOOL.id) fail('SEARCH_MIX_TOOL_UNKNOWN')
    if (input?.accountRef !== undefined && !sameAccount(input.accountRef, context.accountRef)) fail('SEARCH_MIX_ACCOUNT_SCOPE')
    const plan = toolPlan(input)
    if (typeof send !== 'function') fail('SEARCH_MIX_TRANSPORT_REQUIRED')
    const sources = parseSources(configuration.sources)
    const responses = await Promise.allSettled(sources.map(async source => {
      if (context.signal?.aborted) fail('CANCELLED')
      const request = buildRequest(source, plan.query, plan.count)
      try {
        const response = await send({ transport: 'http', requestId: `search-mix-${source.vendor}`, ...request }, { signal: context.signal, timeoutMs: 30000, maxRedirects: 0, retry: { maxAttempts: 1 } })
        if (context.signal?.aborted) fail('CANCELLED')
        return parseResponse(source.vendor, response)
      } catch (error) {
        if (context.signal?.aborted || error?.code === 'CANCELLED') fail('CANCELLED')
        if (error?.code === 'SEARCH_MIX_RESPONSE_INVALID') throw error
        throw Object.assign(new Error('SEARCH_MIX_UPSTREAM_FAILED'), { code: 'SEARCH_MIX_UPSTREAM_FAILED' })
      }
    }))
    if (context.signal?.aborted) fail('CANCELLED')
    const lists = responses.filter(row => row.status === 'fulfilled').map(row => row.value)
    if (!lists.length) {
      if (responses.some(row => row.status === 'rejected' && row.reason?.code === 'SEARCH_MIX_RESPONSE_INVALID')) fail('SEARCH_MIX_RESPONSE_INVALID')
      fail('SEARCH_MIX_UPSTREAM_FAILED')
    }
    return mergePages(lists, plan.count)
  }
  return {
    adapter: null,
    requestProfiles,
    credentialBindings: [],
    providerDescriptor: null,
    services: {
      tools: { call },
      read: { async usage() { return { state: 'unknown', used: null } } },
    },
    integrationStatus: { packageId: ID, version: VERSION, kind: 'tool', state: 'ready' },
    async close() {},
  }
}
