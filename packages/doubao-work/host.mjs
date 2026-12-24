import { ID, HOST_CONTRACT, descriptor, FALLBACK, copy, record, safe, exact, accountKey, fail, aborted, catalogRows, modelTable, findModel, selectEffort, modelsFromTable, prepareRequest, responseEvents, usageFromQuota, performCheckin, errorOf } from './protocol.mjs'

/** Desktop effects are a reviewed host capability, not scripts evaluated by the worker.
 * invoke(command, input, {accountRef, signal, launch, isolatedProfile}) must bind
 * the account's desktopProfile in the private vault, validate the app target,
 * and operate only on that isolated profile. It must never attach to a default
 * user browser/profile. close() releases connections; it must not kill the app.
 */
function waitFor(operation, signal) {
  aborted(signal)
  return new Promise((resolve, reject) => {
    const abort = () => { signal?.removeEventListener('abort', abort); reject(Object.assign(Error('DOUBAO_CANCELLED'), { code: 'DOUBAO_CANCELLED' })) }
    signal?.addEventListener('abort', abort, { once: true })
    Promise.resolve(operation).then(resolve, reject).finally(() => signal?.removeEventListener('abort', abort))
    if (signal?.aborted) abort()
  })
}
function bounded(operation, ms) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(Object.assign(new Error('DOUBAO_TIMEOUT'), { code: 'DOUBAO_TIMEOUT' })), ms)
    Promise.resolve(operation).then(value => { clearTimeout(timer); resolve(value) }, error => { clearTimeout(timer); reject(error) })
  })
}
export function createDoubaoWorkHostServices({ configuration = {}, desktop, state, clock = Date.now } = {}) {
  safe(configuration)
  if (!record(configuration) || Object.keys(configuration).some(k => !['pollMs', 'idleMs', 'totalMs', 'catalogueTtlMs', 'settleMs', 'checkinTtlMs'].includes(k))) fail('DOUBAO_INVALID_CONFIGURATION')
  const settings = { pollMs: 150, idleMs: 180000, totalMs: 900000, catalogueTtlMs: 21600000, settleMs: 5000, checkinTtlMs: 60000, ...configuration }
  if (Object.entries(settings).some(([key, value]) => !Number.isSafeInteger(value) || value < (key === 'settleMs' ? 0 : 1) || value > (key === 'catalogueTtlMs' ? 86400000 : key === 'checkinTtlMs' ? 3600000 : key === 'settleMs' ? 600000 : 900000)) || typeof clock !== 'function') fail('DOUBAO_INVALID_CONFIGURATION')
  const cache = new Map(), checkinCache = new Map(), sessions = new Map(), controllers = new Set()
  let closed = false, queue = Promise.resolve(), closeJob
  function open(signal) { if (closed) fail('DOUBAO_CLOSED'); aborted(signal) }
  function scope(input, context) {
    open(context?.signal)
    if (!context || context.packageId !== ID || context.providerId !== ID || !/^[a-f0-9]{64}$/.test(context.artifactDigest ?? '') || !Number.isSafeInteger(context.expectedRevision) || context.expectedRevision < 1 || context.credentialRef?.revision !== context.expectedRevision || typeof context.credentialRef.id !== 'string' || accountKey(input.accountRef) !== accountKey(context.accountRef)) fail('DOUBAO_HOST_SCOPE')
    return JSON.stringify([accountKey(context.accountRef), context.expectedRevision])
  }
  function controller(signal) {
    open(signal)
    const ac = new AbortController(), abort = () => ac.abort()
    signal?.addEventListener('abort', abort, { once: true }); controllers.add(ac)
    return { signal: ac.signal, abort, release() { controllers.delete(ac); signal?.removeEventListener('abort', abort) } }
  }
  async function lock(signal) {
    const previous = queue
    let release
    queue = new Promise(resolve => { release = resolve })
    try { await previous; open(signal); return release } catch (e) { release(); throw e }
  }
  function pause(ms, signal) {
    return new Promise((resolve, reject) => {
      const abort = () => { clearTimeout(timer); signal?.removeEventListener('abort', abort); reject(Object.assign(Error('DOUBAO_CANCELLED'), { code: 'DOUBAO_CANCELLED' })) }
      const timer = setTimeout(() => { signal?.removeEventListener('abort', abort); resolve() }, ms)
      signal?.addEventListener('abort', abort, { once: true }); if (signal?.aborted) abort()
    })
  }
  async function invoke(command, input, context, launch = false) {
    open(context.signal)
    if (typeof desktop?.invoke !== 'function') fail('DOUBAO_DESKTOP_PORT_NOT_READY')
    safe(input)
    const result = await waitFor(desktop.invoke(command, copy(input), { accountRef: context.accountRef ? copy(context.accountRef) : null, transactionId: context.transactionId ?? null, isolatedProfile: true, launch, signal: context.signal }), context.signal)
    open(context.signal); if (result !== undefined) safe(result)
    return result
  }
  async function loadCache(key) {
    if (cache.has(key)) return cache.get(key)
    let old = null
    if (state !== undefined) {
      if (typeof state.read !== 'function' || typeof state.write !== 'function') fail('DOUBAO_STATE_PORT_NOT_READY')
      old = await state.read(`models:${key}`); open()
      if (old !== null) safe(old)
    }
    // Old menu caches keep real work models, not the historical chat-only rows.
    const rows = Array.isArray(old?.rows) ? old.rows.filter(r => !['快速', '专家'].includes(r.label)) : null
    const result = { table: modelTable(rows?.length ? rows : FALLBACK), at: old?.version === 3 && Number.isFinite(old.at) ? old.at : 0, triedAt: null, missAt: null }
    if (cache.size >= 128) cache.delete(cache.keys().next().value)
    cache.set(key, result); return result
  }
  async function discover(entry, key, context, launch) {
    const raw = await invoke('catalog', { mode: 'office', prefer: 'brief-list', fallback: 'new-work-task-menu', botId: '7338286299411103781' }, context, launch)
    const rows = catalogRows(raw)
    if (!rows?.length) fail('DOUBAO_CATALOG_UNAVAILABLE')
    entry.table = modelTable(rows, entry.table); entry.at = clock()
    if (state) await state.write(`models:${key}`, { version: 3, at: entry.at, rows: Object.values(entry.table).map(m => copy(m)) })
    open(context.signal); return entry.table
  }
  function authContext(raw) {
    open(raw?.signal)
    if (!raw || raw.method?.id !== 'desktop-login' || typeof raw.transactionId !== 'string' || !raw.transactionId || typeof raw.nonce !== 'string' || raw.nonce.length < 16) fail('DOUBAO_AUTH_CONTEXT')
    exact(raw.input ?? {}, [])
  }
  async function finishLogin(context, session) {
    if (clock() >= session.expiresAt) { sessions.delete(context.transactionId); session.job.abort(); session.job.release(); fail('DOUBAO_LOGIN_TIMEOUT') }
    const status = await invoke('state', {}, { ...context, signal: session.job.signal }, true)
    if (!status?.signedIn || typeof status.name !== 'string' || !status.name.trim()) return { state: 'waiting', privateState: { transactionId: context.transactionId, nonce: context.nonce }, presentation: { message: '请在独立豆包工作窗口完成登录后继续。' } }
    try { await invoke('catalog', { mode: 'office', prefer: 'brief-list', fallback: 'new-work-task-menu', botId: '7338286299411103781' }, { ...context, signal: session.job.signal }, true) } catch (e) { if (session.job.signal.aborted) throw e }
    sessions.delete(context.transactionId); session.job.release()
    return { state: 'completed', credential: { secrets: { desktopProfile: session.profile, desktopApp: session.app, displayName: status.name.trim().slice(0, 128) } } }
  }
  const adapter = {
    async begin(raw) {
      authContext(raw)
      if (sessions.has(raw.transactionId)) fail('DOUBAO_AUTH_TRANSACTION_EXISTS')
      const job = controller(raw.signal), release = await lock(job.signal)
      try {
        const selected = await invoke('open', { isolatedProfile: true, preferApp: 'doubaowork', preserveExistingDoubaoProfile: true, timeoutMs: 45000 }, { ...raw, signal: job.signal }, true)
        if (!['win32', 'darwin'].includes(selected?.platform)) fail('DOUBAO_PLATFORM_UNSUPPORTED')
        if (typeof selected.profileId !== 'string' || !/^[A-Za-z0-9._:-]{1,128}$/.test(selected.profileId)) fail('DOUBAO_PROFILE_INVALID')
        const session = { job, nonce: raw.nonce, profile: selected.profileId, app: selected.app === 'doubao' ? 'doubao' : 'doubaowork', expiresAt: clock() + 300000 }
        sessions.set(raw.transactionId, session)
        return await finishLogin(raw, session)
      } catch (e) { sessions.delete(raw.transactionId); job.abort(); job.release(); throw e }
      finally { release() }
    },
    async step(raw) {
      authContext(raw)
      const session = sessions.get(raw.transactionId)
      if (!session || raw.privateState?.transactionId !== raw.transactionId || raw.privateState?.nonce !== raw.nonce || session.nonce !== raw.nonce) fail('DOUBAO_AUTH_TRANSACTION_MISMATCH')
      const release = await lock(raw.signal)
      try { return await finishLogin(raw, session) } finally { release() }
    },
    async cancel(raw) {
      const session = sessions.get(raw?.transactionId)
      if (!session) return
      if (session.nonce !== raw.nonce) fail('DOUBAO_AUTH_TRANSACTION_MISMATCH')
      sessions.delete(raw.transactionId); session.job.abort(); session.job.release()
    },
    async refresh(raw) {
      open(raw?.signal); accountKey(raw?.accountRef)
      const secrets = raw.credential?.secrets
      if (!record(secrets) || typeof secrets.desktopProfile !== 'string') fail('DOUBAO_REAUTH_REQUIRED')
      const status = await invoke('state', {}, raw, false)
      if (!status?.signedIn) fail('DOUBAO_SIGNED_OUT', { signIn: 'expired', status: 401 })
      return { secrets: copy(secrets) }
    },
  }
  const read = {
    async 'models.list'(input, context) {
      exact(input, ['accountRef'], ['accountRef']); const key = scope(input, context)
      const job = controller(context.signal), release = await lock(job.signal)
      try {
        const entry = await loadCache(key)
        if (!entry.at && (entry.triedAt === null || clock() - entry.triedAt >= 60000)) {
          entry.triedAt = clock()
          try { await discover(entry, key, { ...context, signal: job.signal }, false) } catch (e) { if (job.signal.aborted || e.code === 'DOUBAO_UNSAFE_PAYLOAD') throw e }
        }
        return modelsFromTable(entry.table, context.accountRef, entry.at || null, !entry.at)
      } finally { release(); job.release() }
    },
    async 'models.refresh'(input, context) {
      const key = scope(input, context), entry = await loadCache(key)
      entry.at = 0; entry.triedAt = null
      return read['models.list'](input, context)
    },
    async 'usage.read'(input, context) {
      exact(input, ['accountRef'], ['accountRef']); scope(input, context)
      const job = controller(context.signal), release = await lock(job.signal)
      try {
        let raw
        try { raw = await invoke('quota', { path: '/alice/commerce/sale/subscription/quota/summary/', body: { product_line: 'membership' }, ownQuery: true, fallbackBarePath: true }, { ...context, signal: job.signal }, false) }
        catch (e) { if (job.signal.aborted || e.code === 'DOUBAO_UNSAFE_PAYLOAD') throw e; raw = {} }
        return usageFromQuota(raw, context.accountRef, clock())
      } finally { release(); job.release() }
    },
  }
  async function* execute(request, context) {
    scope(request, context); const prepared = prepareRequest(request, context), job = controller(context.signal)
    let release, sequence = 0, replyFinished = false
    try {
      release = await lock(job.signal)
      const local = { ...context, signal: job.signal }, key = scope(request, context), entry = await loadCache(key)
      await invoke('open', { isolatedProfile: true, preferApp: 'doubaowork', preserveExistingDoubaoProfile: true, timeoutMs: 45000 }, local, true)
      const status = await invoke('state', {}, local, true)
      if (!status?.signedIn) fail('DOUBAO_SIGNED_OUT', { status: 401, signIn: 'expired' })
      async function step(command, input = {}) {
        const result = await invoke(command, input, local, true)
        if (result?.ok !== true) fail(command === 'cloud' ? 'DOUBAO_CLOUD_REQUIRED' : 'DOUBAO_UI_FAILED')
        return result
      }
      await step('new-task')
      await step('cloud', { mode: 'cloud' })
      if (!entry.at || clock() - entry.at >= settings.catalogueTtlMs) { try { await discover(entry, key, local, true) } catch (e) { if (job.signal.aborted || e.code === 'DOUBAO_UNSAFE_PAYLOAD') throw e } }
      let model = findModel(entry.table, prepared.body.model)
      if (!model && (entry.missAt === null || clock() - entry.missAt >= 60000)) {
        entry.missAt = clock(); try { await discover(entry, key, local, true) } catch (e) { if (job.signal.aborted || e.code === 'DOUBAO_UNSAFE_PAYLOAD') throw e }
        model = findModel(entry.table, prepared.body.model)
      }
      if (!model) fail('DOUBAO_MODEL_NOT_FOUND', { status: 404 })
      if (model.upgrade) fail('DOUBAO_UPGRADE', { status: 403 })
      let picked = await invoke('model', { label: model.label, key: model.key }, local, true)
      if (picked?.missing) {
        await step('reload', { timeoutMs: 30000 }); await step('new-task'); await step('cloud', { mode: 'cloud' })
        picked = await invoke('model', { label: model.label, key: model.key }, local, true)
      }
      if (picked?.upgrade) fail('DOUBAO_UPGRADE', { status: 403 })
      if (picked?.missing || picked?.ok !== true) fail('DOUBAO_MODEL_SELECTION_FAILED')
      const level = selectEffort(prepared.body.effort, model.efforts) || (model.efforts.includes(model.effort) ? model.effort : '')
      if (level) await step('effort', { level })
      await step('prompt', { text: prepared.body.prompt, paragraphs: prepared.body.prompt.split('\n') })
      const sent = await invoke('send', {}, local, true)
      if (sent?.ok !== true) await step('enter')
      yield { requestId: request.requestId, sequence: sequence++, type: 'start', payload: { providerId: ID, modelId: model.id } }
      async function* snapshots() {
        const started = clock(); let changed = started, previous = null
        while (true) {
          open(job.signal)
          const snapshot = await invoke('read', {}, local, true)
          if (snapshot?.reply) {
            const signature = JSON.stringify([snapshot.text, snapshot.reasoning])
            if (signature !== previous) { previous = signature; changed = clock(); yield snapshot }
            else if (snapshot.finished) yield snapshot
            if (snapshot.finished) { replyFinished = true; return }
          } else if (clock() - started > 120000) fail('DOUBAO_REPLY_TIMEOUT', { status: 504 })
          if (clock() - changed > settings.idleMs || clock() - started > settings.totalMs) fail('DOUBAO_REPLY_TIMEOUT', { status: 504 })
          await pause(settings.pollMs, job.signal)
        }
      }
      for await (const event of responseEvents(snapshots(), { requestId: request.requestId, accountRef: context.accountRef, prompt: prepared.body.prompt, signal: job.signal, now: clock, settleMs: settings.settleMs, tools: prepared.body.tools, toolChoice: prepared.body.toolChoice })) yield { ...event, sequence: sequence++ }
    } catch (error) {
      if (job.signal.aborted || error.code === 'DOUBAO_CANCELLED') yield { requestId: request.requestId, sequence: sequence++, type: 'cancelled', reason: 'DOUBAO_CANCELLED' }
      else yield { requestId: request.requestId, sequence: sequence++, type: 'error', error: errorOf(error) }
    } finally {
      if (!replyFinished) { try { await bounded(invoke('stop', {}, { ...context, signal: undefined }, true), 5000) } catch {} }
      job.abort(); job.release(); release?.()
    }
  }
  const actions = {
    async invoke(input, context) {
      exact(input, ['requestId', 'accountRef', 'actionId', 'input', 'idempotencyKey'], ['requestId', 'accountRef', 'actionId', 'input', 'idempotencyKey']); exact(input.input, []); const key = scope(input, context)
      if (input.actionId !== 'checkin' || !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(input.requestId) || !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(input.idempotencyKey)) fail('DOUBAO_INVALID_ACTION')
      const cached = checkinCache.get(key)
      if (cached && clock() - cached.at < settings.checkinTtlMs) return { ...copy(cached.receipt), requestId: input.requestId, idempotencyKey: input.idempotencyKey }
      const job = controller(context.signal), release = await lock(job.signal)
      try {
        const again = checkinCache.get(key)
        if (again && clock() - again.at < settings.checkinTtlMs) return { ...copy(again.receipt), requestId: input.requestId, idempotencyKey: input.idempotencyKey }
        const local = { ...context, signal: job.signal }, complete = await invoke('own-query', { waitMs: 15000 }, local, false)
        const call = (endpoint, body) => bounded(invoke('campaign', { endpoint, body, ownQuery: true }, local, false), endpoint === 'report' ? 2000 : 15000)
        const result = await performCheckin(call, { complete: complete === true })
        const receipt = { requestId: input.requestId, accountRef: copy(context.accountRef), actionId: 'checkin', input: {}, idempotencyKey: input.idempotencyKey, state: result.outcome === 'failed' ? 'failed' : 'succeeded', result, ...(result.outcome === 'failed' ? { error: { code: 'DOUBAO_CHECKIN_FAILED', message: 'DOUBAO_CHECKIN_FAILED', stage: 'checkin', retryable: true } } : {}) }
        if (['claimed', 'done'].includes(result.outcome)) { checkinCache.set(key, { at: clock(), receipt: copy(receipt) }); while (checkinCache.size > 128) checkinCache.delete(checkinCache.keys().next().value) }
        return receipt
      } finally { release(); job.release() }
    },
  }
  return { contract: HOST_CONTRACT, adapter, requestProfiles: {}, credentialBindings: [], providerDescriptor: copy(descriptor), services: { execute, read: { methods: read }, actions }, integrationStatus: { production: 'NOT_CONNECTED', realUpstream: 'NOT_RUN', desktop: typeof desktop?.invoke === 'function' ? 'PORT_INJECTED_NOT_VERIFIED' : 'NOT_READY', cachePersistence: state ? 'PORT_INJECTED' : 'MEMORY_ONLY' },
    close() { if (!closeJob) { closed = true; for (const ac of controllers) ac.abort(); controllers.clear(); for (const s of sessions.values()) s.job.release(); sessions.clear(); cache.clear(); checkinCache.clear(); closeJob = Promise.resolve().then(() => desktop?.close?.()) }; return closeJob },
  }
}
