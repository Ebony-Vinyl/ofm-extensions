import {
  PACKAGE_ID, VERSION, PROVIDER_IDS, PROVIDER_DETAILS, providerDescriptors, descriptorOf,
  listModels, readUsage, clone, fail, record, safeId, scopedAccount,
} from './protocol.mjs'
import { bytes, digestHex, hmacBytes, hex, base64 } from './bytes.mjs'

const auth = (target, name, secret, prefix = '') => ({ target, name, secret, ...(prefix ? { prefix } : {}) })
const json = { accept: 'application/json' }
const lobsterClientVersion = '2026.9.4'
const bearer = key => [auth('header', 'authorization', key, 'Bearer ')]

export const CREDENTIAL_BINDINGS = Object.freeze({
  'hub-astudio': {
    chat: [auth('header', 'authorization', 'apiKey', 'Bearer ')],
    models: [auth('header', 'authorization', 'accessToken', 'Bearer ')],
    usage: [auth('header', 'cookie', 'sessionCookie')],
  },
  'hub-accio': {
    chat: [auth('body', 'token', 'accessToken')],
    models: [auth('body', 'token', 'accessToken')],
    usage: [auth('query', 'accessToken', 'accessToken')],
  },
  'hub-lobsterai': { chat: bearer('accessToken'), models: bearer('accessToken'), usage: bearer('accessToken') },
  'hub-magicrew': {
    chat: [auth('header', 'authorization', 'apiKey', 'Bearer '), auth('header', 'organization-code', 'organizationCode')],
    models: [auth('header', 'authorization', 'token', 'Bearer '), auth('header', 'organization-code', 'organizationCode')],
    usage: [auth('header', 'authorization', 'token', 'Bearer '), auth('header', 'organization-code', 'organizationCode')],
  },
  'hub-magicrew-intl': {
    chat: [auth('header', 'authorization', 'apiKey', 'Bearer '), auth('header', 'organization-code', 'organizationCode')],
    models: [auth('header', 'authorization', 'token', 'Bearer '), auth('header', 'organization-code', 'organizationCode')],
    usage: [auth('header', 'authorization', 'token', 'Bearer '), auth('header', 'organization-code', 'organizationCode')],
  },
  'hub-autoclaw': {
    chat: [auth('header', 'X-Authorization', 'accessToken', 'Bearer ')],
    models: [auth('header', 'X-Authorization', 'accessToken', 'Bearer ')],
    usage: [auth('header', 'Authorization', 'accessToken', 'Bearer ')],
  },
  'hub-autoclaw-cn': {
    chat: [auth('header', 'X-Authorization', 'accessToken', 'Bearer ')],
    models: [auth('header', 'X-Authorization', 'accessToken', 'Bearer ')],
    usage: [auth('header', 'Authorization', 'accessToken', 'Bearer ')],
  },
  'hub-loomy': {
    chat: [auth('header', 'authorization', 'accessToken', 'Bearer ')],
    models: [auth('header', 'token', 'accessToken')],
    usage: [auth('header', 'token', 'accessToken')],
  },
  'hub-monkeycode': {
    chat: [auth('header', 'x-api-key', 'apiKey')],
    models: [],
    usage: [auth('header', 'cookie', 'sessionCookie')],
  },
  'hub-monkeycode-intl': {
    chat: [auth('header', 'x-api-key', 'apiKey')],
    models: [],
    usage: [auth('header', 'cookie', 'sessionCookie')],
  },
  'hub-qiniu': {
    chat: [auth('header', 'authorization', 'apiKey', 'Bearer ')],
    models: [],
    usage: [auth('header', 'authorization', 'accessKey')],
  },
})

