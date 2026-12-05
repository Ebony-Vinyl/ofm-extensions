export const PACKAGE_ID = 'middleware-review-rules'
export const VERSION = '0.1.0'
export const EVALUATOR_CONTRACT = 'ofm-review-rules-evaluator/1'
export const hookDescriptors = Object.freeze([
  Object.freeze({ id: 'select-reviewer', event: 'messages', priority: -10, errorPolicy: 'fail-closed', cancellable: false }),
  Object.freeze({ id: 'model-rules', event: 'parameters', priority: 0, errorPolicy: 'fail-closed', cancellable: false }),
])
export const fail = code => { throw Object.assign(new Error(code), { code }) }
export const record = value => value !== null && typeof value === 'object' && !Array.isArray(value)
const profiles = new Set(['sonnet-5.5', 'opus-5.5', 'haiku-5.5', 'adaptive', 'custom'])
const modelId = value => typeof value === 'string' && value.length <= 300 && /^[A-Za-z0-9][A-Za-z0-9._-]*\/[A-Za-z0-9][A-Za-z0-9._:/+-]*$/.test(value) && !value.includes('..')
const forbidden = new Set(['__proto__', 'constructor', 'prototype'])
const transportFields = new Set(['url', 'baseURL', 'baseUrl', 'headers', 'apiKey', 'authorization', 'accessToken', 'secretKey'])
export function validatePayload(value, invalid = 'REVIEW_RULES_PAYLOAD_INVALID') {
  let nodes = 0
  const visit = (item, depth) => {
    if (++nodes > 100000 || depth > 64) fail(invalid)
    if (item === null || ['string', 'boolean'].includes(typeof item) || typeof item === 'number' && Number.isFinite(item)) return
    if (typeof item !== 'object') fail(invalid)
    for (const key of Object.keys(item)) { if (forbidden.has(key)) fail(invalid); visit(item[key], depth + 1) }
  }
  if (!record(value) || Object.keys(value).some(key => transportFields.has(key))) fail(invalid)
  visit(value, 0)
  if (new TextEncoder().encode(JSON.stringify(value)).length > 2 * 1024 * 1024) fail(invalid === 'REVIEW_RULES_PAYLOAD_INVALID' ? 'REVIEW_RULES_PAYLOAD_TOO_LARGE' : invalid)
}
export function normalizeOptions(input = {}) {
  const code = 'REVIEW_RULES_OPTIONS_INVALID'
  if (!record(input) || Object.keys(input).some(key => !['enabled', 'reviewerEnabled', 'reviewer', 'rules'].includes(key))) fail(code)
  const enabled = input.enabled ?? true, reviewerEnabled = input.reviewerEnabled ?? false, reviewer = input.reviewer ?? ''
  let rows = input.rules ?? []
  if (typeof rows === 'string') { try { rows = JSON.parse(rows) } catch { fail(code) } }
  if (typeof enabled !== 'boolean' || typeof reviewerEnabled !== 'boolean' || typeof reviewer !== 'string' || reviewerEnabled && !modelId(reviewer) || !Array.isArray(rows) || rows.length > 30) fail(code)
  let encoded
  try { encoded = JSON.stringify(input) } catch { fail(code) }
  if (new TextEncoder().encode(encoded).length > 50000) fail(code)
  const rules = rows.map(row => {
    if (!record(row) || Object.keys(row).some(key => !['enabled', 'name', 'profile', 'models', 'customEnabled', 'code'].includes(key)) || typeof row.enabled !== 'boolean' || typeof row.name !== 'string' || !row.name.trim() || row.name.length > 100 || !profiles.has(row.profile) || !Array.isArray(row.models) || !row.models.length || row.models.length > 100 || !row.models.every(modelId) || typeof row.customEnabled !== 'boolean' || typeof row.code !== 'string' || row.code.length > 16000 || row.enabled && (row.customEnabled || row.profile === 'custom') && !row.code.trim()) fail(code)
    return Object.freeze({ enabled: row.enabled, name: row.name, profile: row.profile, models: Object.freeze([...row.models]), customEnabled: row.customEnabled, code: row.code })
  })
  return Object.freeze({ enabled, reviewerEnabled, reviewer, rules: Object.freeze(rules) })
}
export function requireEvaluator(options, executor) {
  if (options.enabled && options.rules.some(rule => rule.enabled && (rule.customEnabled || rule.profile === 'custom')) && (executor?.contract !== EVALUATOR_CONTRACT || typeof executor.evaluate !== 'function')) fail('REVIEW_RULES_EVALUATOR_PORT_REQUIRED')
}
const text = content => typeof content === 'string' ? content : Array.isArray(content) ? content.filter(part => part?.type === 'text' && typeof part.text === 'string').map(part => part.text).join('\n') : ''
export function isReview(body) {
  if (!record(body) || Array.isArray(body.tools) && body.tools.length > 0) return false
  const policy = text(body.system)
  return (policy.includes('<block>') || policy.includes('<severity>')) && Array.isArray(body.messages) && body.messages.some(row => row?.role === 'user' && text(row.content).trimStart().startsWith('<transcript>'))
}
/** Preset labels denote transformations, not vendor capability promises. */
export function applyProfile(body, profile) {
  validatePayload(body)
  if (!profiles.has(profile)) fail('REVIEW_RULES_OPTIONS_INVALID')
  const next = structuredClone(body)
  if (profile === 'custom') return next
  const mode = next.thinking?.type
  if (mode === 'enabled' || mode === 'adaptive') {
    const budget = next.thinking.budget_tokens
    if (mode === 'enabled' && typeof budget === 'number' && budget > 0 && !next.output_config?.effort) {
      const effort = budget <= 4096 ? 'low' : budget <= 12000 ? 'medium' : budget <= 24000 ? 'high' : 'max'
      next.output_config = { ...next.output_config, effort }
    }
    next.thinking = { ...next.thinking, type: 'adaptive' }
    delete next.thinking.budget_tokens
  } else if (!mode || ['disabled', 'between_tools'].includes(mode)) {
    if (profile === 'sonnet-5.5') next.thinking = { type: 'between_tools' }
    else if (profile === 'haiku-5.5') next.thinking = { type: 'disabled' }
    else {
      next.thinking = { type: 'adaptive' }
      next.output_config = { effort: 'low', ...next.output_config }
      if (typeof next.max_tokens === 'number' && next.max_tokens > 0 && next.max_tokens < 2048) next.max_tokens += 2048
    }
    if (['sonnet-5.5', 'haiku-5.5'].includes(profile) && ['xhigh', 'max'].includes(next.output_config?.effort)) next.output_config.effort = 'high'
  }
  if (profile !== 'adaptive') { delete next.temperature; delete next.top_p; delete next.top_k }
  return next
}
async function evaluateRule(executor, rule, body, metadata, signal) {
  if (signal?.aborted) fail('CANCELLED')
  const controller = new AbortController()
  let listener, timer
  const input = { code: rule.code, body: structuredClone(body), context: metadata }
  const interrupted = new Promise((_, reject) => {
    listener = () => { controller.abort(); reject(Object.assign(new Error('CANCELLED'), { code: 'CANCELLED' })) }
    signal?.addEventListener('abort', listener, { once: true })
    if (signal?.aborted) listener()
    timer = setTimeout(() => { controller.abort(); reject(Object.assign(new Error('REVIEW_RULES_EVALUATOR_TIMEOUT'), { code: 'REVIEW_RULES_EVALUATOR_TIMEOUT' })) }, 250)
  })
  try {
    const output = await Promise.race([Promise.resolve().then(() => executor.evaluate(input, { signal: controller.signal, timeoutMs: 250 })), interrupted])
    if (signal?.aborted) fail('CANCELLED')
    const result = output === undefined ? input.body : output
    validatePayload(result, 'REVIEW_RULES_CUSTOM_RESULT_INVALID')
    return structuredClone(result)
  } catch (error) {
    if (signal?.aborted) fail('CANCELLED')
    if (['REVIEW_RULES_EVALUATOR_TIMEOUT', 'REVIEW_RULES_CUSTOM_RESULT_INVALID'].includes(error?.code)) throw error
    fail('REVIEW_RULES_CUSTOM_FAILED')
  } finally { clearTimeout(timer); signal?.removeEventListener('abort', listener); controller.abort() }
}
export function createReviewRulesHandlers(configuration = {}, executor) {
  const options = normalizeOptions(configuration)
  requireEvaluator(options, executor)
  async function handle(event, context, stage) {
    if (context.signal?.aborted) fail('CANCELLED')
    if (event?.type !== (stage === 'review' ? 'messages' : 'parameters') || context.hostDerived !== true || !['request', 'provider'].includes(context.phase)) return { payload: event?.payload }
    const payload = event.payload
    validatePayload(payload)
    const key = record(payload?.request) ? 'request' : record(payload?.body) ? 'body' : null
    const body = key ? payload[key] : payload
    validatePayload(body)
    const protocol = context.protocol === 'messages' ? 'anthropic' : context.protocol
    if (!options.enabled || context.agent !== 'claude-desktop' || protocol !== 'anthropic') return { payload }
    let output = structuredClone(body)
    if (stage === 'review') {
      if (options.reviewerEnabled && isReview(body)) output.model = options.reviewer
    } else {
      const provider = context.provider
      if (!record(provider) || !modelId(`${provider.id}/${provider.model}`)) return { payload }
      const selected = `${provider.id}/${provider.model}`
      for (const rule of options.rules) {
        if (!rule.enabled || !rule.models.includes(selected)) continue
        output = applyProfile(output, rule.profile)
        if (rule.customEnabled || rule.profile === 'custom') output = await evaluateRule(executor, rule, output, { agent: context.agent, protocol, provider: { id: provider.id, model: provider.model }, model: selected, review: isReview(output) }, context.signal)
      }
    }
    if (context.signal?.aborted) fail('CANCELLED')
    return { payload: key ? { ...payload, [key]: output } : output }
  }
  return Object.freeze({
    'select-reviewer': Object.freeze({ handle: (event, context = {}) => handle(event, context, 'review') }),
    'model-rules': Object.freeze({ handle: (event, context = {}) => handle(event, context, 'provider') }),
  })
}
