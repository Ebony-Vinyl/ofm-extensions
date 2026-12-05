import { ID, VERSION, ORIGIN, CHAT_PATH, descriptor, models, prepareRequest, responseEvents, usageFromPayload } from './protocol.mjs'
import { clone, fail, secret, record, positive, accountKey, scoped, assertKeys, authScope, createHostRuntime, executeStream, formSigner, errorOf } from './runtime.mjs'

const CLIENT_ID = '1031625952748946', GRANT = 'urn:ietf:params:oauth:grant-type:device_code'
const binding = (secret, path) => ({ target: 'body', path: [path], secret })
const bearer = secret => ({ target: 'header', name: 'authorization', secret, prefix: 'Bearer ' })
export const CREDENTIAL_BINDINGS = [bearer('accessToken')]
const buildIdentity = 'muse-build/1.4.14 (non-interactive; linux-x86_64; build dec7d7497fecdad135ec5835a8161dbc92e55b58)'
function profiles() {
  const form = (path, bindings = []) => ({ providerId: ID, origin: 'https://auth.meta.com', path, method: 'POST', staticHeaders: { accept: 'application/json', 'content-type': 'application/x-www-form-urlencoded', 'user-agent': 'muse-code/1.0.2' }, signerId: 'muse-form', credentialBindings: bindings, acceptedStatuses: [400, 401, 403] })
  return {
    'muse.device': form('/oidc/device/authorization/'),
    'muse.poll': form('/oidc/device/token/', [binding('deviceCode', 'device_code')]),
    'muse.mint': { providerId: ID, origin: ORIGIN, path: '/muse-code/key', method: 'POST', staticHeaders: { accept: 'application/json', 'content-type': 'application/json', 'user-agent': 'muse-code/1.0.2' }, credentialBindings: [bearer('dcaToken'), binding('dcaToken', 'dca_token')] },
    'muse.responses': { providerId: ID, origin: ORIGIN, path: CHAT_PATH, method: 'POST', staticHeaders: { accept: 'text/event-stream', 'content-type': 'application/json', 'user-agent': buildIdentity, 'x-client-id': 'tbh:exec', 'x-tbh-agent-role': 'main' }, headers: Object.fromEntries(['x-tbh-session-id', 'x-meta-ai-gateway-session-id', 'x-tbh-thread-id', 'x-tbh-root-session-id'].map(name => [name, {}])), credentialBindings: clone(CREDENTIAL_BINDINGS) },
  }
}
function verificationUri(value) {
  let url; try { url = new URL(value) } catch { fail('VERIFICATION_URI_DENIED') }
  if (url.origin !== 'https://auth.meta.com' || url.username || url.password || url.hash) fail('VERIFICATION_URI_DENIED')
  return url.href
}
export function createMuseHostServices({ authPorts = {}, clock = () => Date.now() } = {}) {
  if (typeof authPorts.bootstrapJson !== 'function') fail('BOOTSTRAP_PORT_REQUIRED')
  const runtime = createHostRuntime(), transactions = new Map(), polling = new Set(), usageCache = new Map()
  const bootstrap = async (name, body, signal, credential) => {
    try { return await authPorts.bootstrapJson({ endpointId: 'muse.' + name, body }, { signal, timeoutMs: 30000, ...(credential ? { credential } : {}) }) }
    catch (error) { runtime.open(signal); const safe = errorOf(error); throw Object.assign(new Error(safe.code), { ...safe, status: error.status }) }
  }
  async function mint(dcaToken, expiresAt, signal) {
    const answer = await bootstrap('mint', {}, signal, { secrets: { dcaToken: secret(dcaToken) } })
    runtime.open(signal)
    if (!record(answer) || !answer.api_key || answer.error) fail('MINT_REJECTED')
    if (answer.base_url && answer.base_url.replace(/\/$/, '') !== ORIGIN + '/v1') fail('MINT_DESTINATION_DENIED')
    return { state: 'completed', credential: { secrets: { accessToken: secret(answer.api_key), dcaToken }, expiresAt: expiresAt > clock() + 120000 ? expiresAt : clock() + 3600000 }, ...(typeof answer.user_email === 'string' ? { label: answer.user_email.slice(0, 128) } : {}) }
  }
  const waiting = state => ({ state: 'waiting', privateState: { transactionId: state.transactionId, nonce: state.nonce }, presentation: { url: state.url, userCode: state.userCode, pollIntervalMs: state.intervalMs, expiresAt: state.expiresAt, message: 'Approve the Meta Muse device code in your browser.' } })
  const adapter = {
    async begin(context) {
      runtime.open(context?.signal); authScope(context, ['device', 'dca-token'])
      return runtime.run(context.signal, async signal => {
        if (context.method.id === 'dca-token') {
          assertKeys(context.input, ['token'], 'AUTH_INPUT_INVALID')
          if (!secret(context.input.token).startsWith('dca:')) fail('AUTH_INPUT_INVALID')
          return mint(context.input.token, 0, signal)
        }
        assertKeys(context.input ?? {}, [], 'AUTH_INPUT_INVALID')
        if (transactions.has(context.transactionId)) fail('AUTH_TRANSACTION_EXISTS')
        const answer = await bootstrap('device', { client_id: CLIENT_ID }, signal)
        if (!positive(answer?.expires_in) || answer.interval !== undefined && !positive(answer.interval)) fail('DEVICE_RESPONSE_INVALID')
        const state = { transactionId: context.transactionId, nonce: context.nonce, deviceCode: secret(answer.device_code), userCode: secret(answer.user_code), url: verificationUri(answer.verification_uri_complete ?? answer.verification_uri), intervalMs: (answer.interval ?? 5) * 1000, expiresAt: clock() + Math.min(answer.expires_in * 1000, 900000) }
        state.nextPollAt = clock() + state.intervalMs; transactions.set(context.transactionId, state)
        while (transactions.size > 128) transactions.delete(transactions.keys().next().value)
        return waiting(state)
      })
    },
    async step(context) {
      runtime.open(context?.signal); authScope(context, ['device'])
      return runtime.run(context.signal, async signal => {
        const state = transactions.get(context.transactionId)
        if (!state || state.nonce !== context.nonce || context.privateState?.nonce !== state.nonce || context.privateState?.transactionId !== state.transactionId) fail('AUTH_TRANSACTION_MISMATCH')
        if (clock() >= state.expiresAt) { transactions.delete(context.transactionId); fail('DEVICE_EXPIRED') }
        if (clock() < state.nextPollAt || polling.has(context.transactionId)) return waiting(state)
        polling.add(context.transactionId); state.nextPollAt = clock() + state.intervalMs
        try {
          const answer = await bootstrap('poll', { grant_type: GRANT, client_id: CLIENT_ID }, signal, { secrets: { deviceCode: state.deviceCode } })
          if (answer?.error === 'authorization_pending') return waiting(state)
          if (answer?.error === 'slow_down') { state.intervalMs += 5000; state.nextPollAt = clock() + state.intervalMs; return waiting(state) }
          if (answer?.error) { transactions.delete(context.transactionId); fail('DEVICE_REJECTED') }
          const dca = secret(answer?.access_token)
          const deadline = positive(answer.expires_at) ? answer.expires_at * 1000 : clock() + (positive(answer.expires_in) ?? 3600) * 1000
          const result = await mint(dca, deadline, signal); transactions.delete(context.transactionId); return result
        } catch (error) { if (error.status === 429 || error.status >= 500) return waiting(state); throw error }
        finally { polling.delete(context.transactionId) }
      })
    },
    async refresh(context) {
      accountKey(context?.accountRef)
      return runtime.run(context.signal, async signal => (await mint(secret(context.credential?.secrets?.dcaToken), context.credential?.expiresAt ?? 0, signal)).credential)
    },
  }
  const key = context => JSON.stringify([accountKey(context.accountRef), context.credentialRef?.id ?? null, context.credentialRef?.revision ?? null])
  const list = (input, context) => { scoped(input, context); runtime.open(context.signal); return models.map(row => ({ ...clone(row), accountRef: clone(context.accountRef) })) }
  const readUsage = (input, context) => { scoped(input, context); runtime.open(context.signal); return clone(usageCache.get(key(context)) ?? usageFromPayload({}, context.accountRef)) }
  async function* execute(request, context) {
    // Correlation IDs are not authentication nonces; no security randomness is
    // needed here. The host controls the permitted header names and destination.
    const session = Array.from({ length: 32 }, () => Math.floor(Math.random() * 16).toString(16)).join('')
    const prepare = (input, call) => ({ ...prepareRequest(input, call), headers: Object.fromEntries(['x-tbh-session-id', 'x-meta-ai-gateway-session-id', 'x-tbh-thread-id', 'x-tbh-root-session-id'].map(name => [name, session])) })
    yield* executeStream(request, context, runtime, prepare, responseEvents, value => {
      if (value.windows.some(row => ['weekly', 'window'].includes(row.id))) {
        usageCache.set(key(context), clone(value)); while (usageCache.size > 128) usageCache.delete(usageCache.keys().next().value)
      }
    })
  }
  return {
    adapter, requestProfiles: profiles(), credentialBindings: clone(CREDENTIAL_BINDINGS), providerDescriptor: clone(descriptor), signers: { 'muse-form': formSigner },
    services: { execute, read: { methods: { 'models.list': list, 'models.refresh': list, 'usage.read': readUsage } } },
    integrationStatus: { providerApi: 'ofm-provider-api/3', version: VERSION, realUpstream: 'NOT_RUN', productionRegistration: 'NOT_RUN' },
    async close() { runtime.close(); transactions.clear(); polling.clear(); usageCache.clear() },
  }
}