const profilesFor = () => {
  const out = {}
  for (const providerId of PROVIDER_IDS) {
    const detail = PROVIDER_DETAILS[providerId]
    const [chatOrigin, chatPath] = providerId === 'hub-astudio' ? [null, null] : endpointParts(detail.endpoints.chat)
    out[`${providerId}.chat`] = {
      providerId, origin: chatOrigin, path: chatPath, method: 'POST',
      staticHeaders: providerId === 'hub-lobsterai' ? {
        accept: 'application/json', 'content-type': 'application/json',
        'X-LobsterAI-Client-Capabilities': 'chat,vision,tools', 'X-LobsterAI-Client-Version': lobsterClientVersion,
        'User-Agent': `LobsterAI/${lobsterClientVersion}`,
      } : { 'content-type': 'application/json' },
      credentialBindings: clone(CREDENTIAL_BINDINGS[providerId].chat),
      responseProtocol: detail.responseProtocol,
      ...(providerId === 'hub-monkeycode' || providerId === 'hub-monkeycode-intl' ? { signerId: 'providers-hub.monkeycode' } : {}),
      ...(providerId === 'hub-qiniu' ? {} : {}),
      ...(providerId === 'hub-autoclaw' || providerId === 'hub-autoclaw-cn' ? { signingMode: 'provider-prepared' } : {}),
    }
    if (!detail.endpoints.models.startsWith('static:')) {
      const [origin, path] = endpointParts(detail.endpoints.models)
      out[`${providerId}.models`] = {
        providerId, origin, path, method: providerId === 'hub-accio' ? 'POST' : 'GET',
        staticHeaders: providerId.startsWith('hub-magicrew') ? {
          accept: 'application/json', 'content-type': 'application/json', origin: providerId === 'hub-magicrew' ? 'https://www.letsmagic.cn' : 'https://www.magicrew.ai',
        } : providerId === 'hub-lobsterai' ? {
          ...json, 'X-LobsterAI-Client-Capabilities': 'chat,vision,tools', 'X-LobsterAI-Client-Version': lobsterClientVersion,
          'User-Agent': `LobsterAI/${lobsterClientVersion}`,
        } : json,
        credentialBindings: clone(CREDENTIAL_BINDINGS[providerId].models),
        ...(providerId === 'hub-autoclaw' || providerId === 'hub-autoclaw-cn' ? { signerId: 'providers-hub.autoclaw' } : {}),
      }
    }
    const [usageOrigin, usagePath] = endpointParts(detail.endpoints.usage)
    out[`${providerId}.usage`] = {
      providerId, origin: usageOrigin, path: usagePath.split('?')[0], method: 'GET',
      staticHeaders: providerId === 'hub-lobsterai' ? {
        ...json, 'X-LobsterAI-Client-Capabilities': 'chat,vision,tools', 'X-LobsterAI-Client-Version': lobsterClientVersion,
        'User-Agent': `LobsterAI/${lobsterClientVersion}`,
      } : json,
      credentialBindings: clone(CREDENTIAL_BINDINGS[providerId].usage),
      ...(providerId === 'hub-autoclaw' || providerId === 'hub-autoclaw-cn' ? { signerId: 'providers-hub.autoclaw-wallet' } : {}),
      ...(providerId === 'hub-qiniu' ? { signerId: 'providers-hub.qiniu-usage', queryKeys: ['start', 'end', 'g'] } : {}),
      ...(providerId.startsWith('hub-monkeycode') ? { credentialOptional: true } : {}),
    }
  }
  // AStudio inference base_url is supplied by the authenticated account's model config,
  // not a fixed gateway origin. The prepare step admits only HTTPS *.xf-yun.com hosts.
  out['hub-astudio.chat'] = {
    providerId: 'hub-astudio', originPattern: 'https://*.xf-yun.com', path: '{modelBasePath}/chat/completions',
    method: 'POST', staticHeaders: { 'content-type': 'application/json' },
    credentialBindings: clone(CREDENTIAL_BINDINGS['hub-astudio'].chat), responseProtocol: 'openai-chat',
  }
  // The regional AutoClaw signer uses the provider's public app id/key and timestamp.
  for (const providerId of ['hub-autoclaw', 'hub-autoclaw-cn']) {
    for (const operation of ['chat', 'models', 'usage']) {
      const profile = out[`${providerId}.${operation}`]
      if (profile) profile.signerId = 'providers-hub.autoclaw'
    }
  }
  // Qiniu quota requires a canonical-request HMAC, not a bearer API-key header.
  out['hub-qiniu.usage'].credentialBindings = []
  return out
}

function endpointParts(value) {
  const url = new URL(value)
  if (url.protocol !== 'https:' || url.username || url.password) fail('HUB_ENDPOINT_INVALID')
  return [url.origin, url.pathname]
}
export const REQUEST_PROFILES = Object.freeze(profilesFor())

