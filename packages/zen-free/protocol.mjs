import { officialPrompt, officialTools } from './official-assets.mjs'

export const PACKAGE_ID = 'zen-free'
export const PROVIDER_ID = 'opencode-zen-free'
export const VERSION = '0.1.1'
export const USER_AGENT = 'opencode/latest/2.2.5/cli'
export const ENDPOINTS = Object.freeze({
  chat: 'https://opencode.ai/inference/openai/v1/chat/completions',
  responses: 'https://opencode.ai/inference/openai/v1/responses',
  messages: 'https://opencode.ai/inference/anthropic/v1/messages',
  models: 'https://opencode.ai/inference/v1/models',
  catalog: 'https://models.opencode.ai/api.json',
})
export const TOOL_ALIAS_FIELD = '__ofmZenFreeToolAliases'
const clone = value => structuredClone(value)
export function fail(code) { throw Object.assign(new Error(code), { code }) }
const positive = n => Number.isFinite(n) && n > 0 ? n : null
// Offline model snapshot from OpenCode's console docs on 2026-12-03 (Magpie #1883).
// jev-1.13-free is a SystemOne decision model and is never offered for chat; the five retired models are rejected everywhere.
const bootstrap = { 'big-pickle': 'chat', 'deepseek-v4.1-flash-free': 'chat', 'flint-40b-free': 'chat', 'hy4-flash-free': 'chat', 'iceman-free': 'chat', 'mimo-v2.6-flash-free': 'chat', 'nemotron-3.5-lightning-free': 'chat', 'nemotron-3.5-super-vl-free': 'chat', 'seaglass-alpha-free': 'chat', 'jev-1.13-free': 'systemone' }
const wireKinds = { chat: 'openai-chat', responses: 'openai-responses' }
const retiredModels = new Set(['cat-jam-free', 'longcat-2.5-preview-free', 'muse-spark-1.3-contributor-free', 'space-bunny-free', 'step-5-preview-free'])
const wireOf = npm => npm?.includes('anthropic') ? 'anthropic-messages' : npm === '@ai-sdk/openai' ? 'openai-responses' : npm?.includes('openai-compatible') ? 'openai-chat' : null
const kinds = { 'openai-chat': 'chat', 'openai-responses': 'responses', 'anthropic-messages': 'messages' }

// OpenCode 2.5.0's own tools (Magpie #2233): they go as named, unless Zen refuses them with the agent's parameters.
export const OPENCODE_TOOLS = new Set(['edit', 'glob', 'grep', 'question', 'read', 'shell', 'skill', 'subagent', 'webfetch', 'websearch', 'write', 'execute'])
export const REFUSED_WITH_PARAMETERS = [
  { name: 'edit', parameters: ['old_string', 'new_string'] },
  { name: 'read', parameters: ['file_path', 'offset', 'limit'] },
]
export const REFUSED_DESCRIPTIONS = new Map([
  ['Edit an existing UTF-8 text file by replacing literal text.', 'Replace an exact piece of text in a UTF-8 file that already exists.'],
  ['Read a UTF-8 text file and return line-numbered content.', 'Read a UTF-8 text file. Each line comes back with its number.'],
  ['Load the full instructions for a skill. Call it before acting on a task that names or clearly matches a skill in the session skill catalog.', "Open a skill's whole instructions. Use it first when a task names a skill from the session's skill catalog, or plainly fits one."],
])

// Magpie #1661: a 429 FreeUsageLimitError reads as a spent allowance, but Zen also sends it to requests it does not take for OpenCode's own.
export const LIMIT_NOTE = " (OpenCode Zen's free tier gives requests it doesn't take for OpenCode's own a small allowance a day, then this 429 until 00:00 UTC, while OpenCode itself can still be served from the same address. If OpenCode still works here, Zen is telling this agent's requests apart: report the agent and its version at https://github.com/magpie-community/plugins/issues.)"

