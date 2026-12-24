export const VERSION = '0.1.1'
export const COSY_VERSION = '1.1.96-hotfix.8'
const cn = { clientId: 'e883ade2-e6e3-4d6d-adf7-f92ceff5fdcb', openapi: 'https://openapi.qoder.com.cn', api: 'https://gateway.qoder.com.cn', deviceChat: true }
const qw = { clientId: cn.clientId, openapi: 'https://gateway.qwenwork.cn', api: 'https://gateway.qwenwork.cn', deviceOnly: true, cosyVersion: '1.1.59', scene: 'qwork', businessProduct: 'qoder_work', clientType: '6' }
// QwenWork Intl (qwenwork.ai) is an Ory issuer of its own (magpie qoder 0.2.112).
// Its device wrapper is gateway.qwenwork.ai/device/selectAccounts and accepts only the
// brand's own client with the bare qwenwork:// deeplink, while the issuer knows the desktop
// client and its registered callback. The three tiers are routing pools, and price_factor 0
// here means "no per-token surcharge", not "free" (a Free plan pays from its credit pool).
const qwi = { clientId: 'qwenwork-desktop-app', deviceClientId: 'cc65e5fc-05bd-4f5d-a4e8-0df19aa3d75a', deviceRedirect: 'qwenwork://', deviceWeb: 'https://gateway.qwenwork.ai', openapi: 'https://gateway.qwenwork.ai', api: 'https://gateway.qwenwork.ai', deviceOnly: true, cosyVersion: '1.1.59', scene: 'qwork', businessProduct: 'qoder_work', clientType: '6', freePricing: false }
export const DECLARED_MODELS = {
  'qwenwork-intl': [{ key: 'qwork-auto', display_name: 'Standard｜Qwen3.8-Flash', is_vl: true, max_input_tokens: 180000 }, { key: 'qwork-advanced', display_name: 'Pro', is_vl: true, max_input_tokens: 180000 }, { key: 'qwork-ultimate', display_name: 'Flagship', is_vl: true, max_input_tokens: 180000 }],
}
export const SITES = {
  qoder: { id: 'qoder', name: 'Qoder', web: 'https://qoder.com', openapi: 'https://openapi.qoder.sh', api: 'https://api3.qoder.sh', clientId: '732aef47-9cf2-46a2-95fe-4cebb5d0d1fa' },
  'qoder-cn': { ...cn, id: 'qoder-cn', name: 'Qoder CN', web: 'https://qoder.cn' },
  'qoder-team': { ...cn, id: 'qoder-team', name: 'Qoder Teams', web: 'https://qoder.com.cn' },
  qwenwork: { ...qw, id: 'qwenwork', name: 'QwenWork', web: qw.api },
  'qwenwork-intl': { ...qwi, id: 'qwenwork-intl', name: 'QwenWork Intl', web: 'https://qwenwork.ai' },
  'qwenwork-enterprise': { ...qw, id: 'qwenwork-enterprise', name: 'QwenWork Enterprise', web: qw.api },
}
export const PATHS = { poll: '/api/v1/deviceToken/poll', deviceRefresh: '/api/v1/deviceToken/refresh', job: '/api/v1/me/jobToken', pat: '/api/v1/jobToken/exchange', refresh: '/api/v1/jobToken/refresh', user: '/api/v1/userinfo', models: '/algo/api/v2/model/list', chat: '/algo/api/v2/service/pro/sse/agent_chat_generation', usage: '/sash/api/v2/me/usage', campaigns: '/sash/api/v1/me/campaigns', context: '/api/v1/adapter/user/account-context', wallets: '/api/v1/adapter/user/wallets' }
export function fail(code, details) { throw Object.assign(new Error(code), { code, ...(details ? { details } : {}) }) }
export const finite = value => typeof value === 'number' && Number.isFinite(value) ? value : null
export function when(value) { if (typeof value === 'string' && /[-T:]/.test(value)) { const n = Date.parse(value); return Number.isFinite(n) ? n : null } const n = Number(value); return Number.isFinite(n) && n > 0 ? Math.round(n < 1e12 ? n * 1000 : n) : null }
export const unwrap = value => value?.data && typeof value.data === 'object' && !Array.isArray(value.data) ? value.data : value
export function assertUpstream(value) {
  if (value?.error || value?.code !== undefined && ![0, '0', 'OK', 'SUCCESS', 200, '200'].includes(value.code)) {
    const code = String(value.code ?? value.error?.code ?? '')
    fail(code === '105' ? 'QODER_AUTH_EXPIRED' : code === '10605' ? 'QODER_QUEUED' : code === '406' ? 'QODER_CONTENT_FILTER' : ['110', '112', '113', '114', '115', '116', '117', '118', '119', '122'].includes(code) ? 'QODER_QUOTA' : 'QODER_UPSTREAM', { upstreamCode: code, ...(code === '406' ? { status: 406 } : {}) })
  }
  return unwrap(value)
}
const action = { id: 'checkin', label: 'Claim daily credits', kind: 'checkin', inputSchema: { type: 'object', properties: {}, additionalProperties: false }, outputSchema: { type: 'object' }, idempotent: true, reentrant: false, sideEffects: ['claim-campaign-benefit'] }
export function descriptor(id) {
  const site = SITES[id], domain = id === 'qwenwork-enterprise'
  const methods = [{ id: `${id}-device`, label: `Sign in to ${site.name}`, kind: 'device-code', resumable: true, expiresInMs: 900000, inputSchema: { type: 'object', properties: { ...(domain ? { origin: { type: 'string' } } : {}), ...(site.deviceChat ? { instance: { type: 'string' } } : {}) }, ...(domain ? { required: ['origin'] } : {}), additionalProperties: false } }]
  if (!site.deviceOnly) methods.push({ id: `${id}-pat`, label: 'Sign in with a Personal Access Token', kind: 'api-key', resumable: false, inputSchema: { type: 'object', properties: { pat: { type: 'string' }, ...(site.deviceChat ? { instance: { type: 'string' } } : {}) }, required: ['pat'], additionalProperties: false } })
  methods.push({ id: `${id}-import`, label: 'Import explicitly supplied session', kind: 'manual', resumable: false, inputSchema: { type: 'object', properties: { token: { type: 'string' }, refreshToken: { type: 'string' }, userId: { type: 'string' }, deviceToken: { type: 'string' }, deviceRefresh: { type: 'string' }, machineId: { type: 'string' }, organizationId: { type: 'string' }, organizationName: { type: 'string' }, machineToken: { type: 'string' }, machineType: { type: 'string' }, ...(domain ? { origin: { type: 'string' } } : {}), ...(site.deviceChat ? { instance: { type: 'string' } } : {}) }, required: ['token', 'refreshToken', 'userId'], additionalProperties: false } })
  return { id, name: site.name, operationKinds: ['chat'], authMethods: methods, actions: site.deviceOnly ? [] : [action], evidence: { version: '0.2.112', source: 'npm:@magpie-community/opencode-qoder-auth@0.2.112', verifiedAt: null }, extensions: { experimentalEnterpriseOrigin: domain } }
}
export function httpsOrigin(value) { let url; try { url = new URL(value.includes('://') ? value : `https://${value}`) } catch { fail('QODER_INVALID_ORIGIN') }; if (url.protocol !== 'https:' || url.username || url.password || url.port || url.search || url.hash || url.pathname !== '/' || !url.hostname.includes('.') || /^\d+(?:\.\d+){3}$/.test(url.hostname)) fail('QODER_INVALID_ORIGIN'); return url.origin }
export function configuredSites(configuration = {}) {
  const enterprises = [...new Set((configuration.enterpriseOrigins ?? []).map(httpsOrigin))]
  const vpcs = [...new Set(configuration.vpcInstances ?? [])]
  if (vpcs.some(s => typeof s !== 'string' || !/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i.test(s))) fail('QODER_INVALID_VPC_INSTANCE')
  const variants = Object.values(SITES).map(site => ({ ...site, variant: site.id }))
  for (const instance of vpcs) for (const id of ['qoder-cn', 'qoder-team']) variants.push({ ...SITES[id], variant: `${id}-vpc-${instance}`, instance, web: `https://${instance}.vpc.qoder.com.cn`, openapi: `https://${instance}-openapi.vpc.qoder.com.cn`, api: `https://${instance}-gateway.vpc.qoder.com.cn` })
  for (const origin of enterprises) variants.push({ ...SITES['qwenwork-enterprise'], variant: `enterprise-${enterprises.indexOf(origin)}`, web: origin, openapi: origin, api: origin })
  return variants
}
export function pickSite(variants, id, input = {}) {
  if (id === 'qwenwork-enterprise') { const origin = httpsOrigin(input.origin ?? input.apiOrigin ?? ''); const found = variants.find(s => s.id === id && s.api === origin && s.variant.startsWith('enterprise-')); if (!found) fail('QODER_ENTERPRISE_ORIGIN_NOT_CONFIGURED'); return found }
  const site = variants.find(s => s.id === id && (input.instance ? s.instance === input.instance : !s.instance))
  if (!site) fail('QODER_VPC_INSTANCE_NOT_CONFIGURED'); return site
}
const rank = ['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra']
export function modelMetadata(raw, site) {
  const context = Object.values(raw.context_config ?? raw.contextConfig ?? {}).map(v => ({ size: finite(v?.token_count), isDefault: v?.is_default === true || v?.is_default === 1 || v?.is_default === '1' })).filter(v => v.size > 0)
  const windows = [...new Set(context.length ? context.map(v => v.size) : raw.available_context_windows ?? raw.availableContextWindows ?? [])].filter(v => Number.isInteger(v) && v > 0).sort((a, b) => a - b)
  const thinking = raw.thinking_config, effortEntries = Object.entries(thinking?.enabled?.efforts ?? {})
  const efforts = (effortEntries.length ? effortEntries.map(([name]) => name) : Array.isArray(raw.reasoning_efforts) ? raw.reasoning_efforts : []).filter(s => typeof s === 'string').sort((a, b) => rank.indexOf(a) - rank.indexOf(b))
  const defaultEffort = effortEntries.find(([, value]) => value?.is_default)?.[0] ?? ''
  const price = finite(raw.price_factor ?? raw.priceFactor), promotion = raw.promotion ?? raw.prommotion, before = finite(promotion?.before_promotion_price_factor ?? promotion?.beforePromotionPriceFactor)
  // A site whose price factor only says "no per-token surcharge" sets freePricing: false,
  // and then only is_free speaks (QwenWork Intl: every tier is price_factor 0).
  const byPrice = site?.freePricing !== false
  const free = price === null || !byPrice ? (raw.is_free ?? raw.isFree) === true : price === 0 && !(promotion?.active === true && before > 0)
  return { apiOrigin: site.api, siteVariant: site.variant, modelConfig: { key: raw.key, display_name: raw.display_name ?? raw.key, format: raw.format ?? 'openai', is_vl: raw.is_vl === true, is_reasoning: raw.is_reasoning === true, source: raw.source ?? 'system', max_input_tokens: finite(raw.max_input_tokens), ...(raw.outer_provider ? { outer_provider: raw.outer_provider } : {}) }, windows, defaultWindow: context.find(v => v.isDefault)?.size ?? finite(raw.default_context_window) ?? null, maxOutput: finite(raw.max_output_tokens ?? raw.maxOutputTokens), efforts, defaultEffort, canDisableThinking: thinking ? thinking.disabled != null : true, thinking: thinking ? thinking.enabled != null : raw.is_reasoning === true, free, priceFactor: price, promotion: promotion?.active === true ? { before, discount: finite(promotion.discount_factor ?? promotion.discountFactor) } : null }
}
export function parseModels(answer, accountRef, site, now) {
  const listing = assertUpstream(answer), scene = site.scene
  let rows = scene ? listing?.[scene] : [...(listing?.app ?? []), ...(listing?.chat ?? [])]
  if (!Array.isArray(rows)) fail('QODER_MODELS_UNREADABLE')
  const seen = new Set()
  return rows.flatMap(raw => {
    if (typeof raw?.key !== 'string' || ['', 'auto', 'default'].includes(raw.key) || seen.has(raw.key) || !site.deviceOnly && raw.enable !== true) return []
    seen.add(raw.key)
    const meta = modelMetadata(raw, site)
    return [{ id: raw.key, name: raw.display_name ?? raw.key, providerId: accountRef.providerId, accountRef: structuredClone(accountRef), upstreamId: raw.key, wire: 'qoder-cosy/1', operationKinds: ['chat'], contextWindow: meta.windows.at(-1) ?? meta.modelConfig.max_input_tokens, maxOutput: meta.maxOutput, inputModalities: raw.is_vl === true ? ['text', 'image'] : ['text'], outputModalities: ['text'], tools: true, pricing: { priceFactor: meta.priceFactor }, source: { version: '0.2.112', source: site.api + PATHS.models, verifiedAt: now }, extensions: meta }]
  })
}
/** The three tiers a QwenWork Intl gateway serves, for a listing that gave none. */
export function declaredModels(site, accountRef, now) {
  const rows = DECLARED_MODELS[site.id]
  return rows ? parseModels({ [site.scene]: rows }, accountRef, site, now) : []
}
function parts(content) { if (typeof content === 'string') return content ? [{ type: 'text', text: content }] : []; return (content ?? []).map(part => part.type === 'text' ? { type: 'text', text: part.text } : part.type === 'image_url' ? { type: 'image_url', image_url: typeof part.image_url === 'string' ? { url: part.image_url } : structuredClone(part.image_url) } : fail('QODER_CONTENT_UNSUPPORTED')) }
function taskHint(messages) { const at = messages.findLastIndex(m => m.role === 'user'), value = JSON.stringify([at, messages[at]?.content ?? null]); let hash = 14695981039346656037n; for (const byte of new TextEncoder().encode(value)) hash = BigInt.asUintN(64, (hash ^ BigInt(byte)) * 1099511628211n); return hash.toString(16) }
export function qoderBody(input, { modelId, sessionId, requestId, metadata = {}, site }) {
  const config = metadata.modelConfig
  if (!config || config.key !== modelId || ['auto', 'default'].includes(modelId)) fail('QODER_MODEL_CONFIGURATION_REQUIRED')
  const sys = (input.messages ?? []).filter(m => ['system', 'developer'].includes(m.role)).flatMap(m => parts(m.content)).filter(p => p.type === 'text').map(p => p.text).join('\n\n')
  const system = [{ type: 'text', text: `${site.deviceOnly ? 'You are QwenWork (qw), a helpful assistant.' : 'You are a Qoder agent.'} Use the instructions below and the tools available to you to assist the user.${sys ? '\n\n' + sys : ''}` }]
  const messages = []; let open = [], reserved = new Set(), pendingImages = []
  const flushImages = () => { if (pendingImages.length) { messages.push({ role: 'user', content: pendingImages, contents: structuredClone(pendingImages) }); pendingImages = [] } }
  for (const [position, message] of (input.messages ?? []).entries()) {
    if (['system', 'developer'].includes(message.role)) continue
    if (!['user', 'assistant', 'tool'].includes(message.role)) fail('QODER_ROLE_UNSUPPORTED')
    if (message.role !== 'tool') flushImages()
    if (message.role === 'user') open = []
    const content = parts(message.content)
    if (!config.is_vl && content.some(p => p.type === 'image_url')) fail('QODER_MODEL_IMAGE_UNSUPPORTED')
    if (message.role === 'assistant' && message.tool_calls?.length) {
      const calls = message.tool_calls.map((call, index) => { const id = call.id ?? `call_${position}_${index}`; return { ...structuredClone(call), id } })
      open = calls.map(call => call.id); reserved = new Set()
      for (let i = position + 1; i < input.messages.length && input.messages[i].role === 'tool'; i++) if (open.includes(input.messages[i].tool_call_id)) reserved.add(input.messages[i].tool_call_id)
      messages.push({ role: 'assistant', content: content.filter(p => p.type === 'text').map(p => p.text).join('\n') || (/kimi|kmodel/i.test(modelId) ? ' ' : ''), ...(message.reasoning_content ? { reasoning_content: message.reasoning_content } : {}), tool_calls: calls }); continue
    }
    if (message.role === 'tool') {
      const named = open.indexOf(message.tool_call_id), at = named >= 0 ? named : open.findIndex(id => !reserved.has(id)), id = at >= 0 ? open.splice(at, 1)[0] : null
      const images = content.filter(p => p.type === 'image_url'), text = content.filter(p => p.type === 'text').map(p => p.text).join('\n')
      if (id) { if (images.length) pendingImages.push(...images); messages.push({ role: 'tool', tool_call_id: id, content: text || (images.length ? '(The tool image follows.)' : '(no output)') }) }
      else pendingImages.push({ type: 'text', text: `Tool result: ${text}` }, ...images)
      continue
    }
    messages.push({ role: message.role, content, ...(message.role === 'user' ? { contents: structuredClone(content) } : {}) })
    if (message.role === 'assistant') open = []
  }
  flushImages()
  const last = messages.at(-1)
  if (last?.role === 'user' && last.content.length) { last.content.at(-1).cache_control = { type: 'ephemeral' }; last.contents = structuredClone(last.content) }
  const budget = input.max_completion_tokens ?? input.max_tokens ?? 32000
  if (!Number.isInteger(budget) || budget < 1) fail('QODER_INVALID_TOKEN_BUDGET')
  const levels = metadata.efforts ?? []
  let effort = input.reasoning_effort ?? (budget <= 1024 ? 'none' : metadata.defaultEffort || '')
  if (effort && effort !== 'none' && levels.length && !levels.includes(effort)) { const asked = rank.indexOf(effort); effort = [...levels].sort((a, b) => Math.abs(rank.indexOf(a) - asked) - Math.abs(rank.indexOf(b) - asked) || rank.indexOf(b) - rank.indexOf(a))[0] }
  if (effort === 'none' && metadata.canDisableThinking === false && levels.length) effort = levels[0]
  const thinking = metadata.thinking === true && (effort !== 'none' || metadata.canDisableThinking === false)
  const most = metadata.maxOutput, maxTokens = most > 0 ? Math.min(budget, most) : budget
  // Follow the client's conservative byte estimate for its context selector.
  const defaultContext = metadata.defaultWindow ?? config.max_input_tokens ?? metadata.windows?.[0]
  const estimate = Math.ceil(new TextEncoder().encode(JSON.stringify({ m: input.messages ?? [], t: input.tools ?? [] })).length / 3) + maxTokens
  const context = defaultContext > 0 && estimate <= defaultContext ? defaultContext : metadata.windows?.find(size => size >= estimate) ?? metadata.windows?.at(-1) ?? defaultContext
  return { _ofmTaskHint: taskHint(input.messages ?? []), request_id: requestId, request_set_id: requestId, chat_record_id: requestId, session_id: sessionId, ...(site.deviceOnly ? {} : { stream: true, chat_task: 'FREE_INPUT', is_reply: true, is_retry: false, source: 1, version: '3', aliyun_user_type: '' }), parameters: { enable_thinking: thinking, max_tokens: maxTokens, ...(effort && effort !== 'none' ? { reasoning_effort: effort } : {}), ...(context ? { context_length: context } : {}) }, business: { product: site.businessProduct ?? 'app', version: site.cosyVersion ?? COSY_VERSION, type: 'agent', id: requestId, begin_at: 0, stage: open.length ? 'processing' : 'start', ...(site.deviceOnly ? {} : { model_key: modelId }) }, agent_id: 'agent_common', task_id: 'common', session_type: site.deviceOnly ? 'qoder_work' : 'app', model_config: { ...structuredClone(config), model: '', api_key: '', url: '', is_reasoning: config.is_reasoning && thinking, max_input_tokens: config.max_input_tokens ?? 200000 }, system, messages: [{ role: 'system', content: structuredClone(system) }, ...messages], tools: input.tool_choice === 'none' ? [] : (input.tools ?? []).map(tool => ({ type: 'function', function: { ...structuredClone(tool.function ?? tool), parameters: structuredClone((tool.function ?? tool).parameters ?? { type: 'object', properties: {} }) } })) }
}
export function prepare(request, context = {}) {
  const site = SITES[request?.accountRef?.providerId]
  if (!site || request.accountRef.packageId !== 'qoder' || context.accountRef && JSON.stringify(context.accountRef) !== JSON.stringify(request.accountRef)) fail('QODER_ACCOUNT_SCOPE')
  if (request.kind !== 'chat' || !request.extensions?.ofmCredentialRef) fail('QODER_REQUEST_UNSUPPORTED')
  const metadata = request.extensions.ofmModelMetadata ?? {}, origin = metadata.apiOrigin ?? site.api
  // The trusted fixed endpoint profiles and exact network grants remain authoritative.
  const url = new URL(PATHS.chat, httpsOrigin(origin)); url.searchParams.set('FetchKeys', 'llm_model_result'); url.searchParams.set('AgentId', 'agent_common'); url.searchParams.set('Encode', '1')
  return { requestId: request.requestId, transport: 'sse', url: url.href, method: 'POST', headers: { 'content-type': 'application/json' }, body: qoderBody(request.input, { modelId: request.modelId, sessionId: request.sessionId ?? request.requestId, requestId: request.requestId, metadata, site }), credentialRef: structuredClone(request.extensions.ofmCredentialRef), responseProtocol: 'openai-chat' }
}
// packageTitle is a dedicated package's title as its displayLabels give it (dimension
// "title"), English first so the window's name stays stable whatever the language
// (magpie qoder 0.2.91).
function packageTitle(b) {
  const labels = b?.displayLabels ?? b?.display_labels
  if (!Array.isArray(labels)) return ''
  const label = labels.find(x => x && typeof x === 'object' && typeof x.dimension === 'string' && x.dimension.trim().toLowerCase() === 'title')
  const i18n = label?.valueI18n ?? label?.value_i18n
  if (!i18n || typeof i18n !== 'object' || Array.isArray(i18n)) return ''
  const names = Object.entries(i18n).filter(([, v]) => typeof v === 'string' && v.trim()).map(([k, v]) => [k.trim().replaceAll('_', '-').toLowerCase(), v.trim()])
  const pick = test => names.find(([k]) => test(k))?.[1]
  return pick(k => k === 'en-us') || pick(k => k === 'en' || k.startsWith('en-')) || names[0]?.[1] || ''
}
const windowId = (prefix, title, taken) => { const base = `${prefix}-${String(title).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'credits'}`.slice(0, 110); let id = base, n = 2; while (taken.has(id)) id = `${base}-${n++}`; taken.add(id); return id }
export function usageFromEnvelope(accountRef, site, envelope, wallets, at) {
  const out = { accountRef: structuredClone(accountRef), fetchedAt: at, state: 'unknown', windows: [], plan: null, credits: null, calls: null }
  const meta = {}, note = (id, value) => { meta[id] = value }
  const value = assertUpstream(envelope)
  if (site.deviceOnly) {
    const quota = value.quota ?? {}, total = finite(quota.total), used = finite(quota.used), remaining = finite(quota.remaining)
    out.plan = value.plan?.name ?? null; out.credits = remaining
    if (total !== null || used !== null || remaining !== null) out.windows.push({ id: 'credits', state: total !== null && used !== null ? 'known' : 'unknown', unit: 'credits', used, limit: total, remaining, resetsAt: when(value.plan?.next_refresh_date ?? value.plan?.next_due_date) })
    const pools = unwrap(wallets) ?? {}
    for (const id of ['daily_credits', 'monthly_credits', 'longterm_credits']) { const amount = finite(pools[id]?.total_balance ?? pools[id]?.totalBalance); if (amount !== null) out.windows.push({ id, state: 'unknown', unit: 'credits', used: null, limit: null, remaining: amount, resetsAt: null }) }
  } else if (value.displayMode === 'enterprise') out.plan = 'Enterprise'
  else if (value.displayMode === 'qoder' && value.qoderUsage) {
    const usage = value.qoderUsage; out.plan = usage.userType ?? usage.user_type ?? null
    const pools = [['plan', usage.userQuota ?? usage.user_quota], ['addon', usage.addOnQuota ?? usage.add_on_quota], ['shared', usage.orgResourcePackage ?? usage.org_resource_package]]
    for (const [id, pool] of pools) {
      if (!pool || typeof pool !== 'object') continue
      const limit = finite(pool.total ?? pool.cap), observedUsed = finite(pool.used), observedRemaining = finite(pool.remaining)
      const used = observedUsed ?? (limit !== null && observedRemaining !== null ? limit - observedRemaining : null), remaining = observedRemaining ?? (limit !== null && observedUsed !== null ? Math.max(0, limit - observedUsed) : null)
      if (limit === null && used === null && remaining === null) continue
      out.windows.push({ id, state: limit !== null && used !== null ? 'known' : 'unknown', unit: pool.unit ?? 'credits', used, limit, remaining, resetsAt: id === 'plan' ? when(usage.expiresAt ?? usage.expires_at) : null })
      // What is left in the add-on pool was given for nothing (Qoder CN's daily check-in
      // credits land there), so a group spending free quota first spends this account
      // first (magpie qoder 0.2.98). The plan and shared pools are never free.
      if (id === 'addon' && used !== null && limit !== null && used < limit) note(id, { free: true })
    }
    // A dedicated package is named and dated as Qoder's own panel does it: its title,
    // else its internal name, and its own expiry; it is spent first on its own model or
    // agent, so it is set aside and one used up stops nothing else (magpie qoder 0.2.91).
    const taken = new Set(out.windows.map(w => w.id)), titles = new Set()
    for (const pkg of Array.isArray(usage.dedicatedResourcePackages ?? usage.dedicated_resource_packages) ? usage.dedicatedResourcePackages ?? usage.dedicated_resource_packages : []) {
      if (!pkg || typeof pkg !== 'object') continue
      const limit = finite(pkg.total ?? pkg.cap), observedUsed = finite(pkg.used), observedRemaining = finite(pkg.remaining)
      const used = observedUsed ?? (limit !== null && observedRemaining !== null ? limit - observedRemaining : null), remaining = observedRemaining ?? (limit !== null && observedUsed !== null ? Math.max(0, limit - observedUsed) : null)
      if (limit === null && used === null && remaining === null) continue
      const rawTitle = packageTitle(pkg) || (typeof pkg.name === 'string' && pkg.name.trim() ? pkg.name.trim() : 'Dedicated credits')
      let title = rawTitle, n = 2; while (titles.has(title)) title = `${rawTitle} ${n++}`; titles.add(title)
      const id = windowId('dedicated', title, taken), lapses = when(pkg.expiresAt ?? pkg.expires_at)
      out.windows.push({ id, state: limit !== null && used !== null ? 'known' : 'unknown', unit: pkg.unit ?? 'credits', used, limit, remaining, resetsAt: lapses })
      const left = limit !== null && used !== null ? Math.max(0, limit - used) : null
      note(id, { name: title, aside: true, ...(lapses && left ? { runsOutAt: lapses, runsOut: left } : {}) })
    }
    const routing = out.windows.filter(w => ['plan', 'addon', 'shared'].includes(w.id))
    if (routing.length && routing.every(w => w.remaining !== null && w.unit === 'credits')) out.credits = routing.reduce((a, w) => a + w.remaining, 0)
  }
  out.state = out.windows.length && out.windows.every(w => w.state === 'known') ? 'known' : 'unknown'
  if (Object.keys(meta).length) out.extensions = { windows: meta }
  return out
}
