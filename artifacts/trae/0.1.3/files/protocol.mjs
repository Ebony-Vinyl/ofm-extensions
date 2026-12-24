export const VERSION = '0.1.3'
export const FUNCTIONS = [
  'solo_agent', 'solo_work_lite', 'solo_agent_remote', 'solo_work_remote', 'solo_agent_lite',
  'chat_v3', 'builder_v3', 'solo_coder', 'solo_design_lite', 'solo_design_remote',
  'git_ai', 'code_reviewer', 'code_review_summary', 'multimodal', 'system_diagnosis',
]
export const SITES = {
  'trae-cn': { name: 'Trae CN', region: 'CN', web: 'https://www.trae.cn', auth: 'https://api.trae.cn', api: 'https://trae-api-cn.mchost.guru', console: 'https://console.enterprise.trae.cn', client: 'ono9krqynydwx5', plugin: '2.3.24254', ide: '3.3.65' },
  'trae-global': { name: 'Trae Global', region: 'SG', web: 'https://www.trae.ai', auth: 'https://growsg-normal.trae.ai', api: 'https://coresg-normal.trae.ai', us: 'https://coreva-normal.trae.ai', pay: 'https://api-sg-central.trae.ai', usPay: 'https://api-us-east.trae.ai', console: 'https://console.enterprise.trae.ai', client: 'ono9krqynydwx5', plugin: '2.3.62834', ide: '3.5.51' },
}
export const PATHS = { chat: '/api/agent/v3/llm_utils_chat', models: '/api/ide/v1/batch_get_detail_param', model: '/api/ide/v1/get_detail_param', exchange: '/cloudide/api/v3/trae/oauth/ExchangeToken', deviceExchange: '/trae/api/v3/oauth/ExchangeToken', credits: '/trae/api/v2/pay/ide_user_ent_usage', dollar: '/trae/api/v1/pay/user_current_entitlement_list', status: '/trae/api/v2/ug/checkin_credits/status', claim: '/trae/api/v2/ug/checkin_credits/claim', quota: '/trae/gtm/tob/api/v1/config/get_personal_quota', spent: '/trae/gtm/tob/api/v1/config/get_user_model_usage', core: '/trae/gtm/tob/api/v1/config/get_personal_core_data' }
export const APP_HEADERS = { 'content-type': 'application/json', 'x-app-id': '6eefa01c-1036-4c7e-9ca5-d891f63bfcd8', 'x-app-version': '0.1.69', 'x-app-version-code': '20260917', 'x-ide-version': '0.1.69', 'x-ide-version-code': '20260917', 'x-ide-version-type': 'stable', 'x-device-type': 'windows', 'x-system-type': 'Windows' }
export function fail(code) { throw Object.assign(new Error(code), { code }) }
const clone = v => structuredClone(v)
const finite = v => v !== null && v !== '' && v !== undefined && Number.isFinite(Number(v)) ? Number(v) : null
const round2 = n => Math.round(n * 100) / 100
export const when = value => { if (typeof value === 'string' && /[-T:]/.test(value)) { const time = Date.parse(value); return Number.isFinite(time) ? time : null } const n = finite(value); return n === null || n <= 0 ? null : n < 1e12 ? Math.round(n * 1000) : Math.round(n) }
export const unwrap = value => value?.Result ?? value?.result ?? value?.data ?? value
const successCode = code => code === undefined || code === null || [0, '0', '', 'Success'].includes(code)
function upstreamCode(value) {
  if (typeof value === 'string') { try { return upstreamCode(JSON.parse(value)) } catch { return /(?:["']?(?:code|Code|error_code)["']?\s*[:=]\s*["']?)(\d{3,5})\b/.exec(value)?.[1] } }
  return [value?.code, value?.Code, value?.error?.code, value?.error?.Code, value?.ResponseMetadata?.Error?.Code, value?.data?.code, value?.Result?.Code].find(code => !successCode(code))
}
export function upstreamFailure(value, { status, stage = 'request' } = {}) {
  const original = upstreamCode(value), numeric = Number(original), known = status === 401 ? 401 : numeric
  const failures = {
    401: ['TRAE_AUTH_EXPIRED', 'Trae 登录授权已失效或未获授权，请重新登录该账号。'],
    1001: ['TRAE_AUTH_EXPIRED', 'Trae 登录授权已失效，请重新登录该账号。'],
    20101: ['TRAE_AUTH_EXPIRED', 'Trae 登录授权已失效，请重新登录该账号。'],
    1005: ['TRAE_QUOTA_1005', 'Trae 套餐权益不包含本次请求，请检查账号套餐与模型权限。'],
    4008: ['TRAE_QUOTA_4008', 'Trae 可用额度已耗尽，请检查用量、签到额度或额度重置时间。'],
    4011: ['TRAE_RATE_LIMIT_4011', 'Trae 请求频率受限，请稍后重试。'],
    4001: ['TRAE_UPSTREAM_4001', 'Trae 反代、设备校验或上游访问策略拒绝了请求，请检查渠道连通性与设备身份。'],
  }
  const safeCode = typeof original === 'number' && Number.isSafeInteger(original) || typeof original === 'string' && /^\d{1,10}$/.test(original)
  const [code, message] = failures[known] ?? (status === 429 ? ['TRAE_RATE_LIMIT', 'Trae 请求频率受限，请稍后重试。'] : [safeCode ? `TRAE_UPSTREAM_${original}` : 'TRAE_UPSTREAM', 'Trae 上游拒绝了请求，请检查渠道状态。'])
  // 4008, 1005 and 4011 are Trae's "refused for now" answers: 4008 is the quota used up,
  // 1005 a plan's refusal and 4011 worded as a rate limit. Both realms answer all three,
  // and Trae CN's 4011 went out as a 502 before (magpie trae 0.2.66). The body's HTTP
  // status is 200 on these, so the refusal carries its own 429 for the client.
  const refused = [4008, 1005, 4011].includes(known)
  const httpFailure = Number.isInteger(status) && status >= 400 && status <= 599
  return { code, message, stage, retryable: known === 4011 || !failures[known] && (status === 429 || status >= 500), details: { ...(refused ? { status: 429 } : httpFailure ? { status } : {}), ...(safeCode ? { upstreamCode: original } : {}) } }
}
export function failUpstream(value, options) { const error = upstreamFailure(value, options); throw Object.assign(new Error(error.message), error) }
export function assertUpstream(value) { if (!successCode(upstreamCode(value))) failUpstream(value); return unwrap(value) }
const tokens = value => { const count = finite(value); return Number.isSafeInteger(count) && count > 0 ? count : null }
export function contextPolicy(metadata, preference = false) {
  const dev = tokens(metadata.contextWindowTokens ? metadata.contextWindowTokens.dev : metadata.contextWindow), max = tokens(metadata.contextWindowTokens ? metadata.contextWindowTokens.max : metadata.maxContextWindow)
  const effectiveMaxMode = preference === true && metadata.maxMode === true && max !== null && (dev === null || max > dev)
  return { contextWindowTokens: { dev, max }, effectiveMaxMode, contextWindow: effectiveMaxMode ? Math.min(max, 1000000) : dev }
}
export function selectOrigins(id, account = {}) {
  const site = SITES[id]; if (!site) fail('TRAE_PROVIDER_UNKNOWN')
  const enterprise = account.enterprise === true || account.enterprise === 'true' || account.apiOrigin === site.console
  const us = id === 'trae-global' && (/^US(?:[-_ ]|$)/i.test(account.region ?? '') || /coreva|api-us/.test(account.apiOrigin ?? account.authOrigin ?? ''))
  return { api: enterprise ? site.console : us ? site.us : site.api, auth: [site.auth, site.usPay].includes(account.authOrigin) ? account.authOrigin : site.auth, usage: enterprise ? site.console : id === 'trae-cn' ? site.auth : us ? site.usPay : site.pay, enterprise, region: id === 'trae-cn' ? 'CN' : us ? 'US' : 'SG' }
}
const checkin = { id: 'checkin', label: 'Daily check-in', kind: 'checkin', inputSchema: { type: 'object', properties: {}, additionalProperties: false }, outputSchema: { type: 'object' }, idempotent: true, reentrant: false, sideEffects: ['claim-daily-credits'] }
export function descriptor(id) {
  const site = SITES[id]
  const methods = ['browser', 'enterprise-browser', 'import'].map(kind => ({ id: `${id}-${kind}`, label: kind === 'import' ? 'Import explicitly supplied Trae session' : `${site.name} ${kind === 'browser' ? 'personal' : 'enterprise'} browser sign-in`, kind: kind === 'import' ? 'manual' : 'browser', resumable: false, expiresInMs: 600000,
    inputSchema: kind === 'import' ? { type: 'object', properties: { token: { type: 'string' }, refreshToken: { type: 'string' }, userId: { type: 'string' }, region: { type: 'string', enum: ['CN', 'SG', 'US'] }, enterprise: { type: 'boolean' } }, required: ['token', 'refreshToken', 'userId'], additionalProperties: false } : { type: 'object', properties: {}, additionalProperties: false } }))
  return { id, name: site.name, regions: id === 'trae-cn' ? ['CN'] : ['SG', 'US'], plans: ['Free', 'Pro', 'Enterprise'], operationKinds: ['chat'], authMethods: methods, actions: id === 'trae-cn' ? [checkin] : [], evidence: { version: '0.2.93', source: 'npm:@magpie-community/opencode-trae-auth@0.2.93', verifiedAt: null } }
}
export function parseModels(answer, accountRef, origins, now, { traeMaxContext = false } = {}) {
  const body = assertUpstream(answer), groups = body?.function_configs
  if (!Array.isArray(groups)) fail('TRAE_MODELS_UNREADABLE')
  const channelRank = name => FUNCTIONS.indexOf(name)
  const hasReasoning = model => model?.reasoning_effort_config != null
    && model.reasoning_effort_config.support_thinking !== false
    && Array.isArray(model.reasoning_effort_config.options)
    && model.reasoning_effort_config.options.length > 0
  const routeValue = (row, key) => key === 'dev' ? tokens(row.model.context_window_tokens?.dev ?? row.detail.prompt_max_tokens)
    : tokens(row.model.context_window_tokens?.max)
  const betterRoute = (left, right, key) => {
    const lv = routeValue(left, key), rv = routeValue(right, key)
    if (lv !== rv) return (lv ?? -1) > (rv ?? -1)
    const le = hasReasoning(left.model), re = hasReasoning(right.model)
    if (le !== re) return le
    const lr = channelRank(left.functionName), rr = channelRank(right.functionName)
    if (lr !== rr) return lr < rr
    return String(left.model.config_name).localeCompare(String(right.model.config_name)) < 0
  }
  const rows = []
  for (const group of groups) {
    if (!FUNCTIONS.includes(group?.function)) continue
    for (const model of group.config_info_list ?? []) {
      if (!model?.config_name || model.usage && model.usage !== 'chat_completion' || model.config_switch === false || model.status === false || model.is_invisible_to_user === true) continue
      const enterprise = Number(model.config_source) === 2
      if (!enterprise && (model.is_custom_model || model.display_config?.is_custom_model || /^custom_model/i.test(model.config_name))) continue
      const details = model.model_detail_list ?? []
      const detail = details.find(d => /__dev$/.test(d.model_name ?? '')) ?? details.find(d => d.model_name) ?? {}
      const maxDetail = details.find(d => /__max$/.test(d.model_name ?? ''))
      rows.push({ model, detail, maxDetail, functionName: group.function, enterprise })
    }
  }
  const presets = new Set(rows.filter(r => !r.enterprise).map(r => r.model.config_name)), selected = new Map(), maxRoutes = new Map()
  for (const row of rows) {
    const { model, detail, enterprise } = row
    const id = enterprise && presets.has(model.config_name) ? `${model.provider ?? detail.provider ?? 'enterprise'}//${model.config_name}` : model.config_name
    const max = tokens(model.context_window_tokens?.max)
    const dev = tokens(model.context_window_tokens?.dev ?? detail.prompt_max_tokens)
    if (model.display_config?.max_mode === true && max !== null && (dev === null || max > dev)) {
      const best = maxRoutes.get(id)
      if (!best || max > best.max || (max === best.max && betterRoute(row, best.row, 'max'))) maxRoutes.set(id, { max, row })
    }
    const incumbent = selected.get(id)
    if (!incumbent) { selected.set(id, row); continue }
    const incumbentDev = routeValue(incumbent, 'dev'), candidateDev = routeValue(row, 'dev')
    if (candidateDev !== incumbentDev) {
      if ((candidateDev ?? -1) > (incumbentDev ?? -1)) selected.set(id, row)
      continue
    }
    if (betterRoute(row, incumbent, 'dev')) selected.set(id, row)
  }
  return [...selected].map(([id, { model, detail, functionName, enterprise }]) => {
    const maxRoute = maxRoutes.get(id)
    const maxModel = maxRoute?.row.model
    const maxDetail = maxRoute?.row.maxDetail ?? maxRoute?.row.detail
    const metadata = {
      contextWindowTokens: {
        dev: tokens(model.context_window_tokens?.dev ?? detail.prompt_max_tokens),
        max: tokens(model.context_window_tokens?.max) ?? maxRoute?.max ?? null,
      },
      maxMode: model.display_config?.max_mode === true || maxRoute !== undefined,
    }
    const policy = contextPolicy(metadata, traeMaxContext)
    const resolvedMaxOutput = policy.effectiveMaxMode
      ? Math.min(tokens(maxDetail?.max_tokens ?? detail.max_tokens) ?? 32000, 32000, policy.contextWindow)
      : tokens(detail.max_tokens)
    return { id, name: model.display_config?.display_name ?? model.display_name ?? model.config_name, providerId: accountRef.providerId, accountRef: clone(accountRef), upstreamId: model.config_name,
      wire: 'trae-solo/1', operationKinds: ['chat'], region: origins.region, contextWindow: policy.contextWindow, maxOutput: resolvedMaxOutput, inputModalities: (model.multimodal ?? model.display_config?.multimodal) === true ? ['text', 'image'] : ['text'], outputModalities: ['text'], tools: true,
      source: { version: '0.2.93', source: `${origins.api}${PATHS.models}`, verifiedAt: now }, extensions: { apiOrigin: origins.api, functionName, configName: model.config_name, modelName: detail.model_name ?? '', configSource: Number(model.config_source) || 1, provider: model.provider ?? detail.provider ?? '', maxOutput: resolvedMaxOutput, ...metadata, ...policy, maxContextWindow: metadata.contextWindowTokens.max, ...(maxRoute === undefined ? {} : { maxModeFunctionName: maxRoute.row.functionName, maxModeModelName: maxDetail?.model_name ?? '', maxModeConfigName: maxModel?.config_name ?? model.config_name }), multimodal: (model.multimodal ?? model.display_config?.multimodal) === true, enterprise, reasoning: model.reasoning_effort_config ?? null } }
  })
}

