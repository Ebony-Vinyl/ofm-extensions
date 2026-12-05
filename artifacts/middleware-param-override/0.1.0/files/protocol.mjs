export const ID = 'middleware-param-override'
export const VERSION = '0.1.0'
export const record = value => !!value && typeof value === 'object' && !Array.isArray(value)
export const fail = code => { throw Object.assign(new Error(code), { code }) }
export const MODES = new Set(['set', 'delete', 'move', 'copy', 'prepend', 'append', 'trim_prefix', 'trim_suffix', 'ensure_prefix', 'ensure_suffix', 'trim_space', 'to_lower', 'to_upper', 'replace', 'regex_replace', 'return_error', 'prune_objects'])
const unsafe = new Set(['__proto__', 'constructor', 'prototype'])
export function boundedJson(value, limit = 2 * 1024 * 1024) {
  let count = 0
  const walk = (node, depth) => {
    if (++count > 100000 || depth > 64) fail('PARAM_JSON_TOO_COMPLEX')
    if (node === null || typeof node === 'boolean' || typeof node === 'string') return
    if (typeof node === 'number' && Number.isFinite(node)) return
    if (!node || typeof node !== 'object' || !Array.isArray(node) && Object.getPrototypeOf(node) !== Object.prototype && Object.getPrototypeOf(node) !== null) fail('PARAM_JSON_INVALID')
    for (const key of Object.keys(node)) walk(node[key], depth + 1)
  }
  walk(value, 0)
  if (Buffer.byteLength(JSON.stringify(value)) > limit) fail('PARAM_JSON_TOO_LARGE')
  return value
}
function pathOf(value) {
  if (typeof value !== 'string' || value.length > 2048 || /[\u0000-\u001f\u007f]/.test(value)) fail('PARAM_PATH_INVALID')
  const segments = []; let current = ''
  for (let index = 0; index < value.length; index++) {
    if (value[index] === '\\' && index + 1 < value.length) current += value[++index]
    else if (value[index] === '.') { segments.push(current); current = '' }
    else current += value[index]
  }
  segments.push(current)
  if (segments.length > 64 || segments.some(key => unsafe.has(key))) fail('PARAM_PATH_UNSAFE')
}
function conditionsOf(value) {
  if (value === undefined) return
  if (!record(value) && !Array.isArray(value) || Object.keys(value).length > 256) fail('PARAM_CONDITIONS_INVALID')
  for (const row of Array.isArray(value) ? value : Object.keys(value).map(path => ({ path }))) {
    if (!record(row)) fail('PARAM_CONDITIONS_INVALID')
    if (row.path !== undefined) pathOf(row.path)
  }
}
export function optionsOf(raw = {}) {
  if (!record(raw)) fail('PARAM_OPTIONS_INVALID')
  boundedJson(raw, 256 * 1024)
  if (Object.keys(raw).length > 512 || Object.keys(raw).some(key => unsafe.has(key))) fail('PARAM_OPTIONS_INVALID')
  if (raw.operations !== undefined && (!Array.isArray(raw.operations) || raw.operations.length > 256)) fail('PARAM_OPERATIONS_INVALID')
  for (const operation of raw.operations ?? []) {
    if (!record(operation)) fail('PARAM_OPERATION_INVALID')
    // Unknown/header modes retain the source's no-op behavior.
    for (const key of ['path', 'from', 'to']) if (operation[key] !== undefined && (key === 'path' || ['move', 'copy'].includes(operation.mode))) pathOf(operation[key])
    conditionsOf(operation.conditions)
    if (operation.mode === 'regex_replace') {
      if (typeof operation.from !== 'string' || operation.from.length > 2048) fail('PARAM_REGEX_INVALID')
      const match = /^\(\?([imsU]+)\)/.exec(operation.from), source = match ? operation.from.slice(match[0].length) : operation.from
      try { new RegExp(source.replace(/\(\?P</g, '(?<'), [...new Set('g' + (match?.[1] ?? '').replace(/U/g, ''))].join('')) } catch { fail('PARAM_REGEX_INVALID') }
    }
    if (operation.mode === 'prune_objects' && record(operation.value)) {
      conditionsOf(operation.value.conditions)
      if (record(operation.value.where)) conditionsOf(operation.value.where)
    }
    if (operation.mode === 'return_error' && record(operation.value)) {
      const status = operation.value.status_code ?? operation.value.status
      if (status !== undefined && (!Number.isInteger(Number(status)) || Number(status) < 400 || Number(status) > 599)) fail('PARAM_REJECTION_STATUS_INVALID')
    }
  }
  return structuredClone(raw)
}
export function contextOf(ctx = {}, body = {}) {
  const model = typeof body.model === 'string' ? body.model : typeof ctx.model === 'string' ? ctx.model : ''
  return { model, path: typeof ctx.path === 'string' ? ctx.path : '', protocol: ctx.protocol === 'messages' ? 'anthropic' : ctx.protocol, agent: ctx.agent, stream: typeof body.stream === 'boolean' ? body.stream : ctx.stream }
}
