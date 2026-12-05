import { digestHex } from './bytes.mjs'

export const PACKAGE_ID = 'providers-hub'
export const VERSION = '0.1.0'
export const UPSTREAM_VERSION = '0.13.6'
export const API_CONTRACT = 'ofm-provider-api/3'
export const PROVIDER_IDS = Object.freeze([
  'hub-astudio', 'hub-accio', 'hub-lobsterai', 'hub-magicrew', 'hub-magicrew-intl',
  'hub-autoclaw', 'hub-autoclaw-cn', 'hub-loomy', 'hub-monkeycode',
  'hub-monkeycode-intl', 'hub-qiniu',
])

const source = Object.freeze({
  version: UPSTREAM_VERSION,
  source: 'Static protocol review of magpie-providers-hub@0.13.6; live behavior NOT_RUN',
  verifiedAt: null,
  evidenceRef: 'source.json',
})
const clone = value => value === undefined ? undefined : structuredClone(value)
const fail = code => { throw Object.assign(new Error(code), { code }) }
const record = value => value !== null && typeof value === 'object' && !Array.isArray(value)
const safeId = value => typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(value)
const safeModelId = value => typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9._:/+-]{0,255}$/.test(value)
const numberOrNull = value => {
  const number = typeof value === 'number' || typeof value === 'string' && value.trim() !== '' ? Number(value) : NaN
  return Number.isFinite(number) && number >= 0 ? number : null
}
const timestampOrNull = value => {
  if (typeof value !== 'string' || value.trim() === '') return null
  const parsed = Date.parse(value)
  return Number.isFinite(parsed) ? new Date(parsed).toISOString() : null
}

const AUTH_INPUTS = Object.freeze({
  'hub-astudio': ['apiKey', 'sessionCookie', 'accessToken'],
  'hub-accio': ['accessToken', 'region'],
  'hub-lobsterai': ['accessToken', 'refreshToken'],
  'hub-magicrew': ['token', 'organizationCode', 'apiKey', 'refreshToken'],
  'hub-magicrew-intl': ['token', 'organizationCode', 'apiKey', 'refreshToken'],
  'hub-autoclaw': ['accessToken', 'refreshToken'],
  'hub-autoclaw-cn': ['accessToken', 'refreshToken'],
  'hub-loomy': ['accessToken'],
  'hub-monkeycode': ['apiKey', 'signingSecret', 'sessionCookie'],
  'hub-monkeycode-intl': ['apiKey', 'signingSecret', 'sessionCookie'],
  'hub-qiniu': ['apiKey', 'accessKey', 'secretKey'],
})

const apiKeySchema = properties => ({
  type: 'object', properties, required: Object.keys(properties).filter(key => properties[key].minLength === 1),
  additionalProperties: false,
})
const secret = { type: 'string', minLength: 1, maxLength: 65536, format: 'password' }
const optionalSecret = { type: 'string', maxLength: 65536, format: 'password' }
const authMethod = (providerId, properties) => [{
  id: 'api-key', label: `${providerId} access credentials`, kind: 'api-key',
  inputSchema: apiKeySchema(properties), resumable: false,
}]

const names = {
  'hub-astudio': 'AStudio (讯飞)',
  'hub-accio': 'Accio (阿里)',
  'hub-lobsterai': 'LobsterAI (有道龙虾)',
  'hub-magicrew': 'MagiCrew 国内版',
  'hub-magicrew-intl': 'MagiCrew 国际版',
  'hub-autoclaw': 'AutoClaw 国际版',
  'hub-autoclaw-cn': 'AutoClaw 国内版',
  'hub-loomy': 'Loomy (讯飞)',
  'hub-monkeycode': 'MonkeyCode',
  'hub-monkeycode-intl': 'MonkeyCode 国际版',
  'hub-qiniu': '七牛云 MaaS',
}

