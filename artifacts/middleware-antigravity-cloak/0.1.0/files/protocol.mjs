export const ID = 'middleware-antigravity-cloak'
export const VERSION = '0.1.0'
export const HOOKS = Object.freeze([Object.freeze({ id: 'cloak', event: 'messages', priority: 0, errorPolicy: 'fail-closed', cancellable: false })])
export const CREDENTIAL_BINDINGS = Object.freeze([])
export const fail = code => { throw Object.assign(new Error(code), { code }) }
export const record = value => value !== null && typeof value === 'object' && !Array.isArray(value)
export const checkAbort = signal => { if (signal?.aborted) fail('CANCELLED') }
export const descriptor = () => ({ id: ID, version: VERSION, kind: 'enhancement', enhancements: HOOKS.map(row => ({ ...row })), models: [] })
export const models = () => []
export const usage = () => ({ state: 'unknown', used: null, available: false, inputTokens: null, outputTokens: null, totalTokens: null })
const denied = new Set(['__proto__', 'prototype', 'constructor'])
const transport = new Set(['url', 'baseURL', 'baseUrl', 'headers', 'apiKey', 'authorization', 'accessToken', 'secretKey'])

export function validatePayload(value) {
  if (!record(value) || Object.keys(value).some(key => transport.has(key))) fail('CLOAK_INPUT_INVALID')
  let nodes = 0
  const visit = (item, depth) => {
    if (++nodes > 100000 || depth > 48) fail('CLOAK_INPUT_INVALID')
    if (item === null || ['string', 'boolean'].includes(typeof item) || typeof item === 'number' && Number.isFinite(item)) return
    if (typeof item !== 'object') fail('CLOAK_INPUT_INVALID')
    for (const key of Object.keys(item)) { if (denied.has(key)) fail('CLOAK_INPUT_INVALID'); visit(item[key], depth + 1) }
  }
  visit(value, 0)
  if (new TextEncoder().encode(JSON.stringify(value)).length > 2097152) fail('CLOAK_INPUT_TOO_LARGE')
}

function setting(value, fallback) {
  if (value === undefined) return fallback
  if (typeof value !== 'string') return value
  try { return JSON.parse(value) } catch { fail('CLOAK_CONFIG_INVALID') }
}
export function normalizeOptions(input = {}) {
  const invalid = () => fail('CLOAK_CONFIG_INVALID')
  if (!record(input) || Object.keys(input).some(key => !['off', 'accounts', 'saidAs', 'extraWords'].includes(key))) invalid()
  const off = input.off ?? false, accounts = setting(input.accounts, ['antigravity']), saidAs = setting(input.saidAs, {}), extraWords = setting(input.extraWords, [])
  if (typeof off !== 'boolean' || !Array.isArray(accounts) || !accounts.length || accounts.length > 32 || accounts.some(value => typeof value !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(value))) invalid()
  const phrase = value => typeof value === 'string' && value.trim().length >= 2 && value.length <= 160
  if (!record(saidAs) || Object.keys(saidAs).length > 32 || Object.entries(saidAs).some(([key, value]) => denied.has(key) || !phrase(key) || typeof value !== 'string' || value.length > 1000)) invalid()
  if (!Array.isArray(extraWords) || extraWords.length > 32 || !extraWords.every(phrase)) invalid()
  return Object.freeze({ off, accounts: Object.freeze([...accounts]), saidAs: Object.freeze({ ...saidAs }), extraWords: Object.freeze([...extraWords]) })
}