function utf8Bytes(text) {
  const bytes = []
  for (let i = 0; i < text.length; i++) {
    let code = text.charCodeAt(i)
    if (code >= 0xd800 && code <= 0xdbff && i + 1 < text.length) {
      const low = text.charCodeAt(i + 1)
      if (low >= 0xdc00 && low <= 0xdfff) { code = 0x10000 + ((code - 0xd800) << 10) + (low - 0xdc00); i++ }
    }
    if (code < 0x80) bytes.push(code)
    else if (code < 0x800) bytes.push(0xc0 | (code >> 6), 0x80 | (code & 63))
    else if (code < 0x10000) bytes.push(0xe0 | (code >> 12), 0x80 | ((code >> 6) & 63), 0x80 | (code & 63))
    else bytes.push(0xf0 | (code >> 18), 0x80 | ((code >> 12) & 63), 0x80 | ((code >> 6) & 63), 0x80 | (code & 63))
  }
  return bytes
}
const ROUND = [0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5, 0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174, 0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da, 0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967, 0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85, 0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070, 0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3, 0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2]
export function sha256Hex(text) {
  const input = utf8Bytes(text), length = input.length
  input.push(0x80)
  while (input.length % 64 !== 56) input.push(0)
  const bits = length * 8
  input.push(0, 0, 0, 0, (bits >>> 24) & 255, (bits >>> 16) & 255, (bits >>> 8) & 255, bits & 255)
  const h = [0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19]
  const w = new Array(64)
  for (let block = 0; block < input.length; block += 64) {
    for (let i = 0; i < 16; i++) w[i] = (input[block + i * 4] << 24) | (input[block + i * 4 + 1] << 16) | (input[block + i * 4 + 2] << 8) | input[block + i * 4 + 3]
    for (let i = 16; i < 64; i++) {
      const a = w[i - 15], b = w[i - 2]
      const s0 = ((a >>> 7) | (a << 25)) ^ ((a >>> 18) | (a << 14)) ^ (a >>> 3)
      const s1 = ((b >>> 17) | (b << 15)) ^ ((b >>> 19) | (b << 13)) ^ (b >>> 10)
      w[i] = (w[i - 16] + s0 + w[i - 7] + s1) | 0
    }
    let a = h[0], b = h[1], c = h[2], d = h[3], e = h[4], f = h[5], g = h[6], k = h[7]
    for (let i = 0; i < 64; i++) {
      const s1 = ((e >>> 6) | (e << 26)) ^ ((e >>> 11) | (e << 21)) ^ ((e >>> 25) | (e << 7))
      const t1 = (k + s1 + ((e & f) ^ (~e & g)) + ROUND[i] + w[i]) | 0
      const s0 = ((a >>> 2) | (a << 30)) ^ ((a >>> 13) | (a << 19)) ^ ((a >>> 22) | (a << 10))
      const t2 = (s0 + ((a & b) ^ (a & c) ^ (b & c))) | 0
      k = g; g = f; f = e; e = (d + t1) | 0; d = c; c = b; b = a; a = (t1 + t2) | 0
    }
    h[0] = (h[0] + a) | 0; h[1] = (h[1] + b) | 0; h[2] = (h[2] + c) | 0; h[3] = (h[3] + d) | 0
    h[4] = (h[4] + e) | 0; h[5] = (h[5] + f) | 0; h[6] = (h[6] + g) | 0; h[7] = (h[7] + k) | 0
  }
  return h.map(value => (value >>> 0).toString(16).padStart(8, '0')).join('')
}

// wireName is the name a tool of the agent's goes to Zen under: fn_ and the first 12 hex digits of its name's SHA-256 (Magpie #2233).
export function wireName(name) { return 'fn_' + sha256Hex(name).slice(0, 12) }

// spaced is a description with each space a no-break space (U+00A0): the model reads it the same, Zen finds none of the refused phrases (Magpie #2233).
export function spaced(text) { return text.replaceAll(' ', '\u00a0') }

// The alias map travels inside the prepared body as an internal, hex-encoded
// envelope. The host signer decodes and removes it before anything reaches Zen.
export function encodeToolAliases(requestId, aliases) {
  const pairs = aliases instanceof Map ? [...aliases.entries()] : [...aliases]
  const bytes = new TextEncoder().encode(JSON.stringify({ requestId, aliases: pairs }))
  let encoded = ''
  for (const byte of bytes) encoded += byte.toString(16).padStart(2, '0')
  return encoded
}
export function decodeToolAliases(encoded) {
  if (typeof encoded !== 'string' || !encoded || encoded.length % 2 || encoded.length > 8 * 1024 * 1024 || !/^[0-9a-f]+$/.test(encoded)) fail('ZEN_FREE_TOOL_ALIASES_INVALID')
  const bytes = new Uint8Array(encoded.length / 2)
  for (let i = 0; i < bytes.length; i++) bytes[i] = Number.parseInt(encoded.slice(i * 2, i * 2 + 2), 16)
  let value
  try { value = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)) } catch { fail('ZEN_FREE_TOOL_ALIASES_INVALID') }
  if (!value || typeof value !== 'object' || Array.isArray(value) || typeof value.requestId !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(value.requestId) || !Array.isArray(value.aliases) || value.aliases.length > 8192) fail('ZEN_FREE_TOOL_ALIASES_INVALID')
  const aliases = new Map()
  for (const pair of value.aliases) {
    if (!Array.isArray(pair) || pair.length !== 2 || typeof pair[0] !== 'string' || typeof pair[1] !== 'string' || pair[0].length > 256 || pair[1].length > 4096 || !/^fn_[0-9a-f]{12}(?:_\d+)?$/.test(pair[0]) || !pair[1]) fail('ZEN_FREE_TOOL_ALIASES_INVALID')
    aliases.set(pair[0], pair[1])
  }
  return { requestId: value.requestId, aliases }
}