export const PROVIDER_DETAILS = Object.freeze({
  'hub-astudio': {
    name: names['hub-astudio'], region: 'cn',
    authMethods: authMethod('hub-astudio', { apiKey: secret, sessionCookie: optionalSecret, accessToken: optionalSecret }),
    endpoints: {
      chat: 'model-config-row:POST {row.base_url}/chat/completions',
      models: 'https://astronstudio-api-volces-prod.xf-yun.com/api/v1/model-manager/models',
      usage: 'https://agent.xfyun.cn/xingchen-studio/points/balance',
    },
    responseProtocol: 'openai-chat',
  },
  'hub-accio': {
    name: names['hub-accio'], region: 'cn+global',
    authMethods: authMethod('hub-accio', { accessToken: secret, region: { type: 'string', enum: ['cn', 'global'] } }),
    endpoints: {
      chat: 'https://phoenix-gw.alibaba.com/api/adk/llm/generateContent?sg_k={md5(requestId)}',
      models: 'https://phoenix-gw.alibaba.com/api/llm/config/v2',
      usage: 'https://phoenix-gw.alibaba.com/api/entitlement/currentSubscription?accessToken={credential}',
    },
    responseProtocol: 'accio-gemini-sse/1',
  },
  'hub-lobsterai': {
    name: names['hub-lobsterai'], region: 'global',
    authMethods: authMethod('hub-lobsterai', { accessToken: secret, refreshToken: optionalSecret }),
    endpoints: {
      chat: 'https://lobsterai-server.youdao.com/api/proxy/v1/chat/completions',
      models: 'https://lobsterai-server.youdao.com/api/models/available',
      usage: 'https://lobsterai-server.youdao.com/api/user/profile-summary',
    },
    responseProtocol: 'openai-chat',
  },
  'hub-magicrew': {
    name: names['hub-magicrew'], region: 'cn',
    authMethods: authMethod('hub-magicrew', { token: secret, organizationCode: optionalSecret, apiKey: optionalSecret, refreshToken: optionalSecret }),
    endpoints: {
      chat: 'https://i-magic-service.letsmagic.cn/v1/chat/completions',
      models: 'https://i-magic-service.letsmagic.cn/api/v1/flows/models',
      usage: 'https://i-magic-service.letsmagic.cn/api/v1/quota/points/total',
    },
    responseProtocol: 'openai-chat',
  },
  'hub-magicrew-intl': {
    name: names['hub-magicrew-intl'], region: 'global',
    authMethods: authMethod('hub-magicrew-intl', { token: secret, organizationCode: optionalSecret, apiKey: optionalSecret, refreshToken: optionalSecret }),
    endpoints: {
      chat: 'https://magic-service.magicrew.ai/v1/chat/completions',
      models: 'https://magic-service.magicrew.ai/api/v1/flows/models',
      usage: 'https://magic-service.magicrew.ai/api/v1/quota/points/total',
    },
    responseProtocol: 'openai-chat',
  },
  'hub-autoclaw': {
    name: names['hub-autoclaw'], region: 'global',
    authMethods: authMethod('hub-autoclaw', { accessToken: secret, refreshToken: optionalSecret }),
    endpoints: {
      chat: 'https://autoglm-api.autoglm.ai/autoclaw-proxy/proxy/autoclaw/chat/completions',
      models: 'https://autoglm-api.autoglm.ai/autoclaw-proxy/proxy/autoclaw-model-config',
      usage: 'https://autoglm-api.autoglm.ai/agent-assetmgr/api/v2/wallets?biz_app_id=autoclaw',
    },
    responseProtocol: 'openai-chat',
  },
  'hub-autoclaw-cn': {
    name: names['hub-autoclaw-cn'], region: 'cn',
    authMethods: authMethod('hub-autoclaw-cn', { accessToken: secret, refreshToken: optionalSecret }),
    endpoints: {
      chat: 'https://autoglm-acceleration-api.zhipuai.cn/autoclaw-proxy/proxy/autoclaw/chat/completions',
      models: 'https://autoglm-acceleration-api.zhipuai.cn/autoclaw-proxy/proxy/autoclaw-model-config',
      usage: 'https://autoglm-acceleration-api.zhipuai.cn/agent-assetmgr/api/v2/wallets?biz_app_id=autoclaw',
    },
    responseProtocol: 'openai-chat',
  },
  'hub-loomy': {
    name: names['hub-loomy'], region: 'cn',
    authMethods: authMethod('hub-loomy', { accessToken: secret }),
    endpoints: {
      chat: 'https://loomyad.xunfei.cn/api/v1/chat/completions',
      models: 'https://loomyad.xunfei.cn/api/v1/models',
      usage: 'https://loomyad.xunfei.cn/api/v1/points/records?pageNo=1&pageSize=1&recordType=all',
    },
    responseProtocol: 'openai-chat',
  },
  'hub-monkeycode': {
    name: names['hub-monkeycode'], region: 'cn',
    authMethods: authMethod('hub-monkeycode', { apiKey: secret, signingSecret: secret, sessionCookie: optionalSecret }),
    endpoints: {
      chat: 'https://proxy.monkeycode-ai.com/v1/messages',
      models: 'static: upstream reports GET /v1/models as HTTP 405',
      usage: 'https://monkeycode-ai.com/api/v1/users/wallet',
    },
    responseProtocol: 'monkeycode-anthropic-sse/1',
  },
  'hub-monkeycode-intl': {
    name: names['hub-monkeycode-intl'], region: 'global',
    authMethods: authMethod('hub-monkeycode-intl', { apiKey: secret, signingSecret: secret, sessionCookie: optionalSecret }),
    endpoints: {
      chat: 'https://proxy.monkeycode-ai.net/v1/messages',
      models: 'static: upstream reports GET /v1/models as HTTP 405',
      usage: 'https://monkeycode-ai.net/api/v1/users/wallet',
    },
    responseProtocol: 'monkeycode-anthropic-sse/1',
  },
  'hub-qiniu': {
    name: names['hub-qiniu'], region: 'cn',
    authMethods: authMethod('hub-qiniu', { apiKey: secret, accessKey: optionalSecret, secretKey: optionalSecret }),
    endpoints: {
      chat: 'https://api.qnaigc.com/v1/chat/completions',
      models: 'https://api.qnaigc.com/v1/models',
      usage: 'https://api.qiniu.com/ai/inapi/v3/stat/new?start={RFC3339}&end={RFC3339}&g=day',
    },
    responseProtocol: 'openai-chat',
  },
})