function secretOf(credential, key) {
  const value = credential?.secrets?.[key] ?? credential?.[key]
  if (typeof value !== 'string' || value.length === 0 || /[\u0000-\u001f\u007f]/.test(value)) fail('HUB_CREDENTIAL_INVALID')
  return value
}
function readInput(providerId, input) {
  if (!record(input)) fail('HUB_AUTH_INPUT_INVALID')
  const schema = descriptorOf(providerId).authMethods[0].inputSchema
  const properties = schema.properties
  if (Object.keys(input).some(key => !Object.hasOwn(properties, key))) fail('HUB_AUTH_INPUT_INVALID')
  for (const key of schema.required ?? []) secretOf({ [key]: input[key] }, key)
  const result = {}
  for (const [key, value] of Object.entries(input)) {
    if (typeof value !== 'string' || value.length > 65536 || /[\u0000-\u001f\u007f]/.test(value)) fail('HUB_AUTH_INPUT_INVALID')
    result[key] = value.trim()
  }
  if (providerId === 'hub-accio' && result.region !== undefined && !['cn', 'global'].includes(result.region)) fail('HUB_AUTH_INPUT_INVALID')
  if ((providerId === 'hub-qiniu') && ((result.accessKey && !result.secretKey) || (!result.accessKey && result.secretKey))) fail('HUB_QINIU_USAGE_CREDENTIAL_PAIR_REQUIRED')
  return result
}
function accountScope(input, context, providerId) {
  return scopedAccount(providerId, input ?? {}, context ?? {})
}
function requireTransport(ports) {
  if (!record(ports) || typeof ports.requestJson !== 'function') fail('HUB_REQUEST_JSON_PORT_REQUIRED')
  if (typeof ports.withCredential !== 'function') fail('HUB_PRIVATE_CREDENTIAL_PORT_REQUIRED')
}
function planFor(providerId, operation, context) {
  const profile = REQUEST_PROFILES[`${providerId}.${operation}`]
  if (!profile) return null
  let path = profile.path
  let body
  if (providerId === 'hub-accio' && (operation === 'models' || operation === 'usage')) body = operation === 'models' ? {} : undefined
  if (providerId === 'hub-autoclaw' || providerId === 'hub-autoclaw-cn') {
    if (operation === 'usage') path += '?biz_app_id=autoclaw'
  }
  if (providerId === 'hub-loomy' && operation === 'usage') path += '?pageNo=1&pageSize=1&recordType=all'
  if (providerId === 'hub-qiniu' && operation === 'usage') {
    const now = context?.now ?? Date.now()
    const shifted = new Date(now + 8 * 3600000)
    const start = Date.UTC(shifted.getUTCFullYear(), shifted.getUTCMonth(), shifted.getUTCDate()) - 8 * 3600000
    const end = Math.min(now, start + 86400000)
    path += `?start=${encodeURIComponent(new Date(start + 8 * 3600000).toISOString().replace('Z', '+08:00'))}`
      + `&end=${encodeURIComponent(new Date(end + 8 * 3600000).toISOString().replace('Z', '+08:00'))}&g=day`
  }
  return {
    requestId: context?.requestId ?? `providers-hub-${providerId}-${operation}`,
    transport: 'http', url: profile.origin + path, method: profile.method,
    ...(body === undefined ? {} : { body }), credentialRef: clone(context?.credentialRef),
  }
}
function validateServiceInput(input, context, providerId) {
  const accountRef = accountScope(input, context, providerId)
  if (context?.signal?.aborted) fail('HUB_CANCELLED')
  if (!context?.credentialRef || typeof context.credentialRef.id !== 'string' || !Number.isSafeInteger(context.credentialRef.revision)) fail('HUB_CREDENTIAL_REFERENCE_REQUIRED')
  return accountRef
}
function unwrapResult(answer) {
  if (answer?.status >= 400) fail('HUB_UPSTREAM_REJECTED')
  return answer?.body ?? answer?.data ?? answer
}
function timestampPrompt(body) {
  const textOfContent = value => typeof value === 'string' ? value : Array.isArray(value) ? value.map(item => typeof item?.text === 'string' ? item.text : '').find(Boolean) : ''
  if (typeof body?.system === 'string' && body.system) return body.system
  const instructions = Array.isArray(body?.instructions) ? body.instructions.map(textOfContent).filter(Boolean) : []
  if (instructions.length) return instructions.join('\n')
  for (const message of body?.messages ?? []) if (message?.role === 'system') return textOfContent(message.content)
  for (const message of body?.input ?? []) if (message?.role === 'developer' || message?.role === 'system') return textOfContent(message.content)
  return ''
}
function qiniuHeader(accessKey, secretKey, draft) {
  const url = new URL(draft.url)
  let canonical = `${draft.method} ${url.pathname}${url.search}\nHost: ${url.host}`
  const contentType = draft.headers?.['content-type'] ?? ''
  if (contentType) canonical += `\nContent-Type: ${contentType}`
  canonical += '\n\n'
  if (draft.body && contentType && contentType !== 'application/octet-stream') canonical += typeof draft.body === 'string' ? draft.body : new TextDecoder().decode(bytes(draft.body))
  const signature = base64(hmacBytes('sha1', secretKey, canonical)).replace(/[+/]/g, ch => ch === '+' ? '-' : '_')
  return `Qiniu ${accessKey}:${signature}`
}

