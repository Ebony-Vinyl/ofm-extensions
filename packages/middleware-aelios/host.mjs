import { createHash } from 'node:crypto'
import { VERSION, OPEN, fail, record, optionsOf, protocolOf, identitiesOf, modelMatches, requestOf, patchOf, slimReply, hasSecret, lastUserText, humanTurn, serverState, isMemoryReview, appendPatch, spoken, completed } from './protocol.mjs'
const hash = value => createHash('sha256').update(JSON.stringify(value)).digest('hex')
export function createAeliosHostServices({ configuration = {}, settings, packageSecrets, adapters, approvedOrigins = [], clock = () => Date.now() } = {}) {
  let live = optionsOf(configuration, approvedOrigins), endpoint = live.serverUrl, revision = 0, epoch = 0, rebindRequired = false, saveTail = Promise.resolve()
  const admissions = new Map(), identities = new Map(), backoff = new Map(), reports = new Map(), attempts = new Set(), controllers = new Set(), requestProfiles = {}
  const report = (ctx, state) => { reports.set(hash([ctx.agent, ctx.origin, ctx.sessionId]), { state, at: clock() }); while (reports.size > 64) reports.delete(reports.keys().next().value) }
  const reset = () => { epoch++; for (const controller of controllers) controller.abort(); admissions.clear(); identities.clear(); backoff.clear(); attempts.clear() }
  const profiles = () => {
    for (const key of Object.keys(requestProfiles)) delete requestProfiles[key]
    if (!endpoint) return
    const url = new URL(endpoint), base = url.pathname.replace(/\/$/, '')
    for (const [name, method] of [['identities', 'GET'], ['recall', 'POST'], ['record', 'POST']]) requestProfiles[`aelios.${name}`] = { origin: url.origin, path: base + '/v1/hook/' + name, method, signerId: 'aelios-auth' }
  }
  profiles()
  const withKey = async operation => {
    if (typeof packageSecrets?.withValue !== 'function') fail('AELIOS_SECRETS_PORT_UNAVAILABLE')
    return packageSecrets.withValue('apiKey', raw => {
      let saved; try { const value = record(raw) ? raw.value : raw; saved = value ? JSON.parse(value) : null } catch { fail('AELIOS_KEY_BINDING_REQUIRED') }
      const key = saved?.endpoint === endpoint && typeof saved.key === 'string' ? saved.key : ''
      if (key && /[\s\u0000-\u001f\u007f]/.test(key)) fail('AELIOS_KEY_INVALID')
      return operation(key)
    })
  }
  const call = async (name, body, key, signal, timeoutMs = live.requestTimeoutMs, expectedEpoch = epoch) => {
    if (expectedEpoch !== epoch || rebindRequired || !endpoint) fail('AELIOS_REBIND_REQUIRED')
    if (!key) fail('AELIOS_UNAUTHORIZED')
    if (typeof adapters?.http?.json !== 'function') fail('AELIOS_TRANSPORT_PORT_UNAVAILABLE')
    if (typeof adapters?.errors?.map !== 'function') fail('AELIOS_ERROR_ADAPTER_UNAVAILABLE')
    if (body && Buffer.byteLength(JSON.stringify(body)) > 2 * 1024 * 1024) fail('AELIOS_REQUEST_TOO_LARGE')
    const controller = new AbortController(), abort = () => controller.abort(); controllers.add(controller)
    signal?.addEventListener('abort', abort, { once: true }); if (signal?.aborted) abort()
    try {
      const profile = requestProfiles[`aelios.${name}`]
      if (!profile) fail('AELIOS_ENDPOINT_PROFILE_UNAVAILABLE')
      const draft = { method: profile.method, url: `${profile.origin}${profile.path}`, ...(body === undefined ? {} : { body: JSON.stringify(body) }) }
      const signed = signer(draft, { credential: { secrets: { apiKey: key } } })
      let response
      try {
        response = await adapters.http.json(signed.url, {
          method: signed.method,
          headers: signed.headers,
          ...(signed.body === undefined ? {} : { body: signed.body }),
          signal: controller.signal,
          timeoutMs,
          maxResponseBytes: 256 * 1024,
        })
      } catch (error) { throw adapters.errors.map(error) }
      if (controller.signal.aborted || epoch !== expectedEpoch) fail('CANCELLED')
      if (!response || !Number.isInteger(response.status) || response.status < 200 || response.status >= 300 || !Object.hasOwn(response, 'body')) fail('AELIOS_RESPONSE_INVALID')
      if (Buffer.byteLength(JSON.stringify(response.body) ?? '') > 256 * 1024) fail('AELIOS_RESPONSE_TOO_LARGE')
      return response.body
    } finally { controllers.delete(controller); signal?.removeEventListener('abort', abort) }
  }
  const allowed = ctx => ctx.hostDerived === true && (['local', 'ofm-key'].includes(ctx.origin) || live.allowRemote && ['remote', 'gateway-key'].includes(ctx.origin)) && (!live.agents.length || live.agents.includes(ctx.agent))
  const identityList = async (key, ctx, currentEpoch, fresh = false) => {
    const scope = hash([endpoint, key]), cached = identities.get(scope)
    if (!fresh && cached && cached.until > clock()) return cached.value
    const value = identitiesOf(await call('identities', undefined, key, ctx.signal, live.requestTimeoutMs, currentEpoch))
    identities.set(scope, { value, until: clock() + 60000 }); while (identities.size > 16) identities.delete(identities.keys().next().value)
    return value
  }
  const turnKey = (body, protocol, ctx) => hash([epoch, ctx.agent ?? '', ctx.origin, ctx.sessionId ?? '', protocol, body.model ?? '', requestOf(body, protocol, ctx)])
  async function recall(event, ctx) {
    const payload = structuredClone(event.payload), body = payload?.request ?? payload?.body ?? payload, protocol = protocolOf(ctx.protocol)
    if ((!live.recall && !live.record) || !allowed(ctx) || rebindRequired || !endpoint || !protocol || !record(body)) { report(ctx, 'skipped'); return { payload } }
    const slimmed = requestOf(body, protocol, ctx), text = lastUserText(slimmed, protocol), key = turnKey(body, protocol, ctx), currentEpoch = epoch
    if (serverState(body, protocol) || isMemoryReview(text) || hasSecret(text) || text.includes(OPEN)) { report(ctx, 'skipped'); return { payload } }
    const model = typeof body.model === 'string' ? body.model : '', route = live.routes.find(row => (!row.agents || row.agents.includes(ctx.agent)) && (!row.models || row.models.some(pattern => modelMatches(pattern, model))))
    const identity = route?.identity ?? live.identity
    if (live.routes.length && !route && !identity) { report(ctx, 'unbound'); return { payload } }
    return withKey(async apiKey => {
      if (!apiKey) { report(ctx, 'unauthorized'); return { payload } }
      const list = await identityList(apiKey, ctx, currentEpoch), selected = list.find(row => (!identity || identity === row.slug) && row.mainModels.some(pattern => modelMatches(pattern, model)))
      if (!selected) { admissions.delete(key); report(ctx, 'unbound'); return { payload } }
      const original = { protocol, model, ...(ctx.agent ? { agent: ctx.agent } : {}), ...(ctx.sessionId ? { session: ctx.sessionId } : {}), identity: selected.slug, body: slimmed }
      if (Buffer.byteLength(JSON.stringify(original)) > 2 * 1024 * 1024) fail('AELIOS_REQUEST_TOO_LARGE')
      const scope = hash([endpoint, apiKey, selected.slug]), state = { original, epoch: currentEpoch, keyHash: hash(apiKey), at: clock() }
      admissions.set(key, state); while (admissions.size > 128) admissions.delete(admissions.keys().next().value)
      if (!live.recall || !humanTurn(slimmed, protocol)) { report(ctx, 'skipped'); return { payload } }
      if ((backoff.get(scope) ?? 0) > clock()) { report(ctx, 'backoff'); return { payload } }
      try {
        const result = await call('recall', { ...original, record: live.record }, apiKey, ctx.signal, live.requestTimeoutMs, currentEpoch)
        const states = { off: 'unbound', skipped: 'skipped', stateful: 'skipped', unavailable: 'unavailable', empty: 'empty' }
        if (states[result?.memory]) { report(ctx, states[result.memory]); return { payload } }
        if (result?.memory !== 'injected' || typeof result.patch !== 'string') fail('AELIOS_RECALL_INVALID')
        const patch = patchOf(result.patch, live.maxBytes)
        report(ctx, patch && appendPatch(body, protocol, patch) ? 'ready' : 'empty'); return { payload }
      } catch (error) { if (!ctx.signal?.aborted && currentEpoch === epoch) backoff.set(scope, clock() + live.recallBackoffMs); throw error }
    })
  }
  async function capture(event, ctx) {
    const payload = event.payload, body = payload?.request, reply = payload?.response, protocol = protocolOf(ctx.protocol)
    if (!live.record || !allowed(ctx) || ctx.success !== true || !protocol || !record(body) || !completed(reply, protocol) || rebindRequired) { report(ctx, 'skipped'); return { payload } }
    const key = turnKey(body, protocol, ctx), state = admissions.get(key)
    if (!state || state.epoch !== epoch || clock() - state.at > 300000 || attempts.has(key)) { report(ctx, 'skipped'); return { payload } }
    const clean = slimReply(reply, protocol)
    if (!clean || hasSecret(spoken(clean))) { report(ctx, 'skipped'); return { payload } }
    await withKey(async apiKey => {
      if (state.keyHash !== hash(apiKey)) fail('AELIOS_KEY_CHANGED')
      attempts.add(key); while (attempts.size > 256) attempts.delete(attempts.values().next().value)
      const result = await call('record', { ...state.original, reply: clean, success: true, ...(typeof reply.model === 'string' ? { upstream_model: reply.model } : {}) }, apiKey, ctx.signal, 10000, state.epoch)
      report(ctx, result?.recorded === true ? 'recorded' : 'skipped')
    })
    return { payload }
  }
  async function handle(event, ctx = {}) {
    if (ctx.signal?.aborted) fail('CANCELLED')
    if (!record(event) || !['messages', 'response'].includes(event.type)) fail('AELIOS_HOOK_INVALID')
    try { return event.type === 'messages' ? await recall(event, ctx) : await capture(event, ctx) }
    catch { if (ctx.signal?.aborted) fail('CANCELLED'); report(ctx, 'unavailable'); return { payload: event.payload } }
  }
  async function rpc({ pageId, method, input = {} }, ctx = {}) {
    if (ctx.owner !== true || pageId !== 'settings') fail('AELIOS_PAGE_SCOPE_DENIED')
    if (ctx.signal?.aborted) fail('CANCELLED')
    if (method === 'settings.load') return { revision, options: structuredClone(live), rebindRequired, approvedOrigins: [...approvedOrigins], keyConfigured: await withKey(key => !!key), reports: [...reports.values()].slice(-10) }
    if (method === 'settings.save') {
      const previous = saveTail; let release; saveTail = new Promise(resolve => { release = resolve }); await previous
      try {
        if (!record(input) || Object.keys(input).some(key => !['expectedRevision', 'options', 'apiKey', 'clearKey'].includes(key))) fail('AELIOS_SETTINGS_INVALID')
        const next = optionsOf(input.options, approvedOrigins); let secret
        if (input.apiKey !== undefined || input.clearKey === true) {
          if (typeof packageSecrets?.set !== 'function') fail('AELIOS_SECRETS_PORT_UNAVAILABLE')
          const key = input.clearKey === true ? '' : typeof input.apiKey === 'string' ? input.apiKey.replace(/^Bearer\s+/i, '').trim() : fail('AELIOS_KEY_INVALID')
          if (key && (!next.serverUrl || key.length > 8192 || /[\s\u0000-\u001f\u007f]/.test(key))) fail('AELIOS_KEY_INVALID')
          secret = key ? JSON.stringify({ endpoint: next.serverUrl, key }) : null
        }
        if (typeof settings?.compareAndSwap !== 'function') fail('AELIOS_SETTINGS_PORT_UNAVAILABLE')
        const saved = await settings.compareAndSwap(input.expectedRevision, next); revision = saved.revision
        reset(); rebindRequired = next.serverUrl !== endpoint; live = { ...next, ...(rebindRequired ? { recall: false, record: false } : {}) }
        if (secret !== undefined) await packageSecrets.set('apiKey', secret)
        return { saved: true, revision, rebindRequired }
      } finally { release() }
    }
    if (method === 'connection.test') {
      try { const list = await withKey(key => identityList(key, ctx, epoch, true)); return { ok: true, identities: list } }
      catch { if (ctx.signal?.aborted) fail('CANCELLED'); return { ok: false, code: rebindRequired ? 'AELIOS_REBIND_REQUIRED' : 'AELIOS_CONNECTION_UNAVAILABLE' } }
    }
    fail('AELIOS_PAGE_METHOD_DENIED')
  }
  const signer = (draft, { credential }) => {
    const url = new URL(draft.url)
    if (!Object.values(requestProfiles).some(profile => profile.origin === url.origin && profile.path === url.pathname && profile.method === draft.method) || url.search || url.hash) fail('AELIOS_SIGNER_SCOPE_DENIED')
    const key = credential?.secrets?.apiKey
    if (typeof key !== 'string' || !key || /[\s\u0000-\u001f\u007f]/.test(key)) fail('AELIOS_KEY_INVALID')
    return { ...draft, headers: { accept: 'application/json', 'user-agent': `ofm-aelios/${VERSION}`, authorization: 'Bearer ' + key, ...(draft.body ? { 'content-type': 'application/json' } : {}) } }
  }
  return { requestProfiles, signers: { 'aelios-auth': signer }, services: { hooks: { handle }, pages: { rpc } }, async initialize() {
    if (typeof settings?.read === 'function') { const saved = await settings.read(); if (!Number.isSafeInteger(saved?.revision) || saved.revision < 0) fail('AELIOS_SETTINGS_INVALID'); revision = saved.revision; if (saved.value != null) live = optionsOf(saved.value, approvedOrigins) }
    endpoint = live.serverUrl; rebindRequired = false; profiles(); reset()
  }, async close() { reset(); reports.clear() } }
}
