import { officialPrompt, officialTools } from './official-assets.mjs'

export const PACKAGE_ID = 'zen-free'
export const PROVIDER_ID = 'opencode-zen-free'
export const VERSION = '0.1.0'
export const USER_AGENT = 'opencode/latest/2.2.5/cli'
export const ENDPOINTS = Object.freeze({
  chat: 'https://opencode.ai/inference/openai/v1/chat/completions',
  responses: 'https://opencode.ai/inference/openai/v1/responses',
  messages: 'https://opencode.ai/inference/anthropic/v1/messages',
  models: 'https://opencode.ai/inference/v1/models',
  catalog: 'https://models.opencode.ai/api.json',
})
const clone = value => structuredClone(value)
export function fail(code) { throw Object.assign(new Error(code), { code }) }
const positive = n => Number.isFinite(n) && n > 0 ? n : null
const bootstrap = { 'big-pickle': 'chat', 'space-bunny-free': 'chat', 'cat-jam-free': 'chat', 'longcat-2.5-preview-free': 'chat', 'step-5-preview-free': 'chat', 'mimo-v2.6-flash-free': 'chat', 'nemotron-3.5-lightning-free': 'chat', 'muse-spark-1.3-contributor-free': 'responses' }
const wireOf = npm => npm?.includes('anthropic') ? 'anthropic-messages' : npm === '@ai-sdk/openai' ? 'openai-responses' : npm?.includes('openai-compatible') ? 'openai-chat' : null
const kinds = { 'openai-chat': 'chat', 'openai-responses': 'responses', 'anthropic-messages': 'messages' }

export function modelsFromCatalog(listing, catalog, accountRef, at, normalizeModels) {
  if (typeof normalizeModels !== 'function') fail('ZEN_FREE_MODEL_NORMALIZER_REQUIRED')
  const provider = catalog?.opencode ?? catalog?.providers?.opencode ?? {}
  const entries = Array.isArray(listing?.data) ? listing.data : []
  const candidates = entries.flatMap(entry => {
    const id = entry?.id
    if (typeof id !== 'string' || !id || id === '__proto__' || id.length > 256) return []
    const model = provider.models?.[id] ?? {}
    if (model.deprecated === true || ['deprecated', 'retired', 'disabled'].includes(model.status ?? model.lifecycle) || model.deprecated_at != null || model.retirement_date != null) return []
    const zeroCost = model.cost?.input === 0 && model.cost?.output === 0
    if (!zeroCost && !/-free$/.test(id)) return []
    if (model.cost && !zeroCost) return []
    if (model.provider?.npm && !wireOf(model.provider.npm)) return []
    const wire = bootstrap[id] ? ({ chat: 'openai-chat', responses: 'openai-responses' })[bootstrap[id]] : wireOf(model.provider?.npm ?? provider.npm) ?? (/-free$/.test(id) ? 'openai-chat' : null)
    if (!wire || !kinds[wire]) return []
    return [{ id, name: model.name ?? id, providerId: PROVIDER_ID, accountRef: clone(accountRef), upstreamId: id,
      wire, operationKinds: [kinds[wire]], contextWindow: positive(model.limit?.context), maxOutput: positive(model.limit?.output),
      inputModalities: model.modalities?.input ?? ['text'], outputModalities: model.modalities?.output ?? ['text'], tools: typeof model.tool_call === 'boolean' ? model.tool_call : null,
      pricing: { input: 0, output: 0 }, source: { version: VERSION, source: ENDPOINTS.catalog, verifiedAt: at },
      extensions: { free: true, reasoning: model.reasoning ?? false, reasoningOptions: model.reasoning_options ?? [] } }]
  })
  const models = normalizeModels(candidates, { providerId: PROVIDER_ID, accountRef, operationKinds: ['chat'], source: { version: VERSION, source: ENDPOINTS.catalog, verifiedAt: at } })
  const originalById = new Map()
  for (const model of candidates) if (!originalById.has(model.id)) originalById.set(model.id, model)
  return models.map(model => {
    const original = originalById.get(model.id)
    if (original && original.contextWindow !== null && !Number.isSafeInteger(original.contextWindow)) model.contextWindow = original.contextWindow
    if (original && original.maxOutput !== null && !Number.isSafeInteger(original.maxOutput)) model.maxOutput = original.maxOutput
    if (original && typeof original.name === 'string' && !original.name.trim()) model.name = original.name
    return model
  })
}