const fallbackRows = {
  'hub-astudio': [
    ['xopdsv4flash0731in', 'DeepSeek V4 Flash', null, null, false],
    ['spark-x', '讯飞星火 X', null, null, false],
  ],
  'hub-accio': [
    ['qwen-3-8-27b', 'Qwen 3.8 27B', 512000, 128000, true],
    ['qwen-3-8-flash', 'Qwen 3.8 Flash', 1000000, 1000000, true],
    ['glm-5-3-flash', 'GLM 5.3 Flash', 1000000, 1000000, true],
    ['deepseek-v4-1-flash', 'DeepSeek V4.1 Flash', 1000000, 1000000, true],
    ['minimax-m3', 'MiniMax M3', 1000000, 1000000, true],
    ['standard', 'Standard', 1000000, 1000000, true],
    ['qwen-3-5-a3b', 'Qwen 3.5 A3B', 256000, 256000, false],
    ['kimi-k2-6', 'Kimi K2.6', 256000, 256000, true],
    ['glm-5-3', 'GLM-5.3', 1000000, 1000000, false],
    ['glm-5-2', 'GLM 5.2', 1000000, 1000000, false],
    ['deepseek-v4-pro', 'DeepSeek V4 Pro', 1000000, 1000000, false],
    ['qwen-3-8-max', 'Qwen 3.8 Max', 1000000, 1000000, true],
    ['professional', 'Professional', 1000000, 1000000, true],
    ['ultimate', 'Ultimate', 1000000, 1000000, true],
  ],
  'hub-lobsterai': [
    ['deepseek-flash', 'DeepSeek V4.1 Flash', 1000000, 8192, true],
    ['deepseek-v4-pro', 'DeepSeek V4 Pro', 1000000, 8192, false],
    ['deepseek-v4-flash', 'DeepSeek V4 Flash', 1000000, 8192, false],
    ['deepseek-v4-flash-vision-exp', 'DeepSeek V4 Flash Vision Exp', 1000000, 8192, true],
    ['glm-5.3', 'GLM 5.3', 1000000, 8192, false],
    ['glm-5.3-flash', 'GLM 5.3 Flash', 1000000, 8192, true],
    ['glm-5.3-flashx', 'GLM 5.3 FlashX', 1000000, 8192, true],
    ['glm-5.2', 'GLM 5.2', 1000000, 8192, false],
    ['kimi-k3.1-pro', 'Kimi K3.1 Pro', 1048576, 8192, true],
    ['kimi-k3.1-pro-highspeed', 'Kimi K3.1 Pro Highspeed', 1048576, 8192, true],
    ['kimi-k2.8-preview', 'Kimi K2.8 Preview', 262144, 8192, true],
    ['MiniMax-M3', 'MiniMax M3', 1000000, 8192, true],
    ['MiniMax-M3.1-Flash', 'MiniMax M3.1 Flash', 1000000, 8192, true],
    ['qwen3.8-max', 'Qwen 3.8 Max', 1000000, 8192, true],
    ['qwen3.8-flash', 'Qwen 3.8 Flash', 1000000, 8192, true],
    ['qwen3.8-omni-flash', 'Qwen 3.8 Omni Flash', 1000000, 8192, true],
    ['qwen3.7-max', 'Qwen 3.7 Max', 1000000, 8192, false],
    ['qwen3.7-plus', 'Qwen 3.7 Plus', 1000000, 8192, true],
    ['doubao-seed-2-1-pro-260915', 'Doubao Seed 2.1 Pro', 256000, 8192, true],
  ],
  'hub-autoclaw': [
    ['zai_glm-5.3-flash', 'GLM-5.3 Flash (AutoClaw)', null, null, false],
    ['zaicoding_glm-5.3', 'GLM-5.3 (AutoClaw)', null, null, false],
    ['zai_auto', 'Auto (AutoClaw)', null, null, false],
    ['zai_auto-fast', 'Auto-Fast (AutoClaw)', null, null, false],
  ],
  'hub-autoclaw-cn': [
    ['zai_glm-5.3-flash', 'GLM-5.3 Flash (AutoClaw)', null, null, false],
    ['zaicoding_glm-5.3', 'GLM-5.3 (AutoClaw)', null, null, false],
    ['zai_auto', 'Auto (AutoClaw)', null, null, false],
    ['zai_auto-fast', 'Auto-Fast (AutoClaw)', null, null, false],
  ],
  'hub-loomy': [
    ['deepseek-v4-flash-0731', 'DeepSeek V4 Flash 0731', 1048576, 8192, false],
    ['MiniMax-M3', 'MiniMax M3', 1048576, 8192, false],
    ['Kimi-k2.6', 'Kimi K2.6', 262144, 8192, false],
    ['qwen-3.8-max', 'Qwen 3.8 Max', 1000000, 8192, true],
    ['GLM-5.3-Flash', 'GLM 5.3 Flash', 1048576, 8192, false],
    ['qwen3.8-flash', 'Qwen 3.8 Flash', 1000000, 8192, false],
    ['spark-x', 'Spark X2.5', 262144, 8192, false],
    ['mimo-v2.5', 'MiMo V2.5', 1048576, 8192, false],
  ],
  'hub-monkeycode': [
    ['monkeycode-basic/deepseek-flash', 'DeepSeek Flash (basic)', 1048576, 8192, false],
    ['monkeycode-basic/deepseek-v4-flash', 'DeepSeek V4 Flash (basic)', 1048576, 8192, false],
    ['monkeycode-pro/deepseek-flash', 'DeepSeek Flash (pro)', 1048576, 8192, false],
    ['monkeycode-pro/deepseek-v4-pro', 'DeepSeek V4 Pro (pro)', 1048576, 8192, false],
    ['monkeycode-ultra/deepseek-v4-pro', 'DeepSeek V4 Pro (ultra)', 1048576, 8192, false],
    ['deepseek-flash', 'DeepSeek Flash (credits)', 1048576, 8192, false],
    ['deepseek-v4-flash', 'DeepSeek V4 Flash (credits)', 1048576, 8192, false],
    ['deepseek-v4-pro', 'DeepSeek V4 Pro (credits)', 1048576, 8192, false],
    ['glm-5', 'GLM-5 (credits)', 128000, 8192, false],
  ],
  'hub-monkeycode-intl': [
    ['monkeycode-basic/deepseek-flash', 'DeepSeek Flash (basic)', 1048576, 8192, false],
    ['monkeycode-basic/deepseek-v4-flash', 'DeepSeek V4 Flash (basic)', 1048576, 8192, false],
    ['monkeycode-pro/deepseek-flash', 'DeepSeek Flash (pro)', 1048576, 8192, false],
    ['monkeycode-pro/deepseek-v4-pro', 'DeepSeek V4 Pro (pro)', 1048576, 8192, false],
    ['monkeycode-ultra/deepseek-v4-pro', 'DeepSeek V4 Pro (ultra)', 1048576, 8192, false],
    ['deepseek-flash', 'DeepSeek Flash (credits)', 1048576, 8192, false],
    ['deepseek-v4-flash', 'DeepSeek V4 Flash (credits)', 1048576, 8192, false],
    ['deepseek-v4-pro', 'DeepSeek V4 Pro (credits)', 1048576, 8192, false],
    ['glm-5', 'GLM-5 (credits)', 128000, 8192, false],
  ],
  'hub-qiniu': [
    ['qiniu/conatus-free', 'Conatus Free', 1000000, 128000, false],
    ['deepseek/deepseek-v4-pro', 'DeepSeek V4 Pro', 1000000, 384000, false],
    ['deepseek/deepseek-v4-flash', 'DeepSeek V4 Flash', 1000000, 384000, false],
    ['moonshotai/kimi-k3', 'Kimi K3', 1048576, 1048576, true],
    ['minimax/minimax-m3', 'MiniMax M3', 1000000, 128000, true],
    ['qwen/qwen3.7-max', 'Qwen 3.7 Max', 1000000, 64000, true],
    ['qwen/qwen3.8-max', 'Qwen 3.8 Max', 1000000, 128000, true],
    ['z-ai/glm-5.3-flash', 'GLM 5.3 Flash', 1000000, 128000, true],
  ],
}
fallbackRows['hub-magicrew'] = []
fallbackRows['hub-magicrew-intl'] = []

