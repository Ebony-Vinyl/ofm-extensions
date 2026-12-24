import {
  authMethods, BROKER_ORIGIN, CLIENT_VERSION, CODING_PLAN_ORIGIN, HOST_CONTRACT,
  PACKAGE_ID, PROVIDER_ORIGIN, SIGNER_ID,
} from './descriptors.mjs'
import {
  accountKey, clone, endpointUrl, fail, isRecord, modelsFromResponse,
  planNeedsClaim, planTier, usageFromStatus, validateCredential, validateLoginUrl,
} from './protocol.mjs'

const accessBinding = Object.freeze({ target: 'header', name: 'authorization', secret: 'accessToken', prefix: 'Bearer ' })
const refreshBinding = Object.freeze({ target: 'body', path: ['refresh_token'], secret: 'refreshToken' })

function makeRequestProfiles(clientVersion = CLIENT_VERSION) {
  const userAgent = `atomcode/${clientVersion}`
  return Object.freeze({
  'atomcode.chat': {
    origin: PROVIDER_ORIGIN, path: '/v1/chat/completions', method: 'POST',
    headers: { accept: { enum: ['application/json', 'text/event-stream'] }, 'content-type': { const: 'application/json' } },
    staticHeaders: { 'user-agent': userAgent },
    credentialBindings: [accessBinding], signerId: SIGNER_ID, bodySchema: { type: 'object' },
  },
  'atomcode.oauth.start': {
    origin: BROKER_ORIGIN, path: '/auth/login', method: 'GET', queryKeys: ['provider'],
    staticHeaders: { accept: 'application/json', 'user-agent': userAgent },
  },
  'atomcode.oauth.check': {
    origin: BROKER_ORIGIN, path: '/auth/check', method: 'GET', queryKeys: ['state'],
    staticHeaders: { accept: 'application/json', 'user-agent': userAgent },
  },
  'atomcode.oauth.exchange': {
    origin: BROKER_ORIGIN, path: '/auth/token', method: 'GET', queryKeys: ['state'],
    staticHeaders: { accept: 'application/json', 'user-agent': userAgent },
  },
  'atomcode.oauth.refresh': {
    origin: BROKER_ORIGIN, path: '/oauth/refresh', method: 'POST',
    staticHeaders: { accept: 'application/json', 'content-type': 'application/json', 'user-agent': userAgent },
    credentialBindings: [refreshBinding], bodySchema: { type: 'object' },
  },
  'atomcode.codingplan.status': {
    origin: CODING_PLAN_ORIGIN, path: '/api/v5/coding-plan/status-v2', method: 'GET',
    staticHeaders: { accept: 'application/json', 'user-agent': userAgent }, credentialBindings: [accessBinding],
  },
  'atomcode.codingplan.models': {
    origin: CODING_PLAN_ORIGIN, path: '/api/v5/coding-plan/models-v2', method: 'GET', queryKeys: ['plan_type'],
    staticHeaders: { accept: 'application/json', 'user-agent': userAgent }, credentialBindings: [accessBinding],
  },
  'atomcode.codingplan.claim': {
    origin: CODING_PLAN_ORIGIN, path: '/api/v5/coding-plan/claim-v2', method: 'POST',
    staticHeaders: { accept: 'application/json', 'content-type': 'application/json', 'user-agent': userAgent },
    credentialBindings: [accessBinding], bodySchema: { type: 'object', required: ['plan_type'], properties: { plan_type: { enum: ['Max', 'Pro', 'Lite'] } }, additionalProperties: false },
  },
  })
}

export const requestProfiles = makeRequestProfiles()

