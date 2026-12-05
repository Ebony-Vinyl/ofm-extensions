export const ID = 'tools-comfyui-link'
export const VERSION = '0.1.0'
export const RESPONSE_LIMIT = 16 * 1024 * 1024
export const RESULT_LIMIT = 31 * 1024 * 1024
export const TIMEOUT_MS = 30000

export function fail(code) { throw Object.assign(new Error(code), { code }) }
export function isRecord(value) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false
  const proto = Object.getPrototypeOf(value)
  if (proto === null) return true
  const ctor = Object.getOwnPropertyDescriptor(proto, 'constructor')
  return Object.getPrototypeOf(proto) === null && typeof ctor?.value === 'function' && ctor.value.name === 'Object'
}

// Also accepts ordinary records crossing the trusted-host / VM boundary.
export function assertSafeJson(value, ancestors = new Set(), depth = 0) {
  if (depth > 128) fail('COMFYUI_PAYLOAD_INVALID')
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return
  if (typeof value === 'number' && Number.isFinite(value)) return
  if (typeof value !== 'object' || !Array.isArray(value) && !isRecord(value) || ancestors.has(value)) fail('COMFYUI_PAYLOAD_INVALID')
  ancestors.add(value)
  const keys = Reflect.ownKeys(value)
  if (Array.isArray(value) && keys.length !== value.length + 1) fail('COMFYUI_PAYLOAD_INVALID')
  for (const key of keys) {
    if (Array.isArray(value) && key === 'length') continue
    if (typeof key !== 'string' || ['__proto__', 'constructor', 'prototype'].includes(key)) fail('COMFYUI_PAYLOAD_INVALID')
    if (Array.isArray(value) && (!/^(0|[1-9][0-9]*)$/.test(key) || Number(key) >= value.length)) fail('COMFYUI_PAYLOAD_INVALID')
    const property = Object.getOwnPropertyDescriptor(value, key)
    if (!property.enumerable || !Object.hasOwn(property, 'value')) fail('COMFYUI_PAYLOAD_INVALID')
    assertSafeJson(property.value, ancestors, depth + 1)
  }
  ancestors.delete(value)
}
const onlyKeys = (value, keys, code) => {
  if (!isRecord(value) || Object.keys(value).some(key => !keys.includes(key))) fail(code)
}
const nonempty = value => typeof value === 'string' && value.trim().length > 0
const headerValue = value => typeof value === 'string' && !/[\u0000-\u001f\u007f]/.test(value)

export function normalizeOptions(configuration = {}) {
  assertSafeJson(configuration)
  onlyKeys(configuration, ['connections'], 'COMFYUI_CONFIG_INVALID')
  const connections = configuration.connections ?? {}
  if (!isRecord(connections)) fail('COMFYUI_CONFIG_INVALID')
  for (const saved of Object.values(connections)) {
    // Keep broken entries discoverable with server:null, as in the source tool.
    if (saved === null) continue
    onlyKeys(saved, ['server', 'token_env', 'user'], 'COMFYUI_CONFIG_INVALID')
    if (saved.token_env !== undefined && (typeof saved.token_env !== 'string' || saved.token_env !== '' && !/^[A-Za-z_][A-Za-z0-9_]*$/.test(saved.token_env))) fail('COMFYUI_CONFIG_INVALID')
    if (saved.user !== undefined && !headerValue(saved.user)) fail('COMFYUI_CONFIG_INVALID')
  }
  return structuredClone(connections)
}