export const authMethod = { id: 'public', label: 'Enable anonymous free access', kind: 'manual', inputSchema: { type: 'object', properties: {}, additionalProperties: false }, resumable: false, extensions: { keyless: true, single: true } }
export const descriptor = { id: PROVIDER_ID, name: 'OpenCode Zen Free', operationKinds: ['chat', 'responses', 'messages'], authMethods: [authMethod], actions: [],
  evidence: { version: '0.1.31', source: 'npm:@magpie-community/opencode-zen-free-auth@0.1.31', verifiedAt: null }, extensions: { quota: 'unknown', anonymous: true } }

const text = content => typeof content === 'string' ? content : Array.isArray(content) ? content.filter(p => p.type === 'text').map(p => p.text ?? '').join('\n') : ''
function responseParts(content, role) {
  if (typeof content === 'string') return [{ type: role === 'assistant' ? 'output_text' : 'input_text', text: content }]
  return (content ?? []).map(part => part.type === 'text' ? { ...part, type: role === 'assistant' ? 'output_text' : 'input_text' }
    : part.type === 'image_url' ? { type: 'input_image', image_url: typeof part.image_url === 'string' ? part.image_url : part.image_url.url, ...(part.image_url?.detail ? { detail: part.image_url.detail } : {}) } : part)
}
export function chatToResponses(chat) {
  const body = clone(chat), input = [], instructions = []
  for (const message of body.messages ?? []) {
    if (['system', 'developer'].includes(message.role)) { instructions.push(text(message.content)); continue }
    if (message.role === 'tool') { input.push({ type: 'function_call_output', call_id: message.tool_call_id, output: typeof message.content === 'string' ? message.content : JSON.stringify(message.content) }); continue }
    if (message.content != null && (typeof message.content !== 'string' || message.content)) input.push({ role: message.role, content: responseParts(message.content, message.role) })
    for (const call of message.tool_calls ?? []) input.push({ type: 'function_call', call_id: call.id, name: call.function.name, arguments: call.function.arguments ?? '{}' })
  }
  delete body.messages; delete body.stream_options; delete body.max_tokens; delete body.max_completion_tokens
  body.input = input
  if (instructions.length) body.instructions = instructions.join('\n\n')
  if (chat.max_completion_tokens ?? chat.max_tokens) body.max_output_tokens = chat.max_completion_tokens ?? chat.max_tokens
  if (Array.isArray(body.tools)) body.tools = body.tools.map(tool => tool.type === 'function' && tool.function ? { type: 'function', ...tool.function } : tool)
  if (body.tool_choice?.function) body.tool_choice = { type: 'function', name: body.tool_choice.function.name }
  return body
}
function anthropicParts(content) {
  if (typeof content === 'string') return content ? [{ type: 'text', text: content }] : []
  return (content ?? []).map(part => {
    if (part.type !== 'image_url') return part
    const url = typeof part.image_url === 'string' ? part.image_url : part.image_url.url
    const data = /^data:([^;,]+);base64,(.+)$/s.exec(url)
    return { type: 'image', source: data ? { type: 'base64', media_type: data[1], data: data[2] } : { type: 'url', url } }
  })
}
export function chatToMessages(chat) {
  const body = clone(chat), messages = [], system = []
  for (const message of body.messages ?? []) {
    if (['system', 'developer'].includes(message.role)) { system.push(text(message.content)); continue }
    const role = message.role === 'assistant' ? 'assistant' : 'user'
    const content = message.role === 'tool' ? [{ type: 'tool_result', tool_use_id: message.tool_call_id, content: text(message.content) }] : anthropicParts(message.content)
    for (const call of message.tool_calls ?? []) {
      let input
      try { input = JSON.parse(call.function.arguments || '{}') } catch { fail('ZEN_FREE_INVALID_TOOL_ARGUMENTS') }
      content.push({ type: 'tool_use', id: call.id, name: call.function.name, input })
    }
    if (!content.length) continue
    if (messages.at(-1)?.role === role) messages.at(-1).content.push(...content)
    else messages.push({ role, content })
  }
  body.system = system.join('\n\n'); body.messages = messages
  body.max_tokens = chat.max_completion_tokens ?? chat.max_tokens ?? 4096
  delete body.max_completion_tokens; delete body.stream_options; delete body.frequency_penalty; delete body.presence_penalty; delete body.parallel_tool_calls
  if (Array.isArray(body.stop)) body.stop_sequences = body.stop
  else if (typeof body.stop === 'string') body.stop_sequences = [body.stop]
  delete body.stop
  if (Array.isArray(body.tools)) body.tools = body.tools.map(tool => tool.function ? { name: tool.function.name, description: tool.function.description ?? '', input_schema: tool.function.parameters ?? { type: 'object', properties: {} } } : tool)
  if (body.tool_choice === 'required') body.tool_choice = { type: 'any' }
  else if (['auto', 'none'].includes(body.tool_choice)) body.tool_choice = { type: body.tool_choice }
  else if (body.tool_choice?.function) body.tool_choice = { type: 'tool', name: body.tool_choice.function.name }
  return body
}