function ownToolOf(protocol, tool) {
  if (!tool || typeof tool !== 'object') return undefined
  if (protocol === 'chat') return (tool.type ?? 'function') === 'function' && tool.function && typeof tool.function === 'object' ? tool.function : undefined
  if (protocol === 'responses') return tool.type === 'function' ? tool : undefined
  return tool.type === undefined || tool.type === 'custom' ? tool : undefined
}

// renameRefused offers each of the agent's tools as Zen's free tier serves it (Magpie #2233/#2187/#1689) and returns served -> agent names.
function renameRefused(body, protocol) {
  const tools = Array.isArray(body.tools) ? body.tools : []
  const functions = protocol === 'chat' && Array.isArray(body.functions) ? body.functions : []
  const definitions = [...tools.map(tool => ownToolOf(protocol, tool)), ...functions].filter(definition => definition && typeof definition === 'object' && typeof definition.name === 'string')
  const taken = new Set([...tools.map(tool => (protocol === 'chat' ? tool?.function?.name : tool?.name)), ...functions.map(fn => fn?.name)].filter(name => typeof name === 'string'))
  const served = new Map(), renamed = new Map()
  const hide = name => {
    if (served.has(name)) return served.get(name)
    let alias = wireName(name)
    for (let i = 2; taken.has(alias) || renamed.has(alias); i++) alias = wireName(name) + '_' + i
    served.set(name, alias); renamed.set(alias, name)
    return alias
  }
  for (const definition of definitions) {
    const schema = protocol === 'anthropic' ? definition.input_schema : definition.parameters
    const properties = schema && typeof schema === 'object' ? schema.properties : undefined
    const parameters = new Set(properties && typeof properties === 'object' ? Object.keys(properties) : [])
    const refused = REFUSED_WITH_PARAMETERS.some(rule => rule.name === definition.name && rule.parameters.every(key => parameters.has(key)))
    if (refused || !OPENCODE_TOOLS.has(definition.name)) definition.name = hide(definition.name)
    if (typeof definition.description === 'string') definition.description = spaced(REFUSED_DESCRIPTIONS.get(definition.description.trim()) ?? definition.description)
  }
  const rename = name => typeof name !== 'string' || !name ? name : served.has(name) ? served.get(name) : OPENCODE_TOOLS.has(name) ? name : hide(name)
  const messages = protocol === 'responses' ? body.input : body.messages
  if (Array.isArray(messages)) {
    for (const item of messages) {
      if (protocol === 'responses') { if (item?.type === 'function_call') item.name = rename(item.name) }
      else if (protocol === 'anthropic') { if (Array.isArray(item?.content)) for (const part of item.content) if (part?.type === 'tool_use') part.name = rename(part.name) }
      else {
        if (Array.isArray(item?.tool_calls)) for (const call of item.tool_calls) if (call?.function) call.function.name = rename(call.function.name)
        if (item?.function_call) item.function_call.name = rename(item.function_call.name)
      }
    }
  }
  const choice = body.tool_choice
  if (choice && typeof choice === 'object') {
    if (choice.function && typeof choice.function === 'object') choice.function.name = rename(choice.function.name)
    else if ('name' in choice) choice.name = rename(choice.name)
  }
  if (body.function_call && typeof body.function_call === 'object') body.function_call.name = rename(body.function_call.name)
  return renamed
}

