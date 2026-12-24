import { createHmac } from 'node:crypto'
import { PACKAGE, ORIGIN, FUNCTION_IDS, endpoint, scope, parseModels, parseUsage, normalizeFraming } from './protocol.mjs'
const fail = code => { throw Object.assign(new Error(code), { code }) }
const functions = new Set([...Object.values(FUNCTION_IDS), 'joycode_userInfo', 'joycode_modelList', 'plugin_config', 'get_newpoint_ide'])
const token = (value, required = true) => {
  if (value === undefined && !required) return ''
  if (typeof value !== 'string' || required && !value.trim() || value.length > 16384 || /[\u0000-\u001f\u007f]/.test(value)) fail('JOYCODE_AUTH_INPUT_INVALID')
  return value.trim()
}
const unwrap = value => {
  if (!value || typeof value !== 'object' || value.code !== undefined && Number(value.code) !== 0) fail(Number(value?.code) === 401 ? 'JOYCODE_AUTH_EXPIRED' : 'JOYCODE_UPSTREAM_REJECTED')
  return value.data ?? value
}
export function createJoyCodeHostServices({ authPorts = {}, clock = () => Date.now(), configuration = {} } = {}) {
  const signKey = configuration.signKey ?? '0691a3f0b37b4a85aeb63ad0fc7db3ed'
  const ideVersion = typeof configuration.ideVersion === 'string' && configuration.ideVersion.trim() ? configuration.ideVersion.trim() : '0.7.0'
  const ideHeaders = { 'x-joycode-caller': 'IDE', 'x-joycode-ide-version': ideVersion }
  token(signKey)
  const signer = (draft, { credential, signal }) => {
    if (signal?.aborted) fail('CANCELLED')
    const url = new URL(draft.url), functionId = url.searchParams.get('functionId'), secrets = credential?.secrets
    if (url.origin !== ORIGIN || url.pathname !== '/api' || draft.method !== 'POST' || !functions.has(functionId) || [...url.searchParams.keys()].some(key => key !== 'functionId')) fail('JOYCODE_SIGNER_SCOPE_DENIED')
    const ptKey = token(secrets?.ptKey), loginType = token(secrets?.loginType ?? 'PIN_JD_CLOUD'), tenant = token(secrets?.tenant, false)
    let body = draft.body ? JSON.parse(Buffer.from(draft.body).toString('utf8')) : {}
    if (Object.values(FUNCTION_IDS).includes(functionId)) {
      const userId = token(secrets?.userId)
      body = { ...body, userId, tenant, orgFullName: token(secrets?.orgFullName, false), language: 'UNKNOWN' }
    }
    const query = { appid: 'joycode_ide', functionId, t: clock() }
    const material = Object.keys(query).sort().map(key => query[key]).filter(value => value !== '' && value !== null && value !== undefined).join('&')
    query.sign = createHmac('sha256', signKey).update(material).digest('hex')
    for (const [key, value] of Object.entries(query)) url.searchParams.set(key, String(value))
    return { ...draft, url: url.href, headers: { ...draft.headers, ptkey: ptKey, logintype: loginType, ...(tenant ? { tenant: encodeURIComponent(tenant) } : {}), ...ideHeaders }, body: Buffer.from(JSON.stringify(body)) }
  }
  async function validateTicket(input, signal) {
    if (typeof authPorts.bootstrapJson !== 'function') fail('JOYCODE_AUTH_PORT_UNAVAILABLE')
    const selectedTenant = token(input?.tenant, false)
    const secrets = { ptKey: token(input?.ptKey), loginType: token(input?.loginType ?? 'PIN_JD_CLOUD'), ...(selectedTenant ? { tenant: selectedTenant } : {}) }
    const user = unwrap(await authPorts.bootstrapJson({ endpointId: 'joycode.joycode_userInfo', method: 'POST', body: {} }, { credential: { secrets }, signal }))
    const orgFullName = token(user.orgFullName, false), tenant = token(user.tenant ?? secrets.tenant, false)
    return { secrets: { ...secrets, userId: token(user.userId), ...(orgFullName ? { orgFullName } : {}), ...(tenant ? { tenant } : {}) } }
  }
  const adapter = {
    async begin({ method, input, signal }) {
      if (method.id !== 'manual-ticket') fail('JOYCODE_AUTH_METHOD_UNAVAILABLE')
      return input?.ptKey ? { state: 'completed', credential: await validateTicket(input, signal) } : { state: 'waiting', privateState: null }
    },
    async step({ method, input, signal }) { if (method.id !== 'manual-ticket') fail('JOYCODE_AUTH_METHOD_UNAVAILABLE'); return { state: 'completed', credential: await validateTicket(input, signal) } },
    async refresh({ credential, signal }) { return validateTicket(credential?.secrets, signal) },
  }
  const call = async (functionId, body, context) => {
    scope(context.accountRef)
    return unwrap(await context.transport.requestJson({ requestId: `joycode-${functionId}`, transport: 'http', url: endpoint(functionId), method: 'POST', body, credentialRef: context.credentialRef, responseProtocol: 'json' }, { signal: context.signal, retry: { maxAttempts: 1 } }))
  }
  // Last successful list per account. A failed re-read keeps that account's own list, never another account's.
  const lists = new Map()
  const keyOf = ref => JSON.stringify([ref.packageId, ref.providerId, ref.accountId])
  const remember = (key, rows) => { lists.delete(key); lists.set(key, rows); if (lists.size > 32) lists.delete(lists.keys().next().value) }
  const models = async (_input, context) => {
    scope(context.accountRef)
    const key = keyOf(context.accountRef)
    let catalog
    try { catalog = await call('joycode_modelList', {}, context) }
    catch (error) {
      if (/AUTH|CANCEL/.test(error.code ?? '') || !lists.has(key)) throw error
      return lists.get(key).map(row => ({ ...structuredClone(row), accountRef: structuredClone(context.accountRef) }))
    }
    let pricing = null
    try { pricing = await call('plugin_config', { sceneType: 'billingRate' }, context) } catch (error) { if (/AUTH|CANCEL/.test(error.code ?? '')) throw error }
    let tenant = ''
    if (typeof authPorts.withCredential === 'function') tenant = await authPorts.withCredential(context.accountRef, lease => lease.credential.secrets.tenant ?? '', { signal: context.signal, expectedRevision: context.expectedRevision })
    const rows = parseModels(catalog, context.accountRef, { tenant, pricing })
    remember(key, rows)
    return rows
  }
  const requestProfiles = Object.fromEntries([...functions].map(functionId => [`joycode.${functionId}`, { origin: ORIGIN, path: '/api', method: 'POST', queryKeys: ['functionId'], queryValues: { functionId }, staticHeaders: { 'content-type': 'application/json' }, signerId: 'joycode-gateway', ...(Object.values(FUNCTION_IDS).includes(functionId) ? { responseTransformId: 'joycode-framing' } : {}) }]))
  return { adapter, credentialBindings: [], requestProfiles, signers: { 'joycode-gateway': signer }, responseTransforms: { 'joycode-framing': normalizeFraming }, services: { read: { methods: { 'models.list': models, 'models.refresh': models, 'usage.read': async (_input, context) => parseUsage(await call('get_newpoint_ide', {}, context), context.accountRef, clock()) } } } }
}
