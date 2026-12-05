export const ID = 'middleware-privacy-gate'
export const VERSION = '0.1.0'
export const HOOKS = Object.freeze([Object.freeze({ id: 'egress-gate', event: 'messages', priority: 1000, errorPolicy: 'fail-closed', cancellable: false })])
export const descriptor = () => ({ id: ID, version: VERSION, kind: 'enhancement', enhancements: HOOKS.map(row => ({ ...row })), models: [] })
export const models = () => []
export const usage = () => ({ state: 'unknown', used: null, limit: null })
export const record = value => value !== null && typeof value === 'object' && !Array.isArray(value)
export const fail = code => { throw Object.assign(new Error(code), { code, ...(code.startsWith('PRIVACY_GATE_') ? { statusCode: 403 } : {}) }) }
export const checkAbort = signal => { if (signal?.aborted) fail('CANCELLED') }
const defaults = Object.freeze({ binaryPolicy: 'fail', allowModels: [], localModels: [], localProviders: [], disabledAgents: [], protectUnknownAgent: true, allowUnknownProtocol: false, guideTools: [], blobBase64Chars: 400, blobHexChars: 400, scanChars: 200000, maxNodes: 40000, maxDepth: 40 })

export function normalizeOptions(raw = {}) {
  if (!record(raw) || Object.keys(raw).some(key => !Object.hasOwn(defaults, key))) fail('PRIVACY_GATE_OPTIONS_INVALID')
  const options = { ...defaults, ...raw }
  if (!['fail', 'guide'].includes(options.binaryPolicy)) fail('PRIVACY_GATE_OPTIONS_INVALID')
  for (const name of ['protectUnknownAgent', 'allowUnknownProtocol']) if (typeof options[name] !== 'boolean') fail('PRIVACY_GATE_OPTIONS_INVALID')
  for (const name of ['allowModels', 'localModels', 'localProviders', 'disabledAgents', 'guideTools']) {
    let list = options[name]
    if (typeof list === 'string') {
      if (list.length > 32768) fail('PRIVACY_GATE_OPTIONS_INVALID')
      try { list = JSON.parse(list) } catch { fail('PRIVACY_GATE_OPTIONS_INVALID') }
    }
    if (!Array.isArray(list) || list.length > 200 || list.some(item => typeof item !== 'string' || !item.trim() || item.length > 128 || /[\u0000-\u001f\u007f]/.test(item))) fail('PRIVACY_GATE_OPTIONS_INVALID')
    if (name === 'guideTools' && list.some(item => !/^[a-zA-Z0-9_.-]+$/.test(item))) fail('PRIVACY_GATE_OPTIONS_INVALID')
    options[name] = Object.freeze(list.map(item => item.trim()))
  }
  for (const [name, min, max] of [['blobBase64Chars', 64, 1000000], ['blobHexChars', 64, 1000000], ['scanChars', 1000, 2000000], ['maxNodes', 100, 100000], ['maxDepth', 1, 64]]) if (!Number.isInteger(options[name]) || options[name] < min || options[name] > max) fail('PRIVACY_GATE_OPTIONS_INVALID')
  return Object.freeze(options)
}

// Bounded JSON admission precedes any mutation or exemptions.
function cloneBody(input, options, signal) {
  const active = new Set()
  let nodes = 0, chars = 0
  function visit(value, depth) {
    checkAbort(signal)
    if (++nodes > options.maxNodes || depth > options.maxDepth) fail('PRIVACY_GATE_PAYLOAD_LIMIT')
    if (typeof value === 'string') { chars += value.length; if (chars > 2097152) fail('PRIVACY_GATE_PAYLOAD_LIMIT'); return }
    if (value === null || typeof value === 'boolean' || (typeof value === 'number' && Number.isFinite(value))) return
    if (typeof value !== 'object' || active.has(value)) fail('PRIVACY_GATE_PAYLOAD_INVALID')
    const proto = Object.getPrototypeOf(value)
    if (!Array.isArray(value) && proto !== null && Object.getPrototypeOf(proto) !== null) fail('PRIVACY_GATE_PAYLOAD_INVALID')
    active.add(value)
    for (const key of Object.keys(value)) {
      if (['__proto__', 'constructor', 'prototype'].includes(key)) fail('PRIVACY_GATE_PAYLOAD_INVALID')
      const property = Object.getOwnPropertyDescriptor(value, key)
      if (!property || !Object.hasOwn(property, 'value')) fail('PRIVACY_GATE_PAYLOAD_INVALID')
      chars += key.length
      if (chars > 2097152) fail('PRIVACY_GATE_PAYLOAD_LIMIT')
      visit(property.value, depth + 1)
    }
    active.delete(value)
  }
  if (!record(input)) fail('PRIVACY_GATE_PAYLOAD_INVALID')
  visit(input, 0)
  return structuredClone(input)
}
const scopeKey = value => JSON.stringify(Object.keys(value).sort().map(key => [key, value[key]]))
export function assertAccount(event, context) {
  for (const supplied of [event?.accountRef, event?.payload?.accountRef, event?.payload?.body?.accountRef, event?.payload?.request?.accountRef]) if (supplied !== undefined && (!record(supplied) || !record(context.accountRef) || scopeKey(supplied) !== scopeKey(context.accountRef))) fail('ACCOUNT_SCOPE_MISMATCH')
}

