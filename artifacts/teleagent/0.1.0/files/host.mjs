import { PACKAGE_ID, descriptors, clone, safeText, localId, record, fail, checkAbort, accountKey, listModels, readUsage } from './protocol.mjs'
import { createExecution } from './execution.mjs'
import { hmacSha256, sha256, hex } from './codec.mjs'

const origin = 'https://agent.teleai.com.cn', path = '/superCowork/sapi/api/v1/chat/completions'
export const CREDENTIAL_BINDINGS = [
  { target: 'header', name: 'authorization', secret: 'apiKey', prefix: 'Bearer ' },
  { target: 'header', name: 'x-token', secret: 'token' },
  { target: 'header', name: 'x-superagent-device-id', secret: 'deviceId' },
  { target: 'header', name: 'x-superagent-install-id', secret: 'installId' },
  { target: 'header', name: 'x-app-version', secret: 'appVersion' },
]
function session(value) {
  const keys = ['token', 'apiKey', 'deviceId', 'installId', 'appVersion']
  if (!record(value) || keys.some(key => !safeText(value[key])) || Object.keys(value).some(key => !keys.includes(key))) fail('SESSION_INVALID')
  if (!/^(?:[A-Za-z0-9_-]+:)?[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(value.token) || !/^\d+\.\d+\.\d+$/.test(value.appVersion)) fail('SESSION_INVALID')
  return clone(value)
}
export function teleagentSignature({ token, installId, appVersion, timestamp, nonce, body }) {
  const derived = hex(hmacSha256(token.split('.')[2], `superagent-auth-v1/${token}/${installId}/${timestamp}/${nonce}`))
  return hex(hmacSha256(derived, ['superagent-auth-v1', 'POST', path, timestamp, nonce, appVersion, sha256(body)].join('\n')))
}
export function createTeleagentHostServices({ randomId, clock = () => Date.now() } = {}) {
  if (typeof randomId !== 'function') fail('RANDOM_PORT_REQUIRED')
  const windows = new Map()
  function admit(ref) {
    const key = accountKey(ref), now = clock(), state = windows.get(key) ?? { inFlight: 0, requests: [], failures: 0, blockedUntil: 0 }
    state.requests = state.requests.filter(at => now - at < 60000); windows.set(key, state)
    if (state.blockedUntil > now) fail('AUTH_CIRCUIT_OPEN')
    if (state.blockedUntil) { state.failures = 0; state.blockedUntil = 0 }
    if (state.inFlight >= 2 || state.requests.length >= 20) fail('RATE_LIMIT')
    state.inFlight++; state.requests.push(now)
    return () => { state.inFlight-- }
  }
  // Per-account cooldown, never a cross-account circuit breaker.
  function observe(error, ref) {
    if (ref?.packageId !== PACKAGE_ID || ref.providerId !== PACKAGE_ID || !localId(ref.accountId)) return
    const state = windows.get(accountKey(ref))
    if (!state) return
    if (!error) { state.failures = 0; return }
    if (['TELEAGENT_AUTH_REQUIRED', 'TELEAGENT_SIGNATURE_INVALID', 'TELEAGENT_ACCOUNT_DISABLED'].includes(error.code) && ++state.failures >= 3) state.blockedUntil = clock() + 600000
  }
  const execution = createExecution({ readMethods: { 'models.list': listModels, 'models.refresh': listModels, 'usage.read': readUsage }, admit, observe })
  function authContext(context) {
    execution.open(context?.signal)
    if (context?.packageId !== PACKAGE_ID || context.providerId !== PACKAGE_ID || context.method?.id !== 'session-import' || !localId(context.transactionId) || typeof context.nonce !== 'string' || context.nonce.length < 16) fail('AUTH_SCOPE')
  }
  const adapter = {
    async begin(context) { authContext(context); return { state: 'completed', credential: { secrets: session(context.input) } } },
    async step(context) { authContext(context); fail('AUTH_RESTART_REQUIRED') },
  }
  async function signer(draft, context) {
    execution.open(context?.signal); accountKey(context?.accountRef)
    const url = new URL(draft.url)
    if (url.origin !== origin || url.pathname !== path || url.search || url.hash || url.username || url.password || draft.method !== 'POST') fail('SIGNING_TARGET_DENIED')
    const values = session(context.credential?.secrets)
    if (!(ArrayBuffer.isView(draft.body) && draft.body.BYTES_PER_ELEMENT === 1)) fail('SIGNING_BODY_INVALID')
    const nonce = randomId(), timestamp = String(Math.floor(clock() / 1000)), sessionId = 'ses_' + randomId(), messageId = 'msg_' + randomId()
    if (![nonce, sessionId, messageId].every(value => typeof value === 'string' && /^[A-Za-z0-9_-]{8,128}$/.test(value))) fail('RANDOM_PORT_INVALID')
    const headers = { ...draft.headers, 'x-route-target': 'ops-gateway', 'x-superagent-sign-version': 'v1', 'x-superagent-timestamp': timestamp,
      'x-superagent-nonce': nonce, 'x-superagent-signature': teleagentSignature({ ...values, timestamp, nonce, body: draft.body }),
      'x-teleai-run-unit-type': 'agent_loop', 'x-session-id': sessionId, 'x-teleai-root-session-id': sessionId, 'x-message-id': messageId,
      'x-request-id': randomId(), 'x-teleai-upstream-request-id': randomId(), 'user-agent': 'super-agent/1.0', 'cache-control': 'no-cache' }
    checkAbort(context.signal)
    return { ...draft, headers }
  }
  return { adapter, credentialBindings: clone(CREDENTIAL_BINDINGS),
    requestProfiles: { 'teleagent.chat': { providerId: PACKAGE_ID, origin, path, method: 'POST', staticHeaders: { accept: 'text/event-stream', 'content-type': 'application/json' }, credentialBindings: clone(CREDENTIAL_BINDINGS), signerId: 'teleagent' } },
    signers: { teleagent: signer }, providerDescriptor: clone(descriptors[0]), services: execution.services,
    integrationStatus: { providerApi: 'ofm-provider-api/3', realUpstream: 'NOT_RUN', productionRegistration: 'NOT_RUN', credentialSource: 'explicit-user-input-to-host-vault', randomPort: 'host-injected-security-nonce' },
    async close() { await execution.close(); windows.clear() },
  }
}