function statusOf(error) { return error?.status ?? error?.details?.status ?? null }
function checkedContext(context) {
  if (!context || context.packageId !== PACKAGE_ID || context.providerId !== PACKAGE_ID || !/^[a-f0-9]{64}$/.test(context.artifactDigest ?? '') || !context.accountRef || accountKey(context.accountRef) !== accountKey({ packageId: PACKAGE_ID, providerId: PACKAGE_ID, accountId: context.accountRef.accountId }) || !Number.isSafeInteger(context.expectedRevision) || context.expectedRevision < 1 || !context.credentialRef || context.credentialRef.revision !== context.expectedRevision || typeof context.credentialRef.id !== 'string' || typeof context.transport?.requestJson !== 'function') fail('ATOMCODE_HOST_CONTEXT_NOT_READY')
  return context
}

function makePlan(endpointId, method, url, requestId, body, credentialRef) {
  return {
    requestId,
    transport: 'http',
    url,
    method,
    headers: {},
    ...(body === undefined ? {} : { body }),
    ...(credentialRef ? { credentialRef: clone(credentialRef) } : {}),
    extensions: { ofmNative: { endpointId } },
  }
}

async function request(context, endpointId, method, url, body, { credentialRef, signal, timeoutMs = 20000 } = {}) {
  if (signal?.aborted) fail('ATOMCODE_CANCELLED')
  const plan = makePlan(endpointId, method, url, `atomcode-${endpointId.split('.').at(-1)}`, body, credentialRef)
  const result = await context.transport.requestJson(plan, {
    timeoutMs,
    maxJsonBytes: 1024 * 1024,
    retry: { maxAttempts: method === 'GET' ? 2 : 1 },
    ...(signal ? { signal } : {}),
  })
  if (signal?.aborted) fail('ATOMCODE_CANCELLED')
  if (!isRecord(result)) fail('ATOMCODE_INVALID_RESPONSE')
  return result
}

function payloadData(value) {
  const data = isRecord(value.data) ? value.data : value
  if (!isRecord(data)) fail('ATOMCODE_INVALID_RESPONSE')
  return data
}