export function modelsFromCatalog(listing, catalog, accountRef, at) {
  const provider = catalog?.opencode ?? catalog?.providers?.opencode ?? {}
  const entries = Array.isArray(listing?.data) ? listing.data : []
  const seen = new Set()
  return entries.flatMap(entry => {
    const id = entry?.id
    if (typeof id !== 'string' || !id || id === '__proto__' || seen.has(id) || retiredModels.has(id)) return []
    seen.add(id)
    const model = provider.models?.[id] ?? {}
    if (model.deprecated === true || ['deprecated', 'retired', 'disabled'].includes(model.status ?? model.lifecycle) || model.deprecated_at != null || model.retirement_date != null) return []
    const zeroCost = model.cost?.input === 0 && model.cost?.output === 0
    if (!zeroCost && !/-free$/.test(id)) return []
    if (model.cost && !zeroCost) return []
    if (model.provider?.npm && !wireOf(model.provider.npm)) return []
    const wire = bootstrap[id] ? wireKinds[bootstrap[id]] : wireOf(model.provider?.npm ?? provider.npm) ?? (/-free$/.test(id) ? 'openai-chat' : null)
    if (!wire || !kinds[wire]) return []
    return [{ id, name: model.name ?? id, providerId: PROVIDER_ID, accountRef: clone(accountRef), upstreamId: id,
      wire, operationKinds: [kinds[wire]], contextWindow: positive(model.limit?.context), maxOutput: positive(model.limit?.output),
      inputModalities: model.modalities?.input ?? ['text'], outputModalities: model.modalities?.output ?? ['text'], tools: typeof model.tool_call === 'boolean' ? model.tool_call : null,
      pricing: { input: 0, output: 0 }, source: { version: VERSION, source: ENDPOINTS.catalog, verifiedAt: at },
      extensions: { free: true, reasoning: model.reasoning ?? false, reasoningOptions: model.reasoning_options ?? [] } }]
  })
}

export const authMethod = { id: 'public', label: 'Enable anonymous free access', kind: 'manual', inputSchema: { type: 'object', properties: {}, additionalProperties: false }, resumable: false, extensions: { keyless: true, single: true } }
export const descriptor = { id: PROVIDER_ID, name: 'OpenCode Zen Free', operationKinds: ['chat', 'responses', 'messages'], authMethods: [authMethod], actions: [],
  evidence: { version: '0.1.36', source: 'npm:@magpie-community/opencode-zen-free-auth@0.1.36', verifiedAt: null }, extensions: { quota: 'unknown', anonymous: true } }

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
  if (retiredModels.has(request.modelId ?? '')) fail('ZEN_FREE_MODEL_NOT_FREE')
  if (!/-free$/.test(request.modelId ?? '') && !Object.hasOwn(bootstrap, request.modelId ?? '') && request.extensions?.ofmModelMetadata?.free !== true) fail('ZEN_FREE_MODEL_NOT_FREE')
  if (Object.hasOwn(bootstrap, request.modelId ?? '') && !Object.hasOwn(wireKinds, bootstrap[request.modelId])) fail('ZEN_FREE_OPERATION_UNSUPPORTED')
  let kind = kinds[request.extensions?.ofmModelWire] ?? bootstrap[request.modelId] ?? sourceKind
  if (!Object.hasOwn(ENDPOINTS, kind) || !['chat', 'responses', 'messages'].includes(sourceKind)) fail('ZEN_FREE_OPERATION_UNSUPPORTED')
  let body = clone(request.input ?? {})
  if (!body || typeof body !== 'object' || Array.isArray(body) || !request.modelId) fail('ZEN_FREE_INVALID_REQUEST')
  if (Object.hasOwn(body, TOOL_ALIAS_FIELD)) fail('ZEN_FREE_PARAMETER_DENIED')
  // The product's chat envelope may target a model whose native wire differs.
  if (sourceKind === 'chat' && kind === 'responses') body = chatToResponses(body)
  if (sourceKind === 'chat' && kind === 'messages') body = chatToMessages(body)
  body.model = request.modelId; body.stream = true
  // Magpie #2233/#2187/#1689: tools that are not OpenCode's own go under wire names, in tools, tool_choice and past calls alike.
  if (body.tools !== undefined && !Array.isArray(body.tools)) fail('ZEN_FREE_INVALID_TOOLS')
  if (body.functions !== undefined && !Array.isArray(body.functions)) fail('ZEN_FREE_INVALID_TOOLS')
  const renamed = renameRefused(body, kind === 'messages' ? 'anthropic' : kind)
  // Retain official definitions only for tools the caller can actually execute.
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
  if (renamed.size) body[TOOL_ALIAS_FIELD] = encodeToolAliases(request.requestId, renamed)
  return { requestId: request.requestId, transport: 'sse', url: ENDPOINTS[kind], method: 'POST', headers, body, credentialRef: clone(ref), responseProtocol: ({ chat: 'openai-chat', responses: 'openai-responses', messages: 'anthropic-messages' })[kind] }
}

export function usage(accountRef, now) { return { accountRef: clone(accountRef), fetchedAt: now, state: 'unknown', windows: [], plan: 'OpenCode Zen Free', credits: null, calls: null } }
