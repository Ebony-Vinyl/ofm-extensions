export const VERSION = '0.1.0'
export const REGIONS = Object.freeze(['us-east-1', 'eu-central-1'])
export const OIDC_REGIONS = Object.freeze(['us-east-1', 'us-east-2', 'us-west-1', 'us-west-2', 'eu-central-1', 'eu-central-2', 'eu-west-1', 'eu-west-2', 'eu-west-3', 'eu-north-1', 'eu-south-1', 'eu-south-2', 'ap-east-1', 'ap-south-1', 'ap-south-2', 'ap-southeast-1', 'ap-southeast-2', 'ap-southeast-3', 'ap-southeast-4', 'ap-northeast-1', 'ap-northeast-2', 'ap-northeast-3', 'ca-central-1', 'ca-west-1', 'sa-east-1', 'af-south-1', 'me-south-1', 'me-central-1', 'il-central-1'])
export const SCOPES = ['codewhisperer:completions', 'codewhisperer:analysis', 'codewhisperer:conversations', 'codewhisperer:transformations', 'codewhisperer:taskassist']
export const BUILDER_PROFILE = 'arn:aws:codewhisperer:us-east-1:638616132270:profile/AAAACCCCXXXX'
export const CALLBACK_PORTS = [3128, 4649, 6588, 8008, 9091, 49153, 50153, 51153, 52153, 53153]
export const runtime = region => `https://runtime.${apiRegion(region)}.kiro.dev`
export const management = region => `https://management.${apiRegion(region)}.kiro.dev`
export function fail(code) { throw Object.assign(new Error(code), { code }) }
export function apiRegion(region) { if (!REGIONS.includes(region)) fail('KIRO_REGION_DENIED'); return region }
export function oidcRegion(region) { if (!OIDC_REGIONS.includes(region)) fail('KIRO_OIDC_REGION_DENIED'); return region }
export function regionOf(profile, signedIn = 'us-east-1') { const region = String(profile ?? '').split(':')[3]; return REGIONS.includes(region) ? region : signedIn.startsWith('eu-') ? 'eu-central-1' : 'us-east-1' }
const empty = { type: 'object', properties: {}, additionalProperties: false }
const method = (id, label, kind, properties = {}, required = []) => ({ id, label, kind, resumable: false, expiresInMs: 600000, inputSchema: { type: 'object', properties, required, additionalProperties: false } })
export const descriptor = {
  id: 'kiro', name: 'Kiro', regions: [...REGIONS], plans: ['Free', 'Pro', 'Pro+', 'Power', 'Enterprise'], operationKinds: ['chat'],
  authMethods: [
    method('portal', 'Kiro Google / GitHub browser sign-in', 'browser'),
    method('builder-id', 'AWS Builder ID browser sign-in', 'browser', { region: { type: 'string', enum: [...OIDC_REGIONS] } }),
    method('identity-center', 'IAM Identity Center browser sign-in', 'browser', { startUrl: { type: 'string' }, region: { type: 'string', enum: [...OIDC_REGIONS] } }, ['startUrl', 'region']),
    method('selected-import', 'Import an explicitly selected Kiro sign-in', 'manual', { selection: { type: 'string' } }, ['selection']),
    method('session-json', 'Import a supplied Kiro sign-in JSON', 'manual', { session: { type: 'string' } }, ['session']),
    method('api-key', 'Kiro API key', 'manual', { apiKey: { type: 'string' }, region: { type: 'string', enum: [...REGIONS] } }, ['apiKey']),
  ], actions: [], evidence: { version: '0.1.44', source: 'npm:@magpie-community/opencode-kiro-auth@0.1.44', verifiedAt: null },
  extensions: { credentialImport: 'explicit-selection-only', regionalCredits: true },
}
export function parseModels(answer, accountRef, route, at) {
  const seen = new Set(), out = []
  for (const row of answer?.models ?? []) {
    if (typeof row.modelId !== 'string' || !row.modelId || row.modelId.length > 256 || seen.has(row.modelId)) continue
    seen.add(row.modelId)
    const positive = value => Number.isSafeInteger(value) && value > 0 ? value : null
    const schema = row.additionalModelRequestFieldsSchema
    const model = { id: row.modelId, name: row.modelName || (row.modelId === 'auto' ? 'Auto' : row.modelId), providerId: 'kiro', accountRef: structuredClone(accountRef), upstreamId: row.modelId, region: route.region, wire: 'openai-chat', operationKinds: ['chat'], contextWindow: positive(row.tokenLimits?.maxInputTokens), maxOutput: positive(row.tokenLimits?.maxOutputTokens), inputModalities: ['text', ...((row.supportedInputTypes ?? []).some(t => String(t).toUpperCase() === 'IMAGE') ? ['image'] : [])], outputModalities: ['text'], tools: true, pricing: null, source: { version: VERSION, source: `${management(route.region)}/List-Available-Models`, verifiedAt: at }, extensions: { region: route.region, ...(schema ? { nativeFieldsSchema: schema } : {}), ...(row.rateUnit?.toLowerCase() === 'credit' && Number.isFinite(row.rateMultiplier) && row.rateMultiplier > 0 ? { creditMultiplier: row.rateMultiplier } : {}) } }
    if (row.modelId === answer.defaultModel?.modelId) out.unshift(model); else out.push(model)
  }
  if (!out.length) fail('KIRO_EMPTY_MODEL_CATALOG')
  return out
}
const stringContent = value => typeof value === 'string' ? value : Array.isArray(value) ? value.filter(p => ['text', 'input_text', 'output_text'].includes(p.type)).map(p => p.text ?? '').join('\n') : ''
const partsOf = value => typeof value === 'string' ? [{ type: 'text', text: value }] : Array.isArray(value) ? value : []
function imagesOf(content) {
  return partsOf(content).flatMap(part => {
    if (!['image_url', 'image'].includes(part.type)) return []
    const value = part.type === 'image_url' ? (part.image_url?.url ?? part.image_url) : part.source?.type === 'base64' ? `data:${part.source.media_type};base64,${part.source.data}` : ''
    const match = /^data:image\/(png|jpeg|jpg|webp|gif);base64,([A-Za-z0-9+/]+={0,2})$/.exec(value ?? '')
    if (!match || match[2].length % 4 || match[2].length > 5 * 1024 * 1024) fail('KIRO_IMAGE_REQUIRES_BOUNDED_BASE64')
    return [{ format: match[1] === 'jpg' ? 'jpeg' : match[1], source: { bytes: match[2] } }]
  })
}
function inputObject(value) { if (value && typeof value === 'object' && !Array.isArray(value)) return structuredClone(value); try { const parsed = JSON.parse(value ?? '{}'); if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) return parsed } catch {}; fail('KIRO_INVALID_TOOL_ARGUMENTS') }
export function kiroBody(input, modelId, conversationId, metadata = {}) {
  if (!Array.isArray(input?.messages) || !input.messages.length) fail('KIRO_MESSAGES_REQUIRED')
  if (input.tool_choice && !['auto', 'none'].includes(input.tool_choice)) fail('KIRO_FORCED_TOOL_CHOICE_UNSUPPORTED')
  const entries = [], systems = [], requiredTools = new Set()
  const user = () => ({ content: '', modelId, origin: 'AI_EDITOR' })
  const appendUser = next => {
    const previous = entries.at(-1)?.userInputMessage
    if (!previous) { entries.push({ userInputMessage: next }); return }
    previous.content = [previous.content, next.content].filter(Boolean).join('\n\n')
    if (next.images?.length) (previous.images ??= []).push(...next.images)
    if (next.userInputMessageContext?.toolResults) (previous.userInputMessageContext ??= { toolResults: [] }).toolResults.push(...next.userInputMessageContext.toolResults)
  }
  for (const message of input.messages) {
    if (['system', 'developer'].includes(message.role)) { systems.push(stringContent(message.content)); continue }
    if (message.role === 'assistant') {
      const next = { content: stringContent(message.content) }
      const calls = [...(message.tool_calls ?? []).map(c => ({ toolUseId: c.id, name: c.function?.name, input: inputObject(c.function?.arguments) })), ...partsOf(message.content).filter(p => p.type === 'tool_use').map(p => ({ toolUseId: p.id, name: p.name, input: inputObject(p.input) }))]
      for (const call of calls) { if (!/^[\w-]{1,64}$/.test(call.name ?? '') || !/^[\w.-]{1,256}$/.test(call.toolUseId ?? '')) fail('KIRO_INVALID_TOOL_CALL'); requiredTools.add(call.name) }
      if (calls.length) next.toolUses = calls
      if (next.content || calls.length) { const previous = entries.at(-1)?.assistantResponseMessage; if (previous) { previous.content = [previous.content, next.content].filter(Boolean).join('\n\n'); if (calls.length) (previous.toolUses ??= []).push(...calls) } else entries.push({ assistantResponseMessage: next }) }
      continue
    }
    if (!['user', 'tool'].includes(message.role)) fail('KIRO_ROLE_UNSUPPORTED')
    const next = { ...user(), content: message.role === 'tool' ? '' : stringContent(message.content), images: imagesOf(message.content) }, results = []
    if (message.role === 'tool') results.push({ toolUseId: message.tool_call_id, status: message.is_error ? 'error' : 'success', content: [{ text: stringContent(message.content) || '(no output)' }] })
    for (const part of partsOf(message.content)) if (part.type === 'tool_result') results.push({ toolUseId: part.tool_use_id, status: part.is_error ? 'error' : 'success', content: [{ text: stringContent(part.content) || '(no output)' }] })
    if (results.length) next.userInputMessageContext = { toolResults: results }
    appendUser(next)
  }
  while (entries.length && !entries[0].userInputMessage) entries.shift()
  if (!entries.length) fail('KIRO_USER_MESSAGE_REQUIRED')
  if (!entries.at(-1).userInputMessage) entries.push({ userInputMessage: user() })
  for (let index = 0; index < entries.length; index++) {
    const message = entries[index].userInputMessage; if (!message) continue
    const calls = entries[index - 1]?.assistantResponseMessage?.toolUses ?? [], seen = new Set()
    const results = (message.userInputMessageContext?.toolResults ?? []).filter(result => { if (seen.has(result.toolUseId) || !calls.some(c => c.toolUseId === result.toolUseId)) return false; seen.add(result.toolUseId); return true })
    for (const call of calls) if (!seen.has(call.toolUseId)) results.push({ toolUseId: call.toolUseId, status: 'error', content: [{ text: 'The tool did not return a result.' }] })
    delete message.userInputMessageContext
    if (results.length) message.userInputMessageContext = { toolResults: results }
    if (!message.content && !results.length) message.content = 'Continue.'
    if (!message.images?.length) delete message.images
  }
  const latestImage = entries.findLastIndex(entry => entry.userInputMessage?.images?.length)
  for (let index = 0; index < entries.length; index++) if (index !== latestImage && entries[index].userInputMessage) delete entries[index].userInputMessage.images
  if (entries[latestImage]?.userInputMessage.images.length > 20) fail('KIRO_TOO_MANY_IMAGES')
  let system = [stringContent(input.system), ...systems].filter(Boolean).join('\n\n')
  if (input.response_format?.type === 'json_object') system += '\nRespond with a valid JSON object.'
  if (input.response_format?.type === 'json_schema') system += `\nRespond with JSON matching this schema: ${JSON.stringify(input.response_format.json_schema?.schema ?? {})}`
  if (system) entries[0].userInputMessage.content = `${system}\n\n${entries[0].userInputMessage.content}`
  const tools = [], offered = new Set()
  for (const tool of input.tool_choice === 'none' ? [] : input.tools ?? []) {
    const source = tool.function ?? tool
    if (!/^[\w-]{1,64}$/.test(source.name ?? '')) fail('KIRO_INVALID_TOOL_NAME')
    const schema = structuredClone(source.parameters ?? source.input_schema ?? { type: 'object', properties: {} })
    if (schema.type === undefined || Array.isArray(schema.type) && schema.type.includes('object') && schema.type.every(type => ['object', 'null'].includes(type))) schema.type = 'object'
    offered.add(source.name); tools.push({ toolSpecification: { name: source.name, description: source.description || source.name, inputSchema: { json: schema } } })
  }
  for (const name of requiredTools) if (!offered.has(name)) tools.push({ toolSpecification: { name, description: 'Tool used in conversation history', inputSchema: { json: { type: 'object', properties: {} } } } })
  const current = entries.at(-1).userInputMessage
  if (tools.length) (current.userInputMessageContext ??= {}).tools = tools
  const state = { chatTriggerType: 'MANUAL', agentTaskType: 'vibe', conversationId, currentMessage: { userInputMessage: current }, ...(entries.length > 1 ? { history: entries.slice(0, -1) } : {}) }
  const out = { conversationState: state }
  if (input.reasoning_effort && metadata.nativeFieldsSchema) {
    let schema = metadata.nativeFieldsSchema; if (typeof schema === 'string') { try { schema = JSON.parse(schema) } catch { fail('KIRO_INVALID_NATIVE_SCHEMA') } }
    const adaptive = schema?.properties?.thinking?.properties?.type?.enum?.includes('adaptive') === true
    const path = ['output_config', 'reasoning'].find(path => schema?.properties?.[path]?.properties?.effort?.enum?.includes(input.reasoning_effort) && (adaptive || path === 'reasoning'))
    if (!path) fail('KIRO_REASONING_EFFORT_UNSUPPORTED')
    out.additionalModelRequestFields = { ...(adaptive ? { thinking: { type: 'adaptive' } } : {}), [path]: { effort: input.reasoning_effort } }
  }
  return out
}
export function prepare(request, context = {}) {
  if (request?.accountRef?.packageId !== 'kiro' || request.accountRef.providerId !== 'kiro' || context.accountRef && JSON.stringify(context.accountRef) !== JSON.stringify(request.accountRef)) fail('KIRO_ACCOUNT_SCOPE')
  if (request.kind !== 'chat' || !request.extensions?.ofmCredentialRef || typeof request.modelId !== 'string') fail('KIRO_REQUEST_UNSUPPORTED')
  const metadata = request.extensions.ofmModelMetadata ?? {}, region = apiRegion(metadata.region ?? 'us-east-1')
  // The trusted signer replaces the conversation key with an account-scoped UUID and adds its private profile.
  return { requestId: request.requestId, transport: 'sse', url: `${runtime(region)}/generateAssistantResponse`, method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/vnd.amazon.eventstream' }, body: kiroBody(request.input, request.modelId, request.sessionId ?? request.requestId, metadata), credentialRef: structuredClone(request.extensions.ofmCredentialRef), responseProtocol: 'openai-chat' }
}
const finite = value => Number.isFinite(value) && value >= 0 ? value : null
const time = value => Number.isFinite(value) && value > 0 ? value < 1e11 ? value * 1000 : value : null
export function usageSnapshot(accountRef, pages, at) {
  const windows = [], plans = [], regions = [], inactiveBonuses = new Set()
  for (const { region, data } of pages) {
    regions.push(region)
    if (typeof data?.subscriptionInfo?.subscriptionTitle === 'string') plans.push(data.subscriptionInfo.subscriptionTitle)
    const add = (id, value, usedKey, limitKey, resetsAt) => { const used = finite(value?.[usedKey]), limit = finite(value?.[limitKey]), known = used !== null && limit !== null; windows.push({ id: `${region}-${id}`, state: known ? 'known' : 'unknown', unit: 'credits', used: known ? used : null, limit: known ? limit : null, remaining: known ? Math.max(0, limit - used) : null, resetsAt: time(resetsAt) }) }
    for (const [index, row] of (data?.usageBreakdownList ?? []).entries()) {
      add(`plan-${index}`, row, 'currentUsageWithPrecision', 'usageLimitWithPrecision', row.nextDateReset ?? data.nextDateReset)
      if (row.freeTrialInfo?.freeTrialStatus === 'ACTIVE') add(`trial-${index}`, row.freeTrialInfo, 'currentUsageWithPrecision', 'usageLimitWithPrecision', row.freeTrialInfo.freeTrialExpiry)
      for (const [bonusIndex, bonus] of (row.bonuses ?? []).entries()) if (['ACTIVE', 'EXHAUSTED'].includes(bonus.status) && (!time(bonus.expiresAt) || time(bonus.expiresAt) > at)) { add(`bonus-${index}-${bonusIndex}`, bonus, 'currentUsage', 'usageLimit', bonus.expiresAt); if (bonus.status !== 'ACTIVE') inactiveBonuses.add(`${region}-bonus-${index}-${bonusIndex}`) }
      if ((data.overageConfiguration?.overageEnabled === true || String(data.overageConfiguration?.overageStatus).toUpperCase() === 'ENABLED') && (row.overageCapWithPrecision > 0 || row.overageCap > 0)) add(`overage-${index}`, { used: row.currentOveragesWithPrecision ?? row.currentOverages ?? (finite(row.currentUsageWithPrecision) !== null && finite(row.usageLimitWithPrecision) !== null ? Math.max(0, row.currentUsageWithPrecision - row.usageLimitWithPrecision) : null), limit: row.overageCapWithPrecision ?? row.overageCap }, 'used', 'limit', row.nextDateReset ?? data.nextDateReset)
    }
  }
  const known = windows.length > 0 && windows.every(window => window.state === 'known')
  return { accountRef: structuredClone(accountRef), fetchedAt: at, state: known ? 'known' : 'unknown', windows, plan: [...new Set(plans)].join(' / ') || null, credits: known ? windows.filter(window => !inactiveBonuses.has(window.id)).reduce((sum, window) => sum + window.remaining, 0) : null, calls: null, extensions: { regions } }
}