const hidden = '[\\u00ad\\u180e\\u200b-\\u200f\\u2060-\\u2064\\ufeff]'
const stripHidden = new RegExp(hidden, 'g')
function literalPattern(phrase, billing = false) {
  const escape = character => character.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const pattern = phrase.split(' ').map(word => [...word].map(escape).join(hidden + '*')).join(hidden + '*\\s+' + hidden + '*')
  return new RegExp(pattern + (billing ? '[^\\n]*\\n?' : ''), 'gi')
}
const builtins = [
  ['x-anthropic-billing-header:', () => '', false, true],
  ["built on Anthropic's Claude Agent SDK", value => value.replace(/^(built\s+on\s+)anthropic's(\s+)(claude\s+agent\s+sdk)$/i, '$1the$2$3 by Anthropic')],
  ['You are Codex, an agent based on GPT-5', value => value.replace(/based(\s+)on/i, 'built$1on'), true],
  ['You are Codex, a coding agent based on GPT-5', value => value.replace(/based(\s+)on/i, 'built$1on'), true],
  ['RFC 2119 keywords: MUST, REQUIRED, SHOULD, RECOMMENDED, MAY, OPTIONAL.', value => value.replace(/keywords/i, 'key words')],
  ['You are Hermes Agent', value => value.replace(/^(you)\s+are/i, "$1're")],
  ['an intelligent AI assistant created by Nous Research', value => value.replace(/created(\s+)by/i, 'built$1by')],
  ['You are OpenCode', value => value.replace(/^(you)\s+are/i, "$1're")],
  ['You are a coding agent running in the Codex CLI', value => value.replace(/^(you)\s+are/i, "$1're")],
  ['a coding assistant running inside pi', value => value.replace(/inside/i, 'within')],
]
function textRewriter(options, userOnly = false) {
  const rules = builtins.filter(row => !userOnly || row[2]).map(([phrase, replace, , billing]) => [literalPattern(phrase, billing), replace])
  if (!userOnly) {
    for (const [phrase, replacement] of Object.entries(options.saidAs)) rules.push([literalPattern(phrase), () => replacement])
    for (const phrase of options.extraWords) rules.push([literalPattern(phrase), value => value.replace(/[A-Za-z0-9]{3,}/g, word => word[0] + '\u200b' + word[1] + '\u200b' + word.slice(2))])
  }
  return text => rules.reduce((current, [pattern, replace]) => current.replace(pattern, match => replace(match.replace(stripHidden, ''))), text)
}

function rewriteContent(value, rewrite, omitEmpty = false) {
  if (typeof value === 'string') return rewrite(value)
  if (!Array.isArray(value)) fail('CLOAK_INPUT_INVALID')
  return value.flatMap(part => {
    if (!record(part) || typeof part.text !== 'string' || part.thought || part.type !== undefined && !['text', 'input_text'].includes(part.type)) return [part]
    const text = rewrite(part.text)
    return omitEmpty && part.text && !text ? [] : [{ ...part, text }]
  })
}
function rewriteMessages(rows, system, user) {
  if (!Array.isArray(rows)) fail('CLOAK_INPUT_INVALID')
  return rows.flatMap(row => {
    if (!record(row) || row.type !== undefined && row.type !== 'message' || !['system', 'developer', 'user'].includes(row.role)) return [row]
    const privileged = row.role !== 'user', content = rewriteContent(row.content, privileged ? system : user, privileged)
    if (privileged && (typeof row.content === 'string' ? row.content.length : row.content.length) && (typeof content === 'string' ? !content : content.length === 0)) return []
    return [{ ...row, content }]
  })
}
export function prepareRequest(body, configuration = {}, context = {}) {
  checkAbort(context.signal); checkScope(body, context); validatePayload(body)
  const options = normalizeOptions(configuration)
  const protocol = context.protocol === 'messages' ? 'anthropic' : context.protocol === 'openai-chat' ? 'chat' : context.protocol
  if (options.off || context.hostDerived !== true || context.phase !== 'provider' || !options.accounts.includes(context.provider?.account) || !['chat', 'anthropic', 'responses', 'gemini'].includes(protocol)) return body
  const next = structuredClone(body), system = textRewriter(options), user = textRewriter(options, true)
  if (protocol === 'chat') next.messages = rewriteMessages(next.messages, system, user)
  else if (protocol === 'anthropic') {
    if (next.system !== undefined) next.system = rewriteContent(next.system, system, true)
    if (next.messages !== undefined) next.messages = rewriteMessages(next.messages, value => value, user)
  } else if (protocol === 'responses') {
    if (next.instructions !== undefined) { if (typeof next.instructions !== 'string') fail('CLOAK_INPUT_INVALID'); next.instructions = system(next.instructions) }
    if (typeof next.input === 'string') next.input = user(next.input)
    else if (next.input !== undefined) next.input = rewriteMessages(next.input, system, user)
  } else {
    for (const key of ['systemInstruction', 'system_instruction']) if (next[key] !== undefined) {
      if (!record(next[key])) fail('CLOAK_INPUT_INVALID')
      next[key].parts = rewriteContent(next[key].parts, system, true)
    }
    if (next.contents !== undefined) {
      if (!Array.isArray(next.contents)) fail('CLOAK_INPUT_INVALID')
      next.contents = next.contents.map(row => record(row) && row.role === 'user' ? { ...row, parts: rewriteContent(row.parts, user) } : row)
    }
  }
  checkAbort(context.signal)
  return next
}

export function* responseEvents(events, { signal } = {}) {
  checkAbort(signal)
  if (!events || typeof events[Symbol.iterator] !== 'function' || typeof events === 'string') fail('CLOAK_RESPONSE_INVALID')
  let finished = false
  for (const row of events) {
    checkAbort(signal)
    if (finished) fail('CLOAK_RESPONSE_AFTER_FINISH')
    if (!record(row) || typeof row.type !== 'string') fail('CLOAK_RESPONSE_INVALID')
    if (row.type === 'error') { yield structuredClone(row); return }
    if (row.type === 'finish') finished = true
    yield structuredClone(row)
  }
  checkAbort(signal)
  if (!finished) fail('CLOAK_RESPONSE_EOF')
}

export function createAntigravityCloakHandlers(configuration = {}) {
  const options = normalizeOptions(configuration)
  return Object.freeze({ cloak: Object.freeze({ event: 'messages', async handle(event, context = {}) {
    checkAbort(context.signal)
    if (!record(event) || event.type !== 'messages') fail('CLOAK_EVENT_INVALID')
    checkScope(event, context); validatePayload(event.payload)
    const payload = event.payload, key = record(payload.request) ? 'request' : record(payload.body) ? 'body' : null
    const body = prepareRequest(key ? payload[key] : payload, options, context)
    return { payload: key ? { ...payload, [key]: body } : body }
  } }) })
}

export function checkScope(input, context = {}) {
  for (const ref of [input?.accountRef, input?.payload?.accountRef]) {
    if (ref === undefined) continue
    const admitted = context.accountRef
    if (!record(ref) || !record(admitted) || ['packageId', 'providerId', 'accountId'].some(key => typeof ref[key] !== 'string' || ref[key] !== admitted[key]) || Object.keys(ref).some(key => !['packageId', 'providerId', 'accountId'].includes(key))) fail('ACCOUNT_SCOPE_MISMATCH')
  }
}
