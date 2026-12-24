import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { API, CLIENT_VERSION, descriptor, fail, jsonKey, parseModels, selectModel, usageSnapshot } from './protocol.mjs'
import { buildRun, connectFrame, connectFrames, fields, number, one, proto, readTool, string, toolDefinition, toolResult, toolsOf, usageFields } from './wire.mjs'

const clone = value => structuredClone(value)
const hash = value => createHash('sha256').update(jsonKey(value)).digest('hex')
const required = value => { if (typeof value !== 'string' || !value || value.length > 65536 || /[\r\n\u0000]/.test(value)) fail('CURSOR_INVALID_AUTH_DATA'); return value }
const parse = value => { try { return typeof value === 'string' ? JSON.parse(value) : value } catch { fail('CURSOR_INVALID_JSON') } }
const expiry = token => { try { const value = parse(Buffer.from(token.split('.')[1], 'base64url').toString('utf8')).exp; return Number.isFinite(value) && value > 0 ? value * 1000 : null } catch { return null } }
const privateData = credential => parse(credential.secrets.accountData ?? '{}')
const binding = [{ target: 'header', name: 'authorization', secret: 'accessToken', prefix: 'Bearer ' }]
const fixed = { 'content-type': 'application/json', 'connect-protocol-version': '1', 'x-cursor-client-type': 'cli', 'x-ghost-mode': 'true' }
const paths = { me: '/aiserver.v1.DashboardService/GetMe', plan: '/aiserver.v1.DashboardService/GetPlanInfo', models: '/aiserver.v1.AiService/AvailableModels', usable: '/agent.v1.AgentService/GetUsableModels', usage: '/aiserver.v1.DashboardService/GetCurrentPeriodUsage', hard: '/aiserver.v1.DashboardService/GetHardLimit', grants: '/aiserver.v1.DashboardService/GetUsageLimitStatusAndActiveGrants', config: '/aiserver.v1.ServerConfigService/GetServerConfig', run: '/agent.v1.AgentService/RunSSE', append: '/aiserver.v1.BidiService/BidiAppend' }
function eventQueue() {
  const values = []; let wake, closed = false, bytes = 0, failed
  return { push(value) { if (closed) return; bytes += JSON.stringify(value).length; if (values.length > 4096 || bytes > 16 * 1024 * 1024) { failed = 'CURSOR_BACKPRESSURE_LIMIT'; closed = true; values.length = 0 } else values.push(value); wake?.(); wake = null }, close() { closed = true; wake?.(); wake = null }, async next() { while (!closed && !values.length) await new Promise(resolve => { wake = resolve }); if (failed) fail(failed); const value = values.shift(); if (value) bytes -= JSON.stringify(value).length; return value } }
}
export function createCursorHostServices({ authPorts = {}, configuration = {}, clock = () => Date.now() } = {}) {
  let closed = false
  const catalogs = new Map(), flights = new Map(), runs = new Map(), executing = new Set()
  const requestProfiles = Object.fromEntries(Object.entries(paths).map(([id, path]) => [`cursor.${id}`, { providerId: 'cursor', origin: API, path, method: 'POST', credentialBindings: binding, signerId: 'cursor-auth', fixedHeaders: { ...fixed } }]))
  requestProfiles['cursor.poll'] = { providerId: 'cursor', origin: API, path: '/auth/poll', method: 'GET', queryKeys: ['uuid', 'verifier'], credentialBindings: [], fixedHeaders: { 'content-type': 'application/json', 'x-cursor-client-version': CLIENT_VERSION, 'x-cursor-client-type': 'cli' } }
  requestProfiles['cursor.exchange'] = { providerId: 'cursor', origin: API, path: '/auth/exchange_user_api_key', method: 'POST', credentialBindings: [{ target: 'header', name: 'authorization', secret: 'apiKey', prefix: 'Bearer ' }], fixedHeaders: { 'content-type': 'application/json', 'x-cursor-client-version': CLIENT_VERSION, 'x-cursor-client-type': 'cli' } }
  requestProfiles['cursor.enterprise'] = { providerId: 'cursor', origin: 'https://cursor.com', path: '/api/usage-summary', method: 'GET', credentialBindings: binding, signerId: 'cursor-auth', fixedHeaders: { accept: 'application/json' } }
  requestProfiles['cursor.run'].fixedHeaders = { 'connect-protocol-version': '1', 'content-type': 'application/connect+proto', 'accept-encoding': 'identity', 'x-cursor-streaming': 'true', 'x-cursor-client-type': 'cli', 'x-ghost-mode': 'true' }
  requestProfiles['cursor.append'].fixedHeaders = { 'connect-protocol-version': '1', 'content-type': 'application/proto', 'accept-encoding': 'identity', 'x-cursor-streaming': 'true', 'x-cursor-client-type': 'cli', 'x-ghost-mode': 'true' }
  function open(signal) { if (closed || signal?.aborted) fail(signal?.aborted ? 'CURSOR_CANCELLED' : 'CURSOR_CLOSED') }
  function scope(input, context) { open(context?.signal); if (input?.accountRef?.packageId !== 'cursor' || input.accountRef.providerId !== 'cursor' || jsonKey(input.accountRef) !== jsonKey(context?.accountRef)) fail('CURSOR_ACCOUNT_SCOPE'); return hash([input.accountRef, context.expectedRevision, context.artifactDigest]) }
  async function bootstrap(endpointId, { body, query, credential, signal } = {}) { open(signal); if (typeof authPorts.bootstrapJson !== 'function') fail('CURSOR_AUTH_TRANSPORT_REQUIRED'); return authPorts.bootstrapJson({ endpointId, ...(body !== undefined ? { body } : {}), ...(query ? { query } : {}) }, { ...(credential ? { credential } : {}), signal }) }
  function credentialFor(token, { apiKey, teamId, refreshToken, kind = 'oauth' } = {}) {
    required(token); const at = expiry(token)
    return { secrets: { accessToken: token, ...(apiKey ? { apiKey: required(apiKey) } : {}), ...(refreshToken ? { refreshToken: required(refreshToken) } : {}), accountData: JSON.stringify({ kind, ...(Number.isSafeInteger(teamId) && teamId > 0 ? { teamId } : {}) }) }, ...(at ? { expiresAt: at } : {}) }
  }
  async function finish(credential, signal) {
    const me = await bootstrap('cursor.me', { body: {}, credential, signal })
    let plan; try { plan = await bootstrap('cursor.plan', { body: {}, credential, signal }) } catch { open(signal) }
    return { state: 'completed', credential, label: String(me.email ?? 'Cursor account').trim().slice(0, 128) || 'Cursor account', region: null, plan: plan?.planInfo?.planName ?? null }
  }
  async function begin(input) {
    open(input.signal)
    const id = input.method?.id, values = input.input ?? {}, teamId = values.teamId ?? configuration.teamId ?? undefined
    if (!descriptor.authMethods.some(method => method.id === id)) fail('CURSOR_AUTH_METHOD')
    if (teamId !== undefined && (!Number.isSafeInteger(teamId) || teamId <= 0)) fail('CURSOR_TEAM_INVALID')
    if (id === 'api-key') { const apiKey = required(values.apiKey), data = await bootstrap('cursor.exchange', { body: {}, credential: { secrets: { apiKey } }, signal: input.signal }); return finish(credentialFor(data.accessToken, { apiKey, kind: 'api-key', teamId }), input.signal) }
    if (id === 'token') return finish(credentialFor(required(values.accessToken), { teamId }), input.signal)
    if (id === 'selected-import') {
      if (!/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(values.selection ?? '') || typeof authPorts.atomcodeCli?.readSelected !== 'function') fail('CURSOR_EXPLICIT_SELECTION_REQUIRED')
      const data = parse(await authPorts.atomcodeCli.readSelected({ selection: values.selection, maximumBytes: 262144, signal: input.signal }))
      const selectedTeam = data.teamId ?? teamId
      if (selectedTeam !== undefined && (!Number.isSafeInteger(selectedTeam) || selectedTeam <= 0)) fail('CURSOR_TEAM_INVALID')
      return finish(credentialFor(required(data?.accessToken ?? data?.access_token), { teamId: selectedTeam, refreshToken: data.refreshToken }), input.signal)
    }
    const verifier = randomBytes(32).toString('base64url'), challenge = createHash('sha256').update(verifier).digest('base64url'), uuid = randomUUID(), url = new URL('https://cursor.com/loginDeepControl')
    for (const [key, value] of Object.entries({ challenge, uuid, mode: 'login', redirectTarget: 'cli' })) url.searchParams.set(key, value)
    return { state: 'waiting', privateState: { uuid, verifier, ...(teamId ? { teamId } : {}) }, presentation: { url: url.href, instructions: 'Sign in to Cursor, then check completion.' } }
  }
  async function step(input) {
    open(input.signal)
    if (input.method?.id !== 'browser' || !/^[a-f0-9-]{36}$/.test(input.privateState?.uuid ?? '') || !/^[A-Za-z0-9_-]{43}$/.test(input.privateState?.verifier ?? '')) fail('CURSOR_AUTH_RESTART_REQUIRED')
    const state = input.privateState; let result
    try { result = await bootstrap('cursor.poll', { query: { uuid: state.uuid, verifier: state.verifier }, signal: input.signal }) } catch (cause) { if (cause.status === 404) return { state: 'waiting', privateState: state, presentation: { instructions: 'Finish the Cursor sign-in, then check completion.' } }; throw cause }
    if (!result?.accessToken || !Object.hasOwn(result, 'refreshToken')) fail('CURSOR_POLL_NO_TOKEN')
    return finish(credentialFor(result.accessToken, { refreshToken: result.refreshToken, teamId: state.teamId }), input.signal)
  }
  async function refresh({ credential, signal }) {
    open(signal)
    const data = privateData(credential)
    if (data.kind !== 'api-key') { if (credential.expiresAt && credential.expiresAt <= clock()) fail('CURSOR_REAUTHENTICATION_REQUIRED'); return clone(credential) }
    const result = await bootstrap('cursor.exchange', { body: {}, credential, signal })
    return credentialFor(result.accessToken, { apiKey: credential.secrets.apiKey, kind: data.kind, teamId: data.teamId })
  }
  async function privateAccount(context, operation) { if (typeof authPorts.withCredential !== 'function') fail('CURSOR_PRIVATE_CREDENTIAL_PORT_REQUIRED'); return authPorts.withCredential(context.accountRef, ({ credential, signal }) => operation(credential, signal), { signal: context.signal, credentialRef: context.credentialRef, expectedRevision: context.expectedRevision }) }
  async function beforeRequest(input, context) {
    scope(input, context); let expiryAt, kind
    try { ({ expiryAt, kind } = await privateAccount(context, credential => ({ expiryAt: credential.expiresAt ?? expiry(credential.secrets.accessToken), kind: privateData(credential).kind }))) } catch (cause) { if (cause.code !== 'AUTH_ACCOUNT_UNAVAILABLE') throw cause; expiryAt = 0; kind = 'api-key' }
    if (expiryAt !== null && (kind === 'api-key' ? expiryAt - clock() < 300000 : expiryAt <= clock())) { if (kind !== 'api-key') fail('CURSOR_REAUTHENTICATION_REQUIRED'); if (typeof authPorts.refreshAccount !== 'function') fail('CURSOR_REFRESH_PORT_REQUIRED'); await authPorts.refreshAccount(context.accountRef, { expectedRevision: context.expectedRevision, signal: context.signal }) }
  }
  async function json(context, id, body = {}) { return context.transport.requestJson({ requestId: `cursor-${randomUUID()}`, transport: 'http', url: API + paths[id], method: 'POST', body, credentialRef: context.credentialRef }) }
  async function models(input, context, fresh = false) {
    const key = scope(input, context), old = catalogs.get(key)
    if (!fresh && old && clock() - old.at < 600000) return clone(old.rows)
    if (flights.has(key)) return clone(await flights.get(key))
    const task = (async () => {
      // A secondary RPC (GetUsableModels or scope 3) that fails must not silently degrade the
      // list: dropping models from an earlier fuller list, or leaving only Auto entries on a
      // fresh start, fails instead so the caller keeps its prior list rather than delisting
      // user picks (magpie cursor 0.2.85). A partial list is never pinned for 10 minutes.
      const [picker, usableRes, catalogRes] = await Promise.all([
        json(context, 'models', { useModelParameters: true, doNotUseMarkdown: true }),
        json(context, 'usable').then(value => ({ ok: true, value }), () => ({ ok: false, value: {} })),
        json(context, 'models', { useModelParameters: true, doNotUseMarkdown: true, scope: 3 }).then(value => ({ ok: true, value }), () => ({ ok: false, value: {} })),
      ])
      const rows = parseModels(picker, usableRes.value, catalogRes.value, input.accountRef, clock())
      const partial = !usableRes.ok || !catalogRes.ok, autoOnly = rows.every(row => /^auto(?:[-_]|$)/i.test(String(row.id ?? '')))
      if (partial && ((old && old.rows.length > rows.length) || (!old && autoOnly))) fail('CURSOR_MODELS_DEGRADED')
      scope(input, context)
      if (!partial) catalogs.set(key, { at: clock(), rows: clone(rows) })
      return rows
    })()
    flights.set(key, task); try { return clone(await task) } finally { flights.delete(key) }
  }
  async function usage(input, context) {
    scope(input, context)
    const pages = {}; [pages.usage, pages.plan, pages.hard, pages.grants] = await Promise.all([json(context, 'usage'), json(context, 'plan').catch(() => ({})), json(context, 'hard').catch(() => null), json(context, 'grants').catch(() => ({}))])
    if (!pages.usage.planUsage) { try { pages.enterprise = await context.transport.requestJson({ requestId: `cursor-${randomUUID()}`, transport: 'http', url: 'https://cursor.com/api/usage-summary', method: 'GET', credentialRef: context.credentialRef }) } catch { open(context.signal) } }
    scope(input, context); return usageSnapshot(input.accountRef, pages, clock())
  }
  async function signer(draft, { credential, accountRef, signal }) {
    open(signal); if (accountRef?.packageId !== 'cursor' || accountRef.providerId !== 'cursor') fail('CURSOR_ACCOUNT_SCOPE')
    const url = new URL(draft.url), valid = url.origin === API && Object.values(paths).includes(url.pathname) || url.origin === 'https://cursor.com' && url.pathname === '/api/usage-summary'
    if (!valid) fail('CURSOR_ENDPOINT_DENIED')
    const token = required(credential?.secrets?.accessToken), data = privateData(credential), version = /^\d{4}\.\d{2}\.\d{2}-[0-9a-f]+$/.test(configuration.clientVersion ?? '') ? configuration.clientVersion : CLIENT_VERSION
    const headers = { ...draft.headers, authorization: `Bearer ${token}`, 'x-cursor-client-version': version, 'x-cursor-client-type': 'cli', 'x-ghost-mode': 'true' }
    if (Number.isSafeInteger(data.teamId) && data.teamId > 0) headers['x-cursor-team-id'] = String(data.teamId)
    let body = draft.body
    if (url.pathname === '/api/usage-summary') {
      let sub; try { sub = parse(Buffer.from(token.split('.')[1], 'base64url').toString('utf8')).sub } catch { fail('CURSOR_DASHBOARD_SUBJECT_REQUIRED') }
      const user = String(sub ?? '').split('|').filter(Boolean).at(-1)
      if (!/^[A-Za-z0-9._-]{1,256}$/.test(user ?? '')) fail('CURSOR_DASHBOARD_SUBJECT_REQUIRED')
      headers.cookie = `WorkosCursorSessionToken=${encodeURIComponent(`${user}::${token}`)}`; headers.origin = 'https://cursor.com'
      delete headers.authorization
    } else if ([paths.run, paths.append].includes(url.pathname)) {
      const input = parse(Buffer.from(body).toString('utf8'))
      if (!/^[a-f0-9-]{36}$/.test(input.streamId ?? '')) fail('CURSOR_INVALID_STREAM_ID')
      headers['x-request-id'] = input.streamId; headers['x-cursor-agent-allowed-tools'] = 'mcp_tool_call,get_mcp_tools_tool_call'; headers['x-cursor-streaming'] = 'true'; headers['accept-encoding'] = 'identity'
      if (url.pathname === paths.run) { body = connectFrame(proto().text(1, input.streamId).buffer()); headers['content-type'] = 'application/connect+proto' }
      else { if (!Number.isSafeInteger(input.sequence) || input.sequence < 0 || !/^(?:[a-f0-9]{2})*$/.test(input.message ?? '') || input.message.length > 64 * 1024 * 1024) fail('CURSOR_INVALID_APPEND'); body = proto().text(1, input.message).bytes(2, proto().text(1, input.streamId)).number(3, input.sequence).buffer(); headers['content-type'] = 'application/proto' }
    }
    return { ...draft, headers, body }
  }
  async function raw(context, id, body, signal) {
    open(signal); if (typeof context.transport?.requestStream !== 'function') fail('CURSOR_PRIVATE_STREAM_PORT_REQUIRED')
    return context.transport.requestStream({ requestId: `cursor-${randomUUID()}`, transport: 'http', url: API + paths[id], method: 'POST', body, credentialRef: context.credentialRef }, { signal, timeoutMs: 600000, maxRequestBytes: 64 * 1024 * 1024, retry: { maxAttempts: 1 } })
  }
  async function drain(handle) { try { let size = 0; for await (const bytes of handle.body) { size += bytes.byteLength; if (size > 1024 * 1024) fail('CURSOR_APPEND_RESPONSE_LIMIT') }; await handle.completion } finally { await handle.cancel() } }
  function send(record, message) {
    if (record.closed || record.controller.signal.aborted) return Promise.reject(Object.assign(new Error('CURSOR_RUN_CLOSED'), { code: 'CURSOR_RUN_CLOSED' }))
    record.queuedBytes += message.length
    if (record.queuedBytes > 32 * 1024 * 1024 || ++record.queuedMessages > 256) { failRun(record, 'CURSOR_OUTBOUND_LIMIT'); return Promise.reject(Object.assign(new Error('CURSOR_OUTBOUND_LIMIT'), { code: 'CURSOR_OUTBOUND_LIMIT' })) }
    const work = record.outgoing.then(async () => { const response = await raw(record.context, 'append', { streamId: record.streamId, sequence: record.appendSequence++, message: Buffer.from(message).toString('hex') }, record.controller.signal); await drain(response) })
    record.outgoing = work.catch(cause => { failRun(record, cause.code ?? 'CURSOR_APPEND_FAILED') }).finally(() => { record.queuedBytes -= message.length; record.queuedMessages-- })
    return work
  }
  const closeExec = (record, id) => send(record, proto().bytes(5, proto().bytes(1, proto().number(1, id))).buffer())
  function failRun(record, code) { if (record.closed || record.error) return; record.error = code; record.queue.push({ internal: 'error', code }); record.controller.abort() }
  async function drop(record) {
    if (!record || record.closed) return
    record.closed = true; clearInterval(record.heartbeat); clearTimeout(record.handoffTimer); clearTimeout(record.resultTimer); clearTimeout(record.batchTimer); clearTimeout(record.idleTimer); record.controller.abort(); record.queue.close(); await record.handle?.cancel().catch(() => {}); if (runs.get(record.key) === record) runs.delete(record.key)
  }
  function usageEvent(record, totals, cumulative) {
    const counts = {}
    for (const [key, value] of Object.entries(totals)) { const count = cumulative ? Math.max(0, value - (record.reported[key] ?? 0)) : value; counts[key] = count; record.reported[key] = (record.reported[key] ?? 0) + count }
    if (!Object.keys(counts).length) return null
    return { accountRef: clone(record.context.accountRef), fetchedAt: clock(), state: 'known', windows: Object.entries(counts).map(([id, used]) => ({ id, state: 'known', unit: 'tokens', used, limit: null, remaining: null, resetsAt: null })), plan: null, credits: null, calls: null }
  }
  function seal(record) {
    if (record.awaiting || !record.pending.size || record.expected === null || record.pending.size + record.answered + record.completed.size < record.expected) return
    if (record.pending.size + record.answered + record.completed.size > record.expected) { failRun(record, 'CURSOR_TOOL_COUNT_MISMATCH'); return }
    if (record.handoffTimer) return
    record.handoffTimer = setTimeout(() => {
      record.handoffTimer = null
      if (record.closed || record.awaiting) return
      clearTimeout(record.batchTimer)
      record.awaiting = true
      const usage = usageEvent(record, record.segmentUsage, false); record.segmentUsage = {}
      if (usage) record.queue.push({ type: 'usage', usage })
      record.queue.push({ internal: 'tools' })
      record.resultTimer = setTimeout(() => { failRun(record, 'CURSOR_TOOL_RESULT_TIMEOUT'); void drop(record) }, 120000); record.resultTimer.unref?.()
    }, 1000); record.handoffTimer.unref?.()
  }
  async function pump(record) {
    try {
      for await (const frame of connectFrames(record.handle.body, record.controller.signal)) {
        record.lastHeard = clock()
        if (frame.end) { let ending; try { ending = JSON.parse(frame.data.toString('utf8') || '{}') } catch { fail('CURSOR_INVALID_CONNECT_END') }; if (ending.error) fail(/quota|limit|resource_exhausted/i.test(jsonKey(ending.error)) ? 'CURSOR_QUOTA' : /unauthenticated|permission_denied/i.test(jsonKey(ending.error)) ? 'CURSOR_AUTH_OR_PLAN_REJECTED' : 'CURSOR_CONNECT_FAILED'); if (!record.ended) fail('CURSOR_STREAM_TRUNCATED'); return }
        for (const message of fields(frame.data)) {
          if (message.num === 1) {
            for (const update of fields(message.data)) {
              const values = fields(update.data)
              if ([1, 4].includes(update.num)) { const text = string(values, 1); if (text) { if (record.awaiting) fail('CURSOR_DATA_DURING_TOOL_WAIT'); record.queue.push({ type: update.num === 1 ? 'text' : 'reasoning', payload: { text, index: 0 } }) } }
              else if (update.num === 14) { if (record.pending.size) fail('CURSOR_UNRESOLVED_TOOL_CALLS'); record.ended = true; const usage = usageEvent(record, usageFields(update.data), true); if (usage) record.queue.push({ type: 'usage', usage }); record.queue.push({ internal: 'done' }); return }
              else if (update.num === 27) { record.expected = number(values, 1); seal(record) }
              else if (update.num === 31) { const id = string(values, 1) || hash(update.data); if (!record.usageIds.has(id)) { record.usageIds.add(id); for (const [key, value] of Object.entries(usageFields(update.data, 1))) record.segmentUsage[key] = (record.segmentUsage[key] ?? 0) + value }; seal(record) }
              else if ([2, 3, 7].includes(update.num)) { const id = string(values, 1); if (id) { if (update.num === 2) record.started.add(id); if (update.num === 7) record.partial.add(id); if (update.num === 3 && record.partial.has(id) && !record.started.has(id) && !record.nativeIds.has(id)) record.completed.add(id) }; seal(record) }
            }
          } else if (message.num === 4) {
            const values = fields(message.data), id = number(values, 1)
            for (const request of values) if (request.num === 2) { const wanted = one(fields(request.data), 1)?.data.toString('hex') ?? '', blob = record.blobs.get(wanted), answer = blob ? proto().bytes(1, blob) : proto().bytes(2, proto().text(1, 'blob not found')); await send(record, proto().bytes(3, proto().number(1, id).bytes(2, answer)).buffer()) } else if (request.num === 3) await send(record, proto().bytes(3, proto().number(1, id).bytes(3, Buffer.alloc(0))).buffer())
          } else if (message.num === 2) {
            const call = readTool(message.data, record.tools), old = record.execs.get(call.requestId), identity = hash(call)
            if (old) { if (old.identity !== identity) fail('CURSOR_EXEC_ID_REUSED'); continue }
            record.execs.set(call.requestId, { identity })
            if (call.kind === 'tool') {
              if (record.awaiting || call.nativeId && record.nativeIds.has(call.nativeId)) fail('CURSOR_TOOL_ID_REUSED')
              if (call.nativeId) { record.nativeIds.add(call.nativeId); record.completed.delete(call.nativeId) }
              call.toolId = `call_cursor_${record.streamId.replace(/-/g, '')}_${call.requestId}`
              call.index = record.pending.size; record.pending.set(call.toolId, call)
              if (!record.batchTimer) { record.batchTimer = setTimeout(() => failRun(record, 'CURSOR_TOOL_BATCH_INCOMPLETE'), 60000); record.batchTimer.unref?.() }
              record.queue.push({ type: 'tool-call', payload: { index: call.index, toolId: call.toolId, name: call.name, fragment: JSON.stringify(call.arguments) } })
            } else if (call.kind === 'catalog') {
              const server = proto().text(1, 'tools').text(2, 'tools').text(7, 'connected'); for (const tool of record.tools) server.bytes(5, toolDefinition(tool))
              await send(record, proto().bytes(2, proto().number(1, call.requestId).text(15, call.execId).bytes(36, proto().bytes(1, proto().bytes(1, server)))).buffer()); await closeExec(record, call.requestId); record.answered++
            } else if (call.kind === 'environment') { await send(record, proto().bytes(2, proto().number(1, call.requestId).text(15, call.execId).bytes(10, proto().bytes(1, proto().bytes(1, proto().bytes(4, proto().text(1, 'linux').text(2, '/ofm-session').text(10, 'UTC')))))).buffer()); await closeExec(record, call.requestId) }
            else { await send(record, proto().bytes(5, proto().bytes(2, proto().number(1, call.requestId).text(2, 'not available'))).buffer()); await closeExec(record, call.requestId); record.answered++ }
            seal(record)
          }
        }
      }
      if (!record.ended && !record.closed) fail('CURSOR_STREAM_TRUNCATED')
    } catch (cause) { if (!record.closed) failRun(record, record.controller.signal.aborted && !record.error ? 'CURSOR_CANCELLED' : cause.code ?? 'CURSOR_STREAM_FAILED') }
  }
  async function start(request, context, key, tools, model) {
    const controller = new AbortController(), built = buildRun(request.input, tools, selectModel(model, request.input), `${hash([request.accountRef, request.sessionId ?? request.requestId]).slice(0, 8)}-${randomUUID().slice(9)}`)
    const record = { key, controller, context, streamId: randomUUID(), blobs: built.blobs, tools, queue: eventQueue(), outgoing: Promise.resolve(), appendSequence: 0, queuedBytes: 0, queuedMessages: 0, pending: new Map(), execs: new Map(), nativeIds: new Set(), started: new Set(), partial: new Set(), completed: new Set(), expected: null, answered: 0, segmentUsage: {}, reported: {}, usageIds: new Set(), inputMessages: clone(request.input.messages), awaiting: false, ended: false, closed: false, lastHeard: clock(), signature: hash([tools, request.modelId, request.input.reasoning_effort ?? null, request.input.service_tier ?? null]) }
    const abort = () => controller.abort(); context.signal?.addEventListener('abort', abort, { once: true })
    try {
      const opening = raw(context, 'run', { streamId: record.streamId }, controller.signal); opening.catch(() => {})
      await send(record, built.first); record.handle = await opening
      record.heartbeat = setInterval(() => { if (!record.awaiting && clock() - record.lastHeard > 240000) { failRun(record, 'CURSOR_STREAM_IDLE'); return }; void send(record, proto().bytes(7, Buffer.alloc(0)).buffer()).catch(() => {}); for (const call of record.pending.values()) void send(record, proto().bytes(5, proto().bytes(3, proto().number(1, call.requestId))).buffer()).catch(() => {}) }, 5000); record.heartbeat.unref?.()
      record.pump = pump(record); runs.set(key, record); return record
    } catch (cause) { await drop(record); throw cause }
    finally { context.signal?.removeEventListener('abort', abort) }
  }
  function validateResults(record, input) {
    if (!record.awaiting) fail('CURSOR_CONTINUATION_NOT_WAITING')
    const messages = input.messages ?? []
    if (hash(messages.slice(0, record.inputMessages.length)) !== hash(record.inputMessages)) fail('CURSOR_TOOL_HISTORY_MISMATCH')
    const suffix = messages.slice(record.inputMessages.length), assistant = suffix.shift()
    if (assistant?.role !== 'assistant' || assistant.tool_calls?.length !== record.pending.size || suffix.length !== record.pending.size || suffix.some(message => message.role !== 'tool') || new Set(suffix.map(message => message.tool_call_id)).size !== suffix.length) fail('CURSOR_TOOL_HISTORY_MISMATCH')
    const results = []
    for (const call of record.pending.values()) { const selected = assistant.tool_calls.find(value => value.id === call.toolId); if (!selected || selected.function?.name !== call.name || hash(parse(selected.function.arguments)) !== hash(call.arguments)) fail('CURSOR_TOOL_HISTORY_MISMATCH'); const message = suffix.find(message => message.tool_call_id === call.toolId); if (!message) fail('CURSOR_UNKNOWN_TOOL_RESULT'); results.push([call, toolResult(call, message)]) }
    return results
  }
  async function* execute(request, context) {
    const key = hash([scope(request, context), request.sessionId ?? request.requestId]); if (executing.has(key)) fail('CURSOR_SESSION_BUSY'); executing.add(key)
    let record = runs.get(key), sequence = 0, finished = false, abort, attached = false
    try {
      if (request.kind !== 'chat' || typeof request.modelId !== 'string') fail('CURSOR_REQUEST_UNSUPPORTED')
      if (!request.input || typeof request.input !== 'object' || !Array.isArray(request.input.messages)) fail('CURSOR_MESSAGES_REQUIRED')
      const tools = toolsOf(request.input), signature = hash([tools, request.modelId, request.input.reasoning_effort ?? null, request.input.service_tier ?? null])
      let results
      if (record) { if (record.signature !== signature) fail('CURSOR_TOOL_CATALOG_CHANGED_DURING_CALL'); results = validateResults(record, request.input) }
      else { if (runs.size >= 16) fail('CURSOR_CONCURRENCY_LIMIT'); const catalog = await models({ accountRef: request.accountRef }, context), model = catalog.find(model => model.id === request.modelId); if (!model) fail('CURSOR_MODEL_UNAVAILABLE'); record = await start(request, context, key, tools, model) }
      attached = true; abort = () => { record.queue.push({ internal: 'cancelled' }); record.controller.abort() }; context.signal?.addEventListener('abort', abort, { once: true }); open(context.signal)
      yield { requestId: request.requestId, sequence: sequence++, type: 'start', payload: { providerId: 'cursor', modelId: request.modelId, transport: 'cursor-connect-http1' } }
      if (results) {
        record.awaiting = false; clearTimeout(record.resultTimer); record.inputMessages = clone(request.input.messages); record.expected = null; record.answered = 0; record.completed.clear(); record.partial.clear(); record.started.clear(); record.batchTimer = null
        // Reserve all results before the first write; an uncertain append is never replayed.
        record.pending.clear(); record.resultSubmitted = true
        for (const [call, bytes] of results) { await send(record, bytes); await closeExec(record, call.requestId) }
      }
      for (;;) {
        const event = await record.queue.next()
        if (context.signal?.aborted || event?.internal === 'cancelled') { yield { requestId: request.requestId, sequence: sequence++, type: 'cancelled', reason: 'CURSOR_CANCELLED' }; finished = true; break }
        if (!event) fail('CURSOR_STREAM_TRUNCATED')
        scope(request, context)
        if (event.internal === 'error') fail(event.code)
        if (event.internal === 'tools') { yield { requestId: request.requestId, sequence: sequence++, type: 'finish', reason: 'tool_calls' }; finished = true; break }
        if (event.internal === 'done') { yield { requestId: request.requestId, sequence: sequence++, type: 'finish', reason: 'stop' }; finished = true; break }
        yield { requestId: request.requestId, sequence: sequence++, ...event }
      }
    } finally {
      executing.delete(key); if (abort) context.signal?.removeEventListener('abort', abort)
      if (record && attached && (!finished || record.ended || context.signal?.aborted)) await drop(record)
    }
  }
  return { adapter: { begin, step, refresh }, credentialBindings: binding, requestProfiles, signers: { 'cursor-auth': signer }, beforeRequest, services: { beforeRequest, execute, read: { methods: { 'models.list': models, 'models.refresh': (input, context) => models(input, context, true), 'usage.read': usage } } }, onHttpFailure({ status, diagnostic }) { const text = typeof diagnostic === 'string' ? diagnostic : jsonKey(diagnostic); return { code: /quota|resource_exhausted|usage limit/i.test(text) ? 'CURSOR_QUOTA' : status === 401 ? 'CURSOR_AUTH_REJECTED' : /max mode/i.test(text) ? 'CURSOR_MAX_MODE_REQUIRED' : 'CURSOR_UPSTREAM', message: 'Cursor rejected the request.', stage: 'request', retryable: status === 429 || status >= 500, details: { status } } }, async close() { closed = true; await Promise.allSettled([...runs.values()].map(drop)); catalogs.clear(); flights.clear() } }
}