export function createProvidersHubHostServices(ports) {
  requireTransport(ports)
  let closed = false
  const check = signal => { if (closed) fail('HUB_HOST_CLOSED'); if (signal?.aborted) fail('HUB_CANCELLED') }
  const adapter = Object.freeze({
    async begin(context) {
      check(context?.signal)
      if (!record(context) || context.packageId !== PACKAGE_ID || !PROVIDER_IDS.includes(context.providerId) || context.version !== undefined && context.version !== VERSION || context.method?.id !== 'api-key' || !safeId(context.transactionId) || typeof context.nonce !== 'string' || context.nonce.length < 16) fail('HUB_AUTH_CONTEXT_INVALID')
      const inputs = readInput(context.providerId, context.input ?? {})
      check(context.signal)
      return { state: 'completed', credential: { secrets: inputs } }
    },
    async step(context) { check(context?.signal); fail('HUB_AUTH_RESTART_REQUIRED') },
    async refresh(context) { check(context?.signal); fail('HUB_AUTH_RESTART_REQUIRED') },
  })
  const signers = Object.freeze({
    'providers-hub.monkeycode'(draft, context = {}) {
      check(context.signal)
      const credential = context.credential ?? {}
      const secret = secretOf(credential, 'signingSecret')
      let body
      try { body = JSON.parse(typeof draft.body === 'string' ? draft.body : new TextDecoder().decode(bytes(draft.body))) } catch { fail('HUB_MONKEYCODE_BODY_INVALID') }
      return { ...draft, headers: { ...draft.headers, 'X-OhMyAgent-Signature': `v1=${hex(hmacBytes('sha256', secret, timestampPrompt(body)))}` } }
    },
    'providers-hub.autoclaw'(draft, context = {}) {
      check(context.signal)
      const timestamp = String(Math.floor((context.now ?? Date.now()) / 1000))
      const signature = digestHex('md5', `100003&${timestamp}&38d2391985e2369a5fb8227d8e6cd5e5`)
      return { ...draft, headers: { ...draft.headers, 'X-Version': '2.1.1', 'X-Auth-Appid': '100003', 'X-Auth-TimeStamp': timestamp, 'X-Auth-Sign': signature, 'X-Product': 'autoclaw' } }
    },
    'providers-hub.qiniu-usage'(draft, context = {}) {
      check(context.signal)
      const credential = context.credential ?? {}
      return { ...draft, headers: { ...draft.headers, authorization: qiniuHeader(secretOf(credential, 'accessKey'), secretOf(credential, 'secretKey'), draft) } }
    },
  })

  async function readCatalog(input, context, providerId, refresh = false) {
    check(context?.signal)
    const ref = validateServiceInput(input, context, providerId)
    const localOnly = providerId === 'hub-monkeycode' || providerId === 'hub-monkeycode-intl'
    if (localOnly) return listModels(providerId, { accountRef: ref }, context)
    const profile = REQUEST_PROFILES[`${providerId}.models`]
    if (!profile) return listModels(providerId, { accountRef: ref }, context)
    const plan = planFor(providerId, 'models', context)
    const fetchData = async credential => {
      check(context.signal)
      const response = await ports.requestJson(plan, {
        credential: clone(credential), credentialBindings: clone(profile.credentialBindings), signal: context.signal,
        timeoutMs: 15000, retry: { maxAttempts: 1 }, ...(profile.signerId ? { signer: signers[profile.signerId] } : {}),
      })
      check(context.signal)
      return unwrapResult(response)
    }
    if (providerId === 'hub-qiniu') {
      const answer = await ports.requestJson(plan, { signal: context.signal, timeoutMs: 15000, retry: { maxAttempts: 1 } })
      return listModels(providerId, { accountRef: ref, catalogPayload: unwrapResult(answer) }, context)
    }
    const answer = await ports.withCredential(ref, fetchData, { signal: context.signal, expectedRevision: context.expectedRevision, credentialRef: clone(context.credentialRef) })
    return listModels(providerId, { accountRef: ref, catalogPayload: answer }, context)
  }
  async function readQuota(input, context, providerId) {
    check(context?.signal)
    const ref = validateServiceInput(input, context, providerId)
    const profile = REQUEST_PROFILES[`${providerId}.usage`]
    const plan = planFor(providerId, 'usage', context)
    if (!profile || !plan) return readUsage(providerId, {}, ref, context.now)
    return ports.withCredential(ref, async credential => {
      check(context.signal)
      if (providerId.startsWith('hub-monkeycode') && !credential?.secrets?.sessionCookie) return readUsage(providerId, {}, ref, context.now)
      if (providerId === 'hub-qiniu' && (!credential?.secrets?.accessKey || !credential?.secrets?.secretKey)) return readUsage(providerId, {}, ref, context.now)
      const response = await ports.requestJson(plan, {
        credential: clone(credential), credentialBindings: clone(profile.credentialBindings), signal: context.signal,
        timeoutMs: 15000, retry: { maxAttempts: 1 }, ...(profile.signerId ? { signer: signers[profile.signerId] } : {}),
      })
      check(context.signal)
      return readUsage(providerId, unwrapResult(response), ref, context.now)
    }, { signal: context.signal, expectedRevision: context.expectedRevision, credentialRef: clone(context.credentialRef) })
  }

  const methods = {}
  for (const providerId of PROVIDER_IDS) {
    methods[`${providerId}.models.list`] = (input, context) => readCatalog(input, context, providerId)
    methods[`${providerId}.models.refresh`] = (input, context) => readCatalog(input, context, providerId, true)
    methods[`${providerId}.usage.read`] = (input, context) => readQuota(input, context, providerId)
  }
  // The production candidate asks a registration for standard method names. One
  // host serves all eleven providerIds, so dispatch on the account's provider
  // instead of exposing only prefixed aliases.
  const providerFor = (input, context) => {
    const providerId = context?.providerId ?? input?.accountRef?.providerId
    if (!PROVIDER_IDS.includes(providerId)) fail('HUB_ACCOUNT_SCOPE_MISMATCH')
    if (input?.accountRef && context?.accountRef &&
        (input.accountRef.packageId !== context.accountRef.packageId || input.accountRef.providerId !== context.accountRef.providerId || input.accountRef.accountId !== context.accountRef.accountId)) fail('HUB_ACCOUNT_SCOPE_MISMATCH')
    return providerId
  }
  for (const [method, read] of [['models.list', readCatalog], ['models.refresh', (input, context, providerId) => readCatalog(input, context, providerId, true)], ['usage.read', readQuota]]) {
    methods[method] = (input, context) => read(input, context, providerFor(input, context))
  }
  const services = Object.freeze({ read: Object.freeze({ methods: Object.freeze(methods) }) })
  return Object.freeze({
    adapter,
    requestProfiles: clone(REQUEST_PROFILES),
    credentialBindings: clone(CREDENTIAL_BINDINGS),
    providerDescriptor: clone(providerDescriptors),
    services,
    integrationStatus: Object.freeze({
      providerApi: 'ofm-provider-api/3', sourceVersion: '0.13.6', providerCount: PROVIDER_IDS.length,
      realUpstream: 'NOT_RUN', dynamicAStudioEndpoint: 'account model-config row required',
      MonkeyCodeInternational: 'static protocol reviewed; live account not verified',
    }),
    signers,
    async close() { closed = true },
  })
}