function matches(patterns, value) {
  if (typeof value !== 'string' || value.length > 256) return false
  const text = value.toLowerCase()
  return patterns.some(raw => {
    const pattern = raw.toLowerCase()
    let position = 0, offset = 0, star = -1, retry = 0
    while (offset < text.length) {
      if (pattern[position] === '?' || pattern[position] === text[offset]) { position++; offset++ }
      else if (pattern[position] === '*') { star = position++; retry = offset }
      else if (star >= 0) { position = star + 1; offset = ++retry }
      else return false
    }
    while (pattern[position] === '*') position++
    return position === pattern.length
  })
}
const binaryTypes = new Set(['image_url', 'input_image', 'image', 'file', 'input_file', 'document', 'audio', 'input_audio', 'video', 'input_video'])
const strongKeys = ['image_url', 'input_image', 'input_file', 'input_audio', 'inlineData', 'inline_data', 'fileData', 'file_data']
const declarations = new Set(['tools', 'functions', 'toolConfig', 'tool_config', 'tool_choice', 'toolChoice', 'response_format', 'responseFormat', 'json_schema', 'input_schema', 'parameters', 'responseSchema', 'generationConfig', 'generation_config'])
const partSites = new Set(['part', 'anthropic-assistant-part', 'gemini-model-part'])
const marker = '[OFM privacy gate: binary attachment withheld locally; no attachment bytes were sent. Do not claim to have seen it. Ask for local text extraction.]'

function binaryPart(node, site) {
  return binaryTypes.has(node.type) || strongKeys.some(key => Object.hasOwn(node, key)) || (partSites.has(site) && ['image', 'file', 'document', 'audio', 'video'].some(key => Object.hasOwn(node, key)))
}
function sealed(node, site, key, protocol) {
  if (site === 'anthropic-assistant-part' && protocol === 'anthropic') return node.type === 'thinking' && key === 'signature' || node.type === 'redacted_thinking' && key === 'data'
  if (site === 'responses-item' && protocol === 'responses') {
    if (node.type === 'reasoning') return ['encrypted_content', 'id'].includes(key)
    if (node.type === 'message' && node.role === 'assistant') return key === 'id'
    if (['function_call', 'function_call_output'].includes(node.type)) return ['id', 'call_id'].includes(key)
  }
  return site === 'gemini-model-part' && ['thoughtSignature', 'textSignature'].includes(key)
}
function childSite(site, key, value, protocol, role) {
  if (!Array.isArray(value)) return 'ordinary'
  if (site === 'root') {
    if (['chat', 'anthropic'].includes(protocol) && key === 'messages') return 'messages'
    if (protocol === 'responses' && key === 'input') return 'responses-input'
    if (protocol === 'gemini' && key === 'contents') return 'gemini-contents'
  }
  if (site === 'message' && key === 'content') return protocol === 'anthropic' && role === 'assistant' ? 'anthropic-assistant-parts' : 'parts'
  if (site === 'responses-item' && key === 'content') return 'parts'
  if (site === 'gemini-message' && key === 'parts') return role === 'model' ? 'gemini-model-parts' : 'parts'
  return 'ordinary'
}
const arraySites = { messages: 'message', 'responses-input': 'responses-item', 'gemini-contents': 'gemini-message', parts: 'part', 'anthropic-assistant-parts': 'anthropic-assistant-part', 'gemini-model-parts': 'gemini-model-part' }

