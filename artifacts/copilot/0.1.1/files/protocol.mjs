import { DECISION_MODELS } from './decision.mjs'
export { DECISION_MODEL_IDS, DECISION_MODELS, decisionRoute, toOpenAIRequest, fromOpenAIResponse, fromSystemOneResponse, decisionOutput, prepareDecision, normalizeDecisionReply } from './decision.mjs'
export const PACKAGE_ID = 'copilot'
export const PROVIDER_ID = 'github-copilot'
export const VERSION = '0.1.1'
export const CLIENT_ID = 'Iv1.b507a08c87ecfe98'
export const SOURCE = { version: '0.2.0', source: 'MIT magpie-community/plugins@545c080afdd20d38bc42181e1708f13b64064b82/packages/copilot; live NOT_RUN', verifiedAt: null, evidenceRef: 'source-review.json' }
export const HEADERS = { 'user-agent': 'GitHubCopilotChat/0.68.0', 'editor-version': 'vscode/1.140.0', 'editor-plugin-version': 'copilot-chat/0.68.0', 'copilot-integration-id': 'vscode-chat' }
export const fail = (code, status) => { throw Object.assign(new Error(code), { code, ...(status ? { status } : {}) }) }
// SDK values are JSON; the native VM deliberately has no structuredClone global.
export const clone = value => value === undefined ? undefined : JSON.parse(JSON.stringify(value))
export const record = value => value !== null && typeof value === 'object' && !Array.isArray(value)
export function normalizeDomain(value = 'github.com') {
  if (typeof value !== 'string' || !value.trim()) fail('COPILOT_DOMAIN_INVALID')
  let url; try { url = new URL(value.includes('://') ? value.trim() : `https://${value.trim()}`) } catch { fail('COPILOT_DOMAIN_INVALID') }
  if (url.protocol !== 'https:' || url.username || url.password || url.port || url.search || url.hash || url.pathname !== '/' || !/^[a-z0-9-]+(?:\.[a-z0-9-]+)+$/i.test(url.hostname) || /^[0-9.]+$/.test(url.hostname) || /\.(local|localhost|invalid|test)$/i.test(url.hostname)) fail('COPILOT_DOMAIN_INVALID')
  return url.hostname.toLowerCase()
}
export function endpoints(value = 'github.com') {
  const domain = normalizeDomain(value)
  return { domain, device: `https://${domain}/login/device/code`, oauth: `https://${domain}/login/oauth/access_token`, exchange: `https://api.${domain}/copilot_internal/v2/token`, usage: `https://api.${domain}/copilot_internal/user`, inference: domain === 'github.com' ? 'https://api.githubcopilot.com' : `https://copilot-api.${domain}` }
}
export function scope(ref) {
  if (!record(ref) || ref.packageId !== PACKAGE_ID || ref.providerId !== PROVIDER_ID || !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(ref.accountId ?? '')) fail('COPILOT_ACCOUNT_SCOPE_INVALID')
  return JSON.stringify([ref.packageId, ref.providerId, ref.accountId])
}
export const authMethods = [{ id: 'device-code', label: 'GitHub Copilot device sign-in', kind: 'device-code', inputSchema: { type: 'object', properties: { enterpriseUrl: { type: 'string', maxLength: 253 } }, additionalProperties: false }, resumable: true, expiresInMs: 900000, scopes: ['read:user'] }]
export const providerDescriptor = { id: PROVIDER_ID, name: 'GitHub Copilot extension', operationKinds: ['chat', 'responses', 'decision'], authMethods, actions: [], models: [], requiredCapabilities: ['private-provider-services'], evidence: SOURCE, extensions: { identity: 'C005 extension github-copilot; separate from N05 native copilot', liveBehavior: 'NOT_RUN', enterprise: 'host-configured deployment and explicit HTTPS origin grant required', decisionModels: 'github-copilot/microsoft-decision-1-1 and github-copilot/gpt-6-luna-decisions; decides:true; System One schema' } }
const capacity = n => Number.isSafeInteger(n) && n > 0 ? n : null
export function parseModels(payload, accountRef, domain = 'github.com') {
  scope(accountRef); domain = normalizeDomain(domain)
  if (!Array.isArray(payload?.data)) fail('COPILOT_MODEL_CATALOG_INVALID')
  const rows = [], seen = new Set()
  for (const row of payload.data) {
    if (typeof row?.id !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._/:+-]{0,255}$/.test(row.id)) fail('COPILOT_MODEL_CATALOG_INVALID')
    if (row.model_picker_enabled === false || seen.has(row.id)) continue
    const caps = record(row.capabilities) ? row.capabilities : {}, supports = record(caps.supports) ? caps.supports : {}
    const endpoints = Array.isArray(row.supported_endpoints) ? row.supported_endpoints : []
    const operationKinds = []
    if (endpoints.includes('/chat/completions') || (!endpoints.length && caps.type === 'chat')) operationKinds.push('chat')
    if (endpoints.includes('/responses')) operationKinds.push('responses')
    if (!operationKinds.length) continue
    seen.add(row.id)
    rows.push({ id: `${PROVIDER_ID}/${row.id}`, upstreamId: row.id, name: typeof row.name === 'string' ? row.name.slice(0, 200) : row.id, providerId: PROVIDER_ID, accountRef: clone(accountRef), operationKinds, contextWindow: capacity(caps.limits?.max_context_window_tokens), maxOutput: capacity(caps.limits?.max_output_tokens), inputModalities: supports.vision === true ? ['text', 'image'] : ['text'], outputModalities: ['text'], tools: typeof supports.tool_calls === 'boolean' ? supports.tool_calls : null, source: clone(SOURCE), extensions: { copilotDomain: domain, ...(typeof row.policy?.state === 'string' ? { policyState: row.policy.state } : {}) } })
  }
  for (const model of DECISION_MODELS) {
    if (seen.has(model.upstreamId)) continue
    seen.add(model.upstreamId)
    rows.push({ id: `${PROVIDER_ID}/${model.upstreamId}`, upstreamId: model.upstreamId, name: model.name, providerId: PROVIDER_ID, accountRef: clone(accountRef), wire: 'copilot-decision', operationKinds: ['decision'], contextWindow: null, maxOutput: null, inputModalities: ['text'], outputModalities: ['json'], tools: false, pricing: null, source: clone(SOURCE), extensions: { decides: true, copilotDomain: domain, copilotDecisionWire: model.wire } })
  }
  return rows
}
const count = value => { if (typeof value === 'string' && /^-?\d+(?:\.\d+)?(?:e[+-]?\d+)?$/i.test(value.trim())) value = Number(value); return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null }
const reset = value => { const n = count(value); if (n !== null) value = n < 1e11 ? n * 1000 : n; if (!value || !['string', 'number'].includes(typeof value)) return null; const t = new Date(value).getTime(); return Number.isFinite(t) ? t : null }
export function parseUsage(data, accountRef, fetchedAt) {
  scope(accountRef); if (!record(data)) fail('COPILOT_USAGE_INVALID')
  const windows = [], extra = {}, rootReset = reset(data.quota_reset_date_utc) ?? reset(data.quota_reset_date) ?? reset(data.limited_user_reset_date)
  if (record(data.quota_snapshots)) {
    for (const id of ['premium_interactions', 'chat', 'completions']) {
      const q = data.quota_snapshots[id]; if (!record(q)) continue
      const credits = id === 'premium_interactions' && (q.token_based_billing ?? data.token_based_billing) === true
      const unlimited = q.unlimited === true, exhausted = id === 'premium_interactions' && unlimited && q.has_quota === false
      const limit = unlimited ? null : count(q.entitlement), remaining = exhausted ? 0 : unlimited ? null : count(q.quota_remaining) ?? count(q.remaining)
      if (!unlimited && limit === 0) continue
      const used = unlimited ? credits ? count(q.credits_used) : null : limit !== null && remaining !== null ? Math.max(0, limit - remaining) : null
      if (!unlimited && used === null && remaining === null && count(q.percent_remaining) === null) continue
      windows.push({ id, state: unlimited || [limit, remaining, used].some(n => n !== null) ? 'known' : 'unknown', unit: credits ? 'credits' : 'requests', used, limit, remaining, resetsAt: reset(q.quota_reset_at) ?? rootReset })
      extra[id] = { unlimited, exhausted, overagePermitted: q.overage_permitted === true, managed: ['business', 'enterprise'].includes(String(data.copilot_plan).toLowerCase()), ...(count(q.percent_remaining) !== null ? { percentRemaining: count(q.percent_remaining) } : {}) }
    }
  } else if (record(data.monthly_quotas) && record(data.limited_user_quotas)) {
    for (const id of ['chat', 'completions']) {
      const limit = count(data.monthly_quotas[id]), remaining = count(data.limited_user_quotas[id]); if (!(limit > 0) || remaining === null) continue
      windows.push({ id, state: 'known', unit: 'requests', limit, remaining, used: Math.max(0, limit - remaining), resetsAt: rootReset })
    }
  }
  return { accountRef: clone(accountRef), fetchedAt, state: windows.length ? 'known' : 'unknown', windows, plan: typeof data.copilot_plan === 'string' ? data.copilot_plan : null, credits: windows.find(w => w.id === 'premium_interactions' && w.unit === 'credits')?.remaining ?? null, calls: null, extensions: { quota: extra } }
}
const alternates = new Set(['file_search_call', 'computer_call', 'computer_call_output', 'web_search_call', 'function_call', 'function_call_output', 'image_generation_call', 'code_interpreter_call', 'local_shell_call', 'local_shell_call_output', 'mcp_list_tools', 'mcp_approval_request', 'mcp_approval_response', 'mcp_call', 'reasoning'])
const chatFields = new Set(['model', 'messages', 'stream', 'stream_options', 'tools', 'tool_choice', 'parallel_tool_calls', 'temperature', 'top_p', 'max_tokens', 'max_completion_tokens', 'reasoning_effort', 'stop', 'frequency_penalty', 'presence_penalty', 'seed', 'response_format', 'user', 'logprobs', 'top_logprobs', 'n'])
const responsesFields = new Set(['model', 'input', 'instructions', 'stream', 'tools', 'tool_choice', 'parallel_tool_calls', 'reasoning', 'text', 'max_output_tokens', 'temperature', 'top_p', 'store', 'metadata', 'previous_response_id', 'truncation', 'include', 'user', 'service_tier'])
export function prepareRequest(request, context) {
  if (!record(request) || !['chat', 'responses'].includes(request.kind) || !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(request.requestId ?? '')) fail('COPILOT_REQUEST_INVALID')
  if (scope(request.accountRef) !== scope(context?.accountRef)) fail('COPILOT_ACCOUNT_SCOPE_MISMATCH')
  if (context?.signal?.aborted) fail('COPILOT_CANCELLED')
  const responses = request.kind === 'responses', input = request.input, protocol = responses ? 'openai-responses' : 'openai-chat'
  if (request.protocol !== undefined && ![request.kind, protocol].includes(request.protocol)) fail('COPILOT_PROTOCOL_UNSUPPORTED')
  if (!record(input) || Object.keys(input).some(k => !(responses ? responsesFields : chatFields).has(k))) fail('COPILOT_PARAMETER_UNVERIFIED')
  if (!responses && (!Array.isArray(input.messages) || !input.messages.length)) fail('COPILOT_MESSAGES_REQUIRED')
  if (responses && typeof input.input !== 'string' && !Array.isArray(input.input)) fail('COPILOT_RESPONSES_INPUT_REQUIRED')
  const strip = value => String(value ?? '').replace(/^github-copilot\//, '')
  const model = strip(request.modelId ?? input.model)
  if (!/^[A-Za-z0-9][A-Za-z0-9._/:+-]{0,255}$/.test(model)) fail('COPILOT_MODEL_REQUIRED')
  if (input.model !== undefined && strip(input.model) !== model) fail('COPILOT_MODEL_MISMATCH')
  const ref = request.extensions?.ofmCredentialRef
  if (typeof ref?.id !== 'string' || !ref.id || !Number.isSafeInteger(ref.revision) || ref.revision < 1) fail('COPILOT_CREDENTIAL_REFERENCE_REQUIRED')
  const messages = responses ? Array.isArray(input.input) ? input.input : [] : input.messages, last = messages.at(-1)
  const agent = responses ? last?.role === 'assistant' || alternates.has(last?.type) : ['assistant', 'tool'].includes(last?.role)
  const vision = responses ? Array.isArray(last?.content) && last.content.some(part => part?.type === 'input_image') : messages.some(message => Array.isArray(message?.content) && message.content.some(part => part?.type === 'image_url'))
  const origin = endpoints(request.extensions?.copilotDomain ?? 'github.com').inference
  return { requestId: request.requestId, transport: input.stream === true ? 'sse' : 'http', url: `${origin}/${responses ? 'responses' : 'chat/completions'}`, method: 'POST', headers: { ...HEADERS, 'content-type': 'application/json', accept: input.stream === true ? 'text/event-stream' : 'application/json', 'openai-intent': 'conversation-edits', 'x-initiator': agent ? 'agent' : 'user', ...(vision ? { 'copilot-vision-request': 'true' } : {}) }, body: { ...clone(input), model }, credentialRef: clone(ref), responseProtocol: protocol }
}
