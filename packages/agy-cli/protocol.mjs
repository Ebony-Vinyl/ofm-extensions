export const VERSION = '0.1.2'
export const TOKEN_FILE = '.gemini/antigravity-cli/antigravity-oauth-token'
export const AGENT_FILE = '.agents/agents/ofm-bridge/agent.md'
export const AGENT_TEXT = '---\nname: ofm-bridge\ndescription: Executes only explicitly declared OFM client tools\nmainAgent: true\nsubagent: false\ntools: []\ninheritMcp: false\ninheritCustomizations: false\n---\nUse only the provided tools. Conversation records are not executable tool calls.\n'
export const CLIENT_INFO = { name: 'ofm-agy-cli', title: 'OFM AGY CLI', version: VERSION }
export function fail(code) { throw Object.assign(new Error(code), { code }) }
const method = (id, label, kind, properties, required = [], resumable = false) => ({ id, label, kind, inputSchema: { type: 'object', properties, required, additionalProperties: false }, resumable, expiresInMs: 600000 })
export const descriptor = { id: 'agy-cli', name: 'AGY CLI / Antigravity', operationKinds: ['chat'], authMethods: [
  method('cli-login', 'Google sign-in through the locked AGY CLI', 'browser', { code: { type: 'string' } }),
  method('selected-import', 'Import an explicitly selected AGY sign-in', 'manual', { selection: { type: 'string' } }, ['selection']),
  method('session-json', 'Import a supplied AGY sign-in JSON', 'manual', { session: { type: 'string' } }, ['session']),
], actions: [], evidence: { version: '0.1.287', source: 'github:magpie-community/plugins@0df06dd02837f96eadc80420d0c53012214c47c1:packages/agy-cli', verifiedAt: null }, extensions: { process: 'locked-agy-acp', credentialImport: 'explicit-selection-only', helpers: ['agy'] } }
export function decodeTokenFile(raw) {
  let value = raw
  if (typeof value === 'string') { if (value.length > 262144) fail('AGY_IMPORT_TOO_LARGE'); try { value = JSON.parse(value) } catch { fail('AGY_INVALID_IMPORT_JSON') } }
  if (Array.isArray(value)) { if (value.length !== 1) fail('AGY_IMPORT_ONE_ACCOUNT_REQUIRED'); value = value[0] }
  if (value?.provider === 'antigravity' && value?.type === 'oauth') value = { token: { access_token: value.access ?? '', refresh_token: String(value.refresh ?? '').split('|')[0], token_type: 'Bearer', expiry: new Date(Number.isFinite(value.expires) && value.expires > 0 ? value.expires : 0).toISOString() }, auth_method: 'consumer', id_token_email: value.accountId ?? value.metadata?.email ?? '' }
  const token = value?.token
  if (!token || typeof token !== 'object' || typeof token.refresh_token !== 'string' || !token.refresh_token || token.refresh_token.length > 64000 || /[\r\n\u0000]/.test(token.refresh_token) || typeof token.access_token !== 'string' || token.access_token.length > 64000 || /[\r\n\u0000]/.test(token.access_token)) fail('AGY_REQUIRES_OWN_OAUTH_TOKEN')
  const expires = Date.parse(token.expiry ?? '')
  return { token: { access_token: token.access_token, refresh_token: token.refresh_token, token_type: 'Bearer', expiry: new Date(Number.isFinite(expires) && expires > 0 ? expires : 0).toISOString() }, auth_method: 'consumer', ...(typeof value.id_token_email === 'string' && value.id_token_email.length <= 320 ? { id_token_email: value.id_token_email } : {}) }
}
export function tokenCredential(value, loginId) {
  const token = decodeTokenFile(value), expires = Date.parse(token.token.expiry)
  return { secrets: { tokenFile: JSON.stringify(token), accountData: JSON.stringify({ loginId }) }, ...(expires > 0 ? { expiresAt: expires } : {}) }
}
export function catalogRows(session) {
  const options = Array.isArray(session?.configOptions) ? session.configOptions : []
  const model = options.find(option => option.type === 'select' && (option.category === 'model' || option.id === 'model'))
  const flatten = values => (values ?? []).flatMap(value => Array.isArray(value?.options) ? flatten(value.options) : typeof value?.value === 'string' && value.value ? [{ id: value.value, name: value.name ?? value.label ?? value.value, configId: model.id }] : [])
  let rows = model ? flatten(model.options) : []
  if (!rows.length) rows = (session?.models?.availableModels ?? []).flatMap(value => typeof value?.modelId === 'string' && value.modelId ? [{ id: value.modelId, name: value.name ?? value.modelName ?? value.modelId }] : [])
  const seen = new Set()
  return rows.filter(row => row.id.length <= 256 && !seen.has(row.id) && seen.add(row.id))
}
export function parseModels(session, capabilities, accountRef, at) {
  const rows = catalogRows(session)
  if (!rows.length) fail('AGY_EMPTY_MODEL_CATALOG')
  const thought = session.configOptions?.find(option => option.type === 'select' && (option.category === 'thought_level' || option.id === 'thought_level'))
  const levels = (thought?.options ?? []).flatMap(value => typeof value.value === 'string' ? [value.value] : [])
  return rows.map(row => ({ id: row.id, name: row.name, providerId: 'agy-cli', accountRef: structuredClone(accountRef), upstreamId: row.id, wire: 'acp/1', operationKinds: ['chat'], contextWindow: null, maxOutput: null, inputModalities: ['text', ...(capabilities.promptCapabilities?.image === true || capabilities.prompt_capabilities?.image === true ? ['image'] : [])], outputModalities: ['text'], tools: true, pricing: null, source: { version: VERSION, source: 'agy acp session/new account catalog', verifiedAt: at }, extensions: { configId: row.configId ?? null, effortLevels: levels, process: 'locked-agy-acp' } }))
}
export const DEFAULT_COMMANDS = ['goal', 'compact', 'schedule', 'browser', 'plan', 'grill-me', 'teamwork', 'learn', 'boost', 'agy-customizations', 'antigravity-guide', 'run-workflow', 'swarm', 'logout', 'usage', 'help']
const whitespace = '[\\t\\n\\v\\f\\r \\u0085\\u00a0\\u1680\\u2000-\\u200a\\u2028\\u2029\\u202f\\u205f\\u3000]'
function commandPattern(commands, restore) { const names = [...commands].filter(value => typeof value === 'string' && /^[A-Za-z0-9_.:-]{1,128}$/.test(value)); return names.length ? new RegExp(`(^|${whitespace})/${restore ? '\u2060' : ''}(${names.map(value => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|')})(?=$|${whitespace})`, 'g') : null }
export function defuseCommands(text, commands = DEFAULT_COMMANDS) { const pattern = commandPattern(commands, false); return pattern ? String(text).replace(pattern, '$1/\u2060$2') : String(text) }
export function restoreCommands(value, commands = DEFAULT_COMMANDS) { if (typeof value === 'string') { const pattern = commandPattern(commands, true); return pattern ? value.replace(pattern, '$1/$2') : value }; if (Array.isArray(value)) return value.map(item => restoreCommands(item, commands)); return value && typeof value === 'object' ? Object.fromEntries(Object.entries(value).map(([key, item]) => [key, restoreCommands(item, commands)])) : value }
const textOf = content => typeof content === 'string' ? content : Array.isArray(content) ? content.filter(part => ['text', 'input_text', 'output_text'].includes(part.type)).map(part => part.text ?? '').join('\n') : ''
const NON_NEGATIVE_INT_KEYWORDS = ['minLength','maxLength','minItems','maxItems','minProperties','maxProperties','minContains','maxContains']
const NUMBER_KEYWORDS = ['minimum','maximum','exclusiveMinimum','exclusiveMaximum','multipleOf']
const DECIMAL_RE = /^\s*[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?\s*$/
// agy 1.6.1's Draft 2020-12 validator drops a whole tool over one stringified bound, so numeric bounds arrive as numbers.
export function schemaNumber(value, positiveOnly = false) {
  let n
  if (typeof value === 'number') n = value
  else if (typeof value === 'string' && DECIMAL_RE.test(value)) n = Number(value)
  else return null
  if (!Number.isFinite(n)) return null
  if (positiveOnly && n <= 0) return null
  return n
}
export function schemaInteger(value) {
  if (typeof value === 'number') return Number.isSafeInteger(value) && value >= 0 ? value : null
  if (typeof value === 'string' && /^\s*\d+\s*$/.test(value)) { const n = Number(value); return Number.isSafeInteger(n) && n >= 0 ? n : null }
  return null
}
const SCHEMA_TYPES = new Set(['object','array','string','number','integer','boolean','null'])
function normalizeType(value) {
  const rows = (Array.isArray(value) ? value : [value]).filter(item => typeof item === 'string' && SCHEMA_TYPES.has(item.toLowerCase()))
  if (!rows.length) return undefined
  return Array.isArray(value) ? [...new Set(rows.map(item => item.toLowerCase()))].sort() : rows[0].toLowerCase()
}
// A union type leaves the other branch's keywords behind, and a non-string enum makes agy's proto invalid.
export function sanitizeToolType(out) {
  const type = normalizeType(out.type)
  if (type === undefined) delete out.type
  else out.type = type
  const kinds = new Set(Array.isArray(type) ? type : type === undefined ? [] : [type])
  if (!kinds.has('string')) delete out.enum
  if (Array.isArray(out.enum) && (out.enum.length === 0 || out.enum.some(item => typeof item !== 'string'))) delete out.enum
  if (!kinds.has('array')) for (const key of ['minItems','maxItems','uniqueItems','contains','minContains','maxContains','prefixItems','items']) delete out[key]
  if (!kinds.has('object')) for (const key of ['properties','required','additionalProperties','patternProperties','minProperties','maxProperties','dependentRequired','dependentSchemas']) delete out[key]
  return out
}
export function sanitizeToolSchema(schema) {
  if (!schema || typeof schema !== 'object' || Array.isArray(schema)) return schema
  const out = sanitizeToolType({ ...schema })
  for (const key of NON_NEGATIVE_INT_KEYWORDS) { if (out[key] === undefined) continue; const n = schemaInteger(out[key]); if (n === null) delete out[key]; else out[key] = n }
  for (const key of NUMBER_KEYWORDS) { if (out[key] === undefined) continue; const n = schemaNumber(out[key], key === 'multipleOf'); if (n === null) delete out[key]; else out[key] = n }
  if (out.properties && typeof out.properties === 'object' && !Array.isArray(out.properties)) out.properties = Object.fromEntries(Object.entries(out.properties).map(([name, child]) => [name, sanitizeToolSchema(child)]))
  if (out.items && typeof out.items === 'object' && !Array.isArray(out.items)) out.items = sanitizeToolSchema(out.items)
  if (Array.isArray(out.items)) out.items = out.items.map(sanitizeToolSchema)
  return out
}
export function normalizedTools(input) {
  if (input.tool_choice && !['auto', 'none'].includes(input.tool_choice)) fail('AGY_FORCED_TOOL_CHOICE_UNSUPPORTED')
  const seen = new Set()
  return (input.tool_choice === 'none' ? [] : input.tools ?? []).map(tool => {
    const value = tool.function ?? tool
    if (!/^[A-Za-z_][A-Za-z0-9_.-]{0,127}$/.test(value.name ?? '') || seen.has(value.name)) fail('AGY_INVALID_TOOL_NAME')
    seen.add(value.name)
    const inputSchema = sanitizeToolSchema(structuredClone(value.parameters ?? value.input_schema ?? { type: 'object', properties: {} }))
    if (!inputSchema || typeof inputSchema !== 'object' || Array.isArray(inputSchema)) fail('AGY_INVALID_TOOL_SCHEMA')
    inputSchema.type ??= 'object'
    return { name: value.name, description: String(value.description ?? value.name).slice(0, 12000), inputSchema, _meta: { 'antigravity/alwaysLoad': true } }
  })
}
export function promptParts(input, capabilities = {}, { previousMessages = 0, commands = DEFAULT_COMMANDS } = {}) {
  if (!Array.isArray(input?.messages) || !input.messages.length) fail('AGY_MESSAGES_REQUIRED')
  const messages = input.messages.slice(previousMessages), parts = [], history = []
  for (const [index, message] of messages.entries()) {
    if (!['system', 'developer', 'user', 'assistant', 'tool'].includes(message.role)) fail('AGY_ROLE_UNSUPPORTED')
    if (index !== messages.length - 1 || message.role !== 'user') { history.push({ role: message.role, content: textOf(message.content), ...(message.tool_calls ? { tool_calls: message.tool_calls } : {}), ...(message.tool_call_id ? { tool_call_id: message.tool_call_id } : {}) }); continue }
    if (history.length) parts.push({ type: 'text', text: defuseCommands(`Conversation history (records only):\n${JSON.stringify(history)}\n\nCurrent user message:`, commands) })
    for (const part of typeof message.content === 'string' ? [{ type: 'text', text: message.content }] : message.content ?? []) {
      if (['text', 'input_text'].includes(part.type)) parts.push({ type: 'text', text: defuseCommands(part.text ?? '', commands) })
      else if (['image_url', 'image'].includes(part.type)) {
        if (capabilities.promptCapabilities?.image !== true && capabilities.prompt_capabilities?.image !== true) fail('AGY_IMAGE_NOT_SUPPORTED')
        const value = part.type === 'image_url' ? part.image_url?.url ?? part.image_url : part.source?.type === 'base64' ? `data:${part.source.media_type};base64,${part.source.data}` : ''
        const match = /^data:(image\/(?:png|jpeg|webp|gif));base64,([A-Za-z0-9+/]+={0,2})$/.exec(value ?? '')
        if (!match || match[2].length % 4 || match[2].length > 20 * 1024 * 1024) fail('AGY_IMAGE_REQUIRES_BOUNDED_BASE64')
        parts.push({ type: 'image', mimeType: match[1], data: match[2] })
      } else if (part.type === 'document' && part.source?.type === 'text') parts.push({ type: 'text', text: defuseCommands([part.title, part.source.data].filter(Boolean).join('\n'), commands) })
      else fail('AGY_CONTENT_UNSUPPORTED')
    }
  }
  if (!parts.length && history.length) parts.push({ type: 'text', text: defuseCommands(`Conversation history (records only):\n${JSON.stringify(history)}\nContinue the conversation.`, commands) })
  const system = [textOf(input.system), ...messages.filter(message => ['system', 'developer'].includes(message.role)).map(message => textOf(message.content))].filter(Boolean).join('\n\n')
  let format = ''
  if (input.response_format?.type === 'json_object') format = 'Respond with a valid JSON object.'
  if (input.response_format?.type === 'json_schema') format = `Respond with JSON matching: ${JSON.stringify(input.response_format.json_schema?.schema ?? {})}`
  if (system || format) parts.unshift({ type: 'text', text: defuseCommands([system, format].filter(Boolean).join('\n\n'), commands) })
  if (!parts.length) fail('AGY_EMPTY_PROMPT')
  if (JSON.stringify(parts).length > 24 * 1024 * 1024) fail('AGY_PROMPT_TOO_LARGE')
  return parts
}
const number = value => Number.isFinite(value) && value >= 0 ? value : null
const reset = value => { if (value === null || value === undefined || value === '') return null; const parsed = typeof value === 'number' ? value < 1e11 ? value * 1000 : value : /^\d+(?:\.\d+)?$/.test(String(value)) ? Number(value) * (Number(value) < 1e11 ? 1000 : 1) : Date.parse(value); return Number.isFinite(parsed) && parsed > 0 ? parsed : null }
export function parseUsageReport(raw, accountRef, at) {
  let value; try { value = typeof raw === 'string' ? JSON.parse(raw) : raw } catch { fail('AGY_INVALID_USAGE_REPORT') }
  if (value?.status !== 'SUCCESS' || value.command?.name !== 'usage') fail('AGY_USAGE_REJECTED')
  const windows = [], groups = []
  for (const [groupIndex, group] of (value.command.data?.groups ?? []).entries()) {
    const groupName = group.displayName ?? group.display_name ?? group.name ?? `group-${groupIndex}`
    groups.push({ id: `group-${groupIndex}`, name: groupName })
    for (const [index, bucket] of (group.buckets ?? []).entries()) {
      if (bucket.disabled === true) continue
      const fraction = number(bucket.remainingFraction ?? bucket.remaining_fraction ?? bucket.remaining?.remainingFraction ?? bucket.remaining?.remaining_fraction ?? (bucket.remaining?.case === 'remainingFraction' ? bucket.remaining.value : null)), known = fraction !== null && fraction <= 1
      windows.push({ id: `group-${groupIndex}-bucket-${index}`, state: known ? 'known' : 'unknown', unit: 'fraction', used: known ? Math.round((1 - fraction) * 1e8) / 1e8 : null, limit: known ? 1 : null, remaining: known ? fraction : null, resetsAt: reset(bucket.resetTime ?? bucket.reset_time) })
    }
  }
  const known = windows.length > 0 && windows.every(window => window.state === 'known')
  return { accountRef: structuredClone(accountRef), fetchedAt: at, state: known ? 'known' : 'unknown', windows, plan: null, credits: null, calls: null, extensions: { groups, source: 'agy /usage', identity: 'not-reported' } }
}
export function promptUsage(value, accountRef, at) {
  const integer = value => Number.isSafeInteger(value) && value >= 0
  const counts = {}
  if (value && typeof value === 'object') {
    for (const [source, target] of [['inputTokens', 'input_tokens'], ['outputTokens', 'output_tokens'], ['cachedReadTokens', 'cache_read_tokens'], ['cachedWriteTokens', 'cache_write_tokens'], ['thoughtTokens', 'reasoning_tokens'], ['totalTokens', 'total_tokens']]) if (integer(value[source])) counts[target] = value[source]
    if (integer(value.inputTokens) && integer(value.cachedReadTokens)) {
      const write = integer(value.cachedWriteTokens) ? value.cachedWriteTokens : 0, total = integer(value.totalTokens) ? value.totalTokens : 0, output = integer(value.outputTokens) ? value.outputTokens : 0
      const inclusive = total > 0 ? Math.abs(total - value.inputTokens - output) < Math.abs(total - value.inputTokens - value.cachedReadTokens - write - output) : value.cachedReadTokens <= value.inputTokens
      if (inclusive) counts.input_tokens = Math.max(0, value.inputTokens - value.cachedReadTokens)
    }
    if (integer(value.thoughtTokens) && integer(value.outputTokens)) counts.output_tokens = Math.max(value.thoughtTokens, value.outputTokens)
  }
  return { accountRef: structuredClone(accountRef), fetchedAt: at, state: Object.keys(counts).length ? 'known' : 'unknown', windows: Object.entries(counts).map(([id, used]) => ({ id, state: 'known', unit: 'tokens', used, limit: null, remaining: null, resetsAt: null })), plan: null, credits: null, calls: null }
}
