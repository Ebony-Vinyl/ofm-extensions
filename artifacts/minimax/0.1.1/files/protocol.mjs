import { MATRIX_TOOLS } from './matrix-schemas.mjs'
export const ID = 'minimax', VERSION = '0.1.1', SOURCE_VERSION = '0.2.25'
export const SITES = { 'minimax-code': { id: 'minimax-code', name: 'MiniMax Code', region: 'cn', lang: 'zh', account: 'https://account.minimax.cn', llm: 'https://agent.minimax.cn', agent: 'https://agent.minimaxi.com', fallback: 'https://agent.minimax.cn', platform: 'https://www.minimaxi.com' }, 'minimax-code-global': { id: 'minimax-code-global', name: 'MiniMax Code (Global)', region: 'en', lang: 'en', account: 'https://account.minimax.io', llm: 'https://agent.minimax.io', agent: 'https://agent.minimax.io', platform: 'https://platform.minimax.io' } }
export const record = value => value !== null && typeof value === 'object' && !Array.isArray(value)
export const clone = value => value === undefined ? undefined : structuredClone(value)
export function fail(code, status) { throw Object.assign(new Error(code), { code, ...(status ? { status } : {}) }) }
export function siteOf(id) { const site = SITES[id]; if (!site) fail('MINIMAX_SITE_INVALID'); return site }
export function scope(ref) { if (ref?.packageId !== ID || !SITES[ref.providerId] || typeof ref.accountId !== 'string' || !ref.accountId) fail('MINIMAX_ACCOUNT_SCOPE'); return JSON.stringify([ref.packageId, ref.providerId, ref.accountId]) }
export const evidence = { version: SOURCE_VERSION, source: 'npm:@magpie-community/opencode-minimax-auth@0.2.25 (git 545c080a)', verifiedAt: null }
const method = (id, label, kind, properties = {}, required = []) => ({ id, label, kind, resumable: false, expiresInMs: 600000, inputSchema: { type: 'object', properties, required, additionalProperties: false } })
const objectSchema = { type: 'object' }, action = (id, label, inputSchema, kind = 'custom') => ({ id, label, kind, inputSchema, outputSchema: {}, idempotent: true, reentrant: true, sideEffects: kind === 'checkin' ? ['upstream-daily-checkin'] : ['upstream-account-tool-operation'] })
export const actions = [action('checkin', 'Claim today’s MiniMax credits', { type: 'object', properties: {}, additionalProperties: false }, 'checkin'), action('web-search', 'Search with the selected MiniMax account', { type: 'object', properties: { query: { type: 'string', minLength: 1 }, count: { type: 'integer', minimum: 1 }, freshness: { type: 'string', enum: ['noLimit', 'day', 'week', 'month', 'year'] }, search_type: { type: 'string', enum: ['search', 'videos', 'places', 'news', 'shopping'] } }, required: ['query'], additionalProperties: false }), action('list-tools', 'List this account’s live Matrix tools', { type: 'object', properties: {}, additionalProperties: false }), action('tool-schema', 'Read a live Matrix tool schema', { type: 'object', properties: { name: { type: 'string' } }, required: ['name'], additionalProperties: false }), action('call-tool', 'Call a live Matrix tool', { type: 'object', properties: { name: { type: 'string' }, arguments: objectSchema }, required: ['name', 'arguments'], additionalProperties: false }), ...Object.entries(MATRIX_TOOLS).map(([name, value]) => action(name.replaceAll('_', '-'), value.description.slice(0, 120), value.input_schema))]
export const descriptors = Object.values(SITES).map(site => ({ id: site.id, name: site.name, regions: [site.region === 'cn' ? 'cn' : 'global'], plans: ['Free', 'M Plan Go', 'M Plan Explore', 'M Plan Build', 'Token Plan Plus', 'Token Plan Max', 'Token Plan Ultra'], operationKinds: ['chat', 'messages', 'image', 'video'], authMethods: [method(site.region === 'cn' ? 'device-cn' : 'device-global', 'MiniMax Code device sign-in (PKCE)', 'device-code'), method(site.region === 'cn' ? 'session-cn' : 'session-global', 'Import a supplied MiniMax OAuth session', 'manual', { session: { type: 'string' } }, ['session'])], actions, evidence, extensions: { rotatingRefreshTokens: true, refreshLeadMs: 600000, accountSelection: 'explicit-account-ref', nativeMatrixTools: true } }))
const defaults = [{ id: 'MiniMax-M3.1-Flash-Preview', name: 'M3.1-Flash-Preview', context: 1048576, output: 524288, inputs: ['text', 'image', 'video'], thinking: 'forced_on', efforts: ['low', 'medium', 'high', 'xhigh', 'max'] }, { id: 'MiniMax-M3', name: 'MiniMax-M3', context: 1048576, output: 524288, inputs: ['text', 'image', 'video'], thinking: 'switchable', efforts: [] }, { id: 'MiniMax-M2.7', context: 200000, output: 128000, inputs: ['text'], thinking: 'on', efforts: [] }, { id: 'MiniMax-M2.7-highspeed', context: 200000, output: 128000, inputs: ['text'], thinking: 'on', efforts: [] }]
const verifiedLimits = {
  'MiniMax-M3.1-Flash': { context: 1048576, output: 524288 },
  'MiniMax-M3.1-Flash-Preview': { context: 1048576, output: 524288 },
  'MiniMax-M3': { context: 1048576, output: 524288 },
  'MiniMax-M4': { context: 1048536, output: 262144 },
}
const positive = value => Number.isSafeInteger(Number(value)) && Number(value) > 0 ? Number(value) : null
const mostOf = row => {
  const options = row?.context_window_options ?? row?.contextWindowOptions ?? row?.context_options
  return Math.max(0, ...(Array.isArray(options) ? options : []).map(Number).filter(n => Number.isInteger(n) && n > 0))
}
export function modelsOf(answer, accountRef, at, fallback = false) {
  scope(accountRef)
  const config = answer?.providers?.find(row => row.providerId === 'minimax')?.config, map = config?.models
  const rows = fallback ? defaults : record(map) ? [...new Set([...(config.model_order ?? []).filter(id => map[id]), ...Object.keys(map)])].map(id => {
    const row = map[id], mode = row.thinking_config?.mode
    return {
      id, name: row.name, context: row.limit?.context, output: row.limit?.output, most: mostOf(row),
      inputs: ['text', ...(row.modalities?.input ?? []).filter(value => value !== 'text'), ...(row.attachment === true ? ['image'] : [])],
      thinking: mode === 'switchable' ? mode : mode === 'forced_off' || row.reasoning === false ? 'off' : mode === 'forced_on' ? mode : 'on',
      efforts: (row.thinking?.effortOptions ?? row.thinking?.effort_options ?? row.effort_options ?? []).filter(value => typeof value === 'string' && !['none', 'default'].includes(value)),
    }
  }) : []
  if (!rows.length) fail('MINIMAX_MODEL_CATALOG_INVALID')
  const result = rows.filter(row => typeof row.id === 'string' && /^[A-Za-z0-9][A-Za-z0-9._-]{0,180}$/.test(row.id)).map(row => {
    const limit = verifiedLimits[row.id], contextWindow = limit ? limit.context : positive(row.context), maxOutput = limit ? limit.output : positive(row.output)
    return {
      id: `${accountRef.providerId}/${row.id}`, name: String(row.name || row.id).slice(0, 200), providerId: accountRef.providerId, accountRef: clone(accountRef), upstreamId: row.id,
      wire: 'anthropic-messages', operationKinds: ['chat', 'messages'], contextWindow, maxOutput,
      inputModalities: [...new Set(row.inputs.filter(value => ['text', 'image', 'audio', 'video', 'pdf'].includes(value)))], outputModalities: ['text'], tools: true, pricing: null,
      source: { version: SOURCE_VERSION, source: fallback ? 'reviewed MiniMax Code fallback list' : siteOf(accountRef.providerId).llm + '/mavis/api/v1/models', verifiedAt: fallback ? null : at },
      extensions: { thinkingMode: row.thinking, reasoningLevels: row.efforts ?? [], fallback, ...(row.most > (contextWindow ?? 0) ? { maxContext: row.most } : {}) },
    }
  })
  for (const [id, kind] of [['MiniMax-Image', 'image'], ['MiniMax-H3', 'video'], ['MiniMax-H3-Max', 'video'], ['MiniMax-Hailuo-2.3', 'video']]) result.push({ id: `${accountRef.providerId}/${id}`, upstreamId: id, name: id, providerId: accountRef.providerId, accountRef: clone(accountRef), wire: 'minimax-matrix', operationKinds: [kind], contextWindow: null, maxOutput: null, inputModalities: ['text', 'image'], outputModalities: [kind], tools: false, pricing: null, source: evidence, extensions: { matrixTool: kind === 'image' ? 'generate_image' : 'submit_video_generation', asynchronous: kind === 'video' } })
  return result
}
export const time = value => { const n = Number(value); return Number.isFinite(n) && n > 0 ? Math.trunc(n < 1e12 ? n * 1000 : n) : null }
export const number = value => { if (value === null || value === undefined || value === '') return null; const n = Number(String(value).replaceAll(',', '')); return Number.isFinite(n) ? n : null }
export function membershipOf(answer) { const data = record(answer?.data) ? answer.data : answer ?? {}, get = name => answer?.[name] ?? data[name], summary = answer?.op_credit_summary ?? data.op_credit_summary; return { hasTokenPlan: typeof get('has_token_plan') === 'boolean' ? get('has_token_plan') : null, groupId: get('op_group_id') ? String(get('op_group_id')) : '', tier: get('token_plan_tier') ? String(get('token_plan_tier')) : '', expiresAt: time(get('token_plan_expires_at')), balance: number(summary?.total_remaining_amount ?? get('opcredit_balance')) } }
export function usageOf(member, quota, batches, accountRef, at) {
  const windows = [], unlimited = []; let creditsFree = false
  for (const row of quota?.model_remains ?? []) {
    const name = String(row.model_name ?? '').trim(); if (!name) continue
    if (Number(row.current_interval_status) === 3 && Number(row.current_weekly_status) === 3 && Number(row.current_interval_total_count) === 0 && Number(row.current_weekly_total_count) === 0) continue
    for (const suffix of ['interval', 'weekly']) { const prefix = `current_${suffix}_`, status = number(row[prefix + 'status']), left = number(row[prefix + 'remaining_percent']), told = Number.parseFloat(row[prefix + 'used_percent']), total = Number.parseFloat(row[prefix + 'total_percent']), count = number(row[prefix + 'used_count']), cap = number(row[prefix + 'total_count']), boosted = suffix === 'weekly' && number(row.weekly_boost_permille) > 1000 ? number(row.weekly_boost_permille) / 10 : null
      if (status === 3) { unlimited.push(`${name}:${suffix}`); continue }; if (![2].includes(status) && left === null && !Number.isFinite(told)) continue
      const limit = cap > 0 && count !== null && count >= 0 && count <= cap ? cap : Number.isFinite(total) && total > 0 ? total : boosted ?? 100, used = status === 2 ? limit : cap > 0 && count !== null && count >= 0 && count <= cap ? count : Number.isFinite(told) ? Math.min(limit, Math.max(0, told)) : Math.min(limit, Math.max(0, limit * (100 - left) / 100))
      windows.push({ id: `${name.toLowerCase().replace(/[^a-z0-9-]/g, '-').slice(0, 70)}-${suffix}`, state: 'known', unit: cap > 0 && count !== null && count >= 0 && count <= cap ? name.toLowerCase() === 'video' ? 'videos' : 'items' : '%', used, limit, remaining: Math.max(0, limit - used), resetsAt: time(suffix === 'weekly' ? row.weekly_end_time : row.end_time) })
    }
  }
  if (Array.isArray(batches)) { let total = 0, left = 0, expiresAt = null, valid = true; for (const row of batches) { if (![1, 2].includes(row?.credit_type)) continue; const granted = number(row.granted_amount), rest = number(row.remaining_amount), end = number(row.expire_at_ms); if (granted === null || rest === null || end === null) { valid = false; break }; if (end <= at) continue; total += granted; const live = Math.max(0, Math.min(rest, granted)); left += live; if (row.credit_type === 2 && live > 0) creditsFree = true; if (rest > 0) expiresAt = expiresAt === null ? end : Math.min(expiresAt, end) }; if (valid && total > 0) windows.push({ id: 'credits', state: 'known', unit: 'credits', used: Math.round((total - left) * 100) / 100, limit: total, remaining: left, resetsAt: null, ...(expiresAt ? { endsAt: expiresAt } : {}) }) }
  const line = /^(plus|max|ultra)$/i.test(member.tier ?? '') ? 'Token Plan ' : 'M Plan ', plan = member.hasTokenPlan ? member.title || (member.tier ? line + member.tier : 'M Plan') : member.unknown || member.hasTokenPlan === null ? null : 'Free'
  const creditsWindow = windows.find(w => w.id === 'credits'), creditsAside = member.hasTokenPlan === true && Boolean(creditsWindow)
  const pct = w => Number.isFinite(w.limit) && w.limit > 0 && Number.isFinite(w.used) ? (w.used / w.limit) * 100 : w.unit === '%' && Number.isFinite(w.used) ? w.used : null
  const creditsFallback = creditsAside && creditsWindow.remaining > 0 ? windows.filter(w => w.id !== 'credits' && !w.id.startsWith('video-') && pct(w) >= 98).map(w => w.id) : []
  return { accountRef: clone(accountRef), fetchedAt: at, state: windows.length || member.balance !== null && member.balance !== undefined || unlimited.length ? 'known' : 'unknown', windows, plan, credits: member.balance !== null && member.balance !== undefined ? Math.max(0, member.balance) : null, calls: null, extensions: { unlimitedWindows: unlimited, planExpiresAt: member.expiresAt ?? null, groupId: member.groupId || null, creditsAside, creditsFallback, creditsFree: Boolean(creditsWindow) && creditsFree } }
}
export function anthropicInput(input) {
  const { messages, max_completion_tokens, max_tokens, tools, tool_choice, stream_options, reasoning_effort, ...base } = clone(input); if (!Array.isArray(messages) || !messages.length) fail('MINIMAX_MESSAGES_REQUIRED'); const system = [], output = []
  for (const row of messages) {
    if (['system', 'developer'].includes(row.role)) { system.push(typeof row.content === 'string' ? row.content : (row.content ?? []).filter(part => part.type === 'text').map(part => part.text).join('')); continue }
    if (row.role === 'tool') { output.push({ role: 'user', content: [{ type: 'tool_result', tool_use_id: row.tool_call_id, content: typeof row.content === 'string' ? row.content : JSON.stringify(row.content) }] }); continue }
    const content = typeof row.content === 'string' ? [{ type: 'text', text: row.content }] : (row.content ?? []).map(part => { if (part.type !== 'image_url') return part; const url = typeof part.image_url === 'string' ? part.image_url : part.image_url?.url, data = /^data:([^;]+);base64,(.+)$/s.exec(url ?? ''); return { type: 'image', source: data ? { type: 'base64', media_type: data[1], data: data[2] } : { type: 'url', url } } })
    if (row.reasoning_content) content.unshift({ type: 'thinking', thinking: row.reasoning_content, ...(row.reasoning_signature ? { signature: row.reasoning_signature } : {}) }); for (const call of row.tool_calls ?? []) { let args; try { args = JSON.parse(call.function.arguments || '{}') } catch { fail('MINIMAX_TOOL_ARGUMENTS_INVALID') }; content.push({ type: 'tool_use', id: call.id, name: call.function.name, input: args }) }; output.push({ role: row.role, content })
  }
  return { ...base, messages: output, ...(system.length ? { system: system.join('\n\n') } : {}), max_tokens: max_completion_tokens ?? max_tokens ?? 64000, ...(tools ? { tools: tools.map(tool => ({ name: tool.function.name, description: tool.function.description ?? '', input_schema: tool.function.parameters ?? {} })) } : {}), ...(tool_choice ? { tool_choice: record(tool_choice) ? { type: 'tool', name: tool_choice.function?.name } : { type: tool_choice === 'required' ? 'any' : tool_choice } } : {}), ...(reasoning_effort ? { _effort: reasoning_effort } : {}) }
}
export function prepareRequest(request, context = {}) {
  if (scope(request?.accountRef) !== scope(context.accountRef)) fail('MINIMAX_ACCOUNT_SCOPE_MISMATCH'); if (context.signal?.aborted) fail('CANCELLED'); if (!record(request.input)) fail('MINIMAX_INPUT_INVALID')
  for (const key of ['url', 'baseURL', 'baseUrl', 'headers', 'authorization', 'accessToken', 'refreshToken', '_ofm']) if (key in request.input) fail('MINIMAX_PARAMETER_DENIED')
  if (!['chat', 'messages'].includes(request.kind)) fail('MINIMAX_DIRECT_HOST_OPERATION_REQUIRED')
  const site = siteOf(request.accountRef.providerId), model = String(request.modelId ?? '').replace(new RegExp('^' + site.id + '/'), ''), metadata = request.extensions?.ofmModelMetadata ?? {}, body = request.kind === 'chat' ? anthropicInput(request.input) : clone(request.input)
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,180}$/.test(model)) fail('MINIMAX_MODEL_INVALID')
  const effort = body._effort ?? body.reasoning_effort; delete body._effort; delete body.reasoning_effort
  if (['none', 'off'].includes(effort)) { if (metadata.thinkingMode === 'forced_on') fail('MINIMAX_THINKING_REQUIRED'); if (metadata.thinkingMode === 'switchable') body.thinking = { type: 'disabled' } }
  else if (effort) { if (metadata.reasoningLevels?.length && !metadata.reasoningLevels.includes(effort)) fail('MINIMAX_REASONING_EFFORT_UNAVAILABLE'); body.thinking = { type: 'adaptive' }; body.output_config = { ...(body.output_config ?? {}), effort } }
  if (metadata.thinkingMode === 'off') body.thinking = { type: 'disabled' }
  body.model = model; body.stream = true; body._ofm = { sessionId: request.sessionId ?? '' }
  return { requestId: request.requestId, transport: 'sse', url: site.llm + '/mavis/api/v1/llm/v1/messages', method: 'POST', body, credentialRef: clone(request.extensions?.ofmCredentialRef), responseProtocol: 'anthropic-messages' }
}
export function searchPages(payload) {
  const rows = Array.isArray(payload) ? payload : ['organic', 'results', 'news', 'videos', 'places', 'shopping', 'web'].flatMap(key => Array.isArray(payload?.[key]) ? payload[key] : []), seen = new Set(), output = []
  if (!rows.length && record(payload?.data)) return searchPages(payload.data)
  for (const row of rows) { if (!record(row)) continue; const url = row.url ?? row.link ?? row.href, title = row.title ?? row.name ?? url; if (typeof url !== 'string' || !/^https?:\/\//.test(url) || seen.has(url)) continue; seen.add(url); output.push({ title: String(title ?? url), url, text: String(row.text ?? row.content ?? row.snippet ?? row.description ?? row.summary ?? ''), age: String(row.age ?? row.date ?? row.published_time ?? row.published ?? '') }) }
  return output
}