export function serverURL(value) {
  let url
  if (typeof value !== 'string' || /[\u0000-\u0020\u007f?#]/.test(value)) fail('COMFYUI_SERVER_INVALID')
  try { url = new URL(value) } catch { fail('COMFYUI_SERVER_INVALID') }
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash) fail('COMFYUI_SERVER_INVALID')
  return url.href.replace(/\/+$/, '')
}
export function segment(value) {
  if (typeof value !== 'string' || !value || value === '.' || value === '..' || /[/\\\u0000\r\n]/.test(value)) fail('COMFYUI_SEGMENT_INVALID')
  try { return encodeURIComponent(value) } catch { fail('COMFYUI_SEGMENT_INVALID') }
}
export function listConnections(connections) {
  return Object.entries(connections).map(([id, saved]) => {
    let server = null
    try { server = serverURL(saved?.server) } catch {}
    return { id, server }
  })
}
export function connectionFor(connections, id) {
  if (!nonempty(id) || !Object.hasOwn(connections, id)) fail('COMFYUI_CONNECTION_UNKNOWN')
  const saved = connections[id]
  return { server: serverURL(saved?.server), tokenName: saved?.token_env || '', user: saved?.user || '' }
}
export function requestHeaders(connection, token, isPost) {
  const headers = { Accept: 'application/json' }
  if (isPost) headers['Content-Type'] = 'application/json'
  if (connection.tokenName) {
    if (!nonempty(token) || !headerValue(token)) fail('COMFYUI_TOKEN_INVALID')
    headers.Authorization = `Bearer ${token}`
  }
  if (connection.user) headers['Comfy-User'] = connection.user
  return headers
}

const resources = ['connections', 'models', 'object_info', 'system_stats', 'queue']
const connectionSchema = { type: 'string', minLength: 1, description: 'Configured connection ID; keep it unchanged across submission, history and image retrieval.' }
function descriptor(id, description, properties, required, outputSchema) {
  return {
    id, name: id, description,
    inputSchema: { type: 'object', properties: { connection: connectionSchema, ...properties }, required, additionalProperties: false },
    outputSchema, permissions: ['network'], accountRequired: false, idempotent: id !== 'submit',
    source: { version: VERSION, source: 'magpie-comfyui-link 0.2.0 protocol, independently reimplemented', verifiedAt: null },
  }
}
export const TOOLS = Object.freeze([
  descriptor('resources', 'List configured connections or read live ComfyUI models, node definitions, system stats and queue.', {
    resource: { type: 'string', enum: resources }, name: { type: 'string', minLength: 1, description: 'Single model folder or node class, only for models or object_info.' },
  }, ['resource'], { anyOf: [{ type: 'array' }, { type: 'object' }] }),
  descriptor('submit', 'Submit one native ComfyUI API graph and receive prompt_id. If unconfirmed, check queue/history before retrying.', {
    prompt: { type: 'object', minProperties: 1, additionalProperties: { type: 'object', properties: { class_type: { type: 'string', minLength: 1 }, inputs: { type: 'object' } }, required: ['class_type', 'inputs'] } },
    partial_execution_targets: { type: 'array', minItems: 1, items: { type: 'string' } },
  }, ['connection', 'prompt'], { type: 'object', properties: { prompt_id: { type: 'string', minLength: 1 } }, required: ['prompt_id'] }),
  descriptor('history', 'Read history on the original connection; an empty object means that no history is available yet.', {
    prompt_id: { type: 'string', minLength: 1 },
  }, ['connection', 'prompt_id'], { type: 'object' }),
  descriptor('view', 'Return original image MIME type and base64 bytes from history image locations without resizing or conversion.', {
    filename: { type: 'string', minLength: 1 }, subfolder: { type: 'string', default: '' }, type: { type: 'string', enum: ['output', 'temp', 'input'], default: 'output' },
  }, ['connection', 'filename'], { type: 'object', properties: { mime_type: { type: 'string', pattern: '^image/' }, base64: { type: 'string' } }, required: ['mime_type', 'base64'], additionalProperties: false }),
])

export function toolPlan(toolId, input) {
  const tool = TOOLS.find(tool => tool.id === toolId)
  if (!tool) fail('COMFYUI_TOOL_UNKNOWN')
  assertSafeJson(input)
  onlyKeys(input, Object.keys(tool.inputSchema.properties), 'COMFYUI_INPUT_INVALID')
  if (input.connection !== undefined && !nonempty(input.connection)) fail('COMFYUI_INPUT_INVALID')
  if (toolId === 'resources') {
    if (!resources.includes(input.resource) || input.name !== undefined && !['models', 'object_info'].includes(input.resource)) fail('COMFYUI_INPUT_INVALID')
    if (input.resource === 'connections') return { local: true }
    return { method: 'GET', path: '/' + input.resource + (input.name === undefined ? '' : '/' + segment(input.name)) }
  }
  if (toolId === 'submit') {
    const prompt = input.prompt
    if (!isRecord(prompt) || !Object.keys(prompt).length || Object.values(prompt).some(node => !isRecord(node) || !nonempty(node.class_type) || !isRecord(node.inputs))) fail('COMFYUI_PROMPT_INVALID')
    const body = { prompt }
    if (input.partial_execution_targets !== undefined) {
      const targets = input.partial_execution_targets
      if (!Array.isArray(targets) || !targets.length || targets.some(id => typeof id !== 'string' || !Object.hasOwn(prompt, id))) fail('COMFYUI_TARGETS_INVALID')
      body.partial_execution_targets = targets
    }
    return { method: 'POST', path: '/prompt', body: JSON.stringify(body) }
  }
  if (toolId === 'history') return { method: 'GET', path: '/history/' + segment(input.prompt_id) }
  const { filename, subfolder = '', type = 'output' } = input
  if (typeof filename !== 'string' || !filename || typeof subfolder !== 'string' || !['output', 'temp', 'input'].includes(type)) fail('COMFYUI_INPUT_INVALID')
  return { method: 'GET', path: '/view?' + new URLSearchParams({ filename, subfolder, type }), image: true }
}

const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'
export function encodeBase64(bytes) {
  const blocks = []
  for (let start = 0; start < bytes.length; start += 12288) {
    let text = ''
    const end = Math.min(start + 12288, bytes.length)
    for (let i = start; i < end; i += 3) {
      const a = bytes[i], b = bytes[i + 1] ?? 0, c = bytes[i + 2] ?? 0
      text += alphabet[a >>> 2] + alphabet[(a & 3) << 4 | b >>> 4]
        + (i + 1 < bytes.length ? alphabet[(b & 15) << 2 | c >>> 6] : '=')
        + (i + 2 < bytes.length ? alphabet[c & 63] : '=')
    }
    blocks.push(text)
  }
  return blocks.join('')
}
export function utf8Size(text) { return new TextEncoder().encode(text).byteLength }
export function assertResultFits(result) {
  if (utf8Size(JSON.stringify({ result: { text: JSON.stringify(result) } })) > RESULT_LIMIT) fail('COMFYUI_RESULT_TOO_LARGE')
}
export function parsePayload(toolId, bytes, contentType = '') {
  if (toolId === 'view') {
    const mime = contentType.split(';')[0].trim()
    if (!/^image\/[A-Za-z0-9!#$&^_.+-]+$/.test(mime)) fail('COMFYUI_IMAGE_REQUIRED')
    return { mime_type: mime, base64: encodeBase64(bytes) }
  }
  let payload
  try { payload = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)) } catch { fail('COMFYUI_RESPONSE_INVALID') }
  assertSafeJson(payload)
  if (toolId === 'resources' ? !isRecord(payload) && !Array.isArray(payload) : !isRecord(payload)) fail('COMFYUI_RESPONSE_INVALID')
  if (toolId === 'submit' && !nonempty(payload.prompt_id)) fail('COMFYUI_RESPONSE_INVALID')
  return payload
}
