import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { gunzipSync } from 'node:zlib'
import { encodeChat } from './wire.mjs'
import { ID, SERVER, CHAT_PATH, MODELS_PATH, STATUS_PATH, EXCHANGE_PATH, WIRE, CLI_VERSION, descriptor, scope, sameAccount, secret, record, clone, fail, prepareRequest, encodeModels, parseModels, responseEvents, usageOf, tokenUsage, errorOf } from './protocol.mjs'

export const CREDENTIAL_BINDINGS = [{ target: 'header', name: 'authorization', secret: 'sessionToken', prefix: 'Basic ' }]
const profile = (path, type, bindings = []) => ({ providerId: ID, origin: SERVER, path, method: 'POST', fixedHeaders: { 'content-type': type, 'connect-protocol-version': '1' }, credentialBindings: bindings })
export const REQUEST_PROFILES = {
  'devin.chat': { ...profile(CHAT_PATH, 'application/connect+proto', CREDENTIAL_BINDINGS), headers: { 'connect-content-encoding': { enum: ['gzip'] } } },
  'devin.models': profile(MODELS_PATH, 'application/proto'),
  'devin.status': profile(STATUS_PATH, 'application/json'),
  'devin.exchange': { providerId: ID, origin: SERVER, path: EXCHANGE_PATH, method: 'POST', fixedHeaders: { 'content-type': 'application/json', accept: 'application/json' }, credentialBindings: [] },
}
const osName = () => process.platform === 'win32' ? 'windows' : process.platform
const statusBody = token => ({ metadata: { ideName: 'devin-cli', ideVersion: CLI_VERSION, extensionName: 'devin-cli', extensionVersion: CLI_VERSION, apiKey: secret(token), locale: 'en', os: osName() } })
const authScope = context => {
  if (context?.packageId !== ID || context?.providerId !== ID || !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(context?.transactionId ?? '') || typeof context?.nonce !== 'string' || context.nonce.length < 16) fail('DEVIN_AUTH_CONTEXT_INVALID')
}
function callbackUri(value) {
  let url; try { url = new URL(value) } catch { fail('DEVIN_CALLBACK_URI_INVALID') }
  if (url.protocol !== 'http:' || url.hostname !== '127.0.0.1' || !url.port || url.pathname !== '/callback' || url.username || url.password || url.search || url.hash) fail('DEVIN_CALLBACK_URI_INVALID')
  return url.href
}
function checkedStatus(answer) {
  if (answer?.error || answer?.code) { const mapped = errorOf(200, answer); fail(mapped.code, mapped.details.status) }
  if (!record(answer?.userStatus)) fail('DEVIN_STATUS_RESPONSE_INVALID')
  return answer.userStatus
}