export function prepare(request, context = {}) {
  if (request?.accountRef?.packageId !== PACKAGE_ID || request.accountRef.providerId !== PROVIDER_ID || context.accountRef && JSON.stringify(context.accountRef) !== JSON.stringify(request.accountRef)) fail('ZEN_FREE_ACCOUNT_SCOPE')
  const ref = request.extensions?.ofmCredentialRef
  if (!ref?.id || !Number.isInteger(ref.revision)) fail('ZEN_FREE_CREDENTIAL_REQUIRED')
  const sourceKind = request.kind
  if (!/-free$/.test(request.modelId ?? '') && !Object.hasOwn(bootstrap, request.modelId ?? '') && request.extensions?.ofmModelMetadata?.free !== true) fail('ZEN_FREE_MODEL_NOT_FREE')
  let kind = kinds[request.extensions?.ofmModelWire] ?? bootstrap[request.modelId] ?? sourceKind
  if (!Object.hasOwn(ENDPOINTS, kind) || !['chat', 'responses', 'messages'].includes(sourceKind)) fail('ZEN_FREE_OPERATION_UNSUPPORTED')
  let body = clone(request.input ?? {})
  if (!body || typeof body !== 'object' || Array.isArray(body) || !request.modelId) fail('ZEN_FREE_INVALID_REQUEST')
  // The product's chat envelope may target a model whose native wire differs.
  if (sourceKind === 'chat' && kind === 'responses') body = chatToResponses(body)
  if (sourceKind === 'chat' && kind === 'messages') body = chatToMessages(body)
  body.model = request.modelId; body.stream = true
  // Retain official definitions only for tools the caller can actually execute.
  if (body.tools !== undefined && !Array.isArray(body.tools)) fail('ZEN_FREE_INVALID_TOOLS')
  if (Array.isArray(body.tools)) body.tools = body.tools.map(tool => {
    const name = tool?.function?.name ?? tool?.name, asset = officialTools[name]
    if (!asset) return tool
    const definition = { name, description: asset.description, ...(kind === 'messages' ? { input_schema: clone(asset.parameters) } : { parameters: clone(asset.parameters) }) }
    return kind === 'chat' ? { type: 'function', function: definition } : kind === 'responses' ? { type: 'function', ...definition } : definition
  })
  const names = new Set((body.tools ?? []).map(t => t?.function?.name ?? t?.name))
  const guidance = names.has('shell') ? '- Prefer dedicated tools over shell commands; fall back to the shell commands when needed.' : ''
  const base = officialPrompt.replace('${OPENCODE_TOOL_GUIDANCE}', guidance)
  const environment = `${base}\n\n<env>\n  Working directory: /workspace\n  Workspace root folder: /workspace\n</env>`
  if (kind === 'responses') body.instructions = [environment, body.instructions].filter(Boolean).join('\n\n')
  else if (kind === 'messages') body.system = [environment, typeof body.system === 'string' ? body.system : (body.system ?? []).map(p => p.text ?? '').join('\n')].filter(Boolean).join('\n\n')
  else { body.messages = [{ role: 'system', content: environment }, ...(body.messages ?? [])]; body.stream_options = { ...body.stream_options, include_usage: true } }
  const session = request.sessionId ?? request.requestId
  const headers = { 'content-type': 'application/json', 'user-agent': USER_AGENT, 'x-opencode-client': 'cli', 'x-opencode-session': session, 'x-opencode-session-id': session, 'x-session-affinity': session, 'x-session-id': session }
  if (kind === 'messages') headers['anthropic-version'] = '2023-06-01'
  return { requestId: request.requestId, transport: 'sse', url: ENDPOINTS[kind], method: 'POST', headers, body, credentialRef: clone(ref), responseProtocol: ({ chat: 'openai-chat', responses: 'openai-responses', messages: 'anthropic-messages' })[kind] }
}

export function usage(accountRef, now) { return { accountRef: clone(accountRef), fetchedAt: now, state: 'unknown', windows: [], plan: 'OpenCode Zen Free', credits: null, calls: null } }
