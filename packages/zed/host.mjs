import { constants, createHash, generateKeyPairSync, privateDecrypt, randomBytes, randomUUID } from 'node:crypto'
import { ID, CLOUD, SITE, CLIENT_VERSION, fail, record, scope, organizationOf, planOf, planName, modelsOf, usageOf } from './protocol.mjs'
import { transformZedStream } from './stream.mjs'
const token = (value, optional = false) => { if (optional && (value === undefined || value === '')) return ''; if (typeof value !== 'string' || !value || value.length > 64000 || /[\s\u0000-\u001f\u007f]/.test(value)) fail('ZED_AUTH_INPUT_INVALID'); return value }
const userAgent = `Zed/${CLIENT_VERSION} (${{ darwin: 'macos', win32: 'windows' }[process.platform] ?? process.platform}; ${{ arm64: 'aarch64', x64: 'x86_64' }[process.arch] ?? process.arch})`
const digest = value => createHash('sha256').update(JSON.stringify(value)).digest('hex')
export function decryptCallback(privateKey, ciphertext) {
  if (typeof ciphertext !== 'string' || ciphertext.length > 4096 || !/^[A-Za-z0-9_-]+={0,2}$/.test(ciphertext)) fail('ZED_CALLBACK_INVALID')
  const bytes = Buffer.from(ciphertext.replace(/=+$/, ''), 'base64url')
  if (bytes.length !== 256) fail('ZED_CALLBACK_INVALID')
  let plain
  try { plain = privateDecrypt({ key: privateKey, padding: constants.RSA_PKCS1_OAEP_PADDING, oaepHash: 'sha256' }, bytes) } catch {}
  if (!plain) {
    try { const block = privateDecrypt({ key: privateKey, padding: constants.RSA_NO_PADDING }, bytes), end = block.indexOf(0, 2); if (block[0] === 0 && block[1] === 2 && end >= 10) plain = block.subarray(end + 1) } catch {}
  }
  if (!plain) fail('ZED_CALLBACK_DECRYPTION_FAILED')
  try { return token(new TextDecoder('utf-8', { fatal: true }).decode(plain)) } catch { fail('ZED_CALLBACK_DECRYPTION_FAILED') }
}
export function createZedHostServices(ports = {}) {
  const { authPorts = {}, clock = () => Date.now(), adapters } = ports
  const caches = new Map(), salt = randomBytes(32).toString('hex'); let closed = false
  const requestProfiles = {
    'zed.me': { origin: CLOUD, path: '/client/users/me', method: 'GET', signerId: 'zed-account' },
    'zed.token': { origin: CLOUD, path: '/client/llm_tokens', method: 'POST', signerId: 'zed-account' },
    'zed.models': { origin: CLOUD, path: '/models', method: 'GET', signerId: 'zed-model' },
    'zed.completions': { origin: CLOUD, path: '/completions', method: 'POST', signerId: 'zed-model', responseTransformId: 'zed-ndjson', responsePolicy: 'trusted-json-error-classifier', recoveryStatuses: [400, 401, 402, 403] },
  }
  const check = signal => { if (closed || signal?.aborted) fail(signal?.aborted ? 'CANCELLED' : 'ZED_CLOSED') }
  const call = async (name, credential, body, signal) => {
    check(signal); if (typeof authPorts.bootstrapJson !== 'function') fail('ZED_AUTH_TRANSPORT_REQUIRED')
    try { return await authPorts.bootstrapJson({ endpointId: `zed.${name}`, ...(body === undefined ? {} : { body }) }, { credential, signal, timeoutMs: 20000 }) }
    catch (error) { if (error.status === 401 && ['me', 'token'].includes(name)) fail('ZED_SIGN_IN_EXPIRED', 401); throw error }
  }
  async function finish(input, signal) {
    const secrets = { accessToken: token(input.accessToken), userId: token(String(input.userId ?? '')), systemId: token(input.systemId ?? randomUUID()) }
    let me = await call('me', { secrets }, undefined, signal)
    if (!record(me) || !record(me.user)) fail('ZED_ACCOUNT_INVALID')
    const upstreamId = me.user.legacy_user_id ?? me.user.id
    if (upstreamId != null && String(upstreamId) !== secrets.userId) fail('ZED_CALLBACK_IDENTITY_MISMATCH')
    secrets.organizationId = organizationOf(me, input.organizationId)
    if (me.configuration_by_organization?.[secrets.organizationId]?.is_zed_model_provider_enabled === false) fail('ZED_HOSTED_MODELS_DISABLED')
    if (!secrets.organizationId) fail('ZED_ORGANIZATION_REQUIRED')
    let minted
    try { minted = await call('token', { secrets }, { organization_id: secrets.organizationId }, signal) }
    catch (error) {
      if (error.status !== 402) throw error
      me = await call('me', { secrets }, undefined, signal)
      const changed = organizationOf(me, secrets.organizationId); if (!changed || changed === secrets.organizationId) fail('ZED_NO_ACTIVE_SUBSCRIPTION', 402)
      secrets.organizationId = changed; minted = await call('token', { secrets }, { organization_id: changed }, signal)
    }
    secrets.modelToken = token(minted?.token); secrets.plan = planOf(me, secrets.organizationId)
    let expiresAt = clock() + 15 * 60000
    try { const payload = JSON.parse(Buffer.from(secrets.modelToken.split('.')[1], 'base64url').toString()); if (Number.isSafeInteger(payload.exp) && payload.exp * 1000 > clock()) expiresAt = Math.min(payload.exp * 1000, clock() + 3600000) } catch {}
    const label = [me.user.github_login, me.user.username, me.user.name].find(value => typeof value === 'string' && value.trim()) ?? secrets.userId
    return { state: 'completed', credential: { secrets: Object.fromEntries(Object.entries(secrets).filter(([, value]) => typeof value === 'string' && value)), expiresAt }, label: String(label).slice(0, 128), region: 'global', plan: planName(secrets.plan) }
  }
  const adapter = {
    async begin(context) {
      check(context.signal)
      if (context.method?.id === 'manual-import') return context.input?.accessToken ? finish(context.input, context.signal) : { state: 'waiting', privateState: { transactionId: context.transactionId, nonce: context.nonce } }
      if (context.method?.id !== 'browser') fail('ZED_AUTH_METHOD_INVALID')
      if (typeof authPorts.prepareLoopback !== 'function' || typeof authPorts.authorizeLoopback !== 'function') fail('ZED_CALLBACK_PORT_REQUIRED')
      const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 }), systemId = randomUUID(); let completed
      const prepared = await authPorts.prepareLoopback({ flowId: 'zed-native-sign-in', transactionId: context.transactionId, callbackPath: '/', callbackPorts: [0], responseFields: ['user_id', 'access_token'], requiredFields: ['user_id', 'access_token'], correlation: { providerProof: true, verify: async values => {
        try { check(context.signal); const accessToken = decryptCallback(privateKey, values.access_token); completed = await finish({ userId: token(values.user_id), accessToken, systemId }, context.signal); return true } catch { return false }
      } }, signal: context.signal })
      let callback; try { callback = new URL(prepared?.navigateUri) } catch { fail('ZED_CALLBACK_URI_INVALID') }
      if (callback.protocol !== 'http:' || callback.hostname !== '127.0.0.1' || !callback.port || callback.pathname !== '/' || callback.username || callback.password || callback.search || callback.hash) fail('ZED_CALLBACK_URI_INVALID')
      let encoded = publicKey.export({ type: 'pkcs1', format: 'der' }).toString('base64url'); encoded += '='.repeat((4 - encoded.length % 4) % 4)
      const url = new URL('/native_app_signin', SITE); url.search = new URLSearchParams({ native_app_port: callback.port, native_app_public_key: encoded, system_id: systemId }).toString()
      await authPorts.authorizeLoopback({ flowId: 'zed-native-sign-in', transactionId: context.transactionId, authorizationUrl: url.href, navigateUri: callback.href, signal: context.signal })
      check(context.signal); if (!completed) fail('ZED_CALLBACK_PROOF_REQUIRED'); return completed
    },
    async step(context) { check(context.signal); if (context.method?.id !== 'manual-import' || context.privateState?.transactionId !== context.transactionId || context.privateState?.nonce !== context.nonce) fail('ZED_AUTH_TRANSACTION_MISMATCH'); return finish(context.input ?? {}, context.signal) },
    async refresh(context) { check(context.signal); const old = context.credential?.secrets; if (!old) fail('ZED_SIGN_IN_REQUIRED'); return finish(old, context.signal) },
  }
  const withAccount = async (context, operation, latest = false) => {
    scope(context.accountRef); check(context.signal)
    if (typeof authPorts.withCredential !== 'function') fail('ZED_PRIVATE_CREDENTIAL_PORT_REQUIRED')
    return authPorts.withCredential(context.accountRef, ({ credential }) => operation(credential), { signal: context.signal, ...(!latest ? { expectedRevision: context.expectedRevision, credentialRef: context.credentialRef } : {}) })
  }
  async function beforeRequest(_input, context) {
    let refresh
    try { refresh = await withAccount(context, credential => !credential.secrets.modelToken || !Number.isSafeInteger(credential.expiresAt) || credential.expiresAt - clock() < 120000) }
    catch (error) { if (error.code !== 'AUTH_ACCOUNT_UNAVAILABLE') throw error; refresh = true }
    if (refresh) { if (typeof authPorts.refreshAccount !== 'function') fail('ZED_REFRESH_PORT_REQUIRED'); return authPorts.refreshAccount(context.accountRef, { signal: context.signal, expectedRevision: context.expectedRevision }) }
  }
  async function models(_input, context, force = false) {
    const read = latest => withAccount(context, async credential => {
      const key = digest([context.accountRef, credential.secrets.userId, credential.secrets.organizationId, credential.secrets.accessToken]), cached = caches.get(key)
      if (!force && cached && clock() - cached.at < 600000) return structuredClone(cached.models)
      try { const list = modelsOf(await call('models', credential, undefined, context.signal), context.accountRef, clock()); caches.set(key, { at: clock(), models: list }); while (caches.size > 64) caches.delete(caches.keys().next().value); return list }
      catch (error) { if (cached && error.status !== 401 && error.code !== 'CANCELLED') return structuredClone(cached.models); throw error }
    }, latest)
    try { return await read(false) } catch (error) { if (error.status !== 401 || typeof authPorts.refreshAccount !== 'function') throw error; await authPorts.refreshAccount(context.accountRef, { signal: context.signal, expectedRevision: context.expectedRevision }); return read(true) }
  }
  async function usage(_input, context) {
    return withAccount(context, async credential => {
      const me = await call('me', credential, undefined, context.signal), result = usageOf(me, credential.secrets, context.accountRef, clock())
      if (result.extensions.organizationId !== credential.secrets.organizationId || planOf(me, result.extensions.organizationId) !== (credential.secrets.plan ?? '')) { if (typeof authPorts.refreshAccount !== 'function') fail('ZED_REFRESH_PORT_REQUIRED'); await authPorts.refreshAccount(context.accountRef, { signal: context.signal, expectedRevision: context.expectedRevision }) }
      return result
    })
  }
  const uuid = value => { const bytes = createHash('sha256').update(salt + '|' + value).digest().subarray(0, 16); bytes[6] = bytes[6] & 15 | 64; bytes[8] = bytes[8] & 63 | 128; const text = bytes.toString('hex'); return `${text.slice(0, 8)}-${text.slice(8, 12)}-${text.slice(12, 16)}-${text.slice(16, 20)}-${text.slice(20)}` }
  const signer = (name, draft, { credential, signal }) => {
    check(signal); const url = new URL(draft.url), profile = Object.values(requestProfiles).find(row => row.origin === url.origin && row.path === url.pathname && row.method === draft.method && row.signerId === name)
    if (!profile || url.search || url.hash) fail('ZED_SIGNER_SCOPE_DENIED')
    const secrets = credential?.secrets ?? {}, headers = { accept: 'application/json', 'user-agent': userAgent, ...(draft.body ? { 'content-type': 'application/json' } : {}) }
    if (name === 'zed-account') { headers.authorization = `${token(secrets.userId)} ${token(secrets.accessToken)}`; if (secrets.systemId) headers['x-zed-system-id'] = token(secrets.systemId); return { ...draft, headers } }
    headers.authorization = 'Bearer ' + token(secrets.modelToken)
    if (url.pathname === '/models') return { ...draft, headers: { ...headers, 'x-zed-client-supports-x-ai': 'true' } }
    let body; try { body = JSON.parse(Buffer.from(draft.body).toString('utf8')) } catch { fail('ZED_COMPLETION_BODY_INVALID') }
    if (!record(body) || !['anthropic', 'open_ai', 'x_ai', 'google'].includes(body.provider) || typeof body.model !== 'string' || !record(body.provider_request)) fail('ZED_COMPLETION_BODY_INVALID')
    const { ofmSessionId, ...payload } = body, req = payload.provider_request, rows = payload.provider === 'google' ? req.contents : payload.provider === 'open_ai' ? req.input : req.messages
    const visible = typeof rows === 'string' ? [rows] : (rows ?? []).filter(row => row?.role === 'user').map(row => { const value = row.content ?? row.parts; return typeof value === 'string' ? value : (value ?? []).filter(part => typeof part?.text === 'string' && !part.thought && part.type !== 'tool_result').map(part => part.text).join('') }).filter(value => value.trim())
    const session = typeof ofmSessionId === 'string' && ofmSessionId ? ofmSessionId.slice(0, 256) : visible[0]
    if (session) { payload.thread_id = uuid(['thread', secrets.userId, session].join('|')); payload.prompt_id = uuid(['prompt', payload.thread_id, visible.length].join('|')) }
    return { ...draft, headers: { ...headers, 'x-zed-version': CLIENT_VERSION, 'x-zed-client-supports-status-messages': 'true', 'x-zed-client-supports-stream-ended-request-completion-status': 'true' }, body: Buffer.from(JSON.stringify(payload)) }
  }
  async function onRequestFailure({ request, status, headers = {} }, context) {
    if (scope(request?.accountRef) !== scope(context?.accountRef)) fail('ZED_ACCOUNT_SCOPE_MISMATCH')
    check(context.signal)
    const responseHeaders = new Headers(headers)
    let retry = status === 401 || responseHeaders.has('x-zed-expired-token') || responseHeaders.has('x-zed-outdated-token')
    if (status === 402) retry = await withAccount(context, async credential => {
      const me = await call('me', credential, undefined, context.signal), next = organizationOf(me, credential.secrets.organizationId)
      return !!next && next !== credential.secrets.organizationId && me.configuration_by_organization?.[next]?.is_zed_model_provider_enabled !== false
    })
    if (!retry) return { retry: false }
    if (typeof authPorts.refreshAccount !== 'function') fail('ZED_REFRESH_PORT_REQUIRED')
    await authPorts.refreshAccount(context.accountRef, { signal: context.signal, expectedRevision: context.expectedRevision })
    return { retry: true }
  }
  const onHttpFailure = ({ status }) => {
    const mapper = adapters?.errors?.map ?? adapters?.errors?.mapAdapterError
    if (typeof mapper !== 'function') fail('ZED_ERROR_ADAPTER_REQUIRED')
    const mapped = mapper(new Error('Zed upstream request failed'), { status })
    const code = mapped.code === 'BILLING_REQUIRED' ? 'ZED_QUOTA' : mapped.code === 'AUTH_EXPIRED' ? 'ZED_MODEL_TOKEN_EXPIRED' : mapped.code === 'RATE_LIMITED' ? 'ZED_RATE_LIMIT' : 'ZED_UPSTREAM'
    return { code, message: 'Zed rejected the request.', stage: 'request', retryable: status >= 500, details: { status } }
  }
  return { adapter, requestProfiles, credentialBindings: [], beforeRequest, onRequestFailure, signers: { 'zed-account': (draft, context) => signer('zed-account', draft, context), 'zed-model': (draft, context) => signer('zed-model', draft, context) }, responseTransforms: { 'zed-ndjson': (source, options) => transformZedStream(source, { ...options, adapters, strictJsonl: true }) }, onHttpFailure, services: { read: { methods: { 'models.list': models, 'models.refresh': (input, context) => models(input, context, true), 'usage.read': usage } } }, close() { closed = true; caches.clear() } }
}
