import { createHash, randomUUID } from 'node:crypto'
import { aliasToolNames, restoreToolNames, toolSet } from './tool-names.mjs'
import { wrapAnthropicTools, unwrapAnthropicTools } from './anthropic-tools.mjs'
import { anthropicBody, droidBody, geminiBody, sanitizeBody, fastBody, bodyModel, leaveOutAttachments } from './compat.mjs'
import { FAST_BETA } from './catalog.mjs'
import { API, EU, WORKOS, CLIENT_ID, CLIENT_VERSION, scope, fail, record, httpsOrigin, modelsOf, usageOf, specOf, pathOf, wireOf } from './protocol.mjs'
const token = (value, optional = false) => { if (optional && (value === undefined || value === '')) return ''; if (typeof value !== 'string' || !value || value.length > 64000 || /[\s\u0000-\u001f\u007f]/.test(value)) fail('FACTORY_AUTH_INPUT_INVALID'); return value }
const hash = value => createHash('sha256').update(JSON.stringify(value)).digest('hex')
const claims = value => { try { return JSON.parse(Buffer.from(value.split('.')[1], 'base64url').toString('utf8')) } catch { return {} } }
const paths = ['/api/llm/a/v1/messages', '/api/llm/o/v1/responses', '/api/llm/o/v1/chat/completions', '/api/llm/g/v1/generate']
export function createFactoryHostServices({ authPorts = {}, settings, clock = () => Date.now(), approvedOrigins = [API, EU, WORKOS], configuration = {} } = {}) {
  if (Object.keys(configuration).some(key => !['standardOnly', 'groupModels'].includes(key)) || ['standardOnly', 'groupModels'].some(key => configuration[key] !== undefined && typeof configuration[key] !== 'boolean')) fail('FACTORY_OPTIONS_INVALID')
  let closed = false, options = { standardOnly: configuration.standardOnly ?? false, groupModels: configuration.groupModels ?? false }, settingsRevision = 0
  const restore = new Map(), renewed = new Map(), pending = new Map(), requestProfiles = {}, controllers = new Set(), fallbackSession = randomUUID(), everyRequests = new Set(), fullToolSets = new Set(), reconciled = new Map()
  const accountKey = secrets => hash([secrets.accessToken, secrets.apiOrigin, secrets.inferenceOrigin, secrets.activeOrganizationId ?? ''])
  const noteReconciled = secrets => { reconciled.set(accountKey(secrets), clock()); while (reconciled.size > 256) reconciled.delete(reconciled.keys().next().value) }
  const check = signal => { if (closed || signal?.aborted) fail(signal?.aborted ? 'CANCELLED' : 'FACTORY_CLOSED') }
  const origins = [...new Set([API, EU, ...approvedOrigins.filter(origin => origin !== WORKOS).map(httpsOrigin)])]
  requestProfiles['factory.device'] = { origin: WORKOS, path: '/user_management/authorize/device', method: 'POST', signerId: 'factory-workos', acceptedStatuses: [200, 400], responseEnvelope: true }
  requestProfiles['factory.authenticate'] = { origin: WORKOS, path: '/user_management/authenticate', method: 'POST', signerId: 'factory-workos', acceptedStatuses: [200, 400], responseEnvelope: true }
  for (const [index, origin] of origins.entries()) {
    if ([API, EU].includes(origin)) for (const [name, path] of [['whoami', '/api/cli/whoami'], ['orgs', '/api/cli/org'], ['usage', '/api/billing/limits']]) requestProfiles[`factory.${name}.${index}`] = { origin, path, method: 'GET', signerId: 'factory-api' }
    for (const [route, path] of paths.entries()) requestProfiles[`factory.inference.${index}.${route}`] = { origin, path, method: 'POST', signerId: 'factory-api', responseTransformId: 'factory-compat', responsePolicy: 'trusted-json-error-classifier', recoveryStatuses: [403, 413] }
  }
  const endpoint = (origin, path) => { const entry = Object.entries(requestProfiles).find(([, row]) => row.origin === origin && row.path === path); if (!entry) fail('FACTORY_NETWORK_GRANT_REQUIRED'); return entry[0] }
  const bootstrap = async (origin, path, body, credential, signal) => {
    check(signal); if (typeof authPorts.bootstrapJson !== 'function') fail('FACTORY_AUTH_TRANSPORT_REQUIRED')
    const compact = credential ? { ...credential, secrets: Object.fromEntries(Object.entries(credential.secrets ?? {}).filter(([, value]) => typeof value === 'string' && value)) } : null
    return authPorts.bootstrapJson({ endpointId: endpoint(origin, path), ...(body === undefined ? {} : { body }) }, { ...(compact ? { credential: compact } : {}), signal, timeoutMs: 20000 })
  }
  const workos = async (path, form, signal) => {
    const result = await bootstrap(WORKOS, '/user_management' + path, { ...form, client_id: CLIENT_ID }, null, signal)
    if (!record(result) || !Number.isInteger(result.status) || !record(result.body)) fail('FACTORY_WORKOS_ENVELOPE_REQUIRED')
    if (![200, 400].includes(result.status)) fail('FACTORY_WORKOS_REJECTED', result.status)
    return { ...result.body, status: result.status }
  }
  const renew = async (refreshToken, organizationId, signal) => {
    const key = hash([refreshToken, organizationId ?? '']), existing = renewed.get(key)
    if (existing && existing.until > clock()) return structuredClone(existing.value)
    if (pending.has(key)) return pending.get(key)
    const controller = new AbortController(), abort = () => controller.abort(); signal?.addEventListener('abort', abort, { once: true }); controllers.add(controller)
    const task = (async () => {
      const result = await workos('/authenticate', { grant_type: 'refresh_token', refresh_token: token(refreshToken), ...(organizationId ? { organization_id: organizationId } : {}) }, controller.signal)
      if (result.error || !result.access_token) fail(['invalid_grant', 'invalid_refresh_token', 'access_denied'].includes(result.error) ? 'FACTORY_REAUTH_REQUIRED' : 'FACTORY_REFRESH_REJECTED', result.status)
      token(result.access_token); const value = { ...result, refresh_token: result.refresh_token ?? refreshToken }
      renewed.set(key, { value, until: clock() + 3600000 }); while (renewed.size > 128) renewed.delete(renewed.keys().next().value)
      return value
    })()
    pending.set(key, task)
    try { return await task } finally { pending.delete(key); controllers.delete(controller); signal?.removeEventListener('abort', abort) }
  }
  async function finishTokens(input, signal, apiKey = false, noOrgRefresh = false) {
    const accessToken = token(input.access_token ?? input.accessToken), decoded = claims(accessToken), secrets = { authKind: apiKey ? 'api-key' : 'oauth', accessToken, refreshToken: apiKey ? '' : token(input.refresh_token ?? input.refreshToken, true), organizationId: String(input.organization_id ?? input.organizationId ?? decoded.org_id ?? ''), activeOrganizationId: '', region: input.region === 'eu' ? 'eu' : 'us', apiOrigin: input.region === 'eu' ? EU : API, inferenceOrigin: input.region === 'eu' ? EU : API }
    if (!apiKey && !noOrgRefresh && !secrets.organizationId && !decoded.external_org_id && secrets.refreshToken) {
      let orgs
      try { orgs = await bootstrap(secrets.apiOrigin, '/api/cli/org', undefined, { secrets }, signal) } catch (error) { if (signal?.aborted) throw error }
      const first = orgs?.workosOrgIds?.[0]
      if (typeof first === 'string' && first) return finishTokens({ ...await renew(secrets.refreshToken, first, signal), region: secrets.region, organization_id: first }, signal, false, true)
    }
    let who = await bootstrap(secrets.apiOrigin, '/api/cli/whoami', undefined, { secrets }, signal)
    if (!record(who)) fail('FACTORY_ACCOUNT_INVALID')
    secrets.activeOrganizationId = apiKey ? '' : typeof who.orgId === 'string' ? who.orgId : ''
    secrets.region = who.region === 'eu' ? 'eu' : 'us'; secrets.apiOrigin = secrets.region === 'eu' ? EU : API
    secrets.inferenceOrigin = who.premBaseHostV2 ? httpsOrigin(who.premBaseHostV2) : secrets.apiOrigin
    if (!origins.includes(secrets.inferenceOrigin) || !approvedOrigins.includes(secrets.inferenceOrigin)) throw Object.assign(new Error('FACTORY_NETWORK_GRANT_REQUIRED'), { code: 'FACTORY_NETWORK_GRANT_REQUIRED', requiredNetworkOrigins: [secrets.inferenceOrigin] })
    const userId = who.userId ?? input.user?.id ?? decoded.sub, email = who.email ?? input.user?.email ?? decoded.email
    if (typeof userId !== 'string' && typeof email !== 'string') fail('FACTORY_ACCOUNT_IDENTITY_MISSING')
    secrets.userId = typeof userId === 'string' ? userId : ''; secrets.email = typeof email === 'string' ? email : ''
    const expiry = Number.isSafeInteger(decoded.exp) && decoded.exp > 0 ? decoded.exp * 1000 : clock() + 15 * 60000
    noteReconciled(secrets)
    return { state: 'completed', credential: { secrets: Object.fromEntries(Object.entries(secrets).filter(([, value]) => typeof value === 'string' && value)), ...(!apiKey ? { expiresAt: expiry } : {}) }, label: String(email || userId).slice(0, 128), region: secrets.region, plan: typeof who.plan === 'string' ? who.plan : null }
  }
  const waiting = state => ({ state: 'waiting', privateState: state, presentation: { verificationUrl: state.verificationUrl, userCode: state.userCode, pollAfterMs: Math.max(0, state.nextPollAt - clock()), expiresAt: state.expiresAt } })
  const authContext = context => { check(context.signal); if (typeof context.transactionId !== 'string' || !context.transactionId || typeof context.nonce !== 'string' || context.nonce.length < 16) fail('FACTORY_AUTH_TRANSACTION_INVALID') }
  const adapter = {
    async begin(context) {
      authContext(context)
      if (context.method?.id === 'api-key') { if (!context.input?.apiKey) return { state: 'waiting', privateState: { transactionId: context.transactionId, nonce: context.nonce, method: 'api-key' } }; const key = token(context.input.apiKey); if (!key.startsWith('fk-')) fail('FACTORY_API_KEY_INVALID'); return finishTokens({ accessToken: key }, context.signal, true) }
      if (context.method?.id === 'manual-import') { if (!context.input?.accessToken) return { state: 'waiting', privateState: { transactionId: context.transactionId, nonce: context.nonce, method: 'manual-import' } }; return finishTokens(context.input, context.signal) }
      if (context.method?.id !== 'device-code') fail('FACTORY_AUTH_METHOD_INVALID')
      const result = await workos('/authorize/device', {}, context.signal)
      if (result.status !== 200 || !result.device_code || !result.user_code) fail('FACTORY_DEVICE_RESPONSE_INVALID')
      let url; try { url = new URL(result.verification_uri_complete || result.verification_uri) } catch { fail('FACTORY_DEVICE_RESPONSE_INVALID') }
      if (url.protocol !== 'https:' || url.username || url.password || url.hash || !Number.isFinite(result.expires_in) || result.expires_in <= 0 || result.expires_in > 1800) fail('FACTORY_DEVICE_RESPONSE_INVALID')
      const intervalMs = Math.max(1000, Math.min(60000, Number.isFinite(result.interval) && result.interval > 0 ? result.interval * 1000 : 5000))
      return waiting({ transactionId: context.transactionId, nonce: context.nonce, method: 'device-code', deviceCode: token(result.device_code), userCode: token(result.user_code), verificationUrl: url.href, intervalMs, nextPollAt: clock() + intervalMs, expiresAt: clock() + result.expires_in * 1000 })
    },
    async step(context) {
      authContext(context); const state = context.privateState
      if (!record(state) || state.transactionId !== context.transactionId || state.nonce !== context.nonce || state.method !== context.method?.id) fail('FACTORY_AUTH_TRANSACTION_MISMATCH')
      if (state.method !== 'device-code') return adapter.begin(context)
      if (!Number.isSafeInteger(state.expiresAt) || clock() >= state.expiresAt || !Number.isSafeInteger(state.nextPollAt) || !Number.isSafeInteger(state.intervalMs)) fail('FACTORY_DEVICE_EXPIRED')
      if (clock() < state.nextPollAt) return waiting(structuredClone(state))
      const result = await workos('/authenticate', { grant_type: 'urn:ietf:params:oauth:grant-type:device_code', device_code: token(state.deviceCode) }, context.signal)
      if (result.access_token && result.status === 200) return finishTokens(result, context.signal)
      if (result.error === 'authorization_pending' || result.error === 'slow_down') { const intervalMs = state.intervalMs + (result.error === 'slow_down' ? 1000 : 0); return waiting({ ...state, intervalMs, nextPollAt: clock() + intervalMs }) }
      fail(result.error === 'access_denied' ? 'FACTORY_DEVICE_DENIED' : result.error === 'expired_token' ? 'FACTORY_DEVICE_EXPIRED' : 'FACTORY_DEVICE_RESPONSE_INVALID')
    },
    async refresh(context) {
      check(context.signal); const old = context.credential?.secrets
      if (old?.authKind === 'api-key') return finishTokens(old, context.signal, true)
      if (!old?.refreshToken) fail('FACTORY_REAUTH_REQUIRED')
      return finishTokens({ ...await renew(old.refreshToken, '', context.signal), region: old.region, organization_id: old.organizationId }, context.signal, false, true)
    },
  }
  const withAccount = (context, operation) => {
    scope(context.accountRef); check(context.signal)
    if (typeof authPorts.withCredential !== 'function') fail('FACTORY_PRIVATE_CREDENTIAL_PORT_REQUIRED')
    return authPorts.withCredential(context.accountRef, ({ credential }) => operation(credential), { signal: context.signal, expectedRevision: context.expectedRevision, credentialRef: context.credentialRef })
  }
  async function beforeRequest(_input, context) {
    let needsRefresh
    try { needsRefresh = await withAccount(context, async credential => {
      const secrets = credential.secrets
      if (secrets.authKind !== 'api-key' && (!Number.isSafeInteger(credential.expiresAt) || credential.expiresAt - clock() <= 180000)) return true
      if (clock() - (reconciled.get(accountKey(secrets)) ?? 0) < 600000) return false
      let who
      try { who = await bootstrap(secrets.apiOrigin, '/api/cli/whoami', undefined, credential, context.signal) }
      catch (error) { if (error.status === 403 && secrets.activeOrganizationId) return true; throw error }
      if (!record(who)) fail('FACTORY_ACCOUNT_INVALID')
      const apiOrigin = who.region === 'eu' ? EU : API, inferenceOrigin = who.premBaseHostV2 ? httpsOrigin(who.premBaseHostV2) : apiOrigin
      if (apiOrigin !== secrets.apiOrigin || inferenceOrigin !== secrets.inferenceOrigin || secrets.authKind !== 'api-key' && (who.orgId ?? '') !== (secrets.activeOrganizationId ?? '')) return true
      noteReconciled(secrets); return false
    }) } catch (error) { if (error.code !== 'AUTH_ACCOUNT_UNAVAILABLE') throw error; needsRefresh = true }
    if (needsRefresh) { if (typeof authPorts.refreshAccount !== 'function') fail('FACTORY_REFRESH_PORT_REQUIRED'); return authPorts.refreshAccount(context.accountRef, { signal: context.signal, expectedRevision: context.expectedRevision }) }
  }
  const uuid = (session, subagent) => { const bytes = createHash('sha256').update('factory-session\0' + session + '\0' + subagent).digest().subarray(0, 16); bytes[6] = bytes[6] & 15 | 64; bytes[8] = bytes[8] & 63 | 128; const text = bytes.toString('hex'); return `${text.slice(0, 8)}-${text.slice(8, 12)}-${text.slice(12, 16)}-${text.slice(16, 20)}-${text.slice(20)}` }
  const workosSigner = draft => {
    const url = new URL(draft.url)
    if (url.origin !== WORKOS || !['/user_management/authorize/device', '/user_management/authenticate'].includes(url.pathname) || draft.method !== 'POST' || url.search || url.hash) fail('FACTORY_SIGNER_SCOPE_DENIED')
    let input; try { input = JSON.parse(Buffer.from(draft.body).toString('utf8')) } catch { fail('FACTORY_WORKOS_INPUT_INVALID') }
    if (!record(input) || input.client_id !== CLIENT_ID || Object.keys(input).some(key => !['client_id', 'grant_type', 'device_code', 'refresh_token', 'organization_id'].includes(key)) || url.pathname.endsWith('/authenticate') && !['refresh_token', 'urn:ietf:params:oauth:grant-type:device_code'].includes(input.grant_type)) fail('FACTORY_WORKOS_INPUT_INVALID')
    return { ...draft, headers: { accept: 'application/json', 'content-type': 'application/x-www-form-urlencoded' }, body: Buffer.from(new URLSearchParams(input).toString()) }
  }
  const signer = (draft, { credential, signal }) => {
    check(signal); const url = new URL(draft.url), s = credential?.secrets ?? {}, infer = paths.includes(url.pathname)
    if (!Object.values(requestProfiles).some(profile => profile.origin === url.origin && profile.path === url.pathname && profile.method === draft.method && profile.signerId === 'factory-api') || url.search || url.hash || infer && url.origin !== s.inferenceOrigin || !infer && url.origin !== s.apiOrigin) fail('FACTORY_SIGNER_SCOPE_DENIED')
    const headers = { accept: 'application/json', authorization: 'Bearer ' + token(s.accessToken) }
    if (s.authKind !== 'api-key' && s.activeOrganizationId) headers['x-factory-org-id'] = token(s.activeOrganizationId)
    if (url.pathname === '/api/cli/whoami') return { ...draft, headers: { ...headers, 'x-factory-whoami-extended': 'true' } }
    Object.assign(headers, { 'x-factory-client': 'cli', 'x-client-version': CLIENT_VERSION, 'user-agent': 'factory-cli/' + CLIENT_VERSION })
    if (!infer) return { ...draft, headers }
    let envelope; try { envelope = JSON.parse(Buffer.from(draft.body).toString('utf8')) } catch { fail('FACTORY_COMPLETION_BODY_INVALID') }
    const requestId = envelope?.ofmRequestId, input = envelope?.request, selected = specOf(input?.model)
    if (typeof requestId !== 'string' || !requestId || requestId.length > 128 || !record(input) || !selected || pathOf(selected) !== url.pathname) fail('FACTORY_COMPLETION_BODY_INVALID')
    const anthropic = url.pathname.includes('/llm/a/'), gemini = url.pathname.includes('/llm/g/')
    let body = JSON.stringify(input)
    if (gemini) body = geminiBody(selected.id, body)
    const sped = fastBody(url.pathname, body); body = sped.body
    const model = specOf(bodyModel(body)) ?? selected
    body = anthropic ? anthropicBody(body) : droidBody(url.pathname, body)
    const toolsKey = hash([s.accessToken, toolSet(body)]), every = everyRequests.has(requestId) || fullToolSets.has(toolsKey)
    const named = aliasToolNames(body, every), wrapped = anthropic ? wrapAnthropicTools(named.body) : { body: named.body, names: new Set() }; everyRequests.delete(requestId)
    body = sanitizeBody(wrapped.body)
    const binding = hash([s.accessToken, s.inferenceOrigin]), previous = restore.get(requestId)
    if (previous) fail('FACTORY_REQUEST_ID_IN_USE')
    for (const [id, value] of restore) if (!value.active && clock() - value.at > 600000) restore.delete(id)
    if (restore.size >= 256 && !previous) fail('FACTORY_ACTIVE_REQUEST_LIMIT')
    restore.set(requestId, { aliases: named.aliases, names: wrapped.names, binding, at: clock(), active: false, toolsKey, every })
    const session = typeof envelope.ofmSessionId === 'string' ? envelope.ofmSessionId.trim().slice(0, 128) : '', subagent = typeof envelope.ofmSubagentId === 'string' ? envelope.ofmSubagentId.trim().slice(0, 128) : ''
    Object.assign(headers, { 'content-type': 'application/json', 'x-api-provider': model.upstream, 'x-session-id': session ? uuid(session, subagent) : fallbackSession, 'x-assistant-message-id': randomUUID(), 'x-provider-routing-source': 'registry_default' })
    if (model.upstream === 'openai') headers['openai-platform'] = 'org-bHuLtG1fGmYk5YaOihAAXFBw'
    if (anthropic) { headers['x-api-key'] = 'placeholder'; headers['anthropic-version'] = '2023-06-01'; if (sped.beta) headers['anthropic-beta'] = FAST_BETA }
    return { ...draft, headers, body: Buffer.from(body) }
  }
  async function* transform(source, { requestId, responseProtocol, signal } = {}) {
    const entry = restore.get(requestId), iterator = source[Symbol.asyncIterator](); if (entry) entry.active = true
    if (entry?.every) { fullToolSets.add(entry.toolsKey); while (fullToolSets.size > 256) fullToolSets.delete(fullToolSets.values().next().value) }
    let raw, response
    const decoder = new TextDecoder(); let buffer = ''
    try {
      raw = new ReadableStream({ async pull(controller) { try { check(signal); const next = await iterator.next(); if (next.done) { controller.close(); return }; buffer += decoder.decode(next.value, { stream: true }); const split = buffer.lastIndexOf('\n\n'); if (split >= 0) buffer = buffer.slice(split + 2); if (buffer.length > 4 * 1024 * 1024) fail('FACTORY_FRAME_TOO_LARGE'); controller.enqueue(next.value) } catch (error) { controller.error(error) } }, async cancel() { await iterator.return?.() } })
      response = new Response(raw, { status: 200, headers: { 'content-type': 'text/event-stream' } })
      if (entry?.names.size && responseProtocol === 'anthropic-messages') response = await unwrapAnthropicTools(response, entry.names)
      if (entry?.aliases.size) response = await restoreToolNames(response, entry.aliases)
      for await (const chunk of response.body) { check(signal); yield chunk }
    } finally { restore.delete(requestId); await response?.body?.cancel?.().catch(() => {}); await iterator.return?.() }
  }
  async function onRequestFailure({ request, status, diagnostic }, context) {
    if (scope(request?.accountRef) !== scope(context?.accountRef)) fail('FACTORY_ACCOUNT_SCOPE_MISMATCH')
    check(context.signal)
    if (status === 413) {
      const selected = specOf(request.modelId); if (!selected) return { retry: false }
      const path = request.kind === 'chat' ? '/api/llm/o/v1/chat/completions' : pathOf(selected), smaller = leaveOutAttachments(path, JSON.stringify(request.input))
      restore.delete(request.requestId); return smaller ? { retry: true, input: JSON.parse(smaller.body) } : { retry: false }
    }
    const text = typeof diagnostic === 'string' ? diagnostic : JSON.stringify(diagnostic ?? {})
    if (status === 403 && /active organization is not accessible/i.test(text)) {
      if (typeof authPorts.refreshAccount !== 'function') fail('FACTORY_REFRESH_PORT_REQUIRED')
      await authPorts.refreshAccount(context.accountRef, { signal: context.signal, expectedRevision: context.expectedRevision }); restore.delete(request.requestId); return { retry: true }
    }
    let parsed = diagnostic; if (typeof diagnostic === 'string') { try { parsed = JSON.parse(diagnostic) } catch {} }
    const policy = parsed?.code === 'content_policy_rejected' || parsed?.error?.code === 'content_policy_rejected'
    if (status === 403 && policy && restore.has(request.requestId)) { everyRequests.add(request.requestId); restore.delete(request.requestId); return { retry: true } }
    restore.delete(request.requestId)
    return { retry: false }
  }
  const validOptions = value => { if (!record(value) || Object.keys(value).some(key => !['standardOnly', 'groupModels'].includes(key)) || ['standardOnly', 'groupModels'].some(key => typeof value[key] !== 'boolean')) fail('FACTORY_OPTIONS_INVALID'); return { standardOnly: value.standardOnly, groupModels: value.groupModels } }
  const pages = { async rpc({ pageId, method, input = {} }, context = {}) {
    check(context.signal); if (context.owner !== true || pageId !== 'settings') fail('FACTORY_PAGE_SCOPE_DENIED')
    if (method === 'settings.load') return { revision: settingsRevision, options: { ...options } }
    if (method === 'settings.save') {
      if (!record(input) || Object.keys(input).some(key => !['expectedRevision', 'options'].includes(key))) fail('FACTORY_SETTINGS_INVALID')
      const next = validOptions(input.options)
      if (typeof settings?.compareAndSwap !== 'function') fail('FACTORY_SETTINGS_PORT_REQUIRED')
      const saved = await settings.compareAndSwap(input.expectedRevision, next); settingsRevision = saved.revision; options = next
      return { saved: true, revision: settingsRevision }
    }
    fail('FACTORY_PAGE_METHOD_DENIED')
  } }
  return { adapter, requestProfiles, credentialBindings: [], beforeRequest, onRequestFailure, signers: { 'factory-workos': workosSigner, 'factory-api': signer }, responseTransforms: { 'factory-compat': transform }, services: { pages, read: { methods: {
    'models.list': (_input, context) => withAccount(context, credential => modelsOf(context.accountRef, credential.secrets.inferenceOrigin, clock(), options.groupModels)),
    'models.refresh': (_input, context) => withAccount(context, credential => modelsOf(context.accountRef, credential.secrets.inferenceOrigin, clock(), options.groupModels)),
    'usage.read': (_input, context) => withAccount(context, async credential => usageOf(await bootstrap(credential.secrets.apiOrigin, '/api/billing/limits', undefined, credential, context.signal), context.accountRef, clock(), options.standardOnly)),
  } } }, async initialize() { if (typeof settings?.read === 'function') { const saved = await settings.read(); if (!Number.isSafeInteger(saved?.revision) || saved.revision < 0) fail('FACTORY_SETTINGS_INVALID'); settingsRevision = saved.revision; if (saved.value != null) options = validOptions(saved.value) } }, onHttpFailure({ status, diagnostic }) { const policy = diagnostic?.code === 'content_policy_rejected' || diagnostic?.error?.code === 'content_policy_rejected'; return { code: policy ? 'FACTORY_CONTENT_POLICY' : status === 413 ? 'FACTORY_REQUEST_TOO_LARGE' : status === 402 || status === 429 ? 'FACTORY_LIMIT' : status === 401 ? 'FACTORY_UPSTREAM_AUTH_REFUSED' : 'FACTORY_UPSTREAM', message: 'Factory rejected the request.', stage: 'request', retryable: status >= 500, details: { status } } }, async close() { closed = true; for (const controller of controllers) controller.abort(); await Promise.allSettled([...pending.values()]); restore.clear(); renewed.clear(); everyRequests.clear(); fullToolSets.clear(); reconciled.clear() } }
}