// A failed claim whose JSON carries no "message" showed nothing, so the status and the
// body's own words are said instead, with the claim's token and every credential-shaped
// run masked by value (magpie atomcode 0.3.5).
const REDACTED = '[redacted]'
function redactText(value) {
  return String(value ?? '')
    .replace(/eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/g, REDACTED)
    .replace(/(Bearer\s+)[^\s,;"']+/gi, '$1' + REDACTED)
    .replace(/((?:access_token|refresh_token|token|api_key)\s*[=:]\s*["']?)[^\s,&"'}]+/gi, '$1' + REDACTED)
    .replace(/[A-Za-z0-9+/=_-]{48,}/g, REDACTED)
    .replace(/(?=[A-Za-z0-9_+/-]{24,})(?=[^\s]*[0-9_-])[A-Za-z0-9_+/-]{24,}/g, REDACTED)
    .slice(0, 300)
}
function claimSaid(error) {
  const body = error?.details?.body ?? error?.details ?? error?.body
  let words = ''
  if (isRecord(body)) words = body.error_description ?? body.error ?? body.code ?? body.message ?? ''
  else if (typeof body === 'string') {
    try { const parsed = JSON.parse(body); words = isRecord(parsed) ? parsed.error_description ?? parsed.error ?? parsed.code ?? parsed.message ?? '' : '' } catch { words = body }
  }
  if (!words && typeof error?.message === 'string' && error.message !== 'ATOMCODE_BROKER_REQUEST_FAILED') words = error.message
  return redactText(words)
}

function authCredential(value, source) {
  if (!isRecord(value) || typeof value.accessToken !== 'string' || !value.accessToken || typeof value.userId !== 'string' || !value.userId) fail('ATOMCODE_INVALID_CREDENTIAL')
  const secrets = { accessToken: value.accessToken, userId: value.userId, source }
  if (typeof value.refreshToken === 'string' && value.refreshToken) secrets.refreshToken = value.refreshToken
  if (typeof value.userName === 'string' && value.userName) secrets.userName = value.userName.slice(0, 128)
  return { secrets, ...(Number.isSafeInteger(value.expiresAt) && value.expiresAt > 0 ? { expiresAt: value.expiresAt } : {}) }
}

function makeReadService(configuration, clock) {
  async function read(input, context, method) {
    if (!isRecord(input) || Object.keys(input).some(key => key !== 'accountRef') || accountKey(input.accountRef) !== accountKey(context.accountRef)) fail('ATOMCODE_ACCOUNT_SCOPE')
    checkedContext(context)
    const statusUrl = endpointUrl(CODING_PLAN_ORIGIN, '/api/v5/coding-plan/status-v2')
    const statusResponse = await request(context, 'atomcode.codingplan.status', 'GET', statusUrl, undefined, { credentialRef: context.credentialRef, signal: context.signal })
    const status = payloadData(statusResponse)
    if (method === 'usage.read') return usageFromStatus(status, context.accountRef, clock())
    const plan = isRecord(status.codingplan_free) ? status.codingplan_free : isRecord(status.plan) ? status.plan : null
    if (!plan) fail('ATOMCODE_PLAN_NOT_AVAILABLE')
    const tier = planTier(plan.plan_name)
    const modelsUrl = endpointUrl(CODING_PLAN_ORIGIN, '/api/v5/coding-plan/models-v2', { plan_type: tier })
    const modelsResponse = await request(context, 'atomcode.codingplan.models', 'GET', modelsUrl, undefined, { credentialRef: context.credentialRef, signal: context.signal })
    const rows = Array.isArray(modelsResponse) ? modelsResponse : Array.isArray(modelsResponse.data) ? modelsResponse.data : null
    if (!rows) fail('ATOMCODE_INVALID_MODEL_CATALOG')
    return modelsFromResponse(rows, context.accountRef, clock())
  }
  return {
    async 'models.list'(input, context) { return read(input, context, 'models.list') },
    async 'models.refresh'(input, context) { return read(input, context, 'models.refresh') },
    async 'usage.read'(input, context) { return read(input, context, 'usage.read') },
  }
}

function makeActions(clock) {
  return {
    async invoke(raw, rawContext) {
      const context = checkedContext(rawContext)
      if (!isRecord(raw) || raw.actionId !== 'checkin' || accountKey(raw.accountRef) !== accountKey(context.accountRef) || typeof raw.requestId !== 'string' || typeof raw.idempotencyKey !== 'string' || !isRecord(raw.input) || Object.keys(raw.input).length) fail('ATOMCODE_INVALID_ACTION')
      const attemptRows = []
      let success = false, duplicate = false, selectedTier = ''
      let failureCode = null, failureMessage = ''
      for (const tier of ['Max', 'Pro', 'Lite']) {
        if (context.signal?.aborted) fail('ATOMCODE_CANCELLED')
        const url = endpointUrl(CODING_PLAN_ORIGIN, '/api/v5/coding-plan/claim-v2')
        try {
          const result = payloadData(await request(context, 'atomcode.codingplan.claim', 'POST', url, { plan_type: tier }, { credentialRef: context.credentialRef, signal: context.signal, timeoutMs: 8000 }))
          success = result.success === true
          duplicate = result.duplicate === true
          const row = { tier, success, duplicate, status: 200 }
          attemptRows.push(row)
          if (success || duplicate) { selectedTier = typeof result.plan_type === 'string' ? result.plan_type : tier; break }
          // No synthetic cascade: without an HTTP status the entitlement error class is unknown.
          break
        } catch (error) {
          const status = statusOf(error)
          const said = claimSaid(error)
          attemptRows.push({ tier, success: false, duplicate: false, status, ...(said ? { message: said } : {}) })
          if (said && status >= 400 && status <= 599) failureMessage = `HTTP ${status}: ${said}`
          if (![400, 404, 409, 422].includes(status)) { failureCode = typeof error?.code === 'string' && /^[A-Z][A-Z0-9_]{1,100}$/.test(error.code) ? error.code : 'ATOMCODE_CLAIM_FAILED'; break }
        }
      }
      // Every tier's cascade refusal without a claim is a failed claim, not a quiet success.
      if (!success && !duplicate && !failureCode && attemptRows.length) failureCode = 'ATOMCODE_CLAIM_FAILED'
      const result = { claimed: success || duplicate, duplicate, tier: selectedTier, attempts: attemptRows }
      const invocation = {
        requestId: raw.requestId,
        actionId: 'checkin',
        accountRef: clone(context.accountRef),
        input: {},
        idempotencyKey: raw.idempotencyKey,
        state: failureCode ? 'failed' : 'succeeded',
        progress: null,
        result: { ...result, observedAt: clock() },
      }
      if (failureCode) invocation.error = { code: failureCode, message: failureMessage || 'AtomCode CodingPlan claim was not confirmed.', stage: 'checkin', retryable: false }
      return invocation
    },
  }
}

export function createAtomCodeHostServices({ configuration = {}, authPorts = {}, clock } = {}) {
  if (!isRecord(configuration) || Object.keys(configuration).some(key => key !== 'clientVersion')) fail('ATOMCODE_INVALID_CONFIGURATION')
  const clientVersion = configuration.clientVersion ?? CLIENT_VERSION
  if (typeof clientVersion !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._+-]{0,63}$/.test(clientVersion)) fail('ATOMCODE_INVALID_CONFIGURATION')
  const now = typeof clock === 'function' ? clock : Date.now
  let closed = false
  const ensureOpen = signal => { if (closed) fail('ATOMCODE_CLOSED'); if (signal?.aborted) fail('ATOMCODE_CANCELLED') }
  const readMethods = makeReadService({ clientVersion }, now)
  const actions = makeActions(now)

  async function broker(context, endpointId, endpoint, query = {}, body, credential) {
    ensureOpen(context.signal)
    if (typeof authPorts.brokerJson !== 'function') fail('ATOMCODE_BROKER_PORT_NOT_READY')
    try {
      const result = await authPorts.brokerJson({ endpointId, endpoint, query: clone(query), ...(body === undefined ? {} : { body: clone(body) }), ...(credential ? { credential: clone(credential) } : {}) }, { signal: context.signal, clientVersion })
      ensureOpen(context.signal)
      if (!isRecord(result)) fail('ATOMCODE_INVALID_RESPONSE')
      return payloadData(result)
    } catch (error) {
      if (error instanceof Error && error.code) throw error
      const wrapped = new Error('ATOMCODE_BROKER_REQUEST_FAILED'); wrapped.code = 'ATOMCODE_BROKER_REQUEST_FAILED'
      const status = error?.status ?? error?.details?.status
      if (Number.isInteger(status)) wrapped.status = status
      throw wrapped
    }
  }

  const adapter = {
    async begin(raw) {
      ensureOpen(raw?.signal)
      if (!raw || typeof raw.transactionId !== 'string' || typeof raw.nonce !== 'string' || !authMethods.some(method => method.id === raw.method?.id)) fail('ATOMCODE_AUTH_CONTEXT_REQUIRED')
      if (raw.method.id === 'atomgit-browser-oauth') {
        const started = await broker(raw, 'atomcode.oauth.start', 'auth/login', { provider: 'atomgit' })
        if (typeof started.login_url !== 'string' || typeof started.state !== 'string' || !started.state || started.state.length > 512) fail('ATOMCODE_INVALID_LOGIN_SESSION')
        const loginUrl = validateLoginUrl(started.login_url)
        return { state: 'waiting', privateState: { version: 1, transactionId: raw.transactionId, nonce: raw.nonce, state: started.state }, presentation: { url: loginUrl, message: 'Complete AtomGit sign-in, then return to OFM.' } }
      }
      if (raw.method.id === 'atomcode-cli-import') {
        if (typeof authPorts.atomcodeCli?.readSelected !== 'function') fail('ATOMCODE_CLI_IMPORT_PORT_NOT_READY')
        const input = raw.input
        if (!isRecord(input) || Object.keys(input).some(key => key !== 'selection') || typeof input.selection !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(input.selection)) fail('ATOMCODE_INVALID_IMPORT_SELECTION')
        const imported = await authPorts.atomcodeCli.readSelected({ selection: input.selection, maximumBytes: 262144, signal: raw.signal })
        ensureOpen(raw.signal)
        return { state: 'completed', credential: authCredential(imported, 'cli-import') }
      }
      fail('ATOMCODE_AUTH_METHOD_NOT_READY')
    },
    async step(raw) {
      ensureOpen(raw?.signal)
      const previous = raw?.privateState
      if (!previous || previous.version !== 1 || previous.transactionId !== raw.transactionId || previous.nonce !== raw.nonce || typeof previous.state !== 'string') fail('ATOMCODE_AUTH_TRANSACTION_MISMATCH')
      const checked = await broker(raw, 'atomcode.oauth.check', 'auth/check', { state: previous.state })
      if (checked.valid !== true) return { state: 'waiting', privateState: clone(previous), presentation: { message: 'Waiting for AtomGit authorization.' } }
      const token = await broker(raw, 'atomcode.oauth.exchange', 'auth/token', { state: previous.state })
      if (typeof token.access_token !== 'string' || !token.access_token || !isRecord(token.user) || token.user.id === undefined || token.user.id === null || String(token.user.id) === '') fail('ATOMCODE_INVALID_CREDENTIAL_RESPONSE')
      const expiry = Number(token.expires_in)
      return { state: 'completed', credential: authCredential({ accessToken: token.access_token, refreshToken: token.refresh_token, userId: String(token.user.id), userName: token.user.name ?? token.user.username, expiresAt: Number.isFinite(expiry) && expiry > 0 ? now() + expiry * 1000 : undefined }, 'browser-oauth') }
    },
    async refresh(raw) {
      if (!raw?.accountRef || accountKey(raw.accountRef) !== accountKey({ packageId: PACKAGE_ID, providerId: PACKAGE_ID, accountId: raw.accountRef?.accountId }) || !Number.isSafeInteger(raw.expectedRevision) || raw.expectedRevision < 1) fail('ATOMCODE_AUTH_CONTEXT_REQUIRED')
      const old = validateCredential(raw.credential)
      let result
      try { result = await broker({ ...raw, signal: raw.signal }, 'atomcode.oauth.refresh', 'oauth/refresh', {}, undefined, raw.credential) }
      catch (error) {
        // A refresh token spent by another process is not a sign-out (magpie atomcode 0.3.4):
        // while this credential's own access token has not ended, the refusal keeps the stored
        // credential as it is instead of telling the user to sign in again.
        const refused = [400, 401, 403, 409].includes(Number(statusOf(error)))
        if (refused && Number.isFinite(old.expiresAt) && old.expiresAt > now()) return old
        throw error
      }
      if (typeof result.access_token !== 'string' || !result.access_token) fail('ATOMCODE_INVALID_REFRESH_RESPONSE')
      const expiresIn = Number(result.expires_in)
      return authCredential({ accessToken: result.access_token, refreshToken: result.refresh_token || old.secrets.refreshToken, userId: old.secrets.userId, userName: old.secrets.userName, expiresAt: Number.isFinite(expiresIn) && expiresIn > 0 ? now() + expiresIn * 1000 : undefined }, old.secrets.source ?? 'browser-oauth')
    },
  }

  return {
    contract: HOST_CONTRACT,
    adapter,
    requestProfiles: clone(makeRequestProfiles(clientVersion)),
    credentialBindings: [clone(accessBinding)],
    services: { read: { methods: readMethods }, actions },
    async close() { closed = true },
  }
}
