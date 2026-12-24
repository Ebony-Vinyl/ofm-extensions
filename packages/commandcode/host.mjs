import { createHash, randomUUID } from 'node:crypto'
import { ID, PROVIDER, API, BASE, STUDIO, JEV, descriptor, fail, scope, clone, record, modelsOf, usageOf, subscriptionOf, hasExtra, prepareRequest } from './protocol.mjs'
import { pieces, errorOf, tokenUsage } from './stream.mjs'
const token = value => { if (typeof value !== 'string' || !value.trim() || value.length > 65536 || /[\r\n\u0000]/.test(value)) fail('COMMANDCODE_API_KEY_INVALID'); return value.trim() }
const parse = value => { try { return typeof value === 'string' ? JSON.parse(value) : value } catch { fail('COMMANDCODE_IMPORT_JSON_INVALID') } }
const same = (left, right) => scope(left) === scope(right)
const SESSION_HINT = 'x-ofm-commandcode-session', SESSION_ID = 'commandcode-session-id', SESSION_PLAIN = /^[\x20-\x7e]{1,256}$/
// uuidOf makes the v4-shaped session id magpie commandcode 0.1.33 sends: the first 16 bytes of
// sha256 over a fixed domain, the account key and the conversation, so a conversation keeps its
// id across restarts and two accounts never share one.
function uuidOf(session, key) {
  const b = createHash('sha256').update('commandcode session\0').update(String(key ?? '')).update('\0').update(String(session ?? '')).digest().subarray(0, 16)
  b[6] = (b[6] & 0x0f) | 0x40; b[8] = (b[8] & 0x3f) | 0x80
  const x = b.toString('hex')
  return `${x.slice(0, 8)}-${x.slice(8, 12)}-${x.slice(12, 16)}-${x.slice(16, 20)}-${x.slice(20)}`
}
export function createCommandCodeHostServices({ authPorts = {}, configuration = {}, clock = () => Date.now() } = {}) {
  let closed = false; const caches = new Map(), flights = new Map(), overrides = new Map(), replay = new Set(), controllers = new Set(), fallbacks = new Map()
  const requestProfiles = Object.fromEntries([['whoami', '/v1/whoami', 'GET'], ['subscription', '/v1/billing/subscriptions', 'GET'], ['credits', '/v1/billing/credits', 'GET'], ['models', '/provider/v1/models', 'GET'], ['chat', '/provider/v1/chat/completions', 'POST'], ['messages', '/provider/v1/messages', 'POST'], ['responses', '/provider/v1/responses', 'POST'], ['go', '/v1/generate', 'POST'], ['decision', '/provider/v1/systemone', 'POST']].map(([name, path, method]) => [`commandcode.${name}`, { providerId: PROVIDER, origin: API, path, method, credentialBindings: [], signerId: 'commandcode-key' }]))
  const open = signal => { if (closed) fail('COMMANDCODE_CLOSED'); if (signal?.aborted) fail('CANCELLED') }
  const privateAccount = (context, operation) => { open(context.signal); scope(context.accountRef); if (typeof authPorts.withCredential !== 'function') fail('COMMANDCODE_PRIVATE_CREDENTIAL_PORT_REQUIRED'); return authPorts.withCredential(context.accountRef, ({ credential }) => operation(credential), { signal: context.signal, expectedRevision: context.expectedRevision, credentialRef: context.credentialRef }) }
  const bootstrap = (name, credential, signal) => { open(signal); if (typeof authPorts.bootstrapJson !== 'function') fail('COMMANDCODE_BOOTSTRAP_PORT_REQUIRED'); return authPorts.bootstrapJson({ endpointId: `commandcode.${name}` }, { credential, signal }) }
  async function finish(input, signal) {
    const credential = { secrets: { apiKey: token(input.apiKey), accountData: '{}' } }; let me
    for (let attempt = 0; attempt < 3; attempt++) { try { me = await bootstrap('whoami', credential, signal); break } catch (error) { open(signal); if ([401, 403].includes(error.status) || attempt === 2) throw error } }
    if (!me?.user || typeof me.user !== 'object') fail('COMMANDCODE_IDENTITY_INVALID')
    let sub; try { sub = subscriptionOf(await bootstrap('subscription', credential, signal)) } catch (error) { open(signal); if ([401, 403].includes(error.status)) throw error }
    credential.secrets.accountData = JSON.stringify({ plan: sub?.plan ?? '', planId: sub?.id ?? '', label: String(me.user.userName || me.user.email || me.user.id || input.userName || 'Command Code').slice(0, 128) })
    return { state: 'completed', credential, label: JSON.parse(credential.secrets.accountData).label, region: 'global', plan: sub?.plan ?? null }
  }
  const adapter = {
    async begin(context) {
      open(context.signal); const method = context.method?.id
      if (method === 'api-key') return finish(context.input ?? {}, context.signal)
      if (method === 'selected-import') { if (!/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(context.input?.selection ?? '') || typeof authPorts.atomcodeCli?.readSelected !== 'function') fail('COMMANDCODE_EXPLICIT_SELECTION_REQUIRED'); return finish(parse(await authPorts.atomcodeCli.readSelected({ selection: context.input.selection, maximumBytes: 262144, signal: context.signal })), context.signal) }
      if (!['browser', 'browser-json'].includes(method)) fail('COMMANDCODE_AUTH_METHOD')
      if (typeof authPorts.prepareLoopback !== 'function' || typeof authPorts.authorizeLoopback !== 'function') fail('COMMANDCODE_CALLBACK_PORT_REQUIRED')
      const prepared = await authPorts.prepareLoopback({ flowId: 'commandcode-studio', transactionId: context.transactionId, callbackPath: '/callback', callbackPorts: [0], callbackMethod: 'POST', bodyEncoding: method === 'browser-json' ? 'json' : 'form', responseMode: 'json', allowedOrigins: [STUDIO, 'https://staging.commandcode.ai'], responseFields: ['state', 'apiKey', 'userId', 'userName', 'keyName', 'error', 'error_description'], requiredFields: ['state'], correlation: { field: 'state', value: context.nonce }, signal: context.signal })
      let callback; try { callback = new URL(prepared?.navigateUri) } catch { fail('COMMANDCODE_CALLBACK_URI_INVALID') }; if (callback.protocol !== 'http:' || callback.hostname !== '127.0.0.1' || !callback.port || callback.pathname !== '/callback' || callback.username || callback.password || callback.search || callback.hash) fail('COMMANDCODE_CALLBACK_URI_INVALID')
      const url = new URL('/studio/auth/cli', STUDIO); url.search = new URLSearchParams({ callback: callback.href, state: context.nonce, mode: 'redirect' }).toString()
      const got = await authPorts.authorizeLoopback({ flowId: 'commandcode-studio', transactionId: context.transactionId, authorizationUrl: url.href, navigateUri: callback.href, expectedState: context.nonce, signal: context.signal })
      open(context.signal); if (got?.state !== context.nonce || got.error) fail('COMMANDCODE_CALLBACK_REJECTED'); return finish(got, context.signal)
    },
    async step(context) { open(context.signal); fail('COMMANDCODE_AUTH_RESTART_REQUIRED') },
    async refresh(context) { open(context.signal); return finish({ apiKey: context.credential?.secrets?.apiKey }, context.signal) },
  }
  const bindingKey = context => JSON.stringify([scope(context.accountRef), context.expectedRevision, context.artifactDigest])
  const jsonRequest = (name, context) => { if (typeof context.transport?.requestJson !== 'function') fail('COMMANDCODE_PRIVATE_JSON_PORT_REQUIRED'); return context.transport.requestJson({ requestId: `commandcode-${randomUUID()}`, transport: 'http', url: API + requestProfiles[`commandcode.${name}`].path, method: 'GET', credentialRef: context.credentialRef }, { timeoutMs: name === 'subscription' ? 60000 : 15000, retry: { maxAttempts: 1 } }) }
  async function snapshot(input, context, fresh = false) {
    if (!same(input.accountRef, context.accountRef)) fail('COMMANDCODE_ACCOUNT_SCOPE_MISMATCH'); open(context.signal); const key = bindingKey(context), cached = caches.get(key)
    if (!fresh && cached && clock() - cached.at < (cached.failed ? 60000 : 600000)) return clone(cached)
    if (flights.has(key)) return clone(await flights.get(key))
    const task = (async () => {
      const saved = await privateAccount(context, credential => parse(credential.secrets.accountData ?? '{}')), results = await Promise.allSettled([jsonRequest('subscription', context), jsonRequest('credits', context)])
      open(context.signal); const sub = results[0].status === 'fulfilled' ? subscriptionOf(results[0].value) : cached?.sub ?? { plan: saved.plan ?? '', id: saved.planId ?? '', until: null }, credits = results[1].status === 'fulfilled' ? results[1].value : cached?.credits ?? {}, plan = overrides.get(key) ?? sub?.plan ?? saved.plan ?? ''
      let answer, fallback = false
      try { answer = plan === 'Go' ? await bootstrap('models', undefined, context.signal) : await jsonRequest('models', context) } catch (error) { open(context.signal); if (plan !== 'Go') throw error; answer = null; fallback = true }
      const value = { at: clock(), sub, plan, credits, failed: results.some(row => row.status === 'rejected'), models: modelsOf(answer, context.accountRef, plan, hasExtra(credits), clock(), fallback) }; caches.set(key, clone(value)); while (caches.size > 128) caches.delete(caches.keys().next().value); return value
    })()
    flights.set(key, task); try { return clone(await task) } finally { flights.delete(key) }
  }
  async function usage(input, context) {
    if (!same(input.accountRef, context.accountRef)) fail('COMMANDCODE_ACCOUNT_SCOPE_MISMATCH'); open(context.signal)
    const key = bindingKey(context), subResult = await Promise.allSettled([jsonRequest('subscription', context), jsonRequest('credits', context)]), cached = caches.get(key), saved = await privateAccount(context, credential => parse(credential.secrets.accountData ?? '{}')), sub = subResult[0].status === 'fulfilled' ? subscriptionOf(subResult[0].value) : cached?.sub ?? { plan: saved.plan ?? null, id: saved.planId ?? '' }
    if (subResult[1].status === 'rejected') { const error = subResult[1].reason; if ([401, 403].includes(error.status)) { try { await jsonRequest('whoami', context) } catch (who) { if ([401, 403].includes(who.status)) fail('COMMANDCODE_AUTH_REJECTED', 401) } }; throw error }
    return usageOf(subResult[1].value, sub, context.accountRef, clock())
  }
  function signer(draft, { credential, accountRef, signal }) {
    open(signal); scope(accountRef); const url = new URL(draft.url), profile = Object.values(requestProfiles).find(row => row.origin === url.origin && row.path === url.pathname && row.method === draft.method)
    if (!profile || url.search || url.hash) fail('COMMANDCODE_ENDPOINT_DENIED')
    const given = record(draft.headers) ? draft.headers : {}, header = name => { const hit = Object.keys(given).find(key => key.toLowerCase() === name), value = hit ? given[hit] : undefined; return typeof value === 'string' ? value : '' }
    const key = credential?.secrets?.apiKey, hint = header(SESSION_HINT).trim().slice(0, 256), own = header(SESSION_ID).trim()
    // The conversation hint is never forwarded upstream: it only seeds the hashed session id.
    const session = SESSION_PLAIN.test(own) ? own : hint ? uuidOf(hint, key ?? '') : (fallbacks.get(uuidOf('', key ?? '')) ?? (() => { const id = randomUUID(); fallbacks.set(uuidOf('', key ?? ''), id); return id })())
    const headers = { accept: 'application/json', ...(draft.body ? { 'content-type': 'application/json' } : {}) }
    if (key) { headers.authorization = 'Bearer ' + token(key); if (url.pathname.startsWith('/provider/v1/')) headers['x-api-key'] = token(key) }
    else if (url.pathname !== '/provider/v1/models') fail('COMMANDCODE_API_KEY_REQUIRED')
    if (key && (url.pathname.startsWith('/provider/v1/') || url.pathname === '/v1/generate')) headers[SESSION_ID] = session
    if (draft.method === 'POST') { if (configuration.zdr === true || process.env.CMD_ZDR === '1') headers['x-cmd-zdr'] = '1'; if (url.pathname === '/provider/v1/messages') headers['anthropic-version'] = '2023-06-01'; if (['/v1/generate', '/provider/v1/systemone'].includes(url.pathname)) Object.assign(headers, { 'user-agent': 'cli', 'x-command-code-version': '1.96.1', 'x-cli-environment': 'production', 'x-cli-surface': 'cli', 'x-project-slug': 'ofm', 'x-taste-learning': 'false', 'x-session-id': session }) }
    return { ...draft, headers }
  }
  async function* execute(request, context) {
    if (!same(request.accountRef, context.accountRef)) fail('COMMANDCODE_ACCOUNT_SCOPE_MISMATCH'); open(context.signal)
    let sequence = 0, stream, sent = false; const controller = new AbortController(), abort = () => controller.abort(); context.signal?.addEventListener('abort', abort, { once: true }); controllers.add(controller)
    try {
      const info = await snapshot({ accountRef: request.accountRef }, context), id = String(request.modelId ?? '').replace(new RegExp('^' + PROVIDER + '/'), ''), model = info.models.find(row => row.upstreamId === id)
      if (!model) fail('COMMANDCODE_MODEL_UNAVAILABLE', 403)
      yield { requestId: request.requestId, sequence: sequence++, type: 'start', payload: { providerId: PROVIDER, modelId: request.modelId } }
      const key = bindingKey(context); let go = info.plan === 'Go', retryReasoning = replay.has(id), diagnostics, tokens = {}
      for (let attempt = 0; attempt < 3; attempt++) {
        const metadata = { ...model.extensions, wire: model.wire, commandcodePlan: go ? 'Go' : info.plan, reasoningReplay: retryReasoning, environment: process.platform }, plan = prepareRequest({ ...request, extensions: { ...request.extensions, ofmCredentialRef: context.credentialRef, ofmModelMetadata: metadata } }, context)
        if (request.kind === 'decision') { const output = await context.transport.requestJson(plan, { signal: controller.signal, retry: { maxAttempts: 1 }, timeoutMs: request.timeoutMs ?? 120000 }); if (!output || typeof output !== 'object' || !Object.hasOwn(output, 'answers')) fail('COMMANDCODE_DECISION_RESPONSE_INVALID'); yield { requestId: request.requestId, sequence: sequence++, type: 'finish', reason: 'stop', result: { requestId: request.requestId, accountRef: clone(request.accountRef), kind: 'decision', output } }; return }
        try {
          if (typeof context.transport?.requestStream !== 'function') fail('COMMANDCODE_PRIVATE_STREAM_PORT_REQUIRED')
          diagnostics = undefined
          stream = await context.transport.requestStream(plan, { signal: controller.signal, retry: { maxAttempts: 1 }, timeoutMs: request.timeoutMs ?? 600000, maxRequestBytes: 64 * 1024 * 1024, trustedHttpFailure: { endpointId: 'commandcode.request', allowText: true, classify: value => { diagnostics = value; return errorOf(value.status, value.diagnostic) } } })
          let terminal
          for await (const event of pieces(stream.body, plan.responseProtocol, controller.signal)) { open(controller.signal); if (event.type === 'tokens') tokens = { ...tokens, ...event.tokens }; else if (event.type === 'finish') terminal = event; else { sent = true; yield { requestId: request.requestId, sequence: sequence++, ...event } } }
          await stream.completion
          if (Object.keys(tokens).length) yield { requestId: request.requestId, sequence: sequence++, type: 'usage', usage: tokenUsage(request.accountRef, tokens, clock()) }
          yield { requestId: request.requestId, sequence: sequence++, ...terminal }; return
        } catch (error) {
          await stream?.cancel(); stream = undefined; open(controller.signal)
          const text = typeof diagnostics?.diagnostic === 'string' ? diagnostics.diagnostic : JSON.stringify(diagnostics?.diagnostic ?? {})
          if (!sent && attempt < 2 && request.kind === 'chat' && !go && /Go plan doesn.t include API access/i.test(text)) { go = true; overrides.set(key, 'Go'); caches.delete(key); continue }
          if (!sent && attempt < 2 && request.kind === 'chat' && !retryReasoning && diagnostics?.status === 400 && /reasoning_content.{0,80}(?:missing|required)|(?:missing|required).{0,80}reasoning_content/i.test(text)) { retryReasoning = true; replay.add(id); continue }
          if ([401, 403].includes(diagnostics?.status)) { try { await jsonRequest('whoami', context) } catch (who) { if ([401, 403].includes(who.status)) fail('COMMANDCODE_AUTH_REJECTED', 401) } }
          if (diagnostics) throw Object.assign(new Error('COMMANDCODE_REQUEST_FAILED'), { failure: errorOf(diagnostics.status, diagnostics.diagnostic) }); throw error
        }
      }
    } catch (error) {
      if (!sequence) yield { requestId: request.requestId, sequence: sequence++, type: 'start', payload: { providerId: PROVIDER } }
      if (controller.signal.aborted || context.signal?.aborted) yield { requestId: request.requestId, sequence: sequence++, type: 'cancelled', reason: 'COMMANDCODE_CANCELLED' }
      else { const code = /^[A-Z][A-Z0-9_]{1,100}$/.test(error.code ?? '') ? error.code : 'COMMANDCODE_REQUEST_FAILED'; yield { requestId: request.requestId, sequence: sequence++, type: 'error', error: error.failure ?? { code, message: code, stage: 'request', retryable: error.retryable === true, ...(error.status ? { details: { status: error.status } } : {}) } } }
    } finally { await stream?.cancel(); controllers.delete(controller); context.signal?.removeEventListener('abort', abort) }
  }
  const operations = { kinds: ['decision'], adapter: { async create(request, context) {
    if (request.kind !== 'decision') fail('COMMANDCODE_OPERATION_UNAVAILABLE')
    let result
    for await (const event of execute(request, context)) {
      if (event.type === 'error') throw Object.assign(new Error(event.error.code), { code: event.error.code })
      if (event.type === 'cancelled') fail('CANCELLED')
      if (event.type === 'finish') result = event.result
    }
    if (!result || result.requestId !== request.requestId || result.kind !== 'decision' || !same(result.accountRef, context.accountRef)) fail('COMMANDCODE_DECISION_RESPONSE_INVALID')
    return { state: 'succeeded', output: result.output }
  } } }
  return { adapter, requestProfiles, operations, credentialBindings: [], signers: { 'commandcode-key': signer }, services: { execute, read: { methods: { 'models.list': async (input, context) => (await snapshot(input, context)).models, 'models.refresh': async (input, context) => (await snapshot(input, context, true)).models, 'usage.read': usage } } }, async close() { closed = true; for (const controller of controllers) controller.abort(); controllers.clear(); caches.clear(); flights.clear(); overrides.clear(); replay.clear() } }
}