export function transformRequest(input, rawOptions = {}, context = {}) {
  checkAbort(context.signal)
  const options = normalizeOptions(rawOptions), output = cloneBody(input, options, context.signal)
  if (Object.hasOwn(output, 'body') && Object.hasOwn(output, 'request')) fail('PRIVACY_GATE_PAYLOAD_INVALID')
  const request = record(output.body) ? output.body : record(output.request) ? output.request : output
  if (['url', 'headers', 'apiKey', 'credentialRef'].some(key => Object.hasOwn(output, key) || Object.hasOwn(request, key))) fail('PRIVACY_GATE_PAYLOAD_INVALID')
  const agent = context.hostDerived === true && typeof context.agent === 'string' ? context.agent : ''
  if (agent ? matches(options.disabledAgents, agent) : !options.protectUnknownAgent) return output
  const protocol = context.protocol
  if (!['chat', 'responses', 'anthropic', 'gemini'].includes(protocol) && !options.allowUnknownProtocol) fail('PRIVACY_GATE_PROTOCOL_DENIED')
  const model = context.hostDerived === true && typeof context.model === 'string' ? context.model : request.model
  if (options.allowModels.length && !matches(options.allowModels, model)) fail('PRIVACY_GATE_MODEL_DENIED')
  const provider = context.hostDerived === true && record(context.provider) ? context.provider : null
  const local = provider && typeof provider.model === 'string' && model === provider.id + '/' + provider.model && matches(options.localModels, model) && matches(options.localProviders, provider.id)
  let inspected = 0
  function scan(text) {
    inspected += text.length
    if (inspected > options.scanChars) fail('PRIVACY_GATE_PAYLOAD_LIMIT')
    if (/%PDF-|PK\x03\x04|data:[^\s,]*;base64,/i.test(text)) fail('PRIVACY_GATE_ENCODED_BLOB')
    for (const run of text.matchAll(/[a-fA-F0-9]+/g)) if (run[0].length >= options.blobHexChars) fail('PRIVACY_GATE_ENCODED_BLOB')
    for (const run of text.matchAll(/[a-zA-Z0-9+/_-]+={0,2}/g)) if (run[0].length >= options.blobBase64Chars) fail('PRIVACY_GATE_ENCODED_BLOB')
    const lines = text.split(/\r?\n/).map(line => line.trim()), wrapped = lines.filter(line => line.length >= 40 && /^[a-zA-Z0-9+/]+={0,2}$/.test(line))
    if (wrapped.length >= 5 && wrapped.reduce((n, line) => n + line.length, 0) >= options.blobBase64Chars) fail('PRIVACY_GATE_ENCODED_BLOB')
    const hexRows = lines.filter(line => /^(?:[a-fA-F0-9]{4,16}[: ]+)?(?:[a-fA-F0-9]{2} ){7,}/.test(line))
    if (hexRows.length >= 4 && hexRows.join('').replace(/[^a-fA-F0-9]/g, '').length >= options.blobHexChars) fail('PRIVACY_GATE_ENCODED_BLOB')
  }
  function walk(value, site = 'ordinary') {
    checkAbort(context.signal)
    if (typeof value === 'string') { scan(value); return value }
    if (value === null || typeof value !== 'object') return value
    if (Array.isArray(value)) return value.map(item => walk(item, arraySites[site] ?? 'ordinary'))
    if (binaryPart(value, site)) {
      if (local) return value
      if (options.binaryPolicy !== 'guide' || !partSites.has(site)) fail('PRIVACY_GATE_BINARY')
      const text = options.guideTools.length ? marker + ' Local tools: ' + options.guideTools.join(', ') + '.' : marker
      return protocol === 'gemini' ? { text } : { type: protocol === 'responses' ? 'input_text' : 'text', text }
    }
    for (const key of Object.keys(value)) {
      if (site === 'root' && declarations.has(key)) continue
      const child = value[key]
      if (typeof child === 'string' && sealed(value, site, key, protocol)) continue
      value[key] = walk(child, childSite(site, key, child, protocol, value.role))
    }
    return value
  }
  const transformed = walk(request, 'root')
  checkAbort(context.signal)
  if (request === output) return transformed
  if (request === output.body) output.body = transformed
  else output.request = transformed
  return output
}

export function createPrivacyGateHandlers(config = {}) {
  const options = normalizeOptions(config)
  return Object.freeze({ 'egress-gate': Object.freeze({ async handle(event, context = {}) {
    checkAbort(context.signal)
    if (!record(event) || event.type !== 'messages') fail('PRIVACY_GATE_EVENT_INVALID')
    assertAccount(event, context)
    try { return { payload: transformRequest(event.payload, options, context) } }
    catch (error) {
      if (error.code?.startsWith('PRIVACY_GATE_') && typeof context.reject === 'function') context.reject({ status: 403, message: error.code })
      throw error
    }
  } }) })
}
