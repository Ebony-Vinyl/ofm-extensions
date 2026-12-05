import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { BASE, CLIENT_VERSION, CPA_CLIENT, CPA_SCOPE, descriptor, fail, modelOf, parseModels, rewriteResponses, usageSnapshot } from './protocol.mjs'

const binding = [{ target: 'header', name: 'authorization', secret: 'accessToken', prefix: 'Bearer ' }]
const required = value => { if (typeof value !== 'string' || !value || value.length > 65536 || /[\r\n\u0000]/.test(value)) fail('GROK_INVALID_AUTH_DATA'); return value }
const parse = value => { try { return typeof value === 'string' ? JSON.parse(value) : value } catch { fail('GROK_INVALID_AUTH_JSON') } }
const claims = value => { try { return JSON.parse(Buffer.from(value.split('.')[1], 'base64url')) } catch { return null } }
const stored = (file, homeId) => { const data = parse(file), row = Object.values(data).find(value => value?.key); if (!row) fail('GROK_AUTH_FILE_EMPTY'); const expires = Date.parse(row.expires_at ?? '') || Number(claims(row.key)?.exp) * 1000; return { secrets: { accessToken: required(row.key), authFile: JSON.stringify(data), accountData: JSON.stringify({ homeId }) }, ...(Number.isFinite(expires) && expires > 0 ? { expiresAt: expires } : {}) } }
export function importAuth(raw) {
  const value = parse(raw)
  if (value?.type === 'xai') {
    const payload = claims(required(value.access_token)), audiences = Array.isArray(payload?.aud) ? payload.aud : [payload?.aud]
    if (value.auth_kind !== 'oauth' || value.disabled !== false || payload?.iss !== 'https://auth.x.ai' || !audiences.includes(CPA_CLIENT) || !value.sub || !value.email || !Number.isFinite(Date.parse(value.expired)) || !Number.isFinite(Date.parse(value.last_refresh))) fail('GROK_CPA_ACCOUNT_INVALID')
    return { [CPA_SCOPE]: { key: value.access_token, refresh_token: required(value.refresh_token), user_id: value.sub, email: value.email, auth_mode: 'oidc', oidc_issuer: 'https://auth.x.ai', oidc_client_id: CPA_CLIENT, expires_at: value.expired, create_time: value.last_refresh } }
  }
  if (!value || typeof value !== 'object' || Array.isArray(value)) fail('GROK_AUTH_FILE_INVALID')
  const row = Object.values(value).find(row => row && typeof row.key === 'string' && row.key)
  if (!row) fail('GROK_AUTH_FILE_EMPTY')
  required(row.key)
  if (row.oidc_issuer && row.oidc_issuer !== 'https://auth.x.ai') fail('GROK_AUTH_ISSUER_DENIED')
  return value
}
export function createGrokHostServices({ authPorts = {}, processPorts = {}, configuration = {}, clock = () => Date.now() } = {}) {
  let closed = false
  const logins = new Map(), active = new Set(), cache = new Map(), flights = new Map()
  const requestProfiles = {
    'grok.models': { providerId: 'grok', origin: BASE, path: '/v1/models', method: 'GET', credentialBindings: binding, signerId: 'grok-cli' },
    'grok.usage': { providerId: 'grok', origin: BASE, path: '/v1/billing', method: 'GET', queryValues: { format: 'credits' }, credentialBindings: binding, signerId: 'grok-cli' },
    'grok.responses': { providerId: 'grok', origin: BASE, path: '/v1/responses', method: 'POST', fixedHeaders: { 'content-type': 'application/json' }, credentialBindings: binding, signerId: 'grok-cli', responsePolicy: 'trusted-json-error-classifier' },
    'grok.stt': { providerId: 'grok', origin: 'https://api.x.ai', path: '/v1/stt', method: 'POST', credentialBindings: binding, signerId: 'grok-cli' },
  }
  function open(signal) { if (closed || signal?.aborted) fail(signal?.aborted ? 'GROK_CANCELLED' : 'GROK_CLOSED') }
  function scope(input, context) { open(context?.signal); if (input?.accountRef?.packageId !== 'grok' || input.accountRef.providerId !== 'grok' || JSON.stringify(input.accountRef) !== JSON.stringify(context?.accountRef)) fail('GROK_ACCOUNT_SCOPE'); return JSON.stringify([input.accountRef, context.expectedRevision, context.artifactDigest]) }
  async function privateAccount(context, operation) { if (typeof authPorts.withCredential !== 'function') fail('GROK_PRIVATE_CREDENTIAL_PORT_REQUIRED'); return authPorts.withCredential(context.accountRef, ({ credential, signal }) => operation(credential, signal), { signal: context.signal, credentialRef: context.credentialRef, expectedRevision: context.expectedRevision }) }
  async function spawn(profileId, input = {}, credential) {
    open(input.signal)
    if (typeof processPorts.open !== 'function') fail('NATIVE_PROCESS_PROFILE_NOT_READY')
    const homeId = credential ? parse(credential.secrets.accountData).homeId : `login-${createHash('sha256').update(input.transactionId).digest('hex').slice(0, 32)}`
    const handle = await processPorts.open({ helperId: 'grok', profileId, accountRef: input.accountRef ?? { packageId: 'grok', providerId: 'grok', accountId: `auth-${createHash('sha256').update(input.transactionId).digest('hex').slice(0, 32)}` }, homeId, sessionId: `grok-${randomUUID()}`, ...(input.transactionId ? { transactionId: input.transactionId } : {}), ...(Number.isSafeInteger(input.expectedRevision) ? { expectedRevision: input.expectedRevision } : {}), isolatedHome: true, privateFiles: credential ? [{ root: 'home', path: 'auth.json', text: credential.secrets.authFile }] : [], signal: input.signal })
    if (!handle?.output?.[Symbol.asyncIterator] || !handle.exit?.then || typeof handle.readPrivateFile !== 'function' || typeof handle.close !== 'function') { await handle?.close?.(); fail('GROK_PROCESS_PORT_INVALID') }
    active.add(handle); return handle
  }
  async function stop(handle) { if (!handle) return; active.delete(handle); await handle.close().catch(() => {}) }
  async function drain(source, onText = () => {}) { if (!source) return; const decoder = new TextDecoder(); let size = 0; for await (const bytes of source) { size += bytes.byteLength; if (size > 1024 * 1024) fail('GROK_CLI_OUTPUT_TOO_LARGE'); onText(decoder.decode(bytes, { stream: true })) }; onText(decoder.decode()) }
  async function renew({ credential, signal, accountRef, expectedRevision, transactionId }) {
    const handle = await spawn('renew', { signal, accountRef, expectedRevision, transactionId }, credential)
    try {
      await Promise.all([drain(handle.output), drain(handle.stderr)])
      const exit = await handle.exit; if (exit.code !== 0) fail('GROK_CLI_RENEW_FAILED')
      const next = stored(await handle.readPrivateFile({ root: 'home', path: 'auth.json' }), parse(credential.secrets.accountData).homeId)
      if (next.expiresAt && next.expiresAt <= clock()) fail('GROK_TOKEN_UNRENEWED')
      return next
    } finally { await stop(handle) }
  }
  async function finish(credential, { signal, transactionId, accountRef } = {}) {
    if (credential.expiresAt && credential.expiresAt <= clock()) credential = await renew({ credential, signal, transactionId, accountRef })
    if (typeof authPorts.bootstrapJson !== 'function') fail('GROK_AUTH_TRANSPORT_REQUIRED')
    const listed = await authPorts.bootstrapJson({ endpointId: 'grok.models' }, { credential, signal })
    parseModels(listed, { packageId: 'grok', providerId: 'grok', accountId: 'bootstrap' }, clock())
    const row = Object.values(parse(credential.secrets.authFile)).find(value => value?.key), subject = claims(row.key)?.sub
    return { state: 'completed', credential, label: String(row.email || row.user_id || subject || 'Grok account').slice(0, 128), region: null, plan: null }
  }
  async function begin(input) {
    open(input.signal)
    const id = input.method?.id
    if (!descriptor.authMethods.some(method => method.id === id)) fail('GROK_AUTH_METHOD')
    if (id === 'session-json') return finish(stored(importAuth(required(input.input?.session)), randomUUID()), input)
    if (id === 'selected-import') { const selection = input.input?.selection; if (!/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(selection ?? '') || typeof authPorts.atomcodeCli?.readSelected !== 'function') fail('GROK_EXPLICIT_SELECTION_REQUIRED'); return finish(stored(importAuth(await authPorts.atomcodeCli.readSelected({ selection, maximumBytes: 262144, signal: input.signal })), randomUUID()), input) }
    if (logins.has(input.transactionId)) fail('GROK_LOGIN_BUSY')
    const controller = new AbortController(), abort = () => controller.abort(); input.signal?.addEventListener('abort', abort, { once: true })
    let handle, timeout
    try {
      handle = await spawn('login', { ...input, signal: controller.signal })
      let text = '', resolveLink, rejectLink
      const found = new Promise((resolve, reject) => { resolveLink = resolve; rejectLink = reject }), record = { controller, handle, nonce: input.nonce, homeId: randomUUID(), timer: null }
      const onText = value => { text += value; for (const line of text.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '').split(/\r?\n/)) { if (/error/i.test(line)) continue; const match = /https:\/\/[^\s"'<>]+/.exec(line); if (match) { const url = new URL(match[0]); if (['https://auth.x.ai', 'https://accounts.x.ai', 'https://grok.com', 'https://x.ai'].includes(url.origin)) { record.url = url.href; resolveLink(url.href) } } } }
      record.readers = [drain(handle.output, onText), drain(handle.stderr, onText)].map(promise => promise.catch(rejectLink))
      handle.exit.then(() => { if (!record.url) rejectLink(Object.assign(new Error('GROK_LOGIN_NO_LINK'), { code: 'GROK_LOGIN_NO_LINK' })) }, rejectLink)
      timeout = setTimeout(() => rejectLink(Object.assign(new Error('GROK_LOGIN_START_TIMEOUT'), { code: 'GROK_LOGIN_START_TIMEOUT' })), 30000); timeout.unref?.()
      const url = await found; clearTimeout(timeout)
      record.timer = setTimeout(() => { logins.delete(input.transactionId); controller.abort(); void stop(handle) }, 600000); record.timer.unref?.(); logins.set(input.transactionId, record)
      return { state: 'waiting', privateState: { loginId: input.transactionId }, presentation: { url, instructions: 'Approve the Grok Build device sign-in, then check completion.' } }
    } catch (cause) { controller.abort(); await stop(handle); throw cause }
    finally { clearTimeout(timeout); input.signal?.removeEventListener('abort', abort) }
  }
  async function step(input) {
    open(input.signal)
    const record = logins.get(input.transactionId)
    if (!record || record.nonce !== input.nonce || input.privateState?.loginId !== input.transactionId) fail('GROK_AUTH_RESTART_REQUIRED')
    let exited = false, exit
    record.handle.exit.then(value => { exited = true; exit = value })
    await Promise.resolve()
    if (!exited) return { state: 'waiting', privateState: { loginId: input.transactionId }, presentation: { url: record.url, instructions: 'Finish approving the device sign-in, then check completion.' } }
    try { if (exit.code !== 0) fail('GROK_LOGIN_REJECTED'); return await finish(stored(await record.handle.readPrivateFile({ root: 'home', path: 'auth.json' }), record.homeId), input) }
    finally { clearTimeout(record.timer); logins.delete(input.transactionId); record.controller.abort(); await stop(record.handle) }
  }
  async function cancel({ transactionId }) { const record = logins.get(transactionId); if (record) { logins.delete(transactionId); clearTimeout(record.timer); record.controller.abort(); await stop(record.handle) } }
  async function beforeRequest(input, context) {
    scope(input, context); let expires
    try { expires = await privateAccount(context, credential => credential.expiresAt ?? null) } catch (cause) { if (cause.code !== 'AUTH_ACCOUNT_UNAVAILABLE') throw cause; expires = 0 }
    if (expires !== null && expires - clock() < 300000) { if (typeof authPorts.refreshAccount !== 'function') fail('GROK_REFRESH_PORT_REQUIRED'); await authPorts.refreshAccount(context.accountRef, { expectedRevision: context.expectedRevision, signal: context.signal }) }
  }
  async function models(input, context, fresh = false) {
    const key = scope(input, context), had = cache.get(key)
    if (!fresh && had && clock() - had.at < 300000) return structuredClone(had.value)
    if (flights.has(key)) return structuredClone(await flights.get(key))
    const task = (async () => { const data = await context.transport.requestJson({ requestId: `grok-${randomUUID()}`, transport: 'http', url: `${BASE}/v1/models`, method: 'GET', credentialRef: context.credentialRef }); const value = parseModels(data, input.accountRef, clock()); scope(input, context); cache.set(key, { at: clock(), value: structuredClone(value) }); return value })()
    flights.set(key, task); try { return structuredClone(await task) } finally { flights.delete(key) }
  }
  async function usage(input, context) { scope(input, context); const answer = await context.transport.requestJson({ requestId: `grok-${randomUUID()}`, transport: 'http', url: `${BASE}/v1/billing?format=credits`, method: 'GET', credentialRef: context.credentialRef }); scope(input, context); return usageSnapshot(input.accountRef, answer, clock()) }
  async function transcribe(input, context) {
    scope(input, context); if (input.actionId !== 'transcribe') fail('GROK_ACTION_UNAVAILABLE')
    const values = input.input ?? {}, format = values.format ?? 'json'
    if (!['json', 'text', 'verbose_json'].includes(format) || !/^[A-Za-z0-9+/]+={0,2}$/.test(values.audio ?? '') || values.audio.length % 4 || values.audio.length > 32 * 1024 * 1024 || !/^(?:audio|video)\/[A-Za-z0-9.+-]{1,64}$/.test(values.mimeType ?? '') || values.filename !== undefined && !/^[A-Za-z0-9_.-]{1,128}$/.test(values.filename) || values.language !== undefined && !/^[A-Za-z-]{2,35}$/.test(values.language)) fail('GROK_INVALID_AUDIO_INPUT')
    const answer = await context.transport.requestJson({ requestId: `grok-${randomUUID()}`, transport: 'http', url: 'https://api.x.ai/v1/stt', method: 'POST', body: { audio: values.audio, mimeType: values.mimeType, filename: values.filename ?? 'audio', ...(values.language ? { language: values.language } : {}) }, credentialRef: context.credentialRef }, { maxRequestBytes: 26 * 1024 * 1024 })
    if (typeof answer?.text !== 'string') fail('GROK_INVALID_TRANSCRIPTION')
    const result = format === 'text' ? { text: answer.text, format } : format === 'json' ? { text: answer.text } : { task: 'transcribe', text: answer.text, ...(answer.language !== undefined ? { language: answer.language } : {}), ...(answer.duration !== undefined ? { duration: answer.duration } : {}), words: (answer.words ?? []).map(word => ({ word: word.text, start: word.start, end: word.end })) }
    scope(input, context); return { ...input, state: 'succeeded', result }
  }
  async function action(input, context) {
    scope(input, context)
    if (input.actionId !== 'transcribe') fail('GROK_ACTION_UNAVAILABLE')
    if (!/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(input.idempotencyKey ?? '') || !context.state?.withActionLease || !context.state?.read || !context.state?.compareAndSwap) fail('GROK_ACTION_STATE_REQUIRED')
    const key = `transcribe-${createHash('sha256').update(input.idempotencyKey).digest('hex')}`, signature = createHash('sha256').update(JSON.stringify(input.input)).digest('hex')
    return context.state.withActionLease(key, async () => {
      const old = await context.state.read(key)
      if (old.value) { if (old.value.signature !== signature) fail('GROK_ACTION_KEY_REUSED'); if (old.value.state === 'completed') return { ...input, state: 'succeeded', result: structuredClone(old.value.result) }; fail('GROK_TRANSCRIPTION_RESULT_UNKNOWN') }
      await context.state.compareAndSwap(key, old.revision, { signature, state: 'pending', startedAt: clock() })
      const result = await transcribe(input, context)
      const pending = await context.state.read(key)
      await context.state.compareAndSwap(key, pending.revision, { signature, state: 'completed', result: result.result })
      return result
    })
  }
  async function signer(draft, { credential, accountRef, signal }) {
    open(signal); if (accountRef?.packageId !== 'grok' || accountRef.providerId !== 'grok') fail('GROK_ACCOUNT_SCOPE')
    const url = new URL(draft.url)
    if (!(url.origin === BASE && ['/v1/models', '/v1/billing', '/v1/responses'].includes(url.pathname)) && !(url.origin === 'https://api.x.ai' && url.pathname === '/v1/stt')) fail('GROK_ENDPOINT_DENIED')
    const version = /^\d+\.\d+\.\d+$/.test(configuration.clientVersion ?? '') ? configuration.clientVersion : CLIENT_VERSION, os = { win32: 'windows', darwin: 'macos' }[process.platform] ?? process.platform, arch = { x64: 'x86_64', arm64: 'aarch64', ia32: '386' }[process.arch] ?? process.arch
    const headers = { ...draft.headers, authorization: `Bearer ${required(credential?.secrets?.accessToken)}`, 'x-grok-client-version': version, 'x-xai-token-auth': 'xai-grok-cli', 'x-grok-client-identifier': 'grok-shell', 'x-grok-client-mode': 'headless', 'user-agent': `grok-shell/${version} (${os}; ${arch})` }
    let body = draft.body
    if (url.pathname === '/v1/responses') {
      const input = parse(Buffer.from(body).toString('utf8')), metadata = input._ofm ?? {}, model = modelOf(metadata.modelId ?? input.model)
      delete input._ofm
      const rewritten = rewriteResponses(input, { xSearch: configuration.xSearch === true }); rewritten.model = model.model
      headers['x-grok-model-override'] = model.model; headers['x-grok-doom-loop-check'] = '1024'; headers['x-grok-exact-repetition-check'] = '64'
      if (model.window) headers['x-grok-context-window'] = String(model.window)
      const session = metadata.sessionId ?? input.prompt_cache_key
      if (session) headers['x-grok-conv-id'] = createHash('sha256').update(JSON.stringify([accountRef, session])).digest('hex')
      body = Buffer.from(JSON.stringify(rewritten))
    } else if (url.pathname === '/v1/stt') {
      const input = parse(Buffer.from(body).toString('utf8')), boundary = `ofm-${randomBytes(24).toString('hex')}`
      if (!/^[A-Za-z0-9_.-]{1,128}$/.test(input.filename ?? '') || !/^(?:audio|video)\/[A-Za-z0-9.+-]{1,64}$/.test(input.mimeType ?? '') || !/^[A-Za-z0-9+/]+={0,2}$/.test(input.audio ?? '') || input.audio.length > 32 * 1024 * 1024) fail('GROK_INVALID_AUDIO_INPUT')
      const chunks = [Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${input.filename}"\r\nContent-Type: ${input.mimeType}\r\n\r\n`), Buffer.from(input.audio, 'base64'), Buffer.from('\r\n')]
      if (input.language) { if (!/^[A-Za-z-]{2,35}$/.test(input.language)) fail('GROK_INVALID_AUDIO_INPUT'); chunks.push(Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="language"\r\n\r\n${input.language}\r\n`)) }
      chunks.push(Buffer.from(`--${boundary}--\r\n`)); body = Buffer.concat(chunks); headers['content-type'] = `multipart/form-data; boundary=${boundary}`
    }
    return { ...draft, headers, body }
  }
  return { adapter: { begin, step, refresh: renew, cancel }, credentialBindings: binding, requestProfiles, signers: { 'grok-cli': signer }, beforeRequest, services: { beforeRequest, read: { methods: { 'models.list': models, 'models.refresh': (input, context) => models(input, context, true), 'usage.read': usage } }, actions: { invoke: action } }, onHttpFailure({ status, diagnostic }) { const judged = /invalid or expired credentials/i.test(typeof diagnostic === 'string' ? diagnostic : JSON.stringify(diagnostic ?? {})); return { code: status === 401 ? judged ? 'GROK_AUTH_REJECTED' : 'GROK_AUTH_TRANSIENT' : status === 429 ? 'GROK_RATE_LIMIT' : 'GROK_UPSTREAM', message: 'Grok rejected the request.', stage: 'request', retryable: !judged && (status === 401 || status === 429 || status >= 500), details: { status } } }, async close() { closed = true; for (const record of logins.values()) { clearTimeout(record.timer); record.controller.abort() }; logins.clear(); await Promise.allSettled([...active].map(stop)); cache.clear(); flights.clear() } }
}
