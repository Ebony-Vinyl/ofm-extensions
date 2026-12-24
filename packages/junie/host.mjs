import { ID, ORIGIN, CHAT_PATH, descriptor, models, prepareRequest, responseEvents, usageFromPayload } from './protocol.mjs'
import { clone, fail, secret, positive, accountKey, scoped, assertKeys, authScope, createHostRuntime, executeStream, formSigner, errorOf, waitFor } from './runtime.mjs'
import { base64Encode, sha256 } from './codec.mjs'
const bearer = secret => ({ target: 'header', name: 'authorization', secret, prefix: 'Bearer ' })
const bodyBinding = (secret, path) => ({ target: 'body', path: [path], secret })
export const CREDENTIAL_BINDINGS = [bearer('accessToken')]
const freeHeaders = {
  'x-llm-model': 'openai', 'x-keep-path': 'true', 'x-forced-license-free': '2', 'x-accept-eap-license': 'false', 'x-accept-release-license': 'false',
  'grazie-agent': '{"name":"junie:cli","version":"4171.6:4171.6"}', 'x-client-feature-id': 'junie',
  'jetbrains-llm-context': 'purpose=ISSUE_AGENT', 'openai-version': '2020-11-07', 'user-agent': 'junie-cli-batch:26.11.3', 'accept-encoding': 'identity', 'cache-control': 'no-store',
}
function profiles() {
  const token = bindings => ({ providerId: ID, origin: 'https://oauth.account.jetbrains.com', path: '/oauth2/token', method: 'POST', staticHeaders: { accept: 'application/json', 'content-type': 'application/x-www-form-urlencoded' }, signerId: 'junie-form', credentialBindings: bindings })
  return {
    'junie.refresh': token([bodyBinding('refreshToken', 'refresh_token')]),
    'junie.exchange': token([bodyBinding('authCode', 'code'), bodyBinding('codeVerifier', 'code_verifier')]),
    'junie.responses': { providerId: ID, origin: ORIGIN, path: CHAT_PATH, method: 'POST', staticHeaders: { ...freeHeaders, accept: 'text/event-stream,text/event-stream', 'content-type': 'application/json' }, headers: { 'x-client-execution-id': {} }, credentialBindings: clone(CREDENTIAL_BINDINGS) },
    'junie.usage': { providerId: ID, origin: ORIGIN, path: '/auth/test', method: 'GET', staticHeaders: { ...freeHeaders, accept: 'application/json', 'x-free-google-api': 'true' }, credentialBindings: clone(CREDENTIAL_BINDINGS) },
  }
}
const url64 = bytes => base64Encode(bytes).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '')
function callbackUri(value) {
  let url; try { url = new URL(value) } catch { fail('CALLBACK_URI_INVALID') }
  if (url.protocol !== 'http:' || !['localhost', '127.0.0.1'].includes(url.hostname) || Number(url.port) < 62345 || Number(url.port) > 62364 || url.pathname !== '/' || url.search || url.hash || url.username || url.password) fail('CALLBACK_URI_INVALID')
  return url.href.replace(/\/$/, '')
}
export function createJunieHostServices({ authPorts = {}, randomBytes, clock = () => Date.now() } = {}) {
  if (typeof authPorts.bootstrapJson !== 'function') fail('BOOTSTRAP_PORT_REQUIRED')
  const runtime = createHostRuntime(), requestProfiles = profiles()
  let sequence = 0
  const bootstrap = async (name, body, signal, credential) => {
    try { return await authPorts.bootstrapJson({ endpointId: 'junie.' + name, body }, { signal, credential, timeoutMs: 30000 }) }
    catch (error) { runtime.open(signal); const safe = errorOf(error); throw Object.assign(new Error(safe.code), safe) }
  }
  function credentialFrom(answer, previousRefresh) {
    if (answer?.error) throw Object.assign(new Error('JUNIE_AUTH_REJECTED'), errorOf(answer))
    const accessToken = secret(answer?.id_token ?? answer?.idToken ?? answer?.access_token ?? answer?.accessToken), refreshToken = answer?.refresh_token ?? answer?.refreshToken ?? previousRefresh
    const expiresIn = positive(answer?.expires_in ?? answer?.expiresIn)
    return { secrets: { accessToken, ...(refreshToken ? { refreshToken: secret(refreshToken) } : {}) }, ...(expiresIn ? { expiresAt: clock() + expiresIn * 1000 } : {}) }
  }
  async function renew(refreshToken, signal) {
    const answer = await bootstrap('refresh', { client_id: 'junie-cli', grant_type: 'refresh_token' }, signal, { secrets: { refreshToken: secret(refreshToken) } })
    runtime.open(signal); return credentialFrom(answer, refreshToken)
  }
  const adapter = {
    async begin(context) {
      runtime.open(context?.signal); authScope(context, ['browser', 'refresh-token', 'token'])
      return runtime.run(context.signal, async signal => {
        if (context.method.id === 'token') {
          assertKeys(context.input, ['accessToken'], 'AUTH_INPUT_INVALID')
          return { state: 'completed', credential: { secrets: { accessToken: secret(context.input.accessToken) } } }
        }
        if (context.method.id === 'refresh-token') {
          assertKeys(context.input, ['refreshToken'], 'AUTH_INPUT_INVALID')
          return { state: 'completed', credential: await renew(context.input.refreshToken, signal) }
        }
        assertKeys(context.input ?? {}, [], 'AUTH_INPUT_INVALID')
        if (typeof randomBytes !== 'function' || typeof authPorts.prepareLoopback !== 'function' || typeof authPorts.authorizeLoopback !== 'function') fail('PKCE_PORT_REQUIRED')
        const entropy = await waitFor(randomBytes(32), signal)
        if (!ArrayBuffer.isView(entropy) || entropy.byteLength !== 32 || entropy.BYTES_PER_ELEMENT !== 1) fail('PKCE_ENTROPY_INVALID')
        const codeVerifier = url64(new Uint8Array(entropy.buffer, entropy.byteOffset, entropy.byteLength))
        const challenge = url64(Uint8Array.from(sha256(codeVerifier).match(/../g), word => parseInt(word, 16)))
        const prepared = await authPorts.prepareLoopback({ flowId: 'junie-pkce', transactionId: context.transactionId, callbackPath: '/', callbackPorts: Array.from({ length: 20 }, (_, index) => 62345 + index), callbackMethod: 'GET', responseFields: ['state', 'code', 'error'], requiredFields: ['state'], correlation: { field: 'state', value: context.nonce }, signal })
        runtime.open(signal)
        const redirect = callbackUri(prepared?.navigateUri), url = new URL('https://junie.jetbrains.com/cli-auth')
        url.search = new URLSearchParams({ client_id: 'junie-cli', scope: 'offline_access openid jb-authn-service', state: context.nonce, code_challenge: challenge, redirect_uri: redirect }).toString()
        const result = await authPorts.authorizeLoopback({ flowId: 'junie-pkce', transactionId: context.transactionId, authorizationUrl: url.href, navigateUri: prepared.navigateUri, expectedState: context.nonce, signal })
        runtime.open(signal)
        if (result?.state !== context.nonce || result.error || typeof result.code !== 'string' || !result.code) fail('CALLBACK_REJECTED')
        const answer = await bootstrap('exchange', { client_id: 'junie-cli', grant_type: 'authorization_code', redirect_uri: redirect }, signal, { secrets: { authCode: secret(result.code), codeVerifier } })
        runtime.open(signal); return { state: 'completed', credential: credentialFrom(answer) }
      })
    },
    async step(context) { runtime.open(context?.signal); fail('AUTH_RESTART_REQUIRED') },
    async refresh(context) { accountKey(context?.accountRef); const refreshToken = context.credential?.secrets?.refreshToken; if (!refreshToken) fail('REAUTH_REQUIRED'); return runtime.run(context.signal, signal => renew(secret(refreshToken), signal)) },
  }
  const list = (input, context) => { scoped(input, context); runtime.open(context.signal); return models.map(row => ({ ...clone(row), accountRef: clone(context.accountRef) })) }
  async function usage(input, context) {
    scoped(input, context)
    return runtime.run(context.signal, async signal => {
      if (typeof context.transport?.requestJson !== 'function') fail('JSON_PORT_REQUIRED')
      try {
        const answer = await context.transport.requestJson({ requestId: 'junie-usage-' + (++sequence), transport: 'http', url: ORIGIN + '/auth/test', method: 'GET', credentialRef: clone(context.credentialRef) }, { signal, retry: { maxAttempts: 1 }, timeoutMs: 20000 })
        runtime.open(signal)
        const envelope = answer && Number.isInteger(answer.status) && Object.hasOwn(answer, 'body')
        const status = envelope ? answer.status : 200, payload = envelope ? answer.body : answer
        if (status >= 400 || payload?.error) { const error = errorOf({ ...(payload?.error ?? payload ?? {}), status }); throw Object.assign(new Error(error.code), error) }
        return usageFromPayload(payload, context.accountRef, clock())
      } catch (error) { runtime.open(signal); if (error?.code?.startsWith('JUNIE_')) throw error; const safe = errorOf(error); throw Object.assign(new Error(safe.code), safe) }
    })
  }
  const execute = (request, context) => executeStream(request, context, runtime, (input, call) => ({ ...prepareRequest(input, call), headers: { 'x-client-execution-id': 'junie-' + clock() + '-' + (++sequence) } }), responseEvents)
  return {
    adapter, requestProfiles, credentialBindings: clone(CREDENTIAL_BINDINGS), providerDescriptor: clone(descriptor), signers: { 'junie-form': formSigner },
    services: { execute, read: { methods: { 'models.list': list, 'models.refresh': list, 'usage.read': usage } } },
    integrationStatus: { providerApi: 'ofm-provider-api/3', realUpstream: 'NOT_RUN', productionRegistration: 'NOT_RUN', browserEntropyPort: typeof randomBytes === 'function' ? 'INJECTED' : 'NOT_READY' },
    async close() { runtime.close() },
  }
}