function contentParts(content, sees) {
  if (typeof content === 'string') return content ? [{ type: 'text', text: content }] : []
  return (content ?? []).map(part => {
    if (part.type === 'text') return { type: 'text', text: part.text }
    if (part.type === 'image_url') { if (!sees) fail('TRAE_MODEL_IMAGE_UNSUPPORTED'); return { type: 'image_url', image_url: typeof part.image_url === 'string' ? { url: part.image_url } : clone(part.image_url) } }
    fail('TRAE_CONTENT_UNSUPPORTED')
  })
}
export function soloBody(input, { modelId, sessionId, requestId, metadata = {}, traeMaxContext = input.trae_max_context }) {
  const messages = []
  for (const message of input.messages ?? []) {
    const role = message.role === 'developer' ? 'system' : message.role
    if (!['system', 'user', 'assistant', 'tool'].includes(role)) fail('TRAE_ROLE_UNSUPPORTED')
    const content = contentParts(message.content, metadata.multimodal === true)
    const next = { role, content: content.length ? content : role === 'assistant' && message.tool_calls?.length ? null : [{ type: 'text', text: '(no output)' }] }
    if (role === 'tool') next.tool_call_id = message.tool_call_id
    if (message.tool_calls?.length) next.tool_calls = message.tool_calls.map(call => ({ id: call.id, type: 'function', function_call: { name: call.function.name, arguments: call.function.arguments ?? '{}' } }))
    if (role !== 'tool' && messages.at(-1)?.role === role && !next.tool_calls && !messages.at(-1).tool_calls) messages.at(-1).content.push(...(next.content ?? []))
    else messages.push(next)
  }
  const name = metadata.configName ?? modelId
  const maxMode = contextPolicy(metadata, traeMaxContext).effectiveMaxMode
  const selectedFunction = maxMode ? metadata.maxModeFunctionName ?? metadata.functionName : metadata.functionName
  const selectedConfigName = maxMode ? metadata.maxModeConfigName ?? metadata.configName : metadata.configName
  const selectedModelName = maxMode ? metadata.maxModeModelName ?? metadata.modelName : metadata.modelName
  const body = { messages, function: FUNCTIONS.includes(selectedFunction) ? selectedFunction : 'chat_v3', config_name: selectedConfigName ?? name, model: selectedConfigName ?? name, stream: true, session_id: sessionId, request_id: requestId }
  // The IDE's own client sends conversation_id with every llm_utils_chat call; it is the
  // conversation session_id already names, so Trae books one conversation and not two
  // (magpie trae 0.2.81).
  body.conversation_id = sessionId
  if (selectedModelName) body.model_name = selectedModelName
  const max = finite(input.max_completion_tokens ?? input.max_tokens), most = finite(metadata.maxOutput)
  if ((max ?? most) > 0) body.max_tokens = most > 0 && max > 0 ? Math.min(max, most) : max ?? most
  const policy = contextPolicy(metadata, traeMaxContext)
  if (policy.effectiveMaxMode) {
    body.model_auto_selection = { strategy: 'max', fallback_to_advance_model: null, entitlement_id: null }
    body.model_selection_strategy = 'max'; body.mode_type = 1; body.context_window_size = policy.contextWindow
    body.max_tokens = Math.min(tokens(body.max_tokens) ?? 32000, 32000, policy.contextWindow)
    body.prompt_max_tokens = policy.contextWindow - body.max_tokens
  }
  if (typeof input.temperature === 'number') body.temperature = input.temperature
  if (typeof input.reasoning_effort === 'string') body.reasoning_effort = input.reasoning_effort
  if (metadata.enterprise) { body.config_source = 2; body.is_custom_model = true; if (metadata.provider) body.provider = metadata.provider; body.enterprise_custom_hyper_params = { ...(body.max_tokens ? { max_tokens: body.max_tokens } : {}), ...(policy.contextWindow ? { prompt_max_tokens: body.prompt_max_tokens ?? policy.contextWindow } : {}), multimodal: metadata.multimodal === true } }
  if (Array.isArray(input.tools) && input.tool_choice !== 'none') body.tools = input.tools.map(tool => { const f = tool.function ?? tool; return { type: 'function', function: { name: f.name, description: f.description ?? '', parameters: typeof f.parameters === 'string' ? f.parameters : JSON.stringify(f.parameters ?? { type: 'object', properties: {} }) } } })
  if (input.tool_choice && input.tool_choice !== 'none') body.tool_choice = typeof input.tool_choice === 'string' ? input.tool_choice : input.tool_choice.function?.name ?? input.tool_choice.name ?? 'auto'
  return body
}
export function prepare(request, context = {}) {
  const id = request?.accountRef?.providerId, site = SITES[id]
  if (!site || request.accountRef.packageId !== 'trae' || context.accountRef && JSON.stringify(context.accountRef) !== JSON.stringify(request.accountRef)) fail('TRAE_ACCOUNT_SCOPE')
  if (request.kind !== 'chat' || !request.modelId || !request.extensions?.ofmCredentialRef) fail('TRAE_REQUEST_UNSUPPORTED')
  const metadata = request.extensions.ofmModelMetadata ?? {}
  const allowed = [site.api, site.us, site.console].filter(Boolean)
  const api = metadata.apiOrigin ?? site.api
  if (!allowed.includes(api)) fail('TRAE_ORIGIN_DENIED')
  const traeMaxContext = typeof request.extensions.traeMaxContext === 'boolean' ? request.extensions.traeMaxContext : request.input.trae_max_context
  return { requestId: request.requestId, transport: 'sse', url: api + PATHS.chat, method: 'POST', headers: { 'content-type': 'application/json' }, body: soloBody(request.input, { modelId: request.modelId, requestId: request.requestId, sessionId: request.sessionId ?? request.requestId, metadata, traeMaxContext }), credentialRef: clone(request.extensions.ofmCredentialRef), responseProtocol: 'openai-chat' }
}
export function usageFromPages(accountRef, origins, pages, now) {
  const snapshot = { accountRef: clone(accountRef), fetchedAt: now, state: 'unknown', windows: [], plan: origins.enterprise ? 'Enterprise' : null, credits: null, calls: null }
  if (origins.enterprise) {
    const quota = assertUpstream(pages.quota), spent = assertUpstream(pages.spent), core = assertUpstream(pages.core)
    const limit = finite(quota?.user_model_quota?.seat_pool_currency_quota)
    const list = spent?.user_usage_list, uid = quota?.user_model_quota?.user_id
    let used = null
    if (Array.isArray(list)) { const seats = uid != null ? list.filter(s => String(s.user_id) === String(uid)) : new Set(list.map(s => s.user_id)).size <= 1 ? list : null; if (seats?.length) { const costs = seats.flatMap(s => s.in_seat_detail?.chat_usage_details ?? []).map(m => finite(m.total_cost_currency)); if (costs.every(n => n !== null)) used = costs.reduce((a, b) => a + b, 0) } }
    if (limit !== null) snapshot.windows.push({ id: 'seat', state: used === null ? 'unknown' : 'known', unit: 'currency', currency: accountRef.providerId === 'trae-cn' ? 'CNY' : 'USD', used, limit: limit < 0 || limit >= 1e9 ? null : limit, remaining: used === null || limit < 0 || limit >= 1e9 ? null : Math.max(0, limit - used), resetsAt: when(core?.Data?.ResetTime) })
  } else {
    const data = assertUpstream(pages.usage), packs = data?.user_entitlement_pack_list
    if (Array.isArray(packs) && packs.length) {
      const cn = accountRef.providerId === 'trae-cn'
      const measures = packs.map(p => { const base = p.entitlement_base_info ?? {}, q = base.quota ?? {}, u = p.usage ?? {}; const limit = cn ? finite(q.credits_limit) : finite(q.basic_usage_limit) === null ? null : finite(q.basic_usage_limit) + (finite(q.bonus_usage_limit) ?? 0); const used = cn ? finite(u.credits_amount) : finite(u.basic_usage_amount) === null ? null : finite(u.basic_usage_amount) + (finite(u.bonus_usage_amount) ?? 0); const left = limit === null || limit < 0 || used === null ? null : Math.max(0, limit - used); return { limit, used, left, end: when(base.end_time ?? base.expire_time ?? p.end_time), charge: finite(base.charge_amount), product: finite(base.product_type) } })
      const knownLimit = measures.every(m => m.limit !== null), knownUsed = measures.every(m => m.used !== null), unlimited = measures.some(m => m.limit < 0)
      const limit = knownLimit && !unlimited ? measures.reduce((a, m) => a + m.limit, 0) : null, used = knownUsed ? measures.reduce((a, m) => a + m.used, 0) : null
      // A pack that is spent or already past its end names no reset: only a pack that still
      // has credits and has not ended decides when the window turns over (magpie trae 0.2.91).
      const live = measures.filter(m => m.left !== null && m.left > 0 && !(m.end && m.end <= now))
      const dated = live.filter(m => m.end && m.end > now).sort((a, b) => a.end - b.end)
      const resetsAt = dated[0]?.end ?? null, lapsing = dated.filter(m => m.end === resetsAt).reduce((a, m) => a + m.left, 0)
      const outlasts = Math.max(0, Math.min(live.reduce((a, m) => a + (m.end && m.end > now ? m.left : 0), 0) - lapsing, (limit ?? 0) - (used ?? 0)))
      // A pack given for nothing (charge_amount 0) on a plan's own product is not free; a
      // paid plan's pack never turns an account free (magpie trae 0.2.70).
      // Free means nothing was ever paid for what is left: every live pack was given for
      // nothing. A paid pack anywhere keeps the window paid, so a zeroed charge_amount on
      // one pack can't turn a paid account free.
      const free = cn && live.length > 0 && live.every(m => m.charge === 0)
      snapshot.plan = cn ? data.is_credits_billing ? 'Credits' : 'Free' : String(packs[0].display_desc ?? 'Free')
      snapshot.windows.push({ id: cn ? 'credits' : 'dollar-usage', state: used === null || limit === null ? 'unknown' : 'known', unit: cn ? 'credits' : 'currency', ...(cn ? {} : { currency: 'USD' }), used, limit, remaining: used === null || limit === null ? null : Math.max(0, limit - used), resetsAt })
      if (cn) { snapshot.credits = snapshot.windows[0].remaining; snapshot.extensions = { ...(snapshot.extensions ?? {}), credits: { lapsing: round2(lapsing), outlasts: round2(outlasts), free: free === true, unlimited } } }
    } else if (accountRef.providerId === 'trae-cn') {
      snapshot.plan = 'Free'
      snapshot.windows.push({ id: 'credits', state: 'unknown', unit: 'credits', used: null, limit: null, remaining: null, resetsAt: null })
    }
  }
  snapshot.state = snapshot.windows.length && snapshot.windows.every(w => w.state === 'known') ? 'known' : 'unknown'; return snapshot
}
