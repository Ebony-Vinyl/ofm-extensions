import os from 'node:os'
import { ID, BASE, MENU, USAGE, REFRESH, XL_SUFFIX, fail, record, scope, parseModels, parseUsage } from './protocol.mjs'
const safe = (value, required = true) => {
  if (!required && (value === undefined || value === '')) return null
  if (typeof value !== 'string' || !value || value.length > 65536 || /[\u0000-\u001f\u007f]/.test(value)) fail('KIMI_WORK_IMPORT_INVALID')
  return value
}
const ascii = value => String(value).replace(/[^\x20-\x7e]/g, '').slice(0, 256) || 'unknown'
// A Windows .cmd or .bat is never spawned bare: Node and Bun refuse without a shell, and the
// file may be one the user named. The escaping follows node-cross-spawn so cmd.exe sees the
// arguments the caller wrote.
const CMD_META = /([()\][%!^"\x60<>&|;, *?])/g
export function cmdArgument(value, doubleEscape) {
  let argument = String(value)
  if (/[\0\r\n]/.test(argument)) fail('KIMI_WORK_SPAWN_ARGUMENT_INVALID')
  argument = argument.replace(/(?=(\\+?)?)\1"/g, '$1$1\\"')
  argument = argument.replace(/(?=(\\+?)?)\1$/, '$1$1')
  argument = ('"' + argument + '"').replace(CMD_META, '^$1')
  return doubleEscape ? argument.replace(CMD_META, '^$1') : argument
}
export function kimiSpawnSpec(file, args, platform = process.platform, env = process.env) {
  if (platform !== 'win32' || !/\.(?:cmd|bat)$/i.test(file)) return { file, args, options: {} }
  if (/[\0\r\n]/.test(file)) fail('KIMI_WORK_SPAWN_ARGUMENT_INVALID')
  const doubleEscape = /node_modules[\\/]\.bin[\\/][^\\/]+\.cmd$/i.test(file)
  const command = [file.replace(CMD_META, '^$1'), ...args.map(argument => cmdArgument(argument, doubleEscape))].join(' ')
  return { file: env.ComSpec || env.COMSPEC || env.comspec || 'cmd.exe', args: ['/d', '/v:off', '/s', '/c', '"' + command + '"'], options: { windowsVerbatimArguments: true, windowsHide: true } }
}
const platformName = platform => platform === 'darwin' ? 'mac' : platform === 'win32' ? 'windows' : 'web'
export function tokenClaims(value) { try { const claims = JSON.parse(Buffer.from(value.split('.')[1], 'base64url')); return record(claims) ? claims : {} } catch { return {} } }
const expiry = token => { const value = Number(tokenClaims(token).exp) * 1000; return Number.isSafeInteger(value) && value > 0 ? value : null }
export function createKimiWorkHostServices({ authPorts = {}, clock = () => Date.now(), configuration = {} } = {}) {
  const platform = configuration.platform ?? process.platform, modelsCache = new Map()
  const webHeaders = { 'user-agent': 'kimi-code-cli/0.36.0', 'x-msh-platform': platformName(platform), 'x-msh-version': '3.2.20', 'r-timezone': configuration.timezone ?? 'Asia/Shanghai' }
  const workHeaders = { 'user-agent': 'kimi-code-cli/0.36.0', 'x-msh-platform': 'kimi-code-cli', 'x-msh-version': '0.36.0', 'x-msh-daimon-version': '0.6.10', 'x-msh-device-model': ascii(`${os.type()} ${os.release()} ${os.arch()}`), 'x-msh-device-name': ascii(os.hostname()), 'x-msh-os-version': ascii(os.release()) }
  const authVersion = '3.2.17', system = platform === 'darwin' ? 'Macintosh; Intel Mac OS X 10_15_7' : platform === 'win32' ? 'Windows NT 10.0; Win64; x64' : 'X11; Linux x86_64'
  const refreshHeaders = { ...webHeaders, 'x-msh-version': authVersion, 'user-agent': `Mozilla/5.0 (${system}) AppleWebKit/537.36 (KHTML, like Gecko) kimi-desktop/${authVersion} Chrome/150.0.7871.250 Electron/43.7.3 Safari/537.36`, 'x-language': configuration.language ?? 'en-US', 'connect-protocol-version': '1' }
  async function selected(selection, expectedUserId, signal) {
    if (typeof selection !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(selection) || typeof authPorts.desktopImport?.readSelected !== 'function') fail('KIMI_WORK_IMPORT_SELECTION_REQUIRED')
    const raw = await authPorts.desktopImport.readSelected({ selection, maximumBytes: 262144, signal })
    if (signal?.aborted) fail('CANCELLED')
    let document = raw
    if (typeof document === 'string') { try { document = JSON.parse(document.replace(/^\uFEFF/, '')) } catch { fail('KIMI_WORK_IMPORT_INVALID') } }
    const config = document?.config ?? document, work = config?.credentials?.kimiCode, member = config?.credentials?.kimiWeb
    const userId = safe(member?.userId)
    if (work?.baseUrl?.replace(/\/$/, '') !== BASE) fail('KIMI_WORK_ORIGIN_DENIED')
    let workKey
    if (!expectedUserId || userId === expectedUserId) workKey = safe(work.apiKey)
    else {
      const retained = document?.keys
      const match = retained?.v === 2 && Array.isArray(retained.keys) && retained.keys.find(row => row?.userId === expectedUserId)
      if (!match) fail('KIMI_WORK_ACCOUNT_NOT_HERE')
      workKey = safe(match.apiKey)
    }
    return { userId: expectedUserId ?? userId, workKey, ...(safe(document?.deviceId, false) ? { deviceId: document.deviceId } : {}), ...(userId === (expectedUserId ?? userId) ? { webAccess: safe(member.accessToken, false), webRefresh: safe(member.refreshToken, false) } : {}) }
  }
  const bootstrap = async (endpointId, credential, signal, body) => {
    if (typeof authPorts.bootstrapJson !== 'function') fail('KIMI_WORK_AUTH_PORT_UNAVAILABLE')
    return authPorts.bootstrapJson({ endpointId, ...(body === undefined ? {} : { body }) }, { credential, signal })
  }
  const memberCredential = async (credential, signal) => {
    if (credential.secrets.membershipMode === 'paired') return credential
    const local = await selected(credential.secrets.selection, credential.secrets.userId, signal)
    if (!local.webAccess) fail('KIMI_WORK_MEMBERSHIP_ACCOUNT_NOT_HERE')
    return { secrets: { ...credential.secrets, webAccess: local.webAccess } }
  }
  async function readCatalog(credential, accountRef, signal) {
    const gatewayPromise = bootstrap('kimi.models', credential, signal)
    const menuPromise = (async () => {
      let member = credential
      try { member = await memberCredential(credential, signal) } catch (error) { if (signal?.aborted) throw error; member = { secrets: { ...credential.secrets, webAccess: 'anonymous', memberAnonymous: 'true' } } }
      try { return await bootstrap('kimi.menu', member, signal, {}) }
      catch (error) { if (signal?.aborted) throw error; return bootstrap('kimi.menu', { secrets: { ...credential.secrets, memberAnonymous: 'true' } }, signal, {}) }
    })()
    const [gateway, menu] = await Promise.allSettled([gatewayPromise, menuPromise])
    if (signal?.aborted) fail('CANCELLED')
    if (gateway.status === 'rejected' && menu.status === 'rejected') throw gateway.reason
    const rows = parseModels(gateway.status === 'fulfilled' ? gateway.value : null, menu.status === 'fulfilled' ? menu.value : null, accountRef)
    modelsCache.set(JSON.stringify(accountRef), rows); return rows
  }
  async function refreshCredential({ credential, accountRef, signal }) {
    const old = credential.secrets, secrets = { ...old }
    try { const local = await selected(old.selection, old.userId, signal); secrets.workKey = local.workKey; if (local.deviceId) secrets.deviceId = local.deviceId }
    catch (error) { if (signal?.aborted) throw error }
    const until = expiry(secrets.webAccess)
    if (secrets.membershipMode === 'paired' && secrets.webRefresh && (until === null || until - clock() <= 60000) && Number(secrets.membershipRetryAt ?? 0) <= clock()) {
      try {
        const result = await bootstrap('kimi.refresh', { secrets }, signal, {}), access = safe(result?.access_token ?? result?.accessToken), refresh = safe(result?.refresh_token ?? result?.refreshToken)
        const nextExpiry = expiry(access), oldSubject = tokenClaims(secrets.webAccess).sub, newSubject = tokenClaims(access).sub
        if (!nextExpiry || nextExpiry <= clock() || oldSubject && newSubject && oldSubject !== newSubject) fail('KIMI_WORK_MEMBERSHIP_REFRESH_INVALID')
        secrets.webAccess = access; secrets.webRefresh = refresh; delete secrets.membershipRetryAt; delete secrets.membershipProblem
      } catch (error) {
        if (signal?.aborted) throw error
        // Work's key is independent. A membership failure must not revoke it.
        secrets.membershipProblem = 'renewal-failed'; secrets.membershipRetryAt = String(clock() + 60000)
      }
    }
    if (accountRef) modelsCache.delete(JSON.stringify(accountRef))
    return { secrets }
  }
  const complete = async ({ method, input, signal }) => {
    if (method.id !== 'desktop-import') fail('KIMI_WORK_AUTH_METHOD_UNAVAILABLE')
    const local = await selected(input?.selection, undefined, signal)
    const paired = input?.importMembership !== false && local.webAccess && local.webRefresh
    const secrets = { selection: input.selection, userId: local.userId, workKey: local.workKey, membershipMode: paired ? 'paired' : 'reference', ...(local.deviceId ? { deviceId: local.deviceId } : {}), ...(paired ? { webAccess: local.webAccess, webRefresh: local.webRefresh } : {}) }
    await bootstrap('kimi.models', { secrets }, signal)
    return { state: 'completed', credential: { secrets } }
  }
  const signer = async (draft, { credential, accountRef, signal }) => {
    if (signal?.aborted) fail('CANCELLED')
    const url = new URL(draft.url), secrets = credential?.secrets
    if (!secrets || url.search || url.hash || url.username || url.password) fail('KIMI_WORK_SIGNER_SCOPE_DENIED')
    if (url.href === REFRESH && draft.method === 'POST') return { ...draft, headers: { ...refreshHeaders, accept: 'application/json', 'content-type': 'application/json' }, body: Buffer.from(JSON.stringify({ refresh_token: safe(secrets.webRefresh) })) }
    if ([MENU, USAGE].includes(url.href) && draft.method === 'POST') return { ...draft, headers: { ...webHeaders, accept: 'application/json', 'content-type': 'application/json', ...(secrets.memberAnonymous === 'true' ? {} : { authorization: 'Bearer ' + safe(secrets.webAccess) }) }, body: Buffer.from('{}') }
    if (url.href !== BASE + '/models' && url.href !== BASE + '/chat/completions') fail('KIMI_WORK_SIGNER_SCOPE_DENIED')
    const headers = { ...workHeaders, 'content-type': 'application/json', accept: 'application/json', authorization: 'Bearer ' + safe(secrets.workKey), ...(secrets.deviceId ? { 'x-msh-device-id': secrets.deviceId } : {}) }
    if (url.pathname.endsWith('/models') && draft.method === 'GET') return { ...draft, headers }
    if (draft.method !== 'POST' || !url.pathname.endsWith('/chat/completions')) fail('KIMI_WORK_SIGNER_SCOPE_DENIED')
    const body = JSON.parse(Buffer.from(draft.body).toString('utf8')), wantsFast = body.model?.endsWith('-fast') || ['priority', 'fast'].includes(body.service_tier)
    if (wantsFast) {
      const rows = modelsCache.get(JSON.stringify(accountRef)) ?? await readCatalog(credential, accountRef, signal)
      const row = rows.find(row => row.upstreamId === body.model)
      if (row?.extensions.fastAvailable) { body.model = row.extensions.fastOf ?? row.upstreamId; delete body.service_tier; headers['x-kimi-model-speed'] = 'fast' }
      else if (body.model.endsWith('-fast')) fail('KIMI_WORK_FAST_NOT_AVAILABLE')
    }
    if (body.model?.endsWith(XL_SUFFIX)) {
      const rows = modelsCache.get(JSON.stringify(accountRef)) ?? await readCatalog(credential, accountRef, signal)
      const row = rows.find(item => item.upstreamId === body.model)
      if (!row?.extensions.xlContext) fail('KIMI_WORK_XL_NOT_AVAILABLE')
      body.model = row.extensions.xlOf; headers['x-kimi-context-length'] = String(row.extensions.xlContext)
    }
    return { ...draft, headers, body: Buffer.from(JSON.stringify(body)) }
  }
  const withCredential = (context, operation) => {
    scope(context.accountRef)
    if (typeof authPorts.withCredential !== 'function') fail('KIMI_WORK_CREDENTIAL_PORT_UNAVAILABLE')
    return authPorts.withCredential(context.accountRef, operation, { signal: context.signal, expectedRevision: context.expectedRevision })
  }
  const models = (_input, context) => withCredential(context, ({ credential, signal }) => readCatalog(credential, context.accountRef, signal))
  const usage = async (_input, context) => {
    try { return await withCredential(context, async ({ credential, signal }) => parseUsage(await bootstrap('kimi.usage', await memberCredential(credential, signal), signal, {}), context.accountRef, clock())) }
    catch (error) { if (context.signal?.aborted) throw error; return { ...parseUsage({}, context.accountRef, clock()), state: 'error', error: { code: 'KIMI_WORK_MEMBERSHIP_UNAVAILABLE', message: 'Membership quota needs reconnect or a temporary upstream recovery; Work inference is independent.', stage: 'usage', retryable: true } } }
  }
  const profile = (url, method = 'POST') => { const target = new URL(url); return { origin: target.origin, path: target.pathname, method, signerId: 'kimi-work-auth' } }
  return {
    adapter: { async begin(context) { return context.input?.selection ? complete(context) : { state: 'waiting', privateState: null } }, step: complete, refresh: refreshCredential }, credentialBindings: [],
    requestProfiles: { 'kimi.models': profile(BASE + '/models', 'GET'), 'kimi.menu': profile(MENU), 'kimi.usage': profile(USAGE), 'kimi.refresh': profile(REFRESH), 'kimi.chat': { ...profile(BASE + '/chat/completions'), responsePolicy: 'trusted-json-error-classifier' } },
    signers: { 'kimi-work-auth': signer },
    onHttpFailure({ endpointId, status, diagnostic }) { const text = JSON.stringify(diagnostic); return endpointId === 'kimi.chat' && status === 403 && /resource_exhausted|usage limit|billing cycle|insufficient balance|quota/i.test(text) ? { code: 'KIMI_WORK_QUOTA_EXHAUSTED', status: 429, kind: 'quota', retryable: false } : null },
    services: {
      async beforeRequest({ accountRef }, context) {
        const change = await withCredential(context, async ({ credential, signal }) => {
          const secrets = credential.secrets
          const workOperation = context.operation === 'request.execute' || context.operation === 'models.list' || context.operation === 'models.refresh'
          let changed = false
          if (workOperation) { const local = await selected(secrets.selection, secrets.userId, signal); changed = local.workKey !== secrets.workKey || local.deviceId && local.deviceId !== secrets.deviceId }
          const until = expiry(secrets.webAccess), due = secrets.membershipMode === 'paired' && secrets.webRefresh && (until === null || until - clock() <= 60000) && Number(secrets.membershipRetryAt ?? 0) <= clock()
          return !!(changed || due)
        })
        if (change) { if (typeof authPorts.refreshAccount !== 'function') fail('KIMI_WORK_REFRESH_PORT_UNAVAILABLE'); await authPorts.refreshAccount(accountRef, { expectedRevision: context.expectedRevision, signal: context.signal }) }
      },
      read: { methods: { 'models.list': models, 'models.refresh': models, 'usage.read': usage } },
    }, async close() { modelsCache.clear() },
  }
}
