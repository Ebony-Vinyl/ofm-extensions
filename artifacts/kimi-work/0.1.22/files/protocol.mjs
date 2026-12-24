export const ID = 'kimi-work'
export const VERSION = '0.1.22'
export const BASE = 'https://agent-gw.kimi.com/coding/v1'
export const MENU = 'https://www.kimi.com/apiv2/kimi.gateway.config.v1.ConfigService/DescribeKimiWorkConfig'
export const USAGE = 'https://www.kimi.com/apiv2/kimi.gateway.membership.v2.MembershipService/GetSubscriptionStats'
export const REFRESH = 'https://auth.kimi.com/api/account.gateway.v1.AuthService/RefreshToken'
export const CONTEXT_HEADER = 'X-Kimi-Context-Length'
export const STANDARD_CONTEXT = 262144
export const XL_SUFFIX = '-xl'
export const XL_CONTEXT = 'CONTEXT_LENGTH_XL'
export const fail = code => { throw Object.assign(new Error(code), { code }) }
export const record = value => value !== null && typeof value === 'object' && !Array.isArray(value)
export const scope = ref => { if (ref?.packageId !== ID || ref?.providerId !== ID || typeof ref.accountId !== 'string' || !ref.accountId) fail('KIMI_WORK_SCOPE_INVALID') }
const pick = (row, camel, snake) => row?.[camel] ?? row?.[snake]
const finite = value => typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : null
const modelId = value => typeof value === 'string' && value.length <= 256 && /^[A-Za-z0-9][A-Za-z0-9._:-]*$/.test(value)
const effort = value => String(value ?? '').replace(/^REASONING_EFFORT_/, '').toLowerCase()
// Work's Extra Long context is no model of its own: a model lists CONTEXT_LENGTH_XL among its
// options and the desktop asks for it with the window in a header, which costs more credits.
// The plain id stays at Standard, and XL is a row of its own to pick.
export function xlWindow(options, context) {
  const offered = Array.isArray(options) && options.some(row => pick(row, 'contextLength', 'context_length') === XL_CONTEXT && pick(row, 'available', 'available') === true)
  const window = Number(context)
  return offered && Number.isSafeInteger(window) && window > STANDARD_CONTEXT ? window : 0
}
function efforts(rows) {
  return [...new Set((Array.isArray(rows) ? rows : []).map(row => effort(record(row) ? pick(row, 'reasoningEffort', 'reasoning_effort') ?? row.effort : row)).filter(value => /^[a-z][a-z0-9_-]{0,63}$/.test(value) && value !== 'unspecified'))]
}
export function parseModels(gateway, menu, accountRef) {
  scope(accountRef)
  if (gateway !== null && (!Array.isArray(gateway?.data) || gateway.has_more || gateway.data.length > 100)) fail('KIMI_WORK_CATALOG_INVALID')
  const menuRows = [...(Array.isArray(menu?.models) ? menu.models : []), ...(Array.isArray(pick(menu, 'moreModels', 'more_models')) ? pick(menu, 'moreModels', 'more_models') : [])]
  if (menuRows.length > 100) fail('KIMI_WORK_CATALOG_INVALID')
  const entries = new Map(), xl = []
  for (const row of menuRows) {
    const request = pick(row, 'requestParams', 'request_params'), config = pick(row, 'daimonModelConfig', 'daimon_model_config'), id = pick(request, 'modelId', 'model_id')
    if (!modelId(id) || entries.has(id)) continue
    const capabilities = Array.isArray(config?.capabilities) ? config.capabilities : []
    const variants = efforts(pick(request, 'reasoningEffortOptions', 'reasoning_effort_options'))
    const fallbackEfforts = variants.length ? variants : efforts(pick(config, 'supportEfforts', 'support_efforts')).map(value => value === 'off' ? 'none' : value)
    const speeds = pick(row, 'speedOptions', 'speed_options')
    entries.set(id, { id, name: pick(row.display, 'displayName', 'display_name') || id, context: finite(pick(config, 'maxContextSize', 'max_context_size')), output: finite(pick(request, 'maxTokens', 'max_tokens')), image: capabilities.includes('image_in'), efforts: fallbackEfforts, fast: Array.isArray(speeds) && speeds.some(speed => pick(speed, 'speedValue', 'speed_value') === 'fast' && speed.available === true) })
  }
  for (const row of gateway?.data ?? []) {
    if (!modelId(row?.id)) continue
    const previous = entries.get(row.id)
    const window = xlWindow(pick(row, 'contextLengthOptions', 'context_length_options'), row.context_length)
    if (window) xl.push([row.id, window])
    entries.set(row.id, { id: row.id, name: previous?.name ?? row.display_name ?? row.id, context: finite(row.context_length) ?? previous?.context ?? null, output: finite(row.max_output_tokens) ?? previous?.output ?? null, image: typeof row.supports_image_in === 'boolean' ? row.supports_image_in : previous?.image ?? false, efforts: efforts(row.reasoningEffortOptions).length ? efforts(row.reasoningEffortOptions) : previous?.efforts ?? [], fast: previous?.fast ?? false })
  }
  if (!entries.size) fail('KIMI_WORK_CATALOG_EMPTY')
  const descriptor = row => ({ id: `${ID}/${row.id}`, name: row.name, providerId: ID, accountRef: structuredClone(accountRef), upstreamId: row.id, wire: 'openai-chat', operationKinds: ['chat'], contextWindow: row.context === null ? null : Math.min(row.context, 262144), maxOutput: row.output, inputModalities: row.image ? ['text', 'image'] : ['text'], outputModalities: ['text'], tools: true, pricing: null, source: { version: VERSION, source: 'Kimi Work gateway models and account desktop menu', verifiedAt: null }, extensions: { reasoningEfforts: row.efforts, fastAvailable: row.fast, contextMode: 'standard', ...(row.fastOf ? { fastOf: row.fastOf, serviceTier: 'priority' } : {}) } })
  const result = [...entries.values()].map(descriptor)
  for (const row of entries.values()) if (row.fast && !entries.has(row.id + '-fast')) result.push(descriptor({ ...row, id: row.id + '-fast', name: row.name + ' Fast', fastOf: row.id }))
  for (const [id, window] of xl) {
    const row = entries.get(id), xlId = id + XL_SUFFIX
    if (!row || entries.has(xlId)) continue
    entries.set(xlId, { ...row, id: xlId, name: row.name + ' XL' })
    const base = descriptor({ ...row, id: xlId, name: row.name + ' XL' })
    result.push({ ...base, contextWindow: window, extensions: { ...base.extensions, contextMode: 'extended', xlOf: id, xlContext: window } })
  }
  return result
}
function schemaTarget(root, pointer) {
  if (typeof pointer !== 'string' || !pointer.startsWith('#/')) return null
  let current = root
  for (const encoded of pointer.slice(2).split('/')) {
    let part = encoded.replace(/~1/g, '/').replace(/~0/g, '~'); try { part = decodeURIComponent(part) } catch { return null }
    if (!record(current) || !Object.hasOwn(current, part)) return null
    current = current[part]
  }
  return record(current) ? current : null
}
function enumType(values) {
  const types = new Set(values.map(value => value === null ? 'null' : typeof value === 'number' ? Number.isInteger(value) ? 'integer' : 'number' : typeof value))
  if ([...types].some(type => !['string', 'number', 'integer', 'boolean', 'null'].includes(type))) return null
  if (types.has('number')) types.delete('integer')
  return types.size === 1 ? [...types][0] : [...types]
}
/** Kimi's Moonshot tool-schema dialect; unrelated to the shared API3 parser. */
export function normalizeToolSchema(input) {
  const root = structuredClone(input), mapKeys = ['properties', '$defs', 'definitions', 'dependentSchemas', 'patternProperties'], subKeys = ['items', 'additionalProperties', 'contains', 'propertyNames', 'not', 'if', 'then', 'else', 'allOf', 'anyOf', 'oneOf', 'prefixItems', 'unevaluatedProperties', 'unevaluatedItems', 'contentSchema']
  let visited = 0
  const walk = (row, depth = 0) => {
    if (++visited > 20000 || depth > 64) fail('KIMI_WORK_TOOL_SCHEMA_TOO_COMPLEX')
    if (Array.isArray(row)) { for (const value of row) walk(value, depth + 1); return }
    if (!record(row)) return
    if (row.$ref && row.type) {
      const target = schemaTarget(root, row.$ref)
      if (target && !JSON.stringify(target).includes('"$ref"')) { const own = { ...row }; delete own.$ref; for (const key of Object.keys(row)) delete row[key]; Object.assign(row, structuredClone(target), own) }
      else delete row.type
    }
    if (Array.isArray(row.anyOf)) delete row.type
    if (row.type === undefined && !row.anyOf && (Array.isArray(row.enum) || Object.hasOwn(row, 'const'))) { const type = enumType(Array.isArray(row.enum) ? row.enum : [row.const]); if (type) row.type = type }
    const target = schemaTarget(root, row.$ref)
    if (target && target.type === undefined && !target.anyOf && !target.$ref) {
      if (target.properties || target.required || target.additionalProperties !== undefined) target.type = 'object'
      else if (target.items || target.prefixItems) target.type = 'array'
      else if (target.minLength !== undefined || target.pattern || target.format) target.type = 'string'
      else if (target.minimum !== undefined || target.maximum !== undefined) target.type = 'number'
    }
    for (const key of mapKeys) if (record(row[key])) for (const value of Object.values(row[key])) walk(value, depth + 1)
    for (const key of subKeys) if (row[key] !== undefined) walk(row[key], depth + 1)
  }
  walk(root); return root
}
export function prepareRequest(request, context) {
  scope(context?.accountRef); scope(request?.accountRef)
  if (context.accountRef.accountId !== request.accountRef.accountId) fail('KIMI_WORK_SCOPE_MISMATCH')
  if (context.signal?.aborted) fail('CANCELLED')
  if (request.kind !== 'chat' || !record(request.input) || !Array.isArray(request.input.messages)) fail('KIMI_WORK_REQUEST_INVALID')
  const id = request.modelId?.replace(/^kimi-work\//, '')
  if (!modelId(id)) fail('KIMI_WORK_MODEL_INVALID')
  for (const key of ['headers', 'url', 'baseURL', 'apiKey', 'workKey', 'accessToken', 'refreshToken', 'selection', 'userId']) if (key in request.input) fail('KIMI_WORK_PARAMETER_DENIED')
  const body = structuredClone(request.input); body.model = id
  if (Array.isArray(body.tools)) body.tools = body.tools.map(tool => record(tool?.function?.parameters) ? { ...tool, function: { ...tool.function, parameters: normalizeToolSchema(tool.function.parameters) } } : tool)
  if (!request.extensions?.ofmCredentialRef) fail('KIMI_WORK_CREDENTIAL_REFERENCE_REQUIRED')
  return { requestId: request.requestId, transport: body.stream === true ? 'sse' : 'http', url: BASE + '/chat/completions', method: 'POST', headers: { 'content-type': 'application/json' }, body, credentialRef: request.extensions.ofmCredentialRef, responseProtocol: 'openai-chat' }
}
export function parseUsage(payload, accountRef, now = Date.now()) {
  scope(accountRef)
  const balance = pick(payload, 'subscriptionBalance', 'subscription_balance'), ratio = record(balance) ? pick(balance, 'amountUsedRatio', 'amount_used_ratio') ?? 0 : null
  const known = typeof ratio === 'number' && Number.isFinite(ratio) && ratio >= 0 && ratio <= 1
  const code = pick(balance, 'kimiCodeUsedRatio', 'kimi_code_used_ratio')
  return { accountRef: structuredClone(accountRef), fetchedAt: now, state: known ? 'known' : 'unknown', windows: known ? [{ id: 'monthly-shared', state: 'known', unit: 'percent', used: ratio * 100, limit: 100, remaining: 100 - ratio * 100, resetsAt: null }] : [], plan: 'Monthly shared membership allowance', credits: null, calls: null, extensions: { feature: 'FEATURE_WORK', allowanceScope: 'shared-membership', ...(typeof code === 'number' && Number.isFinite(code) && code >= 0 && code <= 1 ? { codeShareOfTotalPercent: code * 100 } : {}), expirationIsNotReset: true } }
}
