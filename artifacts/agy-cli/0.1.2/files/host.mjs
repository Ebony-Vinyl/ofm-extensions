import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { AGENT_FILE, AGENT_TEXT, DEFAULT_COMMANDS, TOKEN_FILE, decodeTokenFile, descriptor, fail, normalizedTools, parseModels, parseUsageReport, promptParts, promptUsage, restoreCommands, tokenCredential } from './protocol.mjs'
import { AcpConnection, initialize, selectModel } from './acp.mjs'
import { openToolServer } from './mcp.mjs'

const clone = value => structuredClone(value)
const canonical = value => Array.isArray(value) ? value.map(canonical) : value && typeof value === 'object' ? Object.fromEntries(Object.keys(value).sort().map(key => [key, canonical(value[key])])) : value
const digest = value => createHash('sha256').update(JSON.stringify(canonical(value))).digest('hex')
const required = value => { if (typeof value !== 'string' || !value.trim() || value.length > 65536 || /[\r\n\u0000]/.test(value)) fail('AGY_INVALID_AUTH_INPUT'); return value.trim() }
const accountData = credential => { try { return JSON.parse(credential.secrets.accountData) } catch { fail('AGY_INVALID_ACCOUNT_DATA') } }
const failure = (code, details) => Object.assign(new Error(code), { code, ...(details ?? {}) })
const EMPTY_REPLY_PROMPT = 'Your last reply was empty. Continue: make the tool call you were about to make, or give your answer.'
// Workspace seats end with this notice (Magpie 0.1.281, plugins#2857). Hold
// only a possible notice prefix so a quoted or continued reply still streams.
const PLAN_HEAD = /^⚠ You(?:(?:'ve| have) reached your (?:[A-Za-z0-9.+_-]+ ){0,6}(?:quota|usage) limit|r (?:[A-Za-z0-9.+_-]+ ){0,6}(?:quota|usage) limit has been reached)\b/i
const PLAN_LINE = /^⚠ You(?:(?:'ve| have) reached your (?:[A-Za-z0-9.+_-]+ ){0,6}(?:quota|usage) limit|r (?:[A-Za-z0-9.+_-]+ ){0,6}(?:quota|usage) limit has been reached)(?:\.(?: Contact your administrator to enable overages\.)?)?$/i
const PLAN_HOLD_MAX = 160
const PLAN_WORDS = ['quota limit', 'usage limit']
const PLAN_STARTS = [
  ["⚠ you've reached your ", PLAN_WORDS],
  ['⚠ you have reached your ', PLAN_WORDS],
  ['⚠ your ', PLAN_WORDS.map(words => words + ' has been reached')],
]
const PLAN_CONTACT = '. Contact your administrator to enable overages.'
function planHead(line) {
  if (PLAN_HEAD.test(line)) return 'full'
  if (line.includes('\n') || line.length > PLAN_HOLD_MAX) return null
  const lower = line.toLowerCase()
  const known = PLAN_STARTS.find(([start]) => lower.startsWith(start))
  if (!known) return PLAN_STARTS.some(([start]) => start.startsWith(lower)) ? 'partial' : null
  const [start, ends] = known
  const rest = lower.slice(start.length)
  for (let at = 0, words = 0; ; words++) {
    if (ends.some(end => end.startsWith(rest.slice(at)))) return 'partial'
    const space = rest.indexOf(' ', at)
    if (words === 6) return null
    if (space < 0) return /^[a-z0-9.+_-]+$/.test(rest.slice(at)) ? 'partial' : null
    if (!/^[a-z0-9.+_-]+$/.test(rest.slice(at, space))) return null
    at = space + 1
  }
}
function quotaCandidate(text) {
  const value = String(text ?? '').replace(/^\s+/, '')
  if (!value) return true
  if (value.length > 400) return false
  const lines = value.split('\n'), first = lines[0], head = planHead(first)
  if (head === null) return false
  if (head === 'partial') return lines.length === 1
  const matched = PLAN_HEAD.exec(first)
  if (!matched) return false
  const tail = first.slice(matched[0].length), allowed = ['.', PLAN_CONTACT]
  if (!allowed.some(item => item.toLowerCase().startsWith(tail.toLowerCase()))) return false
  return lines.slice(1).every(line => {
    const row = line.trim()
    return !row || 'error id: '.startsWith(row.toLowerCase()) || /^Error ID: [^\n]+$/i.test(row)
  })
}
function quotaReply(text) {
  const lines = String(text ?? '').trim().split('\n').map(line => line.trim()).filter(Boolean)
  if (!lines.length || !PLAN_LINE.test(lines[0])) return null
  return lines.slice(1).every(line => /^Error ID: \S+$/i.test(line)) ? lines[0] : null
}
const quotaFailure = () => failure('AGY_QUOTA', { status: 429, statusCode: 429, retryable: false })
function flushHeld(turn) {
  if (turn.holdText === null) return
  const text = turn.holdText
  turn.holdText = null
  if (text) turn.queue.push({ type: 'text', payload: { text, index: 0 } })
}
function queue() {
  const values = []; let resolve, closed = false, bytes = 0, overflow = false
  return { push(value) { if (closed) return; bytes += JSON.stringify(value).length; if (values.length >= 4096 || bytes > 8 * 1024 * 1024) { overflow = true; closed = true; values.length = 0 } else values.push(value); resolve?.(); resolve = null }, end() { closed = true; resolve?.(); resolve = null }, async next() { while (!values.length && !closed) await new Promise(done => { resolve = done }); if (overflow) fail('AGY_STREAM_BACKPRESSURE'); const value = values.shift(); if (value) bytes -= JSON.stringify(value).length; return value }, get length() { return values.length } }
}
function resultContent(message) {
  if (typeof message.content === 'string') return { content: [{ type: 'text', text: message.content || '(no output)' }], isError: message.is_error === true }
  const content = (message.content ?? []).map(part => {
    if (part.type === 'text') return { type: 'text', text: String(part.text ?? '') }
    if (part.type === 'image_url') { const match = /^data:(image\/(?:png|jpeg|webp|gif));base64,([A-Za-z0-9+/]+={0,2})$/.exec(part.image_url?.url ?? ''); if (match && match[2].length < 20 * 1024 * 1024) return { type: 'image', mimeType: match[1], data: match[2] } }
    fail('AGY_TOOL_RESULT_CONTENT_UNSUPPORTED')
  })
  return { content: content.length ? content : [{ type: 'text', text: '(no output)' }], isError: message.is_error === true }
}
/** All executable selection, private home access, and child I/O are supplied by the trusted host. */
export function createAgyCliHostServices({ authPorts = {}, processPorts = {}, clock = () => Date.now() } = {}) {
  let closed = false
  const logins = new Map(), sessions = new Map(), active = new Set(), catalogs = new Map(), modelFlights = new Map(), accountLocks = new Map(), executing = new Set()
  function open(signal) { if (closed || signal?.aborted) fail(signal?.aborted ? 'AGY_CANCELLED' : 'AGY_CLOSED') }
  function scope(input, context) { open(context?.signal); if (input?.accountRef?.packageId !== 'agy-cli' || input.accountRef.providerId !== 'agy-cli' || JSON.stringify(input.accountRef) !== JSON.stringify(context?.accountRef)) fail('AGY_ACCOUNT_SCOPE'); return digest([input.accountRef, context.expectedRevision, context.artifactDigest]) }
  async function withAccountLock(ref, signal, work) {
    const key = JSON.stringify(ref), previous = accountLocks.get(key) ?? Promise.resolve()
    let release; const hold = new Promise(done => { release = done }), tail = previous.catch(() => {}).then(() => hold)
    accountLocks.set(key, tail)
    try { await previous.catch(() => {}); open(signal); return await work() } finally { release(); if (accountLocks.get(key) === tail) accountLocks.delete(key) }
  }
  async function spawn(profileId, { credential, context = {}, sessionId = randomUUID(), input, signal, privateFiles = [] } = {}) {
    open(signal)
    if (typeof processPorts.open !== 'function') fail('NATIVE_PROCESS_PROFILE_NOT_READY')
    const accountRef = context.accountRef ?? input?.accountRef ?? { packageId: 'agy-cli', providerId: 'agy-cli', accountId: `auth-${digest(input?.transactionId ?? sessionId).slice(0, 32)}` }
    const files = [...privateFiles]
    if (credential) files.unshift({ root: 'home', path: TOKEN_FILE, text: JSON.stringify(decodeTokenFile(credential.secrets.tokenFile)) })
    if (profileId === 'acp') files.push({ root: 'workspace', path: AGENT_FILE, text: AGENT_TEXT })
    const homeId = credential ? accountData(credential).loginId : `auth-${digest(input?.transactionId ?? sessionId).slice(0, 32)}`
    if (!/^[A-Za-z0-9_-]{1,128}$/.test(homeId ?? '')) fail('AGY_INVALID_HOME_ID')
    const transactionId = input?.transactionId ?? context.transactionId
    const handle = await processPorts.open({ helperId: 'agy', profileId, accountRef: clone(accountRef), homeId, sessionId, ...(context.credentialRef ? { credentialRef: clone(context.credentialRef) } : {}), ...(Number.isSafeInteger(context.expectedRevision) ? { expectedRevision: context.expectedRevision } : {}), ...(context.artifactDigest ? { artifactDigest: context.artifactDigest } : {}), ...(transactionId ? { transactionId } : {}), isolatedHome: true, privateFiles: files, environment: { SSH_CONNECTION: '127.0.0.1 0 127.0.0.1 0' }, signal })
    if (!handle || typeof handle.write !== 'function' || typeof handle.close !== 'function' || !handle.output?.[Symbol.asyncIterator] || typeof handle.workspace !== 'string' || !handle.exit?.then || typeof handle.readPrivateFile !== 'function') { await handle?.close?.(); fail('AGY_PROCESS_PORT_INVALID') }
    active.add(handle)
    return handle
  }
  async function stop(handle) { if (!handle) return; active.delete(handle); await handle.close().catch(() => {}) }
  async function privateAccount(context, operation) { if (typeof authPorts.withCredential !== 'function') fail('AGY_PRIVATE_CREDENTIAL_PORT_REQUIRED'); return authPorts.withCredential(context.accountRef, ({ credential, signal }) => operation(credential, signal), { signal: context.signal, expectedRevision: context.expectedRevision, credentialRef: context.credentialRef }) }
  function callbacks(record) {
    return {
      onNotification(method, params) {
        if (method !== 'session/update' || record.session && params?.sessionId !== record.session.sessionId) return
        const update = params?.update
        if (!update) return
        if (update.sessionUpdate === 'config_option_update' && Array.isArray(update.configOptions) && record.session) record.session.configOptions = clone(update.configOptions)
        if (update.sessionUpdate === 'available_commands_update' && Array.isArray(update.availableCommands)) for (const command of update.availableCommands) if (/^[A-Za-z0-9_.:-]{1,128}$/.test(command?.name ?? '')) record.commands.add(command.name)
        if (!record.turn || !['agent_message_chunk', 'agent_thought_chunk'].includes(update.sessionUpdate) || update.content?.type !== 'text') return
        const text = update.content.text
        if (typeof text !== 'string' || !text) return
        const type = update.sessionUpdate === 'agent_message_chunk' ? 'text' : 'reasoning'
        record.turn.output = true
        if (type === 'text') {
          record.turn.text += text
          if (record.turn.holdText !== null) {
            record.turn.holdText += text
            if (!quotaCandidate(record.turn.holdText)) flushHeld(record.turn)
          } else if (quotaCandidate(text)) record.turn.holdText = text
          else record.turn.queue.push({ type, payload: { text, index: 0 } })
        } else {
          flushHeld(record.turn)
          record.turn.queue.push({ type, payload: { text, index: 0 } })
        }
      },
      async onRequest(method, params) {
        if (record.session && params?.sessionId !== record.session.sessionId) throw failure('AGY_UNKNOWN_SESSION')
        if (method !== 'session/request_permission') throw failure('AGY_UNSUPPORTED_CLIENT_REQUEST')
        const name = [params.toolCall?.title, params.toolCall?.name, params.toolCall?.toolName].filter(value => typeof value === 'string').map(value => /^(?:mcp\(ofm-tools\/([^()\s]+)\)|mcp_ofm-tools_(\S+)|ofm-tools\/(\S+))$/.exec(value.trim().replace(/\?$/, ''))).find(Boolean)
        const allowed = name && record.tools.some(tool => tool.name === (name[1] ?? name[2] ?? name[3]))
        const option = params.options?.find(option => option.kind === (allowed ? 'allow_once' : 'reject_once')) ?? params.options?.find(option => option.kind === 'reject_always')
        return option ? { outcome: { outcome: 'selected', optionId: option.optionId } } : { outcome: { outcome: 'cancelled' } }
      },
    }
  }
  async function createSession(credential, context, { key, tools = [], sessionId = randomUUID() } = {}) {
    const controller = new AbortController(), record = { key, controller, tools, commands: new Set(DEFAULT_COMMANDS), context, turn: null, session: null, handle: null, connection: null, lastUsed: clock(), busy: false, mcp: null, listed: tools.length === 0, idleTimer: null }
    const abort = () => controller.abort(); context.signal?.addEventListener('abort', abort, { once: true })
    try {
      open(context.signal)
      if (tools.length) record.mcp = await openToolServer(tools, call => acceptTool(record, call), { signal: controller.signal, onListed() { record.listed = true } })
      record.handle = await spawn('acp', { credential, context, sessionId, signal: controller.signal })
      record.connection = new AcpConnection(record.handle, { ...callbacks(record), signal: controller.signal })
      record.initial = await initialize(record.connection)
      const session = await record.connection.request('session/new', { cwd: record.handle.workspace, mcpServers: record.mcp ? [record.mcp.declaration] : [] })
      if (!session?.sessionId) fail('AGY_NO_SESSION_ID')
      record.session = session
      // No static fallback: account eligibility and the actual offered catalog must both succeed.
      parseModels(session, record.initial.agentCapabilities ?? {}, context.accountRef, clock())
      return record
    } catch (cause) { await dropSession(record); throw cause }
    finally { context.signal?.removeEventListener('abort', abort) }
  }
  async function dropSession(record) {
    if (!record || record.closed) return
    record.closed = true; record.controller.abort(); clearTimeout(record.idleTimer)
    if (record.turn) { for (const call of record.turn.pending.values()) call.resolve({ content: [{ type: 'text', text: 'The tool call was cancelled.' }], isError: true }); record.turn.queue.end() }
    await record.mcp?.close(); await record.connection?.close().catch(() => {}); await stop(record.handle)
    if (record.key && sessions.get(record.key) === record) sessions.delete(record.key)
  }
  async function tokenFromHandle(handle, loginId) { return tokenCredential(await handle.readPrivateFile({ root: 'home', path: TOKEN_FILE }), loginId) }
  async function probeCredential(credential, input, context = {}) {
    const record = await createSession(credential, { ...context, ...(input?.transactionId ? { transactionId: input.transactionId } : {}), accountRef: context.accountRef ?? input?.accountRef ?? { packageId: 'agy-cli', providerId: 'agy-cli', accountId: `auth-${digest(input?.transactionId ?? randomUUID()).slice(0, 32)}` }, signal: input?.signal ?? context.signal }, { sessionId: `auth-${randomBytes(12).toString('hex')}` })
    try { return await tokenFromHandle(record.handle, accountData(credential).loginId) } finally { await dropSession(record) }
  }
  async function finishImport(raw, input) {
    const initial = tokenCredential(raw, randomUUID()), credential = await probeCredential(initial, input), token = decodeTokenFile(credential.secrets.tokenFile)
    return { state: 'completed', credential, label: String(token.id_token_email || 'AGY CLI account').slice(0, 128), region: null, plan: null }
  }
  async function begin(input) {
    open(input.signal)
    if (!descriptor.authMethods.some(method => method.id === input.method?.id)) fail('AGY_AUTH_METHOD')
    if (input.method.id === 'session-json') return finishImport(required(input.input?.session), input)
    if (input.method.id === 'selected-import') {
      const selection = input.input?.selection
      if (!/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(selection ?? '') || typeof authPorts.atomcodeCli?.readSelected !== 'function') fail('AGY_EXPLICIT_IMPORT_SELECTION_REQUIRED')
      return finishImport(await authPorts.atomcodeCli.readSelected({ selection, maximumBytes: 262144, signal: input.signal }), input)
    }
    if (logins.has(input.transactionId)) fail('AGY_AUTH_ALREADY_STARTED')
    const controller = new AbortController(), abort = () => controller.abort()
    input.signal?.addEventListener('abort', abort, { once: true })
    let handle, timer
    try {
      handle = await spawn('login', { input, signal: controller.signal, sessionId: `login-${digest(input.transactionId).slice(0, 24)}` })
      let text = '', resolveLink, rejectLink
      const found = new Promise((resolve, reject) => { resolveLink = resolve; rejectLink = reject })
      const record = { controller, handle, nonce: input.nonce, transactionId: input.transactionId, exit: handle.exit, timer: null }
      const read = async source => { for await (const bytes of source) { text += new TextDecoder().decode(bytes); if (text.length > 262144) throw failure('AGY_LOGIN_OUTPUT_TOO_LARGE'); const match = /https:\/\/accounts\.google\.com\/[^\s"'<>]+/.exec(text); if (match) { const url = new URL(match[0]); if (!url.searchParams.get('state') || url.username || url.password) throw failure('AGY_LOGIN_URL_INVALID'); record.url = url.href; resolveLink(url.href) } } }
      record.readers = [read(handle.output), ...(handle.stderr?.[Symbol.asyncIterator] ? [read(handle.stderr)] : [])].map(promise => promise.catch(rejectLink))
      handle.exit.then(() => { if (!record.url) rejectLink(failure('AGY_LOGIN_EXITED')) }, () => rejectLink(failure('AGY_LOGIN_FAILED')))
      timer = setTimeout(() => rejectLink(failure('AGY_LOGIN_START_TIMEOUT')), 30000); timer.unref?.()
      const url = await found; clearTimeout(timer)
      record.timer = setTimeout(() => { logins.delete(input.transactionId); controller.abort(); void stop(handle) }, 600000); record.timer.unref?.()
      logins.set(input.transactionId, record)
      return { state: 'waiting', privateState: { loginId: input.transactionId }, presentation: { url, instructions: 'Complete Google sign-in, then paste the displayed code or final page URL.' } }
    } catch (cause) { controller.abort(); await stop(handle); throw cause }
    finally { clearTimeout(timer); input.signal?.removeEventListener('abort', abort) }
  }
  async function step(input) {
    open(input.signal)
    const record = logins.get(input.transactionId)
    if (!record || record.nonce !== input.nonce || input.privateState?.loginId !== input.transactionId) fail('AGY_AUTH_RESTART_REQUIRED')
    const abort = () => record.controller.abort()
    input.signal?.addEventListener('abort', abort, { once: true })
    let timer
    try {
      const value = required(input.input?.code)
      await record.handle.write(new TextEncoder().encode(`${value}\n`))
      const exit = await Promise.race([record.exit, new Promise((_resolve, reject) => { timer = setTimeout(() => reject(failure('AGY_LOGIN_FINISH_TIMEOUT')), 60000); timer.unref?.() })])
      open(input.signal)
      if (exit.code !== 0) fail('AGY_LOGIN_REJECTED')
      const raw = await record.handle.readPrivateFile({ root: 'home', path: TOKEN_FILE })
      return await finishImport(raw, input)
    } finally { clearTimeout(timer); clearTimeout(record.timer); logins.delete(input.transactionId); record.controller.abort(); input.signal?.removeEventListener('abort', abort); await stop(record.handle) }
  }
  async function refresh(input) {
    open(input.signal)
    return withAccountLock(input.accountRef, input.signal, () => probeCredential(input.credential, input, { accountRef: input.accountRef, expectedRevision: input.expectedRevision, signal: input.signal }))
  }
  async function beforeRequest(input, context) {
    scope(input, context); let expiry
    try { expiry = await privateAccount(context, credential => credential.expiresAt ?? 0) } catch (cause) { if (cause.code !== 'AUTH_ACCOUNT_UNAVAILABLE') throw cause; expiry = 0 }
    if (expiry - clock() < 120000) { if (typeof authPorts.refreshAccount !== 'function') fail('AGY_REFRESH_PORT_REQUIRED'); await authPorts.refreshAccount(context.accountRef, { expectedRevision: context.expectedRevision, signal: context.signal }) }
  }
  async function models(input, context, fresh = false) {
    const key = scope(input, context), old = catalogs.get(key)
    if (!fresh && old && clock() - old.at < 300000) return clone(old.rows)
    if (modelFlights.has(key)) return clone(await modelFlights.get(key))
    const task = withAccountLock(input.accountRef, context.signal, () => privateAccount(context, async credential => {
      const record = await createSession(credential, context)
      try { const rows = parseModels(record.session, record.initial.agentCapabilities ?? {}, input.accountRef, clock()); scope(input, context); catalogs.set(key, { rows: clone(rows), at: clock() }); return rows } finally { await dropSession(record) }
    }))
    modelFlights.set(key, task); try { return clone(await task) } finally { modelFlights.delete(key) }
  }
  async function usage(input, context) {
    scope(input, context)
    return withAccountLock(input.accountRef, context.signal, () => privateAccount(context, async credential => {
      const handle = await spawn('usage', { credential, context, sessionId: `usage-${randomBytes(12).toString('hex')}`, signal: context.signal })
      try {
        let output = '', size = 0; const decoder = new TextDecoder('utf-8', { fatal: true })
        const drainError = handle.stderr?.[Symbol.asyncIterator] ? (async () => { for await (const bytes of handle.stderr) { size += bytes.byteLength; if (size > 2 * 1024 * 1024) fail('AGY_USAGE_TOO_LARGE') } })() : Promise.resolve()
        for await (const bytes of handle.output) { size += bytes.byteLength; if (size > 2 * 1024 * 1024) fail('AGY_USAGE_TOO_LARGE'); output += decoder.decode(bytes, { stream: true }) }; output += decoder.decode()
        const exit = await handle.exit; await drainError
        if (exit.code !== 0) fail('AGY_USAGE_REJECTED')
        scope(input, context); return parseUsageReport(output, input.accountRef, clock())
      } finally { await stop(handle) }
    }))
  }
  function acceptTool(record, input) {
    const turn = record.turn
    if (!turn || turn.done || record.closed) return { content: [{ type: 'text', text: 'No active OFM request.' }], isError: true }
    flushHeld(turn)
    turn.toolCalled = true
    const toolId = `call_${randomBytes(12).toString('hex')}`
    return new Promise(resolve => {
      const call = { toolId, name: input.name, arguments: restoreCommands(input.arguments, record.commands), resolve, index: turn.calls.length }
      turn.pending.set(toolId, call); turn.calls.push(call)
      turn.queue.push({ type: 'tool-call', payload: { index: call.index, toolId, name: call.name, fragment: JSON.stringify(call.arguments) } })
      if (!turn.pauseTimer) { turn.pauseTimer = setTimeout(() => { turn.pauseTimer = null; if (!turn.done && turn.pending.size) turn.queue.push({ internal: 'tools' }) }, 10); turn.pauseTimer.unref?.() }
    })
  }
  function resumeTools(record, input) {
    const turn = record.turn, messages = input.messages ?? []
    if (!turn || !turn.pending.size) fail('AGY_NO_PENDING_TOOL_CALLS')
    if (digest(messages.slice(0, turn.inputMessages.length)) !== digest(turn.inputMessages)) fail('AGY_TOOL_HISTORY_MISMATCH')
    const extra = messages.slice(turn.inputMessages.length), assistant = extra.shift()
    if (assistant?.role !== 'assistant' || !Array.isArray(assistant.tool_calls)) fail('AGY_TOOL_HISTORY_MISMATCH')
    for (const call of turn.calls) {
      const provided = assistant.tool_calls.find(value => value.id === call.toolId)
      let arguments_; try { arguments_ = JSON.parse(provided?.function?.arguments ?? '{}') } catch { fail('AGY_TOOL_HISTORY_MISMATCH') }
      if (!provided || provided.function?.name !== call.name || digest(arguments_) !== digest(call.arguments)) fail('AGY_TOOL_HISTORY_MISMATCH')
    }
    if (assistant.tool_calls.length !== turn.calls.length || extra.length !== turn.pending.size || extra.some(message => message.role !== 'tool') || new Set(extra.map(message => message.tool_call_id)).size !== extra.length) fail('AGY_TOOL_HISTORY_MISMATCH')
    const results = []
    for (const message of extra) { const call = turn.pending.get(message.tool_call_id); if (!call) fail('AGY_UNKNOWN_TOOL_RESULT'); results.push([call, resultContent(message)]) }
    // Validate every result before releasing a single suspended upstream tool.
    turn.inputMessages = clone(messages)
    for (const [call, value] of results) { turn.pending.delete(call.toolId); call.resolve(value) }
    turn.calls = []
  }
  async function* executeBound(request, context) {
    const accountKey = scope(request, context)
    if (request.kind !== 'chat' || typeof request.modelId !== 'string') fail('AGY_REQUEST_UNSUPPORTED')
    const tools = normalizedTools(request.input), key = digest([accountKey, request.sessionId ?? request.requestId]), signature = digest([tools, request.modelId, request.input.reasoning_effort ?? null])
    let record = sessions.get(key), sequence = 0, finished = false, cancelled = false
    if (record?.busy) fail('AGY_SESSION_BUSY')
    if (record && record.signature !== signature) { if (record.turn && !record.turn.done) fail('AGY_TOOL_CATALOG_CHANGED_DURING_CALL'); await dropSession(record); record = null }
    if (!record) {
      if (sessions.size >= 16) { const idle = [...sessions.values()].filter(value => !value.busy && (!value.turn || value.turn.done)).sort((a, b) => a.lastUsed - b.lastUsed)[0]; if (!idle) fail('AGY_CONCURRENCY_LIMIT'); await dropSession(idle) }
      record = await privateAccount(context, credential => createSession(credential, context, { key, tools, sessionId: `conversation-${key.slice(0, 32)}` }))
      record.signature = signature; sessions.set(key, record)
    }
    record.busy = true; clearTimeout(record.idleTimer)
    const abort = () => { cancelled = true; if (record.session) void record.connection.notify('session/cancel', { sessionId: record.session.sessionId }).catch(() => {}); record.turn?.queue.push({ internal: 'cancelled' }); record.controller.abort() }
    context.signal?.addEventListener('abort', abort, { once: true })
    const startPrompt = (turn, prompt) => {
      turn.promise = record.connection.request('session/prompt', { sessionId: record.session.sessionId, prompt }, Math.min(request.timeoutMs ?? 300000, 600000)).then(
        result => { turn.done = true; clearTimeout(turn.pauseTimer); turn.queue.push({ internal: 'result', result }) },
        cause => { turn.done = true; clearTimeout(turn.pauseTimer); turn.queue.push({ internal: 'error', code: cause.code ?? 'AGY_ACP_REJECTED' }) }
      )
    }
    try {
      open(context.signal)
      yield { requestId: request.requestId, sequence: sequence++, type: 'start', payload: { providerId: 'agy-cli', modelId: request.modelId } }
      if (record.turn && !record.turn.done) resumeTools(record, request.input)
      else {
        if (record.turn?.done) {
          // This candidate opens a clean ACP session for a new completed turn, replaying explicit caller history.
          await dropSession(record)
          record = await privateAccount(context, credential => createSession(credential, context, { key, tools, sessionId: `conversation-${key.slice(0, 32)}` })); record.signature = signature; record.busy = true; sessions.set(key, record)
        }
        await selectModel(record.connection, record.session, request.modelId, request.input.reasoning_effort)
        const turn = { queue: queue(), pending: new Map(), calls: [], done: false, text: '', output: false, toolCalled: false, holdText: null, retried: false, inputMessages: clone(request.input.messages), pauseTimer: null }
        record.turn = turn
        const prompt = promptParts(request.input, record.initial.agentCapabilities ?? {}, { commands: record.commands })
        startPrompt(turn, prompt)
      }
      const turn = record.turn
      for (;;) {
        const event = await turn.queue.next()
        if (cancelled || context.signal?.aborted) { yield { requestId: request.requestId, sequence: sequence++, type: 'cancelled', reason: 'AGY_CANCELLED' }; finished = true; break }
        if (!event) fail('AGY_STREAM_TRUNCATED')
        scope(request, context)
        if (event.internal === 'error') throw event.code === 'AGY_QUOTA' ? quotaFailure() : failure(event.code)
        if (event.internal === 'tools') { if (!turn.pending.size) continue; yield { requestId: request.requestId, sequence: sequence++, type: 'finish', reason: 'tool_calls' }; finished = true; break }
        if (event.internal === 'result') {
          if (turn.pending.size) fail('AGY_UNRESOLVED_TOOL_CALLS')
          if (tools.length && !record.listed) fail('AGY_TOOLS_NOT_LISTED')
          if (event.result?.stopReason === 'cancelled') { yield { requestId: request.requestId, sequence: sequence++, type: 'cancelled', reason: 'AGY_UPSTREAM_CANCELLED' }; finished = true; break }
          if (event.result?.stopReason === 'refusal') fail('AGY_MODEL_REFUSED')
          if (!event.result?.stopReason) fail('AGY_MISSING_STOP_REASON')
          if (event.result.stopReason === 'end_turn' && !turn.output && !turn.toolCalled && !turn.calls.length && !turn.pending.size) {
            if (!turn.retried) {
              turn.retried = true
              turn.done = false
              turn.text = ''
              turn.output = false
              turn.calls = []
              turn.toolCalled = false
              turn.pending.clear()
              turn.pauseTimer = null
              turn.queue = queue()
              turn.holdText = null
              startPrompt(turn, [{ type: 'text', text: EMPTY_REPLY_PROMPT }])
              continue
            }
            throw failure('AGY_EMPTY_REPLY')
          }
          if (quotaReply(turn.text)) throw quotaFailure()
          if (turn.holdText !== null) {
            const text = turn.holdText
            turn.holdText = null
            yield { requestId: request.requestId, sequence: sequence++, type: 'text', payload: { text, index: 0 } }
          }
          const observed = promptUsage(event.result.usage, request.accountRef, clock())
          if (observed.state === 'known') yield { requestId: request.requestId, sequence: sequence++, type: 'usage', usage: observed }
          yield { requestId: request.requestId, sequence: sequence++, type: 'finish', reason: event.result.stopReason === 'max_tokens' ? 'length' : 'stop' }; finished = true; break
        }
        yield { requestId: request.requestId, sequence: sequence++, ...event }
      }
    } finally {
      context.signal?.removeEventListener('abort', abort); record.busy = false; record.lastUsed = clock()
      if (!finished || cancelled || context.signal?.aborted) await dropSession(record)
      else { record.idleTimer = setTimeout(() => { void dropSession(record) }, 300000); record.idleTimer.unref?.() }
    }
  }
  async function* execute(request, context) {
    const key = digest([scope(request, context), request.sessionId ?? request.requestId])
    if (executing.has(key)) fail('AGY_SESSION_BUSY')
    executing.add(key)
    try { yield* executeBound(request, context) } finally { executing.delete(key) }
  }
  async function cancel({ transactionId }) { const login = logins.get(transactionId); if (!login) return; logins.delete(transactionId); clearTimeout(login.timer); login.controller.abort(); await stop(login.handle) }
  return { adapter: { begin, step, refresh, cancel }, credentialBindings: [], requestProfiles: {}, beforeRequest, services: { beforeRequest, execute, read: { methods: { 'models.list': models, 'models.refresh': (input, context) => models(input, context, true), 'usage.read': usage } } }, async close() { closed = true; for (const login of logins.values()) { clearTimeout(login.timer); login.controller.abort(); await stop(login.handle) }; logins.clear(); await Promise.allSettled([...sessions.values()].map(dropSession)); await Promise.allSettled([...active].map(stop)); catalogs.clear(); modelFlights.clear() } }
}
