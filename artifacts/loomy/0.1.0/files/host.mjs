import { createHash, createHmac, randomUUID } from 'node:crypto'
import { ID, GATEWAY, ACCOUNT, SESSION_TTL, clone, record, scope, fail, phoneOf, business, modelsOf, usageOf, walletsOf, prepareRequest } from './protocol.mjs'
import { pieces, tokenUsage, errorOf } from './stream.mjs'
// Public application fingerprint from the frozen MIT reference; not a user credential.
const APP_ID = 'GM3LOOMY', ACCESS_KEY = '2thryby66wxi53sk', FINGERPRINT = 'zsak6eadrbawz683wf5r3m2snrwj868r'
const required = value => { if (typeof value !== 'string' || !value.trim() || value.length > 65536 || /[\s\u0000-\u001f\u007f]/.test(value)) fail('LOOMY_AUTH_INPUT_INVALID'); return value.trim() }
export function createLoomyHostServices({ authPorts = {}, configuration = {}, approvedOrigins = [], clock = () => Date.now() } = {}) {
  let closed = false; const catalogs = new Map(), flights = new Map(), controllers = new Set(), assetProfiles = new Set()
  if (!Array.isArray(configuration.imageOrigins ?? [])) fail('LOOMY_IMAGE_ORIGIN_INVALID')
  const requiredNetworkOrigins = [...new Set(configuration.imageOrigins ?? [])]
  if (requiredNetworkOrigins.length > 16 || requiredNetworkOrigins.some(origin => { try { const url = new URL(origin); return url.origin !== origin || url.protocol !== 'https:' || url.hostname.includes('*') || url.username || url.password } catch { return true } })) fail('LOOMY_IMAGE_ORIGIN_INVALID')
  const origins = new Set([GATEWAY, ...approvedOrigins, ...requiredNetworkOrigins])
  const requestProfiles = Object.fromEntries([['models', '/api/v1/models', 'GET'], ['points', '/api/v2/points/records', 'GET'], ['checkin', '/api/v1/points/first-login', 'POST'], ['chat', '/api/v1/chat/completions', 'POST'], ['image', '/api/v1/images/generations', 'POST']].map(([key, path, method]) => ['loomy.' + key, { providerId: ID, origin: GATEWAY, path, method, signerId: 'loomy-session', ...(key === 'points' ? { queryValues: { pageNo: '1', pageSize: '1', direction: 'debit', granularity: 'chat' } } : {}), responsePolicy: 'trusted-json-error-classifier' }]))
  requestProfiles['loomy.sms-send'] = { providerId: ID, origin: ACCOUNT, path: '/login/phone/sendMsgCode', method: 'POST', signerId: 'loomy-account' }
  requestProfiles['loomy.sms-check'] = { providerId: ID, origin: ACCOUNT, path: '/login/phone/checkCode', method: 'POST', signerId: 'loomy-account' }
  const open = signal => { if (closed) fail('LOOMY_CLOSED'); if (signal?.aborted) fail('CANCELLED') }
  const base = () => ({ appid: APP_ID, modelid: 'Web', version: '1.0.0', devid: 'web', ua: 'Loomy|Desktop|Electron|macOS', traceid: createHash('md5').update(randomUUID()).digest('hex') })
  const bootstrap = async (key, body, credential, signal) => { open(signal); if (typeof authPorts.bootstrapJson !== 'function') fail('LOOMY_BOOTSTRAP_PORT_REQUIRED'); return business(await authPorts.bootstrapJson({ endpointId: 'loomy.' + key, ...(body === undefined ? {} : { body }) }, { credential, signal })) }
  function completed(session, extra = {}) { const secrets = { session: required(session), ...extra }; return { state: 'completed', credential: { secrets, ...(extra.signedInAt ? { expiresAt: Number(extra.signedInAt) + SESSION_TTL } : {}) }, label: secrets.label ?? 'Loomy account', region: 'cn', plan: 'Loomy' } }
  const adapter = {
    async begin(context) {
      open(context.signal)
      if (context.method?.id === 'session') { const session = required(context.input?.session); await bootstrap('models', undefined, { secrets: { session } }, context.signal); return completed(session, { source: 'manual', label: 'Loomy imported account' }) }
      if (context.method?.id !== 'sms') fail('LOOMY_AUTH_METHOD')
      const phone = phoneOf(context.input?.phone), response = await bootstrap('sms-send', { base: base(), param: { ccode: '86', phone, expire: 300 } }, undefined, context.signal), msgid = required(String(response?.data?.msgid ?? ''))
      return { state: 'waiting', privateState: { transactionId: context.transactionId, nonce: context.nonce, phone, msgid, expiresAt: clock() + 300000 }, presentation: { message: `验证码已发送至 ${phone.slice(0, 3)}****${phone.slice(-4)}`, inputSchema: { type: 'object', properties: { code: { type: 'string', pattern: '^\\d{6}$' } }, required: ['code'], additionalProperties: false } } }
    },
    async step(context) {
      open(context.signal); const state = context.privateState
      if (context.method?.id !== 'sms' || !state || state.transactionId !== context.transactionId || state.nonce !== context.nonce || !state.msgid) fail('LOOMY_AUTH_TRANSACTION_MISMATCH')
      if (state.expiresAt <= clock()) fail('LOOMY_SMS_EXPIRED'); if (!/^\d{6}$/.test(context.input?.code ?? '')) fail('LOOMY_SMS_CODE_INVALID')
      const response = await bootstrap('sms-check', { base: base(), param: { ccode: '86', phone: phoneOf(state.phone), mcode: context.input.code, msgid: state.msgid, expire: 1209600 } }, undefined, context.signal), session = required(response?.data?.session)
      return completed(session, { userId: String(response?.data?.userid ?? ''), source: 'sms', signedInAt: String(clock()), label: state.phone.slice(0, 3) + '****' + state.phone.slice(-4) })
    },
    async refresh({ signal }) { open(signal); fail('LOOMY_SIGN_IN_REQUIRED', 401) },
  }
  const accountSigner = (draft, { signal }) => {
    open(signal); const url = new URL(draft.url)
    if (url.origin !== ACCOUNT || !['/login/phone/sendMsgCode', '/login/phone/checkCode'].includes(url.pathname) || draft.method !== 'POST' || url.search || url.hash || !draft.body) fail('LOOMY_ENDPOINT_DENIED')
    const body = Buffer.from(draft.body), md5 = createHash('md5').update(body).digest('base64'), date = new Date(clock()).toUTCString(), nonce = randomUUID(), escaped = url.pathname.split('/').map(value => encodeURIComponent(value).replace(/[!'()*]/g, ch => '%' + ch.charCodeAt(0).toString(16).toUpperCase())).join('/'), canonical = ['POST', escaped, '', md5, 'application/json', date, nonce, '', ''].join('\n'), signature = createHmac('sha1', FINGERPRINT).update(canonical).digest('base64')
    return { ...draft, body, headers: { accept: 'application/json', authorization: 'account ' + ACCESS_KEY + ':' + signature, date, nonce, 'content-type': 'application/json', 'content-md5': md5 } }
  }
  const sessionSigner = (draft, { credential, accountRef, signal }) => {
    open(signal); scope(accountRef); const url = new URL(draft.url), profile = Object.values(requestProfiles).find(row => row.origin === url.origin && row.path === url.pathname && row.method === draft.method && row.signerId === 'loomy-session')
    if (!profile || url.hash || [...url.searchParams].some(([key, value]) => profile.queryValues?.[key] !== value)) fail('LOOMY_ENDPOINT_DENIED')
    const session = required(credential?.secrets?.session), chat = url.pathname.endsWith('/chat/completions')
    return { ...draft, headers: { accept: chat ? 'text/event-stream' : 'application/json', token: session, authorization: 'Bearer ' + session, ...(draft.body ? { 'content-type': 'application/json;charset=utf-8' } : {}) } }
  }
  const check = (input, context) => { open(context.signal); if (scope(input.accountRef) !== scope(context.accountRef)) fail('LOOMY_ACCOUNT_SCOPE_MISMATCH'); return JSON.stringify([scope(context.accountRef), context.expectedRevision, context.artifactDigest]) }
  const request = async (key, context, body, options = {}) => {
    open(context.signal); if (typeof context.transport?.requestJson !== 'function') fail('LOOMY_JSON_PORT_REQUIRED')
    const profile = requestProfiles['loomy.' + key], url = new URL(profile.path, profile.origin); for (const [key, value] of Object.entries(profile.queryValues ?? {})) url.searchParams.set(key, value)
    try { return business(await context.transport.requestJson({ requestId: 'loomy-' + randomUUID(), transport: 'http', url: url.href, method: profile.method, ...(body === undefined ? {} : { body }), credentialRef: clone(context.credentialRef) }, { signal: context.signal, timeoutMs: options.timeoutMs ?? 20000, retry: { maxAttempts: 1 }, trustedHttpFailure: { endpointId: 'loomy.' + key, allowText: true, classify: value => errorOf(value.status, value.diagnostic) } })) }
    catch (error) { if (error.code === 'LOOMY_GATEWAY_BLOCKED') error.status = 502; throw error }
  }
  async function models(input, context, fresh = false) {
    const key = check(input, context), cached = catalogs.get(key); if (!fresh && cached && clock() - cached.at < 300000) return clone(cached.models); if (flights.has(key)) return clone(await flights.get(key))
    const work = (async () => { const values = modelsOf(await request('models', context), context.accountRef, clock()); open(context.signal); catalogs.set(key, { at: clock(), models: clone(values) }); while (catalogs.size > 128) catalogs.delete(catalogs.keys().next().value); return values })(); flights.set(key, work); try { return clone(await work) } finally { flights.delete(key) }
  }
  async function usage(input, context) { check(input, context); return usageOf(await request('points', context), context.accountRef, clock()) }
  async function actions(input, context) {
    check(input, context); if (input.actionId !== 'checkin') fail('LOOMY_ACTION_UNAVAILABLE'); if (typeof input.idempotencyKey !== 'string' || !input.idempotencyKey) fail('LOOMY_IDEMPOTENCY_KEY_REQUIRED')
    const state = context.state; if (!state?.read || !state?.compareAndSwap || !state?.withActionLease) fail('LOOMY_ACTION_STATE_REQUIRED')
    const key = 'checkin-' + createHash('sha256').update(input.idempotencyKey).digest('hex')
    return state.withActionLease('daily-first-login', async () => {
      open(context.signal); const saved = await state.read(key)
      if (saved.value) return { ...input, state: 'succeeded', result: saved.value.result ?? { outcome: 'unknown', message: 'A previous daily refresh may have run; read the current balance.' } }
      const before = walletsOf(await request('points', context)).daily
      if (before === null) fail('LOOMY_CHECKIN_BASELINE_UNKNOWN')
      await state.compareAndSwap(key, saved.revision, { phase: 'submitting', before, at: clock() })
      let response; try { response = await request('checkin', context, {}) } catch (error) { open(context.signal); throw error }
      let after; try { after = walletsOf(response).daily } catch (error) { if (error.code === 'LOOMY_SESSION_EXPIRED') throw error }
      if (after === null || after === undefined) { try { after = walletsOf(await request('points', context)).daily } catch (error) { open(context.signal); if (error.code === 'LOOMY_SESSION_EXPIRED') throw error; after = null } }
      const result = { outcome: after === null ? 'unknown' : after > before ? 'claimed' : 'done', credits: after !== null && after > before ? after - before : null, dailyBalance: after }
      const current = await state.read(key); await state.compareAndSwap(key, current.revision, { phase: 'completed', at: clock(), result }); return { ...input, state: 'succeeded', result }
    })
  }
  async function* execute(raw, context) {
    let sequence = 0, stream, tokens; if (scope(raw.accountRef) !== scope(context.accountRef)) fail('LOOMY_ACCOUNT_SCOPE_MISMATCH'); const controller = new AbortController(), abort = () => controller.abort(); controllers.add(controller); context.signal?.addEventListener('abort', abort, { once: true }); if (context.signal?.aborted) abort()
    try {
      open(controller.signal); const rows = await models({ accountRef: raw.accountRef }, context), model = rows.find(row => row.id === raw.modelId || row.upstreamId === raw.modelId); if (!model?.operationKinds.includes('chat') || raw.kind !== 'chat') fail('LOOMY_CHAT_MODEL_UNAVAILABLE')
      const plan = prepareRequest({ ...raw, extensions: { ...raw.extensions, ofmCredentialRef: context.credentialRef } }, context); if (typeof context.transport?.requestStream !== 'function') fail('LOOMY_STREAM_PORT_REQUIRED')
      yield { requestId: raw.requestId, sequence: sequence++, type: 'start', payload: { providerId: ID, modelId: raw.modelId } }
      let refusal
      stream = await context.transport.requestStream(plan, { signal: controller.signal, retry: { maxAttempts: 1 }, timeoutMs: raw.timeoutMs ?? 600000, trustedHttpFailure: { endpointId: 'loomy.chat', allowText: true, classify: value => { refusal = errorOf(value.status, value.diagnostic); return refusal } } }).catch(error => { if (refusal) error.failure = refusal; throw error })
      let terminal; for await (const event of pieces(stream.body, controller.signal)) { if (event.type === 'tokens') tokens = event.tokens; else if (event.type === 'finish') terminal = event; else yield { requestId: raw.requestId, sequence: sequence++, ...event } }
      await stream.completion; if (tokens) yield { requestId: raw.requestId, sequence: sequence++, type: 'usage', usage: tokenUsage(context.accountRef, tokens, clock()) }; yield { requestId: raw.requestId, sequence: sequence++, ...terminal }
    } catch (error) {
      if (!sequence) yield { requestId: raw.requestId, sequence: sequence++, type: 'start', payload: { providerId: ID } }
      if (controller.signal.aborted) yield { requestId: raw.requestId, sequence: sequence++, type: 'cancelled', reason: 'LOOMY_CANCELLED' }
      else { const code = /^LOOMY_[A-Z_]+$/.test(error.code ?? '') ? error.code : 'LOOMY_REQUEST_FAILED'; yield { requestId: raw.requestId, sequence: sequence++, type: 'error', error: error.failure ?? { code, message: code, stage: 'request', retryable: error.retryable === true, ...(error.status ? { details: { status: error.status } } : {}) } } }
    } finally { await stream?.cancel(); controllers.delete(controller); context.signal?.removeEventListener('abort', abort) }
  }
  async function asset(raw, context) {
    let url; try { url = new URL(raw) } catch { fail('LOOMY_ASSET_URL_INVALID') }
    if (url.protocol !== 'https:' || url.username || url.password || url.hash) fail('LOOMY_ASSET_URL_INVALID')
    if (!origins.has(url.origin)) throw Object.assign(new Error('LOOMY_ASSET_NETWORK_GRANT_REQUIRED'), { code: 'LOOMY_ASSET_NETWORK_GRANT_REQUIRED', requiredNetworkOrigins: [url.origin] })
    const queryValues = {}; for (const [key, value] of url.searchParams) { if (!key || !value || Object.hasOwn(queryValues, key) || key.length > 128 || value.length > 4096 || /[\u0000-\u001f\u007f]/.test(key + value)) fail('LOOMY_ASSET_URL_INVALID'); queryValues[key] = value }
    const id = 'loomy.asset-' + randomUUID(); requestProfiles[id] = { providerId: ID, origin: url.origin, path: url.pathname, method: 'GET', queryValues, privateQuery: true, credentialBindings: [] }; assetProfiles.add(id)
    try {
      if (typeof context.request !== 'function' || typeof context.download !== 'function') fail('LOOMY_RESOURCE_PORT_REQUIRED')
      const plan = { requestId: 'loomy-asset-' + randomUUID(), transport: 'binary', url: url.href, method: 'GET' }, probe = await context.request(plan)
      let mimeType; try { mimeType = String(probe.headers?.['content-type'] ?? '').split(';')[0].trim().toLowerCase() } finally { await probe.cancel() }
      if (!['image/png', 'image/jpeg', 'image/webp', 'image/gif'].includes(mimeType)) fail('LOOMY_IMAGE_MIME_INVALID')
      return await context.download({ plan, mimeType, options: { timeoutMs: 120000, maxRedirects: 0, retry: { maxAttempts: 1 } } })
    } finally { delete requestProfiles[id]; assetProfiles.delete(id) }
  }
  const operations = { kinds: ['image'], adapter: {
    async create(raw, context) {
      check(raw, context); if (raw.kind !== 'image') fail('LOOMY_IMAGE_GENERATION_ONLY'); const rows = await models({ accountRef: raw.accountRef }, context), selected = rows.find(row => row.id === raw.modelId || row.upstreamId === raw.modelId); if (!selected?.operationKinds.includes('image')) fail('LOOMY_IMAGE_MODEL_UNAVAILABLE')
      const plan = prepareRequest({ ...raw, extensions: { ...raw.extensions, ofmCredentialRef: context.credentialRef } }, context), response = await request('image', context, plan.body, { timeoutMs: Math.min(raw.timeoutMs ?? 120000, 120000) }), data = response?.data?.data ?? response?.data
      if (!Array.isArray(data) || !data.length || data.length > 16 || data.some(row => typeof row?.url !== 'string')) fail('LOOMY_IMAGE_RESPONSE_INVALID')
      const images = []; for (const row of data) { open(context.signal); const ref = await asset(row.url, context); images.push({ resourceId: ref.id }) }
      return { state: 'succeeded', output: { model: selected.upstreamId, images, pointsConsumed: typeof response.points_consumed === 'number' ? response.points_consumed : null }, extensions: { upstreamCancellation: 'not-supported' } }
    },
    async cancel(handle, context) { check(handle, context); return { state: 'cancelled', extensions: { upstreamCancellation: 'not-supported', upstreamMayContinue: true } } },
  } }
  return { adapter, operations, requestProfiles, requiredNetworkOrigins, credentialBindings: [], signers: { 'loomy-account': accountSigner, 'loomy-session': sessionSigner }, onHttpFailure: ({ status, diagnostic }) => errorOf(status, diagnostic), services: { execute, read: { methods: { 'models.list': models, 'models.refresh': (input, context) => models(input, context, true), 'usage.read': usage } }, actions: { invoke: actions } }, async close() { closed = true; for (const controller of controllers) controller.abort(); catalogs.clear(); flights.clear(); for (const id of assetProfiles) delete requestProfiles[id]; assetProfiles.clear() } }
}
