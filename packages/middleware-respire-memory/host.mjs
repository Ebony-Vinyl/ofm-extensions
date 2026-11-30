import { createHash, randomUUID } from 'node:crypto'
import { archiveTurn } from './archive.mjs'
import { readDiary } from './memory-tools.mjs'
import { WORKER_MARKER } from './policy.mjs'
import { VERSION, DEFAULTS, fail, record, bytes, validId, optionsOf, protocolOf, turnsOf, cleanText, cleanRequest, containsSecret, hasSecret, blockOf, captureConversation, SKIP_PREFIX, STORE_PREFIX } from './protocol.mjs'
const hash = value => createHash('sha256').update(JSON.stringify(value)).digest('hex')
const DEFAULT_ORIGINS = ['http://127.0.0.1:15169', 'http://[::1]:15169']
const READ = new Set(['status', 'recall', 'show', 'chain', 'prompt', 'tree', 'taxonomy', 'agent-config', 'query-log', 'diary-search', 'diary-fragment'])
const WRITE = new Set(['remember', 'update'])
export function createRespireMemoryHostServices({ configuration = {}, settings, packageSecrets, adapters, approvedOrigins = DEFAULT_ORIGINS, clock = () => Date.now(), randomId = randomUUID } = {}) {
  let live = optionsOf(configuration, approvedOrigins), revision = 0, epoch = 0, bound = [live.runtimeUrl, live.generationBaseUrl], rebindRequired = false, tail = Promise.resolve(), captureTail = Promise.resolve(), closed = false
  let journal = {}, contexts = {}, backups = {}
  const admissions = new Map(), reports = new Map(), controllers = new Set(), requestProfiles = {}, jobs = new Set()
  const report = (ctx, state) => { reports.set(hash([ctx.origin, ctx.agent, ctx.sessionId]), { state, at: clock() }); while (reports.size > 64) reports.delete(reports.keys().next().value) }
  const serial = async operation => { const before = tail; let release; tail = new Promise(resolve => { release = resolve }); await before; try { return await operation() } finally { release() } }
  const serializeCapture = async operation => { const before = captureTail; let release; captureTail = new Promise(resolve => { release = resolve }); await before; try { return await operation() } finally { release() } }
  const withSlot = async (name, operation) => {
    if (typeof packageSecrets?.withValue !== 'function') fail('RESPIRE_SECRETS_PORT_UNAVAILABLE')
    return packageSecrets.withValue(name, raw => operation(record(raw) ? raw.value : raw))
  }
  const writeSlot = async (name, value) => {
    if (typeof packageSecrets?.set !== 'function') fail('RESPIRE_SECRETS_PORT_UNAVAILABLE')
    const text = JSON.stringify(value)
    if (text.length > 60000 || bytes(text) > 60000) fail('RESPIRE_PRIVATE_STATE_FULL')
    await packageSecrets.set(name, text)
  }
  const loadSlot = name => withSlot(name, value => {
    if (value == null) return {}
    let parsed; try { parsed = JSON.parse(value) } catch { fail('RESPIRE_PRIVATE_STATE_INVALID') }
    if (!record(parsed) || Object.keys(parsed).some(key => !/^[a-f\d]{64}$/.test(key)) || bytes(value) > 60000) fail('RESPIRE_PRIVATE_STATE_INVALID')
    return parsed
  })
  const prune = () => {
    for (const [key, value] of Object.entries(journal)) if (['completed', 'skipped', 'failed'].includes(value.status) && clock() - value.at > 7 * 86400000) delete journal[key]
    for (const [key, value] of Object.entries(contexts)) if (clock() - value.at > 7 * 86400000) delete contexts[key]
    for (const [key, value] of Object.entries(backups)) if (clock() - value.at > 7 * 86400000) delete backups[key]
  }
  const reset = () => { epoch++; for (const controller of controllers) controller.abort(); admissions.clear() }
  const configureProfiles = () => {
    for (const key of Object.keys(requestProfiles)) delete requestProfiles[key]
    requestProfiles['respire.runtime'] = { origin: bound[0], path: '/api/rpc', method: 'POST', signerId: 'respire-runtime' }
    if (bound[1]) { const target = new URL(bound[1]); requestProfiles['respire.generation'] = { origin: target.origin, path: target.pathname.replace(/\/$/, '') + '/chat/completions', method: 'POST', signerId: 'respire-generation' } }
  }
  configureProfiles()
  const assertEpoch = expected => { if (closed || expected !== epoch || rebindRequired) fail('RESPIRE_CONTROL_CHANGED') }
  const network = async (endpointId, body, ctx, timeoutMs, expectedEpoch, credential = { secrets: {} }) => {
    assertEpoch(expectedEpoch)
    if (ctx.signal?.aborted) fail('CANCELLED')
    if (typeof adapters?.http?.json !== 'function') fail('RESPIRE_TRANSPORT_PORT_UNAVAILABLE')
    if (typeof adapters?.errors?.map !== 'function') fail('RESPIRE_ERROR_ADAPTER_UNAVAILABLE')
    const profile = requestProfiles[endpointId]
    if (!profile) fail('RESPIRE_ENDPOINT_PROFILE_UNAVAILABLE')
    const signerName = profile.signerId === 'respire-runtime' ? 'respire.runtime' : profile.signerId === 'respire-generation' ? 'respire.generation' : fail('RESPIRE_SIGNER_SCOPE_DENIED')
    const draft = { method: profile.method, url: `${profile.origin}${profile.path}`, body: JSON.stringify(body) }
    const signed = signer(signerName, draft, credential)
    const maxResponseBytes = endpointId === 'respire.runtime' ? 512 * 1024 : 1024 * 1024
    const controller = new AbortController(), abort = () => controller.abort(); controllers.add(controller); ctx.signal?.addEventListener('abort', abort, { once: true }); if (ctx.signal?.aborted) abort()
    let timer
    try {
      let response
      try {
        response = await Promise.race([
          adapters.http.json(signed.url, { method: signed.method, headers: signed.headers, body: signed.body, signal: controller.signal, timeoutMs, maxResponseBytes }),
          new Promise((_, reject) => { timer = setTimeout(() => { abort(); reject(new Error('RESPIRE_TIMEOUT')) }, timeoutMs); timer.unref?.() }),
        ])
      } catch (error) { throw adapters.errors.map(error) }
      assertEpoch(expectedEpoch); if (controller.signal.aborted) fail('CANCELLED')
      if (!response || !Number.isInteger(response.status) || response.status < 200 || response.status >= 300 || !Object.hasOwn(response, 'body')) fail('RESPIRE_RESPONSE_INVALID')
      if (bytes(JSON.stringify(response.body) ?? '') > maxResponseBytes) fail('RESPIRE_RESPONSE_TOO_LARGE')
      return response.body
    } finally { clearTimeout(timer); controllers.delete(controller); ctx.signal?.removeEventListener('abort', abort) }
  }
  async function runtime(args, ctx, expectedEpoch = epoch, timeoutMs = live.requestTimeoutMs) {
    if (!Array.isArray(args) || !READ.has(args[0]) && !WRITE.has(args[0]) || args.length > 64 || args.some(arg => typeof arg !== 'string') || bytes(JSON.stringify(args)) > 512 * 1024) fail('RESPIRE_COMMAND_INVALID')
    const id = randomId(), result = await network('respire.runtime', { v: 1, id, method: 'cli.exec', args: ['--json', ...args], queue_wait_ms: Math.min(500, timeoutMs) }, ctx, timeoutMs, expectedEpoch)
    const pending = result?.ok === false && result.exit === 2 && result.envelope?.status === 'pending'
    if (!record(result) || result.v !== 1 || result.id !== id || !pending && (result.ok !== true || result.exit !== 0) || !['ok', 'pending', 'skip'].includes(result.envelope?.status)) fail('RESPIRE_RPC_INVALID')
    return result.envelope
  }
  async function account(ctx, expectedEpoch = epoch, timeoutMs) {
    const doc = await runtime(['status'], ctx, expectedEpoch, timeoutMs), summary = doc.summary
    if (doc.status !== 'ok' || typeof summary?.data_dir !== 'string' || !summary.data_dir || summary.unlocked !== true || summary.session?.has_session !== true || typeof summary.session.user !== 'string' || !summary.session.user || typeof summary.session.addr !== 'string' || !summary.session.addr) fail('RESPIRE_RUNTIME_NOT_READY')
    return hash([bound[0], summary.data_dir, summary.session.user, summary.session.addr])
  }
  const allowed = ctx => ctx.hostDerived === true && (['local', 'ofm-key'].includes(ctx.origin) || live.allowRemote && ['remote', 'gateway-key'].includes(ctx.origin))
  const scopeOf = (body, protocol, ctx, identity) => hash([identity, bound[0], live.project, live.limit, live.maxBytes, protocol, ctx.origin, ctx.agent ?? '', ctx.sessionId ?? '', ctx.cwd ?? '', cleanText(turnsOf(body, protocol).find(row => row.role === 'user')?.text ?? '')])
  const sourceOf = (scope, target) => hash([scope, target.index, cleanText(target.text)])
  async function prepare(query, ctx, expectedEpoch, priorPolicy) {
    const project = live.project ? ['--project', live.project] : []
    const recalled = SKIP_PREFIX.test(query) ? { status: 'skip', details: [] } : await runtime(['recall', query, '--titles', '--limit', String(live.limit), ...project], ctx, expectedEpoch)
    if (!['ok', 'skip'].includes(recalled.status) || recalled.status === 'ok' && !Array.isArray(recalled.details)) fail('RESPIRE_RECALL_INVALID')
    const policy = await runtime(['prompt'], ctx, expectedEpoch)
    if (policy.status !== 'ok' || typeof policy.summary?.instructions !== 'string' || !policy.summary.instructions.trim() || containsSecret(policy.summary.instructions) || bytes(policy.summary.instructions) > 128 * 1024) fail('RESPIRE_POLICY_INVALID')
    const policyHash = hash(policy.summary.instructions), memories = []
    for (const hit of (recalled.details ?? []).slice(0, live.limit)) {
      const id = hit?.superseded_by || hit?.id
      if (!validId(id)) fail('RESPIRE_MEMORY_ID_INVALID')
      const doc = await runtime(['show', id], ctx, expectedEpoch)
      if (doc.status === 'skip') continue
      const entry = doc.details?.entry
      if (doc.status !== 'ok' || entry?.id !== id || typeof entry.title !== 'string' || typeof entry.content !== 'string') fail('RESPIRE_MEMORY_INVALID')
      if (live.project && entry.project !== live.project || containsSecret(entry.title + '\n' + entry.content)) continue
      const memory = { id, title: entry.title, content: entry.content }
      for (const name of ['updated_at', 'project', 'computer', 'device', 'modified_by', 'kind']) if (typeof entry[name] === 'string') memory[name] = entry[name]
      if (['decision', 'skill', 'preference', 'task'].includes(String(entry.kind).toLowerCase()) || /决策|报错|教训|约定|故障/.test(entry.title + entry.content)) {
        const chain = await runtime(['chain', id, '--depth', '3'], ctx, expectedEpoch)
        if (chain.status !== 'ok') fail('RESPIRE_CHAIN_INVALID')
        if (!hasSecret(chain.details) && bytes(JSON.stringify({ ...memory, causalChain: chain.details })) <= live.maxBytes - 600) memory.causalChain = chain.details
        else memory.causalChainOmitted = 'Host read the chain; its body is omitted because it is sensitive or exceeds the context budget.'
      }
      if (bytes(JSON.stringify(memory)) <= live.maxBytes - 600) memories.push(memory)
    }
    const archiveConfigured = live.archive && !live.readOnly && !!(live.generationBaseUrl && live.generationModel)
    const data = { ...(policyHash !== priorPolicy ? { policy: policy.summary.instructions } : {}), memories, reads: { recall: recalled.status === 'skip' ? 'skipped' : 'complete', policy: 'complete', selectedBodies: 'complete' }, workflow: { capture: live.capture && !live.readOnly, archive: archiveConfigured, note: live.readOnly ? 'Read-only. No memory writes are allowed.' : 'Storage has not completed. Only a verified receipt confirms a write; never claim completion from this request context.' } }
    if (STORE_PREFIX.test(query) && live.remember) data.storage = { status: live.readOnly || !live.capture && !archiveConfigured ? 'skipped' : 'pending' }
    if (live.showMemoryStatus) data.display = { found: memories.length, note: 'Only report adopted records whose bodies were read; preserve strict user output formats.' }
    return { text: blockOf(data, live.maxBytes), policyHash }
  }
  async function recall(event, ctx) {
    const payload = structuredClone(event.payload), body = payload?.request ?? payload?.body ?? payload, protocol = protocolOf(ctx.protocol)
    if (!allowed(ctx) || !protocol || !record(body) || rebindRequired || !live.recall && (!live.capture && !live.archive || live.readOnly) || protocol === 'chat' && body.messages?.[0]?.role === 'system' && body.messages[0].content?.startsWith?.(WORKER_MARKER + '\n')) { report(ctx, 'skipped'); return { payload } }
    if (protocol === 'responses' && (body.previous_response_id || body.conversation || body.input?.some?.(row => row.type === 'item_reference'))) { report(ctx, 'skipped'); return { payload } }
    const users = turnsOf(body, protocol).filter(row => row.role === 'user'), target = users.at(-1)
    if (!target || containsSecret(cleanText(target.text))) { report(ctx, 'skipped'); return { payload } }
    const expectedEpoch = epoch, identity = await account(ctx, expectedEpoch), scope = scopeOf(body, protocol, ctx, identity), source = sourceOf(scope, target)
    const admission = { identity, scope, source, epoch: expectedEpoch, at: clock() }
    admissions.set(source, admission); while (admissions.size > 128) admissions.delete(admissions.keys().next().value)
    if (!live.recall) { report(ctx, 'skipped'); return { payload } }
    let priorPolicy
    for (const user of users.slice(0, -1)) {
      const cached = contexts[sourceOf(scope, user)]
      if (cached?.text && cached.scope === scope && clock() - cached.at <= 7 * 86400000) { if (!user.text.endsWith(cached.text)) user.append(cached.text); if (cached.text.includes('"policy":')) priorPolicy = cached.policyHash }
    }
    const rows = protocol === 'responses' ? body.input : protocol === 'gemini' ? body.contents : body.messages
    const latestIsHuman = typeof rows === 'string' || Array.isArray(rows) && target.index === rows.length - 1
    let cached = contexts[source]
    if (!cached && latestIsHuman) {
      const query = [...(typeof ctx.query === 'string' && ctx.query.trim() ? ctx.query.trim() : cleanText(target.text).trim())].slice(0, 8000).join('')
      if (containsSecret(query)) { report(ctx, 'skipped'); return { payload } }
      cached = { ...await prepare(query, ctx, expectedEpoch, priorPolicy), scope, at: clock() }
      if (await account(ctx, expectedEpoch) !== identity) fail('RESPIRE_ACCOUNT_CHANGED')
      assertEpoch(expectedEpoch)
      await serial(async () => {
        assertEpoch(expectedEpoch); contexts[source] = cached; prune()
        while (bytes(JSON.stringify(contexts)) > 56000 || Object.keys(contexts).length > 64) { const key = Object.keys(contexts)[0]; if (key === source) { delete contexts[key]; break } delete contexts[key] }
        await writeSlot('contextCache', contexts)
      })
    }
    if (cached?.text && !target.text.endsWith(cached.text)) target.append(cached.text)
    report(ctx, cached ? 'ready' : 'skipped'); return { payload }
  }
  async function capture(event, ctx) {
    const payload = event.payload, body = payload?.request, reply = payload?.response, protocol = protocolOf(ctx.protocol)
    if (!allowed(ctx) || !protocol || !record(body) || ctx.success !== true || live.readOnly || !live.capture && !live.archive || rebindRequired) { report(ctx, 'skipped'); return { payload } }
    const doc = captureConversation(body, reply, protocol)
    if (!doc) { report(ctx, 'skipped'); return { payload } }
    const expectedEpoch = epoch, identity = await account(ctx, expectedEpoch), scope = scopeOf(body, protocol, ctx, identity), target = turnsOf(body, protocol).findLast(row => row.role === 'user')
    if (!target) { report(ctx, 'skipped'); return { payload } }
    const source = sourceOf(scope, target), admission = admissions.get(source)
    if (!admission || admission.identity !== identity || admission.epoch !== expectedEpoch || clock() - admission.at > 300000) { report(ctx, 'skipped'); return { payload } }
    if (!live.capture && (!live.generationBaseUrl || !live.generationModel)) { report(ctx, 'archive-not-configured'); return { payload } }
    await serializeCapture(async () => {
      assertEpoch(expectedEpoch); prune()
      if (journal[source]) { report(ctx, journal[source].status === 'completed' ? 'already-saved' : 'unconfirmed'); return }
      if (Object.keys(journal).length >= 256) fail('RESPIRE_RECEIPT_STORE_FULL')
      const snapshot = structuredClone(live), messages = doc.messages.slice(doc.messages.findLastIndex(row => row.role === 'user')), receipt = { status: 'running', at: clock(), writeAttempted: false, records: [] }
      journal[source] = receipt; await writeSlot('journal', journal)
      const controller = new AbortController(), parentAbort = () => controller.abort(); controllers.add(controller); ctx.signal?.addEventListener('abort', parentAbort, { once: true }); if (ctx.signal?.aborted) parentAbort()
      const timer = setTimeout(parentAbort, 120000); timer.unref?.()
      const jobContext = { ...ctx, signal: controller.signal }, raw = args => runtime(args, jobContext, expectedEpoch, 20000)
      const controls = async () => {
        assertEpoch(expectedEpoch); if (controller.signal.aborted) fail('CANCELLED')
        if (live.readOnly || snapshot.archive && !live.archive || snapshot.capture && !live.capture) fail('RESPIRE_CONTROL_CHANGED')
        if (await account(jobContext, expectedEpoch, 20000) !== identity) fail('RESPIRE_ACCOUNT_CHANGED')
        const mode = await raw(['agent-config'])
        if (mode.status !== 'ok' || !record(mode.summary) || mode.summary.readonly || mode.summary.memory_off || ['readonly', 'off'].includes(mode.summary.workspace_mode)) fail('RESPIRE_ENGINE_READ_ONLY')
      }
      const call = async input => {
        assertEpoch(expectedEpoch)
        if (!Array.isArray(input) || input.some(arg => typeof arg !== 'string') || input.slice(1).some(arg => /^--(?:project|addr|data-dir|runtime|config|client-only|json|direct|force|merge|clear-parent|go|ensure|set)(?:=|$)/.test(arg))) fail('RESPIRE_COMMAND_SCOPE_DENIED')
        let args = [...input]
        if (snapshot.project && ['recall', 'remember'].includes(args[0])) args.push('--project', snapshot.project)
        if (WRITE.has(args[0])) {
          await controls()
          if (containsSecret(JSON.stringify(args))) fail('RESPIRE_SENSITIVE_WRITE')
          if (args[0] === 'update') {
            const existing = await raw(['show', args[1]]), entry = existing.details?.entry
            if (existing.status !== 'ok' || !validId(args[1]) || entry?.id !== args[1] || typeof entry.content !== 'string' || !entry.content.trim() || snapshot.project && entry.project !== snapshot.project) fail('RESPIRE_BACKUP_SOURCE_INVALID')
            const backupKey = hash([source, args[1], entry.updated_at ?? entry.content]); backups[backupKey] = { id: entry.id, title: entry.title ?? '', content: entry.content, at: clock(), source }; prune(); await writeSlot('updateBackups', backups)
          }
          const trivial = args[0] === 'remember' && args[args.indexOf('--importance') + 1] === 'trivial'
          if (!trivial) { const index = args[0] === 'remember' ? 1 : args.indexOf('--content') + 1; if (index <= 0 || !args[index]?.trim()) fail('RESPIRE_CONTENT_REQUIRED'); if (!args[index].includes(source)) args[index] += `\n【来源】回合 ${source}` }
          receipt.writeAttempted = true; await writeSlot('journal', journal)
        }
        const result = await raw(args)
        if (args[0] === 'show' && snapshot.project && result.status === 'ok' && result.details?.entry?.project !== snapshot.project) fail('RESPIRE_PROJECT_MISMATCH')
        if (WRITE.has(args[0]) && result.status === 'ok' && validId(result.summary?.id)) { receipt.records = [...new Set([...receipt.records, result.summary.id])]; await writeSlot('journal', journal) }
        return result
      }
      try {
        await controls()
        if (snapshot.capture) {
          const content = JSON.stringify({ schema: 'respire.memory.turn.v1', source, protocol, messages }) + `\n【来源】回合 ${source}`
          await call(['recall', 'turn ' + source, '--titles', '--limit', '1']); const policy = await call(['prompt'])
          if (policy.status !== 'ok' || typeof policy.summary?.instructions !== 'string' || !policy.summary.instructions.trim()) fail('RESPIRE_POLICY_INVALID')
          const stored = await call(['remember', content, '--importance', 'trivial'])
          if (stored.status !== 'ok' || !validId(stored.summary?.id)) fail('RESPIRE_CAPTURE_UNCONFIRMED')
          await readDiary(call, stored.summary.id, content, source)
        }
        let result = { result: 'captured', records: [...receipt.records] }
        if (snapshot.archive) {
          if (!snapshot.generationBaseUrl || !snapshot.generationModel) fail('RESPIRE_GENERATION_NOT_CONFIGURED')
          result = await archiveTurn({ source, createdAt: new Date(clock()).toISOString(), messages, o: { ...snapshot, url: snapshot.runtimeUrl } }, { call, signal: controller.signal, model: async (_options, input, tools) => {
            await controls()
            if (hasSecret(input)) fail('RESPIRE_SENSITIVE_GENERATION')
            return withSlot('generationKey', async value => {
              let secret; try { secret = value ? JSON.parse(value) : null } catch { fail('RESPIRE_KEY_BINDING_REQUIRED') }
              const key = secret?.endpoint === snapshot.generationBaseUrl && typeof secret.key === 'string' ? secret.key : ''
              const data = await network('respire.generation', { model: snapshot.generationModel, messages: input, stream: false, ...(tools?.length ? { tools, parallel_tool_calls: false } : {}), max_tokens: 8192 }, jobContext, snapshot.generationTimeoutMs, expectedEpoch, { secrets: key ? { generationKey: key } : {} })
              const choice = data?.choices?.length === 1 && data.choices[0]
              if (!choice || !['stop', 'tool_calls'].includes(choice.finish_reason) || !record(choice.message) || hasSecret(choice.message)) fail('RESPIRE_GENERATION_INVALID')
              return choice.message
            })
          } })
        }
        receipt.status = 'completed'; receipt.at = clock(); receipt.records = [...new Set([...receipt.records, ...(result.records ?? [])])]; await writeSlot('journal', journal); report(ctx, 'saved')
      } catch {
        receipt.status = receipt.writeAttempted ? 'unconfirmed' : 'failed'; receipt.at = clock(); await writeSlot('journal', journal); report(ctx, receipt.status)
        if (ctx.signal?.aborted) fail('CANCELLED')
      } finally { clearTimeout(timer); controllers.delete(controller); ctx.signal?.removeEventListener('abort', parentAbort) }
    })
    return { payload }
  }
  async function handle(event, ctx = {}) {
    if (ctx.signal?.aborted) fail('CANCELLED')
    if (!record(event) || !['messages', 'response'].includes(event.type)) fail('RESPIRE_HOOK_INVALID')
    const task = (async () => { try { return event.type === 'messages' ? await recall(event, ctx) : await capture(event, ctx) } catch { if (ctx.signal?.aborted) fail('CANCELLED'); report(ctx, 'unavailable'); return { payload: event.payload } } })()
    jobs.add(task); try { return await task } finally { jobs.delete(task) }
  }
  async function rpc({ pageId, method, input = {} }, ctx = {}) {
    if (ctx.owner !== true || pageId !== 'settings') fail('RESPIRE_PAGE_SCOPE_DENIED')
    if (ctx.signal?.aborted) fail('CANCELLED')
    if (method === 'settings.load') return { revision, options: structuredClone(live), rebindRequired, approvedOrigins: [...approvedOrigins], keyConfigured: await withSlot('generationKey', value => { try { const secret = value ? JSON.parse(value) : null; return secret?.endpoint === bound[1] && !!secret.key } catch { return false } }), receipts: Object.values(journal).slice(-10).map(row => ({ status: row.status, at: row.at, records: row.records })), reports: [...reports.values()].slice(-10) }
    if (method === 'settings.save') {
      if (!record(input) || Object.keys(input).some(key => !['expectedRevision', 'options', 'generationKey', 'clearKey'].includes(key))) fail('RESPIRE_SETTINGS_INVALID')
      const next = optionsOf(input.options, approvedOrigins)
      return serial(async () => {
        if (typeof settings?.compareAndSwap !== 'function') fail('RESPIRE_SETTINGS_PORT_UNAVAILABLE')
        let secret
        if (input.generationKey !== undefined || input.clearKey === true) {
          const key = input.clearKey === true ? '' : typeof input.generationKey === 'string' ? input.generationKey.replace(/^Bearer\s+/i, '').trim() : fail('RESPIRE_KEY_INVALID')
          if (key && (!next.generationBaseUrl || key.length > 8192 || /[\s\u0000-\u001f\u007f]/.test(key))) fail('RESPIRE_KEY_INVALID')
          if (typeof packageSecrets?.set !== 'function') fail('RESPIRE_SECRETS_PORT_UNAVAILABLE')
          secret = key ? JSON.stringify({ endpoint: next.generationBaseUrl, key }) : null
        }
        const saved = await settings.compareAndSwap(input.expectedRevision, next); revision = saved.revision; reset(); rebindRequired = next.runtimeUrl !== bound[0] || next.generationBaseUrl !== bound[1]; live = next
        if (secret !== undefined) await packageSecrets.set('generationKey', secret)
        return { saved: true, revision, rebindRequired }
      })
    }
    if (method === 'cache.clear') return serial(async () => { contexts = {}; await writeSlot('contextCache', contexts); return { cleared: true } })
    if (method === 'connection.test') { try { const identity = await account(ctx), mode = await runtime(['agent-config'], ctx); return { ok: true, account: identity.slice(0, 12), readOnly: mode.summary?.readonly === true || ['readonly', 'off'].includes(mode.summary?.workspace_mode), generationConfigured: !!(live.generationBaseUrl && live.generationModel) } } catch { if (ctx.signal?.aborted) fail('CANCELLED'); return { ok: false, code: rebindRequired ? 'RESPIRE_REBIND_REQUIRED' : 'RESPIRE_RUNTIME_UNAVAILABLE' } } }
    fail('RESPIRE_PAGE_METHOD_DENIED')
  }
  const signer = (name, draft, credential) => {
    const url = new URL(draft.url), profile = requestProfiles[name]
    if (!profile || url.origin !== profile.origin || url.pathname !== profile.path || draft.method !== profile.method || url.search || url.hash) fail('RESPIRE_SIGNER_SCOPE_DENIED')
    const key = credential?.secrets?.generationKey
    if (key && (typeof key !== 'string' || /[\s\u0000-\u001f\u007f]/.test(key))) fail('RESPIRE_KEY_INVALID')
    return { ...draft, headers: { accept: 'application/json', 'content-type': 'application/json', 'user-agent': `ofm-respire-memory/${VERSION}`, ...(name === 'respire.generation' && key ? { authorization: 'Bearer ' + key } : {}) } }
  }
  return { requestProfiles, signers: { 'respire-runtime': (draft, { credential }) => signer('respire.runtime', draft, credential), 'respire-generation': (draft, { credential }) => signer('respire.generation', draft, credential) }, services: { hooks: { handle }, pages: { rpc } }, async initialize() {
    if (typeof settings?.read === 'function') { const saved = await settings.read(); if (!Number.isSafeInteger(saved?.revision) || saved.revision < 0) fail('RESPIRE_SETTINGS_INVALID'); revision = saved.revision; if (saved.value != null) live = optionsOf(saved.value, approvedOrigins) }
    bound = [live.runtimeUrl, live.generationBaseUrl]; rebindRequired = false; configureProfiles(); journal = await loadSlot('journal'); contexts = await loadSlot('contextCache'); backups = await loadSlot('updateBackups'); prune(); reset()
    for (const value of Object.values(journal)) if (value.status === 'running') value.status = 'unconfirmed'
  }, async close() { closed = true; reset(); await Promise.allSettled([...jobs]); reports.clear() } }
}
