export const PACKAGE_ID = 'middleware-system-prompt'
export const VERSION = '0.1.0'
export const hookDescriptors = Object.freeze([Object.freeze({ id: 'inject', event: 'messages', priority: 0, errorPolicy: 'fail-closed', cancellable: false })])
export const fail = code => { throw Object.assign(new Error(code), { code }) }
export const record = value => value !== null && typeof value === 'object' && !Array.isArray(value)
const deniedKeys = new Set(['__proto__', 'constructor', 'prototype'])
export function validatePayload(value) {
  if (record(value) && Object.keys(value).some(key => ['url', 'baseURL', 'baseUrl', 'headers', 'apiKey', 'authorization', 'accessToken', 'secretKey'].includes(key))) fail('SYSTEM_PROMPT_PAYLOAD_INVALID')
  let nodes = 0
  const visit = (item, depth) => {
    if (++nodes > 100000 || depth > 64) fail('SYSTEM_PROMPT_PAYLOAD_INVALID')
    if (item === null || ['string', 'boolean'].includes(typeof item) || typeof item === 'number' && Number.isFinite(item)) return
    if (typeof item !== 'object') fail('SYSTEM_PROMPT_PAYLOAD_INVALID')
    for (const key of Object.keys(item)) { if (deniedKeys.has(key)) fail('SYSTEM_PROMPT_PAYLOAD_INVALID'); visit(item[key], depth + 1) }
  }
  visit(value, 0)
  if (new TextEncoder().encode(JSON.stringify(value)).length > 2 * 1024 * 1024) fail('SYSTEM_PROMPT_PAYLOAD_TOO_LARGE')
}
export function normalizeOptions(input = {}) {
  const code = 'SYSTEM_PROMPT_OPTIONS_INVALID'
  if (!record(input) || Object.keys(input).some(key => !['system_prompt', 'override', 'position', 'agents', 'models'].includes(key))) fail(code)
  const system_prompt = input.system_prompt ?? '', override = input.override ?? false, position = input.position ?? 'append'
  if (typeof system_prompt !== 'string' || new TextEncoder().encode(system_prompt).length > 65536 || typeof override !== 'boolean' || !['append', 'prepend'].includes(position)) fail(code)
  const selectors = key => {
    let value = input[key] ?? []
    if (typeof value === 'string') { try { value = JSON.parse(value) } catch { fail(code) } }
    if (!Array.isArray(value) || value.length > 100 || value.some(item => typeof item !== 'string' || !item.trim() || item.length > 300 || /[\u0000-\u001f\u007f]/.test(item))) fail(code)
    return Object.freeze([...new Set(value)])
  }
  return Object.freeze({ system_prompt, override, position, agents: selectors('agents'), models: selectors('models') })
}
const textBlock = prompt => ({ type: 'text', text: prompt })
const empty = value => value === undefined || value === null || value === '' || Array.isArray(value) && value.length === 0
function combine(value, prompt, before) { return before ? `${prompt}\n${value}` : `${value}\n${prompt}` }
function mergeBlocks(blocks, prompt, before) { return before ? [textBlock(prompt), ...blocks] : [...blocks, textBlock(prompt)] }
export function transformRequest(body, configuration = {}, context = {}) {
  validatePayload(body)
  if (!record(body)) fail('SYSTEM_PROMPT_PAYLOAD_INVALID')
  const options = normalizeOptions(configuration), prompt = options.system_prompt
  if (!prompt || options.agents.length && !options.agents.includes(context.agent) || options.models.length && !options.models.some(prefix => String(body.model ?? context.model ?? '').startsWith(prefix))) return body
  const protocol = context.protocol === 'messages' ? 'anthropic' : context.protocol === 'openai-chat' ? 'chat' : context.protocol
  if (!['chat', 'anthropic', 'responses', 'gemini'].includes(protocol)) return body
  const next = structuredClone(body), before = options.position === 'prepend', over = options.override
  if (protocol === 'anthropic') {
    const original = body.system
    if (empty(original)) next.system = prompt
    else if (typeof original !== 'string' && !Array.isArray(original)) fail('SYSTEM_PROMPT_PAYLOAD_INVALID')
    else if (over) next.system = typeof original === 'string' ? combine(original, prompt, before) : mergeBlocks(original, prompt, before)
  } else if (protocol === 'chat') {
    if (!Array.isArray(body.messages)) fail('SYSTEM_PROMPT_PAYLOAD_INVALID')
    const first = body.messages[0]
    if (!first || !['system', 'developer'].includes(first.role)) next.messages.unshift({ role: 'system', content: prompt })
    else if (typeof first.content !== 'string' && !Array.isArray(first.content)) fail('SYSTEM_PROMPT_PAYLOAD_INVALID')
    else if (over) next.messages[0].content = typeof first.content === 'string' ? combine(first.content, prompt, before) : mergeBlocks(first.content, prompt, before)
  } else if (protocol === 'responses') {
    if (empty(body.instructions)) next.instructions = prompt
    else if (typeof body.instructions !== 'string') fail('SYSTEM_PROMPT_PAYLOAD_INVALID')
    else if (over) next.instructions = combine(body.instructions, prompt, before)
  } else {
    const key = body.system_instruction && !body.systemInstruction ? 'system_instruction' : 'systemInstruction', original = body[key]
    if (original === undefined || original === null) next[key] = { parts: [{ text: prompt }] }
    else if (!record(original) || !Array.isArray(original.parts)) fail('SYSTEM_PROMPT_PAYLOAD_INVALID')
    else if (!original.parts.length) next[key] = { ...original, parts: [{ text: prompt }] }
    else if (over) next[key].parts = before ? [{ text: prompt }, ...original.parts] : [...original.parts, { text: prompt }]
  }
  return next
}
export function createSystemPromptHandlers(configuration = {}) {
  const options = normalizeOptions(configuration)
  return Object.freeze({ inject: Object.freeze({ async handle(event, context = {}) {
    if (context.signal?.aborted) fail('CANCELLED')
    if (event?.type !== 'messages' || context.hostDerived !== true || context.phase !== 'request') return { payload: event?.payload }
    const payload = event.payload
    validatePayload(payload)
    const key = record(payload?.request) ? 'request' : record(payload?.body) ? 'body' : null
    const output = transformRequest(key ? payload[key] : payload, options, context)
    if (context.signal?.aborted) fail('CANCELLED')
    return { payload: key ? { ...payload, [key]: output } : output }
  } }) })
}