export function createDevinHostServices({ authPorts = {}, clock = () => Date.now() } = {}) {
  if (typeof authPorts.withCredential !== 'function') fail('DEVIN_PRIVATE_CREDENTIAL_PORT_REQUIRED')
  if (typeof authPorts.bootstrapJson !== 'function') fail('DEVIN_BOOTSTRAP_PORT_REQUIRED')
  let closed = false
  const controllers = new Set(), cache = new Map()
  const open = signal => { if (closed) fail('DEVIN_HOST_CLOSED'); if (signal?.aborted) fail('DEVIN_CANCELLED') }
  function lease(signal) {
    open(signal); const controller = new AbortController(), stop = () => controller.abort(signal?.reason)
    signal?.addEventListener('abort', stop, { once: true }); controllers.add(controller)
    return { signal: controller.signal, release() { controllers.delete(controller); signal?.removeEventListener('abort', stop) } }
  }
  async function running(signal, work) {
    const current = lease(signal)
    try { const result = await work(current.signal); open(current.signal); return result } finally { current.release() }
  }
  const privateCredential = (context, signal, work) => {
    open(signal); scope(context.accountRef)
    return authPorts.withCredential(context.accountRef, ({ credential }) => { open(signal); return work(credential, signal) }, { signal, credentialRef: clone(context.credentialRef), expectedRevision: context.expectedRevision })
  }
  const bootstrap = (endpointId, body, signal, credential) => {
    open(signal)
    return authPorts.bootstrapJson({ endpointId, body }, { signal, ...(credential ? { credential } : {}), timeoutMs: 30000 })
  }
  async function complete(token, signal) {
    const credential = { secrets: { sessionToken: secret(token) } }
    const user = checkedStatus(await bootstrap('devin.status', statusBody(token), signal, credential))
    open(signal)
    const label = [user.email, user.name].find(v => typeof v === 'string' && v.trim())
    if (!label) fail('DEVIN_IDENTITY_UNAVAILABLE')
    return { state: 'completed', credential, label: label.slice(0, 128), plan: typeof user.planStatus?.planInfo?.planName === 'string' ? user.planStatus.planInfo.planName : null, region: 'global' }
  }
  const adapter = {
    async begin(context) {
      authScope(context)
      return running(context.signal, async signal => {
        if (context.method?.id === 'api-key') {
          if (!record(context.input) || Object.keys(context.input).some(key => key !== 'apiKey')) fail('DEVIN_AUTH_INPUT_INVALID')
          return complete(secret(context.input.apiKey), signal)
        }
        if (context.method?.id !== 'browser') fail('DEVIN_AUTH_METHOD_UNSUPPORTED')
        if (!record(context.input) || Object.keys(context.input).length) fail('DEVIN_AUTH_INPUT_INVALID')
        if (typeof authPorts.prepareLoopback !== 'function' || typeof authPorts.authorizeLoopback !== 'function') fail('DEVIN_CALLBACK_PORT_REQUIRED')
        const verifier = randomBytes(48).toString('base64url'), challenge = createHash('sha256').update(verifier).digest('base64url')
        const prepared = await authPorts.prepareLoopback({ flowId: 'devin-pkce', transactionId: context.transactionId, callbackPath: '/callback', callbackPorts: [0], callbackMethod: 'GET', responseMode: 'text', responseFields: ['code', 'state', 'error', 'error_description'], requiredFields: ['state'], correlation: { field: 'state', value: context.nonce }, signal })
        open(signal)
        const callback = callbackUri(prepared?.navigateUri), url = new URL('https://app.devin.ai/auth/cli/continue')
        url.search = new URLSearchParams({ redirect_uri: callback, state: context.nonce, prompt: 'select_account', code_challenge: challenge, code_challenge_method: 'S256', cli_pkce_marker: '1' }).toString()
        const result = await authPorts.authorizeLoopback({ flowId: 'devin-pkce', transactionId: context.transactionId, authorizationUrl: url.href, navigateUri: callback, expectedState: context.nonce, signal })
        open(signal)
        if (result?.state !== context.nonce || result.error || typeof result.code !== 'string' || !result.code || result.code.length > 16384) fail('DEVIN_CALLBACK_REJECTED')
        const answer = await bootstrap('devin.exchange', { code: result.code, code_verifier: verifier, redirect_uri: callback }, signal)
        open(signal)
        return complete(secret(answer?.sessionToken ?? answer?.session_token), signal)
      })
    },
    async step(context) { open(context?.signal); fail('DEVIN_AUTH_RESTART_REQUIRED') },
    async refresh(context) { return running(context.signal, async signal => (await complete(secret(context.credential?.secrets?.sessionToken), signal)).credential) },
  }
  const keyOf = context => JSON.stringify([scope(context.accountRef), context.artifactDigest ?? null, context.expectedRevision ?? null, context.credentialRef])
  async function models(input, context, fresh = false) {
    sameAccount(input, context)
    return running(context.signal, async signal => {
      const key = keyOf(context), old = cache.get(key)
      if (!fresh && old && clock() - old.at < 300000) return clone(old.rows)
      if (typeof context.transport?.requestStream !== 'function') fail('DEVIN_PRIVATE_STREAM_PORT_REQUIRED')
      const rows = await privateCredential(context, signal, async credential => {
        const response = await context.transport.requestStream({ requestId: 'devin-models-' + randomUUID(), transport: 'binary', url: SERVER + MODELS_PATH, method: 'POST', headers: { 'content-type': 'application/proto', 'connect-protocol-version': '1' } }, { signal, bodyBytes: encodeModels(secret(credential?.secrets?.sessionToken), osName()), timeoutMs: 15000, maxResponseBytes: 8 * 1024 * 1024, retry: { maxAttempts: 1 } })
        try {
          const pieces = []; let size = 0
          for await (const bytes of response.body) { open(signal); size += bytes.length; if (size > 8 * 1024 * 1024) fail('DEVIN_MODEL_RESPONSE_TOO_LARGE'); pieces.push(bytes) }
          await response.completion; open(signal)
          return parseModels(Buffer.concat(pieces), context.accountRef, clock())
        } finally { await response.cancel?.() }
      })
      cache.set(key, { at: clock(), rows: clone(rows) }); while (cache.size > 128) cache.delete(cache.keys().next().value)
      return rows
    })
  }
  async function usage(input, context) {
    sameAccount(input, context)
    return running(context.signal, signal => privateCredential(context, signal, async credential => {
      if (typeof context.transport?.requestJson !== 'function') fail('DEVIN_PRIVATE_JSON_PORT_REQUIRED')
      const result = await context.transport.requestJson({ requestId: 'devin-usage-' + randomUUID(), transport: 'http', url: SERVER + STATUS_PATH, method: 'POST', body: statusBody(secret(credential?.secrets?.sessionToken)) }, { signal, timeoutMs: 15000, retry: { maxAttempts: 1 } })
      checkedStatus(result); open(signal); return usageOf(result, context.accountRef, clock())
    }))
  }
  async function* execute(request, context) {
    sameAccount(request, context)
    const current = lease(context.signal), signal = current.signal
    let sequence = 0, stream
    const event = (type, values) => ({ requestId: request.requestId, sequence: sequence++, type, ...values })
    try {
      const plan = prepareRequest({ ...request, extensions: { ...request.extensions, ofmCredentialRef: context.credentialRef } }, { ...context, signal })
      const available = await models({ accountRef: context.accountRef }, { ...context, signal })
      if (!available.some(row => row.upstreamId === plan.body.model)) fail('DEVIN_MODEL_UNAVAILABLE', 403)
      yield event('start', { payload: { providerId: ID, modelId: request.modelId } })
      stream = await privateCredential(context, signal, credential => {
        const encoded = encodeChat(plan.body, secret(credential?.secrets?.sessionToken), osName())
        const { body, ...base } = plan
        return context.transport.requestStream({ ...base, headers: encoded.headers }, { signal, bodyBytes: encoded.bodyBytes, timeoutMs: request.timeoutMs ?? 600000, maxRequestBytes: 64 * 1024 * 1024, maxResponseBytes: 64 * 1024 * 1024, retry: { maxAttempts: 1 }, trustedHttpFailure: { endpointId: 'devin.chat', allowText: true, classify: value => errorOf(value.status, value.diagnostic) } })
      })
      let terminal
      for await (const item of responseEvents(stream.body, signal, bytes => gunzipSync(bytes, { maxOutputLength: 64 * 1024 * 1024 }))) {
        open(signal)
        if (item.type === 'tokens') yield event('usage', { usage: tokenUsage(context.accountRef, item.tokens, clock()) })
        else if (item.type === 'finish') terminal = item
        else if (item.type === 'tool-call') {
          // A call id handed to the client never exceeds 64 characters (magpie devin 0.1.54):
          // Devin's own ids are short, and anything longer goes out as dh_ + a digest head.
          const payload = item.payload, id = typeof payload.id === 'string' && payload.id.length > 64 ? 'dh_' + createHash('sha256').update(payload.id).digest('hex').slice(0, 40) : payload.id
          yield event(item.type, { payload: id === undefined ? payload : { ...payload, id } })
        }
        else yield event(item.type, { payload: item.payload })
      }
      await stream.completion; open(signal)
      yield event('finish', { reason: terminal.reason })
    } catch (error) {
      if (!sequence) yield event('start', { payload: { providerId: ID } })
      if (signal.aborted || error?.code === 'DEVIN_CANCELLED') yield event('cancelled', { reason: 'DEVIN_CANCELLED' })
      else {
        const failure = /^DEVIN_[A-Z_]+$/.test(error?.code ?? '') ? { code: error.code, message: error.code, stage: 'request', retryable: [429, 503].includes(error.status), ...(error.status ? { details: { status: error.status } } : {}) } : errorOf(error?.status ?? 502, {})
        yield event('error', { error: failure })
      }
    } finally {
      try { await stream?.cancel?.() } finally { current.release() }
    }
  }
  return {
    adapter, requestProfiles: clone(REQUEST_PROFILES), credentialBindings: clone(CREDENTIAL_BINDINGS), providerDescriptor: clone(descriptor),
    services: { execute, read: { methods: { 'models.list': models, 'models.refresh': (input, context) => models(input, context, true), 'usage.read': usage } } },
    integrationStatus: { providerApi: 'ofm-provider-api/3', responseProtocol: WIRE, productionRegistration: 'NOT_RUN', realUpstream: 'NOT_RUN' },
    async close() { if (closed) return; closed = true; for (const controller of controllers) controller.abort(); controllers.clear(); cache.clear() },
  }
}
