import { settings } from './data.mjs'
import { PACKAGE_ID, descriptors, clone, record, safeText, localId, fail, scoped, accountKey, prepareRequest, modelDescriptor, readUsage } from './protocol.mjs'
import { createExecution } from './execution.mjs'

export const CREDENTIAL_BINDINGS = [{ target: 'header', name: 'authorization', secret: 'apiKey', prefix: 'Bearer ' }]
export function createXfyunMaasHostServices({ providerId, authPorts = {}, clock = () => Date.now() } = {}) {
  if (typeof authPorts.bootstrapJson !== 'function') fail('BOOTSTRAP_PORT_REQUIRED')
  const requestedProvider = providerId ?? settings.providers[0].id
  const descriptor = descriptors.find(row => row.id === requestedProvider)
  if (!descriptor) fail('PROVIDER_SCOPE')
  const profile = (id, path, method) => ({ providerId: id, origin: settings.providers.find(row => row.id === id).origin, path, method,
    staticHeaders: { accept: method === 'GET' ? 'application/json' : 'text/event-stream', ...(method === 'POST' ? { 'content-type': 'application/json' } : {}) }, credentialBindings: clone(CREDENTIAL_BINDINGS) })
  // One trusted host registration serves all three product lines. Each line has
  // its own origin and entitlement catalog, so every profile must be present.
  const requestProfiles = Object.fromEntries(settings.providers.flatMap(row => [
    [`${row.id}.chat`, profile(row.id, row.path, 'POST')],
    [`${row.id}.models`, profile(row.id, '/v2/models', 'GET')],
  ]))
  let execution, sequence = 0
  const authorized = new Map()
  const catalogueKey = context => accountKey(context.accountRef) + ':' + context.credentialRef?.id + ':' + context.credentialRef?.revision
  function providerFor(input, context) {
    const ref = context?.accountRef ?? input?.accountRef
    const id = ref?.providerId
    if (!settings.providers.some(row => row.id === id)) fail('ACCOUNT_SCOPE')
    return id
  }
  function catalogue(payload, ref, providerId) {
    if (!record(payload) || !Array.isArray(payload.data)) fail('CATALOG_INVALID')
    if (!payload.data.length) fail('CATALOG_EMPTY')
    const ids = new Set()
    const rows = payload.data.map(row => {
      if (!record(row) || typeof row.id !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(row.id) || ids.has(row.id)) fail('CATALOG_INVALID')
      ids.add(row.id)
      return { ...modelDescriptor(providerId, row.id), ...(ref ? { accountRef: clone(ref) } : {}) }
    })
    return rows
  }
  async function list(input, context) {
    const providerId = providerFor(input, context)
    const ref = scoped(input, context, providerId)
    return execution.run(context.signal, async signal => {
      if (typeof context.transport?.requestJson !== 'function') fail('JSON_PORT_REQUIRED')
      const profile = requestProfiles[providerId + '.models']
      const payload = await context.transport.requestJson({ requestId: 'xfyun-catalog-' + (++sequence), transport: 'http', method: 'GET', url: profile.origin + profile.path, credentialRef: clone(context.credentialRef) }, { signal, timeoutMs: 20000, retry: { maxAttempts: 1 } })
      const rows = catalogue(payload, ref, providerId)
      authorized.set(catalogueKey(context), { rows: clone(rows), expiresAt: clock() + 60000 })
      return rows
    })
  }
  function prepare(input, context) {
    const providerId = providerFor(input, context)
    scoped(input, context, providerId)
    const cached = authorized.get(catalogueKey(context))
    return prepareRequest(input, context, cached && cached.expiresAt > clock() ? cached.rows : undefined)
  }
  execution = createExecution({ prepare, readMethods: { 'models.list': list, 'models.refresh': list, 'usage.read': (input, context) => readUsage(input, context, providerFor(input, context)) } })
  function validateAuth(context) {
    execution.open(context?.signal)
    if (context?.packageId !== PACKAGE_ID || !settings.providers.some(row => row.id === context.providerId) || context.method?.id !== 'api-key' || !localId(context.transactionId) || typeof context.nonce !== 'string' || context.nonce.length < 16) fail('AUTH_SCOPE')
  }
  const adapter = {
    async begin(context) {
      validateAuth(context)
      const input = context.input
      if (!record(input) || Object.keys(input).some(key => key !== 'key') || !safeText(input.key)) fail('AUTH_INPUT_INVALID')
      const credential = { secrets: { apiKey: input.key } }
      return execution.run(context.signal, async signal => {
        const payload = await authPorts.bootstrapJson({ endpointId: `${context.providerId}.models` }, { credential, signal, timeoutMs: 20000 })
        catalogue(payload, undefined, context.providerId)
        return { state: 'completed', credential }
      })
    },
    async step(context) { validateAuth(context); fail('AUTH_RESTART_REQUIRED') },
  }
  return { adapter, credentialBindings: clone(CREDENTIAL_BINDINGS), requestProfiles, providerDescriptor: clone(descriptor), providerDescriptors: clone(descriptors), services: execution.services,
    integrationStatus: { providerApi: 'ofm-provider-api/3', realUpstream: 'NOT_RUN', productionRegistration: 'NOT_RUN', modelEntitlements: 'live /v2/models; no successful fallback after denial', limits: 'unknown' },
    async close() { await execution.close(); authorized.clear() } }
}