const modelSlug = value => String(value ?? '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '')
function accountKey(accountRef, providerId) {
  if (!record(accountRef) || accountRef.packageId !== PACKAGE_ID || accountRef.providerId !== providerId || !safeId(accountRef.accountId)) {
    fail('HUB_ACCOUNT_SCOPE_MISMATCH')
  }
  return JSON.stringify([PACKAGE_ID, providerId, accountRef.accountId])
}
export function scopedAccount(providerId, input = {}, call = {}) {
  if (!PROVIDER_IDS.includes(providerId)) fail('HUB_PROVIDER_UNKNOWN')
  if (call.providerId !== undefined && call.providerId !== providerId) fail('HUB_PROVIDER_MISMATCH')
  if (call.packageId !== undefined && call.packageId !== PACKAGE_ID) fail('HUB_FACTORY_IDENTITY')
  const ref = input.accountRef ?? call.accountRef
  const key = accountKey(ref, providerId)
  if (input.accountRef !== undefined) accountKey(input.accountRef, providerId)
  if (call.accountRef !== undefined && accountKey(call.accountRef, providerId) !== key) fail('HUB_ACCOUNT_SCOPE_MISMATCH')
  return ref
}
function credentialReference(request) {
  const ref = request?.extensions?.ofmCredentialRef
  if (!record(ref) || typeof ref.id !== 'string' || !ref.id || !Number.isSafeInteger(ref.revision) || ref.revision < 1) fail('HUB_CREDENTIAL_REFERENCE_REQUIRED')
  return clone(ref)
}
function modelFor(providerId, row, accountRef) {
  const [catalogId, name, contextWindow, maxOutput, image, routeId] = row
  return {
    id: `${providerId}/${catalogId}`, upstreamId: routeId ?? catalogId, name, providerId, accountRef: clone(accountRef),
    wire: PROVIDER_DETAILS[providerId].responseProtocol, operationKinds: ['chat'],
    contextWindow: Number.isSafeInteger(contextWindow) && contextWindow > 0 ? contextWindow : null,
    maxOutput: Number.isSafeInteger(maxOutput) && maxOutput > 0 ? maxOutput : null,
    inputModalities: image ? ['text', 'image'] : ['text'], outputModalities: ['text'],
    tools: false,
    source: clone(source),
    extensions: { catalog: 'fallback-or-static-review', liveBehavior: 'NOT_RUN' },
  }
}

function rowsFromCatalog(providerId, payload) {
  if (!record(payload)) return []
  const body = payload.data ?? payload
  if (providerId === 'hub-astudio') {
    const rows = Array.isArray(body?.models) ? body.models : Array.isArray(body) ? body : []
    return rows.map(row => {
      const id = typeof row?.slug === 'string' ? row.slug : typeof row?.model === 'string' ? row.model : row?.id
      if (!safeModelId(id) || String(id).startsWith('builtin/')) return null
      return [id, typeof row.display_name === 'string' && row.display_name ? row.display_name : id,
        numberOrNull(row.context_window), numberOrNull(row.max_output_tokens), Array.isArray(row.input_modalities) && row.input_modalities.includes('image')]
    }).filter(Boolean)
  }
  if (providerId === 'hub-accio') {
    const groups = Array.isArray(body) ? body : []
    const rows = groups.flatMap(group => Array.isArray(group?.modelList) ? group.modelList : [])
    return rows.filter(row => row?.visible === true && typeof row?.modelCode === 'string').map(row => {
      const name = typeof row.modelDisplayName === 'string' && row.modelDisplayName ? row.modelDisplayName : row.modelCode
      return [modelSlug(name) || row.modelCode, name, numberOrNull(row.contextWindow), numberOrNull(row.maxTokens), row.multimodal === true, row.modelCode]
    })
  }
  if (providerId === 'hub-lobsterai') {
    const rows = Array.isArray(body) ? body : Array.isArray(body?.models) ? body.models : []
    return rows.map(row => {
      const id = row?.modelId ?? row?.id ?? row?.model
      return safeModelId(id) ? [id, row.modelName ?? row.name ?? id, numberOrNull(row.contextWindow ?? row.context_length), numberOrNull(row.maxTokens ?? row.max_tokens), row.supportsImage === true || row.supportsVision === true] : null
    }).filter(Boolean)
  }
  if (providerId === 'hub-magicrew' || providerId === 'hub-magicrew-intl') {
    const rows = Array.isArray(body?.models) ? body.models : Array.isArray(body) ? body : []
    return rows.map(row => {
      const id = row?.value
      return safeModelId(id) ? [id, row.label ?? id, null, null, row.vision === true] : null
    }).filter(Boolean)
  }
  if (providerId === 'hub-autoclaw' || providerId === 'hub-autoclaw-cn') {
    const rows = Array.isArray(body?.models) ? body.models : Array.isArray(body?.data) ? body.data : Array.isArray(body) ? body : []
    return rows.map(row => {
      const id = row?.id ?? row?.model ?? row?.model_id
      return safeModelId(id) ? [id, row.name ?? row.display_name ?? id, null, null, false] : null
    }).filter(Boolean)
  }
  if (providerId === 'hub-loomy') {
    const rows = Array.isArray(body) ? body : Array.isArray(body?.data) ? body.data : []
    return rows.filter(row => row?.type === 'chat' && safeModelId(row.id)).map(row => [row.id, row.name ?? row.id,
      numberOrNull(row.context_length), numberOrNull(row.max_output_tokens), Array.isArray(row.input_modalities) && row.input_modalities.includes('image')])
  }
  if (providerId === 'hub-qiniu') {
    const rows = Array.isArray(body?.data) ? body.data : Array.isArray(body) ? body : []
    return rows.filter(row => safeModelId(row?.id)).map(row => [row.id, row.name ?? row.id,
      numberOrNull(row.context_length), numberOrNull(row.max_tokens), Array.isArray(row.input_modalities) && row.input_modalities.includes('image')])
  }
  return []
}

export const providerDescriptors = Object.freeze(PROVIDER_IDS.map(providerId => Object.freeze({
  id: providerId,
  name: PROVIDER_DETAILS[providerId].name,
  regions: PROVIDER_DETAILS[providerId].region.split('+'),
  plans: [],
  operationKinds: ['chat'],
  authMethods: clone(PROVIDER_DETAILS[providerId].authMethods),
  actions: [],
  // Live catalogs are account-scoped and are not static manifest facts.
  models: [],
  requiredCapabilities: [],
  optionalCapabilities: [],
  evidence: clone(source),
  extensions: {
    upstreamEndpoints: clone(PROVIDER_DETAILS[providerId].endpoints),
    responseProtocol: PROVIDER_DETAILS[providerId].responseProtocol,
    catalog: 'account-scoped where upstream provides a catalog; static fallbacks are bounded',
    usage: 'provider-specific usage parser; amounts remain unknown unless the upstream states them',
    liveBehavior: 'NOT_RUN',
  },
})))
const descriptorById = new Map(providerDescriptors.map(item => [item.id, item]))

function onlyKnownFields(object, allowed, errorCode) {
  if (!record(object) || Object.keys(object).some(key => !allowed.has(key))) fail(errorCode)
}
function normalizeMessages(messages) {
  if (!Array.isArray(messages) || messages.length === 0) fail('HUB_MESSAGES_REQUIRED')
  if (messages.some(message => !record(message) || !['system', 'developer', 'user', 'assistant', 'tool'].includes(message.role))) fail('HUB_MESSAGE_INVALID')
  return clone(messages)
}
function textOf(content) {
  if (typeof content === 'string') return content
  if (Array.isArray(content)) return content.filter(part => typeof part?.text === 'string').map(part => part.text).join('\n')
  return ''
}
function inlineImage(part) {
  const match = /^data:([^;,]+);base64,(.+)$/s.exec(String(part?.image_url?.url ?? ''))
  return match ? { mimeType: match[1], data: match[2] } : undefined
}
function toAccioContents(messages) {
  const namesById = new Map()
  for (const message of messages) for (const call of message?.tool_calls ?? []) {
    if (typeof call?.id === 'string' && typeof call?.function?.name === 'string') namesById.set(call.id, call.function.name)
  }
  const contents = []
  const systemText = []
  for (const message of messages) {
    if (message.role === 'system' || message.role === 'developer') { if (textOf(message.content)) systemText.push(textOf(message.content)); continue }
    if (message.role === 'tool') {
      contents.push({ role: 'user', parts: [{ functionResponse: { id: message.tool_call_id ?? '', name: namesById.get(message.tool_call_id) ?? '', responseJson: textOf(message.content) } }] })
      continue
    }
    const role = message.role === 'assistant' ? 'model' : 'user'
    const parts = []
    if (Array.isArray(message.content)) for (const part of message.content) {
      if (typeof part?.text === 'string' && part.text) parts.push({ text: part.text })
      else if (part?.type === 'image_url') {
        const image = inlineImage(part)
        if (!image) fail('HUB_REMOTE_IMAGE_UNSUPPORTED')
        parts.push({ inlineData: image })
      }
    }
    else if (typeof message.content === 'string' && message.content) parts.push({ text: message.content })
    for (const call of message.tool_calls ?? []) {
      let args = {}
      try { const parsed = JSON.parse(call?.function?.arguments ?? '{}'); if (record(parsed)) args = parsed } catch { /* invalid arguments are not forwarded as data */ }
      parts.push({ functionCall: { id: call?.id ?? '', name: call?.function?.name ?? '', argsJson: JSON.stringify(args) } })
    }
    if (parts.length) contents.push({ role, parts })
  }
  return { contents, systemInstruction: systemText.join('\n\n') }
}
function toMonkeyMessages(messages) {
  const system = messages.filter(message => message.role === 'system' || message.role === 'developer').map(message => textOf(message.content)).filter(Boolean).join('\n\n') || 'You are a helpful assistant.'
  const out = []
  for (const message of messages) {
    if (message.role === 'system' || message.role === 'developer') continue
    if (message.role === 'tool') {
      const content = [{ type: 'tool_result', tool_use_id: message.tool_call_id ?? '', content: textOf(message.content) }]
      const last = out.at(-1)
      if (last?.role === 'user') last.content.push(...content)
      else out.push({ role: 'user', content })
      continue
    }
    if (message.role === 'assistant') {
      const content = []
      const text = textOf(message.content)
      if (text) content.push({ type: 'text', text })
      for (const call of message.tool_calls ?? []) {
        let args = {}
        try { const parsed = JSON.parse(call?.function?.arguments ?? '{}'); if (record(parsed)) args = parsed } catch { /* keep empty args */ }
        if (call?.id && call?.function?.name) content.push({ type: 'tool_use', id: call.id, name: call.function.name, input: args })
      }
      if (content.length) out.push({ role: 'assistant', content })
      continue
    }
    const content = []
    if (Array.isArray(message.content)) for (const part of message.content) {
      if (typeof part?.text === 'string') content.push({ type: 'text', text: part.text })
      else if (part?.type === 'image_url') {
        const image = inlineImage(part)
        if (!image) fail('HUB_REMOTE_IMAGE_UNSUPPORTED')
        content.push({ type: 'image', source: { type: 'base64', media_type: image.mimeType, data: image.data } })
      }
    }
    else if (typeof message.content === 'string' && message.content) content.push({ type: 'text', text: message.content })
    if (content.length) out.push({ role: 'user', content })
  }
  return { system, messages: out }
}
function validateAStudioEndpoint(endpoint) {
  let url
  try { url = new URL(endpoint) } catch { fail('HUB_ASTUDIO_MODEL_ENDPOINT_REQUIRED') }
  if (url.protocol !== 'https:' || !/(^|\.)xf-yun\.com$/i.test(url.hostname) || url.username || url.password || url.search || url.hash) fail('HUB_ASTUDIO_ENDPOINT_DENIED')
  return `${url.origin}${url.pathname.replace(/\/$/, '')}/chat/completions`
}
function staticChatUrl(providerId) {
  switch (providerId) {
    case 'hub-accio': return 'https://phoenix-gw.alibaba.com/api/adk/llm/generateContent'
    case 'hub-lobsterai': return 'https://lobsterai-server.youdao.com/api/proxy/v1/chat/completions'
    case 'hub-magicrew': return 'https://i-magic-service.letsmagic.cn/v1/chat/completions'
    case 'hub-magicrew-intl': return 'https://magic-service.magicrew.ai/v1/chat/completions'
    case 'hub-autoclaw': return 'https://autoglm-api.autoglm.ai/autoclaw-proxy/proxy/autoclaw/chat/completions'
    case 'hub-autoclaw-cn': return 'https://autoglm-acceleration-api.zhipuai.cn/autoclaw-proxy/proxy/autoclaw/chat/completions'
    case 'hub-loomy': return 'https://loomyad.xunfei.cn/api/v1/chat/completions'
    case 'hub-monkeycode': return 'https://proxy.monkeycode-ai.com/v1/messages'
    case 'hub-monkeycode-intl': return 'https://proxy.monkeycode-ai.net/v1/messages'
    case 'hub-qiniu': return 'https://api.qnaigc.com/v1/chat/completions'
    default: fail('HUB_PROVIDER_UNKNOWN')
  }
}
function prepareAccio(request, modelId, messages, call) {
  const modelCode = call?.model?.upstreamId ?? call?.modelMetadata?.upstreamId
  if (!safeModelId(modelCode)) fail('HUB_MODEL_ROUTE_REQUIRED')
  if (!safeId(call?.deviceId)) fail('HUB_ACCIO_DEVICE_ID_REQUIRED')
  const { contents, systemInstruction } = toAccioContents(messages)
  const max = Number(request.input.max_tokens)
  const maxOutputTokens = Number.isSafeInteger(max) && max > 0 ? max : 8192
  const body = {
    model: modelCode, contents, max_output_tokens: maxOutputTokens, incremental: true,
    request_id: request.requestId, user_request_id: request.requestId,
    empid: '', tenant: '', iai_tag: '', stop_sequences: [],
    message_id: digestHex('md5', `${request.requestId}:message`),
    properties: { utdid: call.deviceId, version: '0.34.4', appKey: 'OneChat', normalized_response: 'true' },
  }
  if (systemInstruction) body.system_instruction = systemInstruction
  if (Array.isArray(request.input.tools) && request.input.tools.length) body.tools = request.input.tools.filter(item => item?.function?.name).map(item => ({
    name: item.function.name, description: item.function.description ?? '', parametersJson: JSON.stringify(item.function.parameters ?? { type: 'object', properties: {} }),
  }))
  if (typeof request.input.temperature === 'number') body.temperature = request.input.temperature
  const signature = digestHex('md5', request.requestId)
  return { url: `${staticChatUrl('hub-accio')}?sg_k=${signature}`, body, headers: { accept: 'text/event-stream', 'content-type': 'application/json', utdid: call.deviceId, version: '0.34.4', appKey: 'OneChat' }, transport: 'sse', responseProtocol: 'accio-gemini-sse/1' }
}
function prepareMonkeycode(request, modelId, messages) {
  const { system, messages: anthropicMessages } = toMonkeyMessages(messages)
  const max = Number(request.input.max_tokens)
  const maxTokens = Number.isSafeInteger(max) && max > 0 ? Math.min(max, 1048576) : 4096
  const tools = Array.isArray(request.input.tools) ? request.input.tools.filter(tool => tool?.function?.name).map(tool => ({
    name: tool.function.name, ...(typeof tool.function.description === 'string' ? { description: tool.function.description } : {}),
    input_schema: record(tool.function.parameters) ? clone(tool.function.parameters) : { type: 'object', properties: {} },
  })) : []
  const body = { model: modelId, stream: true, messages: anthropicMessages, max_tokens: maxTokens, system }
  if (typeof request.input.temperature === 'number') body.temperature = request.input.temperature
  if (Array.isArray(request.input.stop) && request.input.stop.length) body.stop_sequences = request.input.stop.filter(value => typeof value === 'string' && value)
  if (tools.length) body.tools = tools
  if (['none', 'low', 'medium', 'high'].includes(request.input.reasoning_effort)) {
    const effort = request.input.reasoning_effort
    body.thinking = effort === 'none' ? { type: 'disabled' } : { type: 'enabled', budget_tokens: Math.min(Math.max(1024, effort === 'low' ? 2048 : effort === 'medium' ? 4096 : 8192), maxTokens - 1) }
  }
  return { url: staticChatUrl(request.providerId), body, headers: { accept: 'text/event-stream', 'content-type': 'application/json', 'anthropic-version': '2023-06-01' }, transport: 'sse', responseProtocol: 'monkeycode-anthropic-sse/1' }
}
function prepareAutoClaw(request, modelId, messages, providerId, call) {
  const timestamp = Number.isSafeInteger(call?.timestampSeconds) && call.timestampSeconds > 0 ? String(call.timestampSeconds) : null
  if (!timestamp) fail('HUB_TIMESTAMP_REQUIRED')
  const appId = '100003'
  const appKey = '38d2391985e2369a5fb8227d8e6cd5e5'
  const signature = digestHex('md5', `${appId}&${timestamp}&${appKey}`)
  const rows = clone(messages)
  const prefix = 'You are AutoClaw. Answer the user directly and concisely'
  if (rows[0]?.role === 'system') rows[0].content = `${prefix}\n\n${textOf(rows[0].content)}`
  else rows.unshift({ role: 'system', content: prefix })
  const body = { ...clone(request.input), model: modelId, messages: rows, stream: request.input.stream !== false }
  delete body.max_tokens
  return {
    url: staticChatUrl(providerId), body, transport: body.stream ? 'sse' : 'http', responseProtocol: 'openai-chat',
    headers: { 'content-type': 'application/json', accept: body.stream ? 'text/event-stream' : 'application/json',
      'X-Version': '2.1.1', 'X-Auth-Appid': appId, 'X-Auth-TimeStamp': timestamp, 'X-Auth-Sign': signature,
      'X-Product': 'autoclaw', 'X-Request-Model': modelId },
  }
}

export function prepareRequest(providerId, request, call = {}) {
  if (!PROVIDER_IDS.includes(providerId)) fail('HUB_PROVIDER_UNKNOWN')
  if (!record(request) || request.kind !== 'chat' || !safeId(request.requestId)) fail('HUB_REQUEST_INVALID')
  accountKey(request.accountRef, providerId)
  scopedAccount(providerId, request, call)
  if (call?.signal?.aborted) fail('HUB_CANCELLED')
  if (request.providerId !== undefined && request.providerId !== providerId) fail('HUB_PROVIDER_MISMATCH')
  if (request.protocol !== undefined && !['chat', 'openai-chat'].includes(request.protocol)) fail('HUB_PROTOCOL_UNSUPPORTED')
  const input = request.input
  const allowed = new Set(['model', 'messages', 'stream', 'stream_options', 'tools', 'tool_choice', 'parallel_tool_calls', 'temperature', 'top_p', 'max_tokens', 'max_completion_tokens', 'reasoning_effort', 'stop', 'frequency_penalty', 'presence_penalty', 'seed', 'response_format', 'n', 'tool_choice'])
  onlyKnownFields(input, allowed, 'HUB_PARAMETER_UNVERIFIED')
  for (const denied of ['url', 'baseURL', 'baseUrl', 'headers', 'authorization', 'apiKey', 'token', 'accessToken', 'secretKey']) {
    if (Object.hasOwn(input, denied)) fail('HUB_PARAMETER_DENIED')
  }
  const messages = normalizeMessages(input.messages)
  const modelId = request.modelId ?? input.model
  if (!safeModelId(modelId)) fail('HUB_MODEL_INVALID')
  if (input.model !== undefined && String(input.model).replace(new RegExp(`^${providerId}/`), '') !== String(modelId).replace(new RegExp(`^${providerId}/`), '')) fail('HUB_MODEL_MISMATCH')
  const normalizedModel = String(modelId).startsWith(`${providerId}/`) ? String(modelId).slice(providerId.length + 1) : String(modelId)
  if (normalizedModel.includes('..') || normalizedModel.startsWith('/')) fail('HUB_MODEL_INVALID')
  const ref = credentialReference(request)
  let prepared
  if (providerId === 'hub-astudio') {
    const endpoint = validateAStudioEndpoint(call.modelEndpoint)
    prepared = { url: endpoint, body: { ...clone(input), model: normalizedModel }, headers: { 'content-type': 'application/json', accept: input.stream === true ? 'text/event-stream' : 'application/json' }, transport: input.stream === true ? 'sse' : 'http', responseProtocol: 'openai-chat' }
  } else if (providerId === 'hub-accio') {
    prepared = prepareAccio(request, normalizedModel, messages, call)
  } else if (providerId === 'hub-autoclaw' || providerId === 'hub-autoclaw-cn') {
    prepared = prepareAutoClaw(request, normalizedModel, messages, providerId, call)
  } else if (providerId === 'hub-monkeycode' || providerId === 'hub-monkeycode-intl') {
    prepared = prepareMonkeycode(request, normalizedModel, messages)
  } else {
    const body = clone(input)
    body.model = normalizedModel
    if (providerId.startsWith('hub-magicrew')) {
      const max = Number(body.max_tokens)
      if (Number.isFinite(max) && max > 0 && max < 512) body.max_tokens = 512
      if (body.stream === true && !body.stream_options) body.stream_options = { include_usage: true }
    }
    if (providerId === 'hub-loomy') body.stream = input.stream !== false
    prepared = { url: staticChatUrl(providerId), body,
      headers: { 'content-type': 'application/json', accept: body.stream === false ? 'application/json' : 'text/event-stream' },
      transport: body.stream === false ? 'http' : 'sse', responseProtocol: PROVIDER_DETAILS[providerId].responseProtocol }
  }
  if (providerId === 'hub-qiniu') {
    if (typeof call?.credentialBindings?.apiKey !== 'string' && !call?.credentialRef) fail('HUB_CREDENTIAL_REFERENCE_REQUIRED')
  }
  return {
    requestId: request.requestId,
    transport: prepared.transport,
    url: prepared.url,
    method: 'POST',
    headers: prepared.headers,
    body: prepared.body,
    responseProtocol: prepared.responseProtocol,
    credentialRef: ref,
  }
}

const knownOpenAIProvider = providerId => !['hub-accio', 'hub-monkeycode', 'hub-monkeycode-intl'].includes(providerId)
const makeWindow = (id, unit, used = null, limit = null, remaining = null, resetsAt = null) => ({
  id, state: [used, limit, remaining].some(value => value !== null) ? 'known' : 'unknown',
  unit, currency: null, used, limit, remaining, resetsAt,
})
function baseSnapshot(providerId, accountRef, fetchedAt) {
  const ref = clone(accountRef)
  accountKey(ref, providerId)
  const at = Number.isFinite(fetchedAt) ? new Date(fetchedAt).toISOString() : null
  return { accountRef: ref, fetchedAt: at, state: 'unknown', windows: [], plan: null, credits: null, calls: null }
}
function setState(snapshot) {
  snapshot.state = snapshot.windows.some(row => row.state === 'known') ? 'known' : 'unknown'
  return snapshot
}
function usageRows(providerId, payload) {
  const data = record(payload?.data) ? payload.data : record(payload) ? payload : {}
  const rows = []
  if (providerId === 'hub-astudio') {
    const points = record(data.data) ? data.data : data
    for (const [id, key, label] of [
      ['member', 'memberBalance', 'Member points'], ['purchased', 'buyBalance', 'Purchased points'],
      ['activity', 'activityBalance', 'Activity points'], ['spark', 'sparkTotalBalance', 'Spark points'],
    ]) {
      const remaining = numberOrNull(points[key])
      if (remaining !== null) rows.push(makeWindow(id, 'points', null, numberOrNull(points[id === 'member' ? 'memberTotal' : id === 'purchased' ? 'buyTotal' : id === 'activity' ? 'activityTotal' : 'sparkTotalAmount']), remaining, timestampOrNull(points[id === 'member' ? 'memberNextExpireTime' : id === 'purchased' ? 'buyNextExpireTime' : id === 'activity' ? 'activityNextExpireTime' : 'sparkNextExpireTime'])))
    }
  } else if (providerId === 'hub-accio') {
    const entitlement = record(data.data?.entitlement) ? data.data.entitlement : record(data.entitlement) ? data.entitlement : null
    for (const id of ['daily', 'monthly', 'referral']) {
      const bucket = entitlement?.[id]
      if (!record(bucket)) continue
      const remaining = numberOrNull(bucket.remaining)
      const limit = numberOrNull(bucket.total)
      const used = numberOrNull(bucket.used) ?? (remaining !== null && limit !== null ? Math.max(0, limit - remaining) : null)
      if (remaining !== null || limit !== null || used !== null) rows.push(makeWindow(id, 'points', used, limit, remaining, id === 'daily' ? timestampOrNull(data.resetsAt) : null))
    }
    if (!rows.length && numberOrNull(data.data?.remaining) !== null) rows.push(makeWindow('subscription', 'points', null, null, numberOrNull(data.data.remaining)))
  } else if (providerId === 'hub-lobsterai') {
    const profile = record(data.data) ? data.data : data
    const items = Array.isArray(profile.creditItems) ? profile.creditItems : []
    for (let index = 0; index < items.length; index += 1) {
      const item = items[index]
      const remaining = numberOrNull(item?.creditsRemaining)
      if (remaining !== null) rows.push(makeWindow(`credit-${index + 1}`, 'credits', null, null, remaining, timestampOrNull(item.expiresAt)))
    }
    if (!rows.length && numberOrNull(profile.totalCreditsRemaining) !== null) rows.push(makeWindow('credits', 'credits', null, null, numberOrNull(profile.totalCreditsRemaining)))
  } else if (providerId.startsWith('hub-magicrew')) {
    const quota = record(data.data) ? data.data : data
    if (numberOrNull(quota.total_points) !== null) rows.push(makeWindow('total-points', 'points', null, null, numberOrNull(quota.total_points)))
    for (const [index, item] of (Array.isArray(quota.expiring_quota_details) ? quota.expiring_quota_details : []).entries()) {
      const remaining = numberOrNull(item?.remaining_points)
      if (remaining !== null) rows.push(makeWindow(`expiring-${index + 1}`, 'points', null, null, remaining, timestampOrNull(item.expires_at)))
    }
  } else if (providerId === 'hub-autoclaw' || providerId === 'hub-autoclaw-cn') {
    const wallet = record(data.data) ? data.data : data
    if (numberOrNull(wallet.total_balance) !== null) rows.push(makeWindow('total-balance', 'points', null, null, numberOrNull(wallet.total_balance)))
    for (const [index, item] of (Array.isArray(wallet.wallets) ? wallet.wallets : []).filter(row => row?.display === true).entries()) {
      const remaining = numberOrNull(item.balance)
      if (remaining !== null) rows.push(makeWindow(`wallet-${index + 1}`, 'points', null, null, remaining))
    }
  } else if (providerId === 'hub-loomy') {
    const points = record(data.data) ? data.data : data
    for (const [id, key, unit] of [['permanent', 'balance', 'points'], ['daily', 'dailyBalance', 'tokens']]) {
      const remaining = numberOrNull(points[key])
      if (remaining !== null) rows.push(makeWindow(id, unit, null, null, remaining))
    }
  } else if (providerId.startsWith('hub-monkeycode')) {
    const wallet = record(data.data) ? data.data : data
    const milli = numberOrNull(wallet.balance)
    if (milli !== null) rows.push(makeWindow('credit-balance', 'points', null, null, Math.round(milli) / 1000))
    const daily = numberOrNull(wallet.daily_token_balance)
    const limit = numberOrNull(wallet.daily_token_limit)
    if (daily !== null || limit !== null) rows.push(makeWindow('daily-tokens', 'tokens', daily !== null && limit !== null ? Math.max(0, limit - daily) : null, limit, daily, timestampOrNull(wallet.resetsAt)))
  } else if (providerId === 'hub-qiniu') {
    let tokens = null
    const groups = Array.isArray(payload?.data) ? payload.data : Array.isArray(data.data) ? data.data : []
    for (const group of groups) for (const item of Array.isArray(group?.items) ? group.items : []) {
      const total = numberOrNull(item?.total)
      const unit = String(item?.unit_name ?? item?.unit ?? item?.key ?? '').toLowerCase()
      if (total === null || !/token/.test(unit)) continue
      const factor = numberOrNull(item?.unit_size_default ?? item?.unitSizeDefault) ?? (/^k\//.test(unit) ? 1000 : /million|m\/token/.test(unit) ? 1000000 : 1)
      tokens = (tokens ?? 0) + total * factor
    }
    rows.push(makeWindow('today-token-usage', 'tokens', tokens, null, null, null))
  }
  return rows
}

export function readUsage(providerId, payload, accountRef, fetchedAt) {
  if (!PROVIDER_IDS.includes(providerId)) fail('HUB_PROVIDER_UNKNOWN')
  const snapshot = baseSnapshot(providerId, accountRef, fetchedAt)
  snapshot.windows = usageRows(providerId, payload)
  if (providerId === 'hub-magicrew' || providerId === 'hub-magicrew-intl') {
    const data = payload?.data?.data ?? payload?.data ?? payload
    if (typeof data?.plan === 'string') snapshot.plan = data.plan
  }
  return setState(snapshot)
}

export function listModels(providerId, input = {}, call = {}) {
  if (!PROVIDER_IDS.includes(providerId)) fail('HUB_PROVIDER_UNKNOWN')
  const accountRef = scopedAccount(providerId, input, call)
  if (call.signal?.aborted) fail('HUB_CANCELLED')
  const rows = Array.isArray(input.catalogPayload) ? input.catalogPayload : input.catalogPayload !== undefined
    ? rowsFromCatalog(providerId, input.catalogPayload) : fallbackRows[providerId]
  const byId = new Map()
  for (const row of rows) if (Array.isArray(row) && safeModelId(row[0])) byId.set(row[0], row)
  return [...byId.values()].map(row => modelFor(providerId, row, accountRef))
}

const upstreamError = (code, message) => ({ type: 'error', error: { code, message: String(message ?? 'upstream error'), stage: 'request', retryable: false } })
function openAIEvents(payload, providerId) {
  if (payload?.error) return [upstreamError(`${providerId.toUpperCase().replace(/-/g, '_')}_UPSTREAM_ERROR`, payload.error.message)]
  const out = [], choice = payload?.choices?.[0]
  if (choice?.delta?.content) out.push({ type: 'text', payload: { text: choice.delta.content, index: 0 } })
  if (choice?.delta?.reasoning_content) out.push({ type: 'reasoning', payload: { text: choice.delta.reasoning_content, index: 0 } })
  if (payload?.usage) out.push({ type: 'usage', usage: clone(payload.usage) })
  if (choice?.finish_reason) out.push({ type: 'finish', reason: choice.finish_reason })
  return out
}
function accioEvents(payload) {
  const errorCode = payload?.error_code ?? payload?.errorCode
  if (errorCode !== undefined && !['0', '200'].includes(String(errorCode))) return [upstreamError(`ACCIO_${String(errorCode)}`, payload.error_message ?? payload.errorMessage)]
  const out = []
  for (const part of payload?.content?.parts ?? []) if (typeof part?.text === 'string' && part.text) {
    out.push({ type: part.thought === true ? 'reasoning' : 'text', payload: { text: part.text, index: 0 } })
  }
  const usage = payload?.usage_metadata ?? payload?.usageMetadata
  if (usage) out.push({ type: 'usage', usage: clone(usage) })
  if (payload?.turn_complete || payload?.turnComplete || payload?.finish_reason || payload?.finishReason) out.push({ type: 'finish', reason: payload.finish_reason ?? payload.finishReason ?? 'stop' })
  return out
}
function monkeycodeEvents(payload, eventName) {
  const kind = payload?.type ?? eventName, out = []
  if (kind === 'error') return [upstreamError(`MONKEYCODE_${payload?.error?.type ?? payload?.code ?? 'UPSTREAM_ERROR'}`, payload?.error?.message ?? payload?.message)]
  if (kind === 'content_block_delta' && payload?.delta?.type === 'text_delta') out.push({ type: 'text', payload: { text: payload.delta.text, index: payload.index ?? 0 } })
  if (kind === 'content_block_delta' && payload?.delta?.type === 'thinking_delta') out.push({ type: 'reasoning', payload: { text: payload.delta.thinking, index: payload.index ?? 0 } })
  if (kind === 'message_start') out.push({ type: 'start', payload: { id: payload.message?.id ?? '' } })
  const usage = payload?.usage ?? payload?.message?.usage
  if (usage) out.push({ type: 'usage', usage: clone(usage) })
  if (kind === 'message_delta' && payload?.delta?.stop_reason) out.push({ type: 'finish', reason: payload.delta.stop_reason })
  if (kind === 'message_stop') out.push({ type: 'end-marker' })
  return out
}

export async function* responseEvents(providerId, sourceStream, { signal } = {}) {
  if (!PROVIDER_IDS.includes(providerId)) fail('HUB_PROVIDER_UNKNOWN')
  const reader = sourceStream?.getReader?.(), decoder = new TextDecoder()
  let buffer = '', eventName = '', dataLines = [], cancelled = false, pendingFinish = null, markerSeen = false
  const abort = () => { cancelled = true; void reader?.cancel?.().catch?.(() => {}) }
  if (signal?.aborted) cancelled = true
  else signal?.addEventListener('abort', abort, { once: true })
  const dispatch = () => {
    const data = dataLines.join('\n').trim(), name = eventName
    dataLines = []; eventName = ''
    if (!data) return []
    if (data === '[DONE]') return [{ type: 'end-marker' }]
    let payload
    try { payload = JSON.parse(data) } catch { fail('HUB_STREAM_JSON_INVALID') }
    if (!record(payload)) fail('HUB_STREAM_JSON_INVALID')
    return providerId === 'hub-accio' ? accioEvents(payload)
      : providerId.startsWith('hub-monkeycode') ? monkeycodeEvents(payload, name) : openAIEvents(payload, providerId)
  }
  const processLine = line => {
    const clean = line.endsWith('\r') ? line.slice(0, -1) : line
    if (clean === '') return dispatch()
    if (clean.startsWith('event:')) eventName = clean.slice(6).trim()
    else if (clean.startsWith('data:')) dataLines.push(clean.slice(5).replace(/^ /, ''))
    return []
  }
  const accept = event => {
    if (event.type === 'error') return event
    if (event.type === 'finish') {
      if (pendingFinish !== null) fail('HUB_STREAM_DUPLICATE_FINISH')
      pendingFinish = event.reason
      return null
    }
    if (event.type === 'end-marker') {
      if (markerSeen) fail('HUB_STREAM_DUPLICATE_FINISH')
      markerSeen = true
      pendingFinish ??= 'stop'
      return null
    }
    if (pendingFinish !== null && event.type !== 'usage') fail('HUB_STREAM_AFTER_FINISH')
    return event
  }
  try {
    if (!reader) fail('HUB_STREAM_REQUIRED')
    while (!cancelled) {
      let chunk
      try { chunk = await reader.read() } catch (error) { if (cancelled || signal?.aborted) break; throw error }
      if (cancelled) break
      buffer += chunk.done ? decoder.decode() : decoder.decode(chunk.value, { stream: true })
      const lines = buffer.split('\n')
      buffer = lines.pop() ?? ''
      if (chunk.done) { if (buffer) lines.push(buffer); lines.push(''); buffer = '' }
      for (const line of lines) {
        if (cancelled) break
        for (const raw of processLine(line)) {
          if (cancelled) break
          const converted = accept(raw)
          if (converted) yield converted
          if (converted?.type === 'error') return
        }
      }
      if (chunk.done) break
    }
    if (cancelled || signal?.aborted) yield { type: 'cancelled', reason: 'HUB_CANCELLED' }
    else {
      if (pendingFinish === null) fail('HUB_STREAM_INCOMPLETE')
      yield { type: 'finish', reason: pendingFinish }
    }
  } finally {
    signal?.removeEventListener('abort', abort)
    await reader?.cancel?.().catch?.(() => {})
    reader?.releaseLock?.()
  }
}

export const REQUEST_FIELDS = Object.freeze(['model', 'messages', 'stream', 'stream_options', 'tools', 'tool_choice', 'parallel_tool_calls', 'temperature', 'top_p', 'max_tokens', 'max_completion_tokens', 'reasoning_effort', 'stop', 'frequency_penalty', 'presence_penalty', 'seed', 'response_format', 'n'])
export const modelDefinitions = fallbackRows
export const descriptorOf = providerId => {
  const found = descriptorById.get(providerId)
  if (!found) fail('HUB_PROVIDER_UNKNOWN')
  return clone(found)
}
export { accountKey, clone, fail, record, safeId, safeModelId, source as SOURCE_EVIDENCE }
