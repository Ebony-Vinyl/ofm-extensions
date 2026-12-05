export const ID = 'doubao-work'
export const VERSION = '0.1.0'
export const HOST_CONTRACT = 'ofm-doubao-desktop/1'
const evidence = { version: '0.1.17', source: '@magpie-community/opencode-doubao-work-auth at d065859462647722214164d5112279815d70d0c5; static review only', verifiedAt: null }
export const descriptor = {
  id: ID, name: '豆包工作', regions: ['cn'], plans: [], operationKinds: ['chat'],
  authMethods: [{ id: 'desktop-login', label: '在独立豆包工作窗口登录', kind: 'browser', inputSchema: { type: 'object', properties: {}, additionalProperties: false }, resumable: true, expiresInMs: 300000 }],
  actions: [{ id: 'checkin', label: '每日签到', kind: 'checkin', inputSchema: { type: 'object', properties: {}, additionalProperties: false }, outputSchema: { type: 'object' }, idempotent: true, reentrant: false, sideEffects: ['Claims the upstream daily reward only from an already-open isolated desktop window.'], requiredCapabilities: [] }],
  models: [], requiredCapabilities: [], optionalCapabilities: ['sse', 'tools', 'reasoning'], evidence,
  extensions: { distribution: 'builtin-20', hostContract: HOST_CONTRACT, maxConcurrency: 1, realUpstream: 'NOT_RUN', textOnly: true },
}
export function fail(code, extra = {}) { throw Object.assign(new Error(code), { code, ...extra }) }
export const copy = value => structuredClone(value)
export const record = value => value !== null && typeof value === 'object' && !Array.isArray(value)
export function aborted(signal) { if (signal?.aborted) fail('DOUBAO_CANCELLED') }
export function safe(value) {
  let budget = 100000
  const seen = new Set()
  function visit(item, depth) {
    if (--budget < 0 || depth > 64) fail('DOUBAO_UNSAFE_PAYLOAD')
    if (item === null || ['string', 'boolean'].includes(typeof item)) return
    if (typeof item === 'number' && Number.isFinite(item)) return
    if (typeof item !== 'object' || seen.has(item)) fail('DOUBAO_UNSAFE_PAYLOAD')
    const prototype = Object.getPrototypeOf(item)
    if (!Array.isArray(item) && prototype !== null && (Object.getPrototypeOf(prototype) !== null || Object.getOwnPropertyDescriptor(prototype, 'constructor')?.value?.name !== 'Object')) fail('DOUBAO_UNSAFE_PAYLOAD')
    seen.add(item)
    for (const key of Reflect.ownKeys(item)) {
      if (typeof key !== 'string' || ['__proto__', 'prototype', 'constructor'].includes(key)) fail('DOUBAO_UNSAFE_PAYLOAD')
      if (Array.isArray(item) && key === 'length') continue
      const property = Object.getOwnPropertyDescriptor(item, key)
      if (!Object.hasOwn(property, 'value')) fail('DOUBAO_UNSAFE_PAYLOAD')
      visit(property.value, depth + 1)
    }
    seen.delete(item)
  }
  visit(value, 0); return value
}
export function exact(value, allowed, required = []) { safe(value); if (!record(value) || Object.keys(value).some(k => !allowed.includes(k)) || required.some(k => !Object.hasOwn(value, k))) fail('DOUBAO_INVALID_INPUT') }
export function accountKey(ref) {
  exact(ref, ['packageId', 'providerId', 'accountId'], ['packageId', 'providerId', 'accountId'])
  if (ref.packageId !== ID || ref.providerId !== ID || !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(ref.accountId ?? '')) fail('DOUBAO_ACCOUNT_SCOPE')
  return JSON.stringify([ref.packageId, ref.providerId, ref.accountId])
}
export const FALLBACK = Object.freeze([{ label: '自动' }, { label: '豆包 2.1 Lite' }, { label: '豆包 2.1 Pro' }])
const levels = ['低', '中', '高', '极高', '最高'], english = ['low', 'medium', 'high', 'xhigh', 'max']
function modelId(label) {
  if (label === '自动') return 'auto'
  const slug = label.replace(/豆包/g, 'doubao ').replace(/高速/g, ' fast ').toLowerCase().replace(/[^a-z0-9.]+/g, '-').replace(/^-|-$/g, '')
  if (slug) return /^[a-z]/.test(slug) ? slug : `model-${slug}`
  let hash = 0; for (const ch of label) hash = (31 * hash + ch.codePointAt(0)) >>> 0
  return `model-${hash.toString(36)}`
}
export function catalogRows(payload) {
  safe(payload)
  if (Array.isArray(payload?.rows)) return copy(payload.rows)
  const conf = payload?.conf
  if (!record(conf)) return null
  const modes = conf.mode_list?.item_list ?? []
  const mode = modes.find(m => String(m.mode_id) === '3') ?? modes.find(m => Number(m.agent_mode) === 1) ?? modes.find(m => m.conversation_mode_list?.includes('office') && (m.default_conversation_mode ?? 'office') === 'office')
  let items = mode?.model_list?.item_list
  if (!Array.isArray(items) || !items.length) {
    const supported = new Set((mode?.support_models ?? []).map(m => String(m.model_item_key)))
    items = (conf.model_list?.item_list ?? []).filter(m => supported.size ? supported.has(String(m.model_item_key)) : !mode && !modes.length)
  }
  const rows = items.filter(m => typeof m.name === 'string' && m.name.trim()).map(m => ({ label: m.name.trim(), key: String(m.model_item_key ?? ''), efforts: (m.reasoning_effort_config?.option_list ?? []).map(o => o.name).filter(n => typeof n === 'string'), effort: (m.reasoning_effort_config?.option_list ?? []).find(o => o.level === m.reasoning_effort_config?.default_level)?.name ?? '', upgrade: m.subscribe_config?.need_upgrade === true }))
  return rows.length ? rows : null
}
export function modelTable(rows, previous = {}) {
  safe(rows ?? []); safe(previous)
  const models = Object.create(null)
  for (const row of rows ?? []) {
    const label = typeof row?.label === 'string' ? row.label.trim() : ''
    if (!label || label.length > 200 || Object.values(models).some(m => m.label === label)) continue
    const base = modelId(label); let id = base, suffix = 2
    while (Object.hasOwn(models, id)) id = `${base}-${suffix++}`
    const old = Object.values(previous).find(m => m.label === label)
    const rateText = (row.lines ?? []).join('\n').match(/(?:[x×]\s*(\d+(?:\.\d+)?)|(\d+(?:\.\d+)?)\s*[x×倍])/i)
    const rate = Number(row.rate) || Number(rateText?.[1] ?? rateText?.[2]) || old?.rate
    models[id] = { id, label, key: typeof row.key === 'string' ? row.key : '', efforts: (row.efforts ?? []).filter(n => levels.includes(n)), effort: typeof row.effort === 'string' ? row.effort : '', upgrade: row.upgrade === true, ...(Number.isFinite(rate) && rate > 0 ? { rate } : {}) }
  }
  return Object.keys(models).length ? models : modelTable(FALLBACK)
}
export function findModel(table, id) {
  const asked = String(id ?? '').replace(/^doubao-work\//, '')
  return Object.values(table).find(m => [m.id, m.key, m.label].includes(asked)) ?? null
}
export function selectEffort(asked, available = []) {
  const request = String(asked ?? '').trim().toLowerCase()
  const rank = ['none', 'minimal'].includes(request) ? 0 : Math.max(english.indexOf(request), levels.indexOf(request))
  if (!request || rank < 0) return ''
  return available.filter(n => levels.includes(n)).sort((a, b) => Math.abs(levels.indexOf(a) - rank) - Math.abs(levels.indexOf(b) - rank) || levels.indexOf(b) - levels.indexOf(a))[0] ?? ''
}
export function modelsFromTable(table, accountRef, fetchedAt, fallback = false) {
  accountKey(accountRef); safe(table)
  return Object.values(table).map(m => ({ id: m.id, name: m.label, providerId: ID, accountRef: copy(accountRef), upstreamId: m.key || m.id, region: 'cn', wire: 'openai-chat', operationKinds: ['chat'], contextWindow: 256000, maxOutput: 32768, inputModalities: ['text'], outputModalities: ['text'], tools: true, pricing: null, source: copy(evidence), extensions: { fallback, fetchedAt, reasoningEfforts: m.efforts.map(n => english[levels.indexOf(n)]), defaultEffort: m.effort, rate: m.rate ?? null, upgradeRequired: m.upgrade, limitsEvidence: 'upstream declaration; not measured by OFM' } }))
}
function textContent(content) {
  if (content == null) return ''
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return typeof content === 'object' ? JSON.stringify(content) : String(content)
  return content.map(part => typeof part === 'string' ? part : ['image_url', 'input_image', 'image'].includes(part?.type) ? '[image omitted: text-only provider]' : ['file', 'input_file'].includes(part?.type) ? '[file omitted: text-only provider]' : part?.text ?? '').join('')
}
function callMarkup(call) {
  const fn = call.function ?? call
  let args = fn.arguments ?? {}
  if (typeof args === 'string') { try { args = JSON.parse(args || '{}') } catch {} }
  safe(args); return `<tool_call>${JSON.stringify({ name: fn.name, arguments: args })}</tool_call>`
}
export function flattenPrompt(body) {
  safe(body)
  const sections = ['Act only as the client\'s text-producing model. Do not use your own computer, files, search or tools. The client executes any requested actions.']
  const tools = (body.tools ?? []).map(t => t.function ?? t).filter(t => typeof t.name === 'string' && t.name)
  const use = tools.length > 0 && body.tool_choice !== 'none'
  if (use) {
    sections.push('To request an action, output <tool_call>{"name":"tool","arguments":{}}</tool_call>. Multiple blocks are allowed; write nothing after them. Otherwise answer normally.')
    const chosen = body.tool_choice?.function?.name ?? body.tool_choice?.name
    if (chosen && tools.some(t => t.name === chosen)) sections.push(`Call the tool ${chosen} on this turn.`)
    else if (body.tool_choice === 'required') sections.push('At least one tool call is required on this turn.')
    sections.push('# Tools\n\n' + tools.map(t => `## ${t.name}\n${t.description ?? ''}\nJSON arguments schema: ${JSON.stringify(t.parameters ?? {})}`).join('\n\n'))
  }
  const instructions = body.messages.filter(m => ['system', 'developer'].includes(m.role)).map(m => textContent(m.content).trim()).filter(Boolean)
  if (instructions.length) sections.push('# Client instructions\n\n' + instructions.join('\n\n'))
  if (['json_object', 'json_schema'].includes(body.response_format?.type)) sections.push('Return one JSON value only.' + (body.response_format.json_schema?.schema ? ` Required JSON Schema: ${JSON.stringify(body.response_format.json_schema.schema)}` : ''))
  const toolNames = new Map(), turns = []
  for (const m of body.messages) {
    if (['system', 'developer'].includes(m.role)) continue
    const contents = textContent(m.content)
    if (m.role === 'assistant') {
      const calls = (m.tool_calls ?? []).map(call => { toolNames.set(call.id, call.function?.name); return callMarkup(call) })
      if (contents || calls.length) turns.push('[assistant]\n' + [contents, ...calls].filter(Boolean).join('\n'))
    } else if (['tool', 'function'].includes(m.role)) {
      const name = m.name ?? toolNames.get(m.tool_call_id)
      turns.push(`[tool result${name ? ' of ' + name : ''}]\n${contents}`)
    } else if (m.role === 'user') turns.push('[user]\n' + contents)
  }
  sections.push('# Conversation\n\n' + turns.join('\n\n'), 'Produce the next assistant turn, omitting its role label.')
  return sections.join('\n\n')
}
export function prepareRequest(request, context = {}) {
  aborted(context.signal); safe(request)
  if (!record(request) || request.kind !== 'chat' || request.protocol && !['chat', 'openai-chat'].includes(request.protocol)) fail('DOUBAO_OPERATION_UNSUPPORTED')
  if (!/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(request.requestId ?? '')) fail('DOUBAO_INVALID_INPUT')
  if (accountKey(request.accountRef) !== accountKey(context.accountRef ?? request.accountRef)) fail('DOUBAO_ACCOUNT_SCOPE')
  exact(request.input, ['messages', 'model', 'stream', 'tools', 'tool_choice', 'response_format', 'reasoning_effort', 'reasoning', 'temperature', 'top_p', 'max_tokens', 'max_completion_tokens', 'stop', 'stream_options', 'parallel_tool_calls', 'seed', 'presence_penalty', 'frequency_penalty', 'user'], ['messages'])
  if (!Array.isArray(request.input.messages) || request.input.messages.some(m => !record(m) || typeof m.role !== 'string')) fail('DOUBAO_INVALID_INPUT')
  if (request.input.stream !== undefined && typeof request.input.stream !== 'boolean') fail('DOUBAO_INVALID_INPUT')
  if (request.input.tools !== undefined && !Array.isArray(request.input.tools)) fail('DOUBAO_INVALID_INPUT')
  const model = String(request.modelId ?? request.input.model ?? 'auto').replace(/^doubao-work\//, '')
  if (!model || model.length > 256 || request.input.model && String(request.input.model).replace(/^doubao-work\//, '') !== model) fail('DOUBAO_INVALID_INPUT')
  return { requestId: request.requestId, transport: 'http', url: 'https://doubao-work.invalid/v1/chat/completions', method: 'POST', headers: {}, body: { model, effort: String(request.input.reasoning_effort ?? request.input.reasoning?.effort ?? ''), prompt: flattenPrompt(request.input) }, responseProtocol: 'doubao-desktop/1' }
}
const marker = '<tool_call>', closeMarker = '</tool_call>'
function readCall(value, strict = false) {
  let call = Array.isArray(value) ? value[0] : value
  const fn = call?.function ?? call
  const name = fn?.name ?? call?.tool
  if (typeof name !== 'string' || !name.trim()) return null
  let args = call?.arguments ?? call?.parameters ?? call?.input ?? call?.args ?? fn?.arguments ?? {}
  if (typeof args === 'string') { try { args = JSON.parse(args) } catch { if (strict) return null } }
  if (strict && (!record(args))) return null
  safe(args)
  return { name, arguments: typeof args === 'string' ? args : JSON.stringify(args) }
}
function decodeCall(raw, strict) { let data; try { data = JSON.parse(raw.trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '')) } catch { return null }; safe(data); return readCall(data, strict) }
function jsonBoundary(text, start) {
  let depth = 0, quoted = false, escaped = false
  for (let i = start; i < text.length; i++) {
    const ch = text[i]
    if (quoted) { if (escaped) escaped = false; else if (ch === '\\') escaped = true; else if (ch === '"') quoted = false }
    else if (ch === '"') quoted = true
    else if ('{['.includes(ch)) depth++
    else if ('}]'.includes(ch) && --depth === 0) return i + 1
  }
  return -1
}
function bareCallStarts(text) {
  return [...text.matchAll(/(^|\n)[ \t]*\{\s*"tool_calls"\s*:/g)].map(m => text.indexOf('{', m.index)).filter(i => (text.slice(0, i).match(/```/g)?.length ?? 0) % 2 === 0)
}
export function splitReply(text, newId = () => `call_${Math.random().toString(36).slice(2, 14)}`) {
  const calls = []; let rest = '', position = 0
  while (position < text.length) {
    const start = text.indexOf(marker, position)
    if (start < 0) { rest += text.slice(position); break }
    rest += text.slice(position, start)
    const end = text.indexOf(closeMarker, start + marker.length), next = end < 0 ? text.length : end + closeMarker.length
    const fn = decodeCall(text.slice(start + marker.length, end < 0 ? text.length : end))
    if (fn) calls.push({ id: newId(), type: 'function', function: fn }); else rest += text.slice(start, next)
    position = next
  }
  const lifted = []
  for (const start of bareCallStarts(rest).reverse()) {
    const end = jsonBoundary(rest, start)
    if (end < 0) continue
    let object; try { object = JSON.parse(rest.slice(start, end)) } catch { continue }; safe(object)
    if (!Array.isArray(object.tool_calls) || !object.tool_calls.length) continue
    const found = object.tool_calls.map(c => readCall(c, true))
    if (found.some(c => !c)) continue
    lifted.unshift(...found); rest = rest.slice(0, start) + rest.slice(end)
  }
  for (const fn of lifted) calls.push({ id: newId(), type: 'function', function: fn })
  return { text: calls.length ? rest.replace(/```[a-z]*\s*```/gi, '').trim() : rest, raw: rest, calls }
}
function safePrefix(text) {
  const starts = [text.indexOf(marker), ...bareCallStarts(text)].filter(i => i >= 0)
  if (starts.length) return Math.min(...starts)
  const lastLine = text.lastIndexOf('\n') + 1
  if ((text.slice(0, lastLine).match(/```/g)?.length ?? 0) % 2 === 0) {
    const tail = text.slice(lastLine).replace(/\s/g, '')
    if (tail && '{"tool_calls"'.startsWith(tail)) return lastLine
  }
  for (let size = Math.min(marker.length - 1, text.length); size > 0; size--) if (marker.startsWith(text.slice(-size))) return text.length - size
  return text.length
}
const heads = ['本月', '本周', '今日', '今天'].map(s => s + '额度已用完')
export function allowanceNotice(text, now = Date.now()) {
  const trimmed = String(text ?? '').trim()
  if (trimmed.length > 160) return null
  const match = /^(本月|本周|今日|今天)额度已用完(?:[，,]\s*(下个月|下月|下周|明天|明日)恢复为你服务)?[。！!.]?/.exec(trimmed)
  if (!match || !trimmed.slice(match[0].length).split(/[。！!\n]+/).filter(s => s.trim()).every(s => s.trim().startsWith('升级') && s.trim().length <= 30)) return null
  const date = new Date(now + 8 * 3600000), year = date.getUTCFullYear(), month = date.getUTCMonth(), day = date.getUTCDate()
  const when = match[2], reset = ['下个月', '下月'].includes(when) ? Date.UTC(year, month + 1, 1) : ['明天', '明日'].includes(when) ? Date.UTC(year, month, day + 1) : when === '下周' ? Date.UTC(year, month, day + 7 - (date.getUTCDay() + 6) % 7) : null
  return { words: trimmed.replace(/\s*\n\s*/g, ' '), resetsAt: reset === null ? null : reset - 8 * 3600000 }
}
function heldQuota(text) { const t = text.trimStart(); return !t || heads.some(h => h.startsWith(t) || t.startsWith(h) && t.length <= 160) }
export async function* responseEvents(source, { requestId, accountRef, prompt = '', signal, now = Date.now } = {}) {
  accountKey(accountRef)
  let sequence = 0, shown = '', thought = '', final
  for await (const snapshot of source) {
    aborted(signal); safe(snapshot)
    if (final) fail('DOUBAO_DUPLICATE_FINISH')
    if (snapshot.error || snapshot.type === 'error') fail('DOUBAO_UPSTREAM_FAILED', { status: 502 })
    const text = String(snapshot.text ?? ''), reasoning = String(snapshot.reasoning ?? '')
    if (snapshot.finished) {
      const notice = allowanceNotice(text, now())
      if (notice) fail('DOUBAO_QUOTA', { upstreamCode: 'doubao_quota', status: 429, resetsAt: notice.resetsAt, detail: notice.words })
      if (!text && !reasoning && snapshot.reason && !/^succeed/i.test(snapshot.reason)) fail('DOUBAO_UPSTREAM_FAILED', { status: 502 })
      final = { ...snapshot, text, reasoning }
    }
    if (reasoning.startsWith(thought) && reasoning.length > thought.length) { yield { requestId, sequence: sequence++, type: 'reasoning', payload: { text: reasoning.slice(thought.length) } }; thought = reasoning }
    if (!heldQuota(text) && text.startsWith(shown)) {
      const until = safePrefix(text)
      if (until > shown.length) { const delta = text.slice(shown.length, until); shown = text.slice(0, until); yield { requestId, sequence: sequence++, type: 'text', payload: { text: delta } } }
    }
  }
  aborted(signal)
  if (!final) fail('DOUBAO_STREAM_TRUNCATED')
  const parsed = splitReply(final.text)
  const tail = parsed.text.startsWith(shown) ? parsed.text.slice(shown.length) : parsed.raw.startsWith(shown) ? parsed.raw.slice(shown.length).trimEnd() : ''
  if (tail) yield { requestId, sequence: sequence++, type: 'text', payload: { text: tail } }
  for (const call of parsed.calls) yield { requestId, sequence: sequence++, type: 'tool-call', payload: { id: call.id, name: call.function.name, arguments: call.function.arguments } }
  let promptCount = 0
  try { const u = typeof final.usage === 'string' ? JSON.parse(final.usage) : final.usage; safe(u ?? {}); promptCount = ['system_prompt', 'messages', 'skills', 'tools'].reduce((sum, key) => sum + (Number(u?.[key]) || 0), 0) } catch (e) { if (e.code) throw e }
  const inputTokens = promptCount > 0 ? promptCount : Math.ceil(prompt.length / 3), outputTokens = Math.ceil((final.text.length + final.reasoning.length) / 3)
  yield { requestId, sequence: sequence++, type: 'usage', usage: { accountRef: copy(accountRef), fetchedAt: now(), state: 'unknown', windows: [], plan: null, credits: null, calls: null, extensions: { inputTokens, outputTokens, inputEstimated: promptCount <= 0, outputEstimated: true } } }
  yield { requestId, sequence: sequence++, type: 'finish', reason: parsed.calls.length ? 'tool_calls' : 'stop' }
}
const number = value => value === undefined || value === null || value === '' ? null : Number.isFinite(Number(String(value).replace(/[,\s]/g, ''))) ? Math.max(0, Number(String(value).replace(/[,\s]/g, ''))) : null
export function usageFromQuota(raw, accountRef, fetchedAt) {
  accountKey(accountRef); safe(raw)
  const accepted = !raw.error && (raw.status === undefined || raw.status >= 200 && raw.status < 300) && (raw.body?.code == null || ['0', '200'].includes(String(raw.body.code)))
  const data = accepted ? raw?.body?.data : null, windows = [], observations = []
  if (record(data)) for (const [section, content] of Object.entries(data).sort(([a], [b]) => a === 'window_limit_section' ? -1 : b === 'window_limit_section' ? 1 : 0)) {
    for (const group of content?.window_limit_groups ?? []) for (const w of group.window_limits ?? []) {
      const pct = number(w.used_percent), amount = number(w.used_amount), total = number(w.total_amount)
      if (pct === null && (amount === null || total === null)) continue
      const id = `quota-${windows.length}`, absolute = total > 0 && amount !== null, used = absolute ? amount : content.usage_exhausted === true ? 100 : Math.min(100, pct ?? 0), limit = absolute ? total : 100
      windows.push({ id, state: 'known', unit: absolute ? 'credits' : 'percent', used, limit, remaining: Math.max(0, limit - used), resetsAt: number(w.end_time) > 0 ? number(w.end_time) : null })
      observations.push({ id, section, name: group.feature_group_name ?? null, usedPercent: content.usage_exhausted ? 100 : pct, lessThanOnePercent: w.less_than_one_percent === true, startTime: number(w.start_time) })
    }
  }
  const known = windows.length > 0
  if (!known) windows.push({ id: 'quota-unknown', state: 'unknown', unit: 'credits', used: null, limit: null, remaining: null, resetsAt: null })
  return { accountRef: copy(accountRef), fetchedAt, state: known ? 'known' : 'unknown', windows, plan: data?.current_subscription?.display?.short_name ?? data?.current_subscription?.display?.product_name ?? null, credits: null, calls: null, extensions: { observations, signIn: 'kept' } }
}
export async function performCheckin(call, { complete = true, newId = () => Math.random().toString(36).slice(2) } = {}) {
  function refusal(read) {
    safe(read)
    if (read.error) fail('DOUBAO_NETWORK_FAILED')
    if ([401, 403].includes(read.status)) return { outcome: 'failed', message: '豆包登录已过期，请重新登录独立窗口。' }
    if (!record(read.body)) return { outcome: 'failed', message: '签到回复不是 JSON。' }
    if (read.body.code != null && !['0', '200'].includes(String(read.body.code))) return { outcome: 'failed', message: Number(read.body.code) === 710010702 ? '豆包没有认这次请求（系统错误），稍后重试。' : String(read.body.msg ?? read.body.message ?? '签到被拒绝') }
    return null
  }
  const detail = await call('detail', { campaign_group_code: 'pc_incentive_task_mvp_v3' }), trouble = refusal(detail)
  const daily = trouble ? null : detail.body.data?.tasks?.find(t => t.campaign_code === 'daily_signin')?.daily_checkin
  if (daily?.checked_in_today) return { outcome: 'done', ...(number(daily.continuous_days) > 0 ? { streak: number(daily.continuous_days) } : {}), ...(number(daily.reward?.reward_amount) > 0 ? { credit: number(daily.reward.reward_amount) } : {}) }
  let landing, card
  if (!daily) {
    const read = await call('landing', {}), refused = refusal(read)
    if (refused) return refused
    landing = read.body.data ?? {}
    if (Number(landing.chosen_type) === 2) return { outcome: 'done', message: [landing.complete_page_info?.title, landing.complete_page_info?.content].filter(Boolean).join('，') }
    const offered = Number(landing.chosen_type) === 1 && landing.main_page_info?.buttons?.some(b => Number(b.button_type) === 2)
    if (Number(landing.chosen_type) === 3) for (const c of landing.landing_cards ?? []) {
      const button = c.buttons?.find(b => Number(b.interaction_type) === 2)
      if (button && c.card_id) { card = { card_id: String(c.card_id), ...(button.button_id ? { button_id: String(button.button_id) } : {}), event_id: newId() }; break }
    }
    if (!offered && !card) return trouble ?? (complete ? { outcome: 'inactive', message: '豆包今天没有为此账号提供签到入口。' } : { outcome: 'failed', message: '页面还没有发出自己的请求，稍后再试。' })
  }
  const report = daily ? Promise.resolve() : call('report', { event_type: 'user_operate', biz_event_name: 'check_in', ...(card ? { card_event: card } : {}) }).catch(() => {})
  let read; try { read = await call('checkin', {}) } finally { await report }
  const refused = refusal(read)
  if (refused) return refused
  const result = read.body.data ?? {}
  if (!result.checked_in) return { outcome: 'failed', message: String(read.body.msg ?? '豆包没有完成签到') }
  const lost = Number(result.reward_status) === 4, credit = number(result.reward_amount) || (Number(daily?.reward_status) !== 4 ? number(daily?.reward?.reward_amount) : null), streak = number(result.continuous_days) || number(daily?.continuous_days)
  return { outcome: result.idempotent ? 'done' : 'claimed', ...(streak > 0 ? { streak } : {}), ...(!lost && credit > 0 ? { credit } : {}), ...(lost ? { message: '已签到，但豆包没有发放奖励。' } : result.idempotent ? { message: '今日已签到' } : landing?.complete_page_info ? { message: [landing.complete_page_info.title, landing.complete_page_info.content].filter(Boolean).join('，') } : {}) }
}
export function errorOf(error) {
  const upstreamCode = String(error?.code ?? '')
  const code = /^DOUBAO_[A-Z0-9_]+$/.test(upstreamCode) ? upstreamCode : upstreamCode === 'doubao_signed_out' ? 'DOUBAO_SIGNED_OUT' : upstreamCode === 'doubao_upgrade' ? 'DOUBAO_UPGRADE' : upstreamCode.startsWith('app_') ? 'DOUBAO_APP_UNAVAILABLE' : 'DOUBAO_UPSTREAM_FAILED'
  const status = upstreamCode.startsWith('app_') ? 503 : Number(error?.status) || (code === 'DOUBAO_SIGNED_OUT' ? 401 : 502)
  return { code, message: code, stage: 'request', retryable: status === 429 || status >= 500, details: { status, ...(Number(error?.resetsAt) > 0 ? { resetsAt: error.resetsAt, retryAfter: Math.max(0, Math.ceil((error.resetsAt - Date.now()) / 1000)) } : {}), ...(code === 'DOUBAO_SIGNED_OUT' ? { signIn: 'expired' } : {}) } }
}
