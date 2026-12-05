import { calcError, evaluateExpression, formatNumber, convertUnits } from './arithmetic.mjs'
import { calculateDate } from './calendar.mjs'
export const PACKAGE_ID = 'tools-calc', VERSION = '0.1.0'
const object = value => value !== null && typeof value === 'object' && !Array.isArray(value)
const localId = value => typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(value)
const string = maxLength => ({ type: 'string', minLength: 1, maxLength })
const precision = { type: 'integer', minimum: 0, maximum: 1000 }
const tool = (id, description, properties, required) => ({ id, name: id, description, inputSchema: { type: 'object', properties, required, additionalProperties: false }, permissions: [], accountRequired: false, idempotent: true, source: { version: VERSION, source: '@magpie-community/tools-calc@0.1.0 protocol review; independent OFM implementation', verifiedAt: null } })
export const TOOLS = [
  tool('eval', 'Exact bounded rational arithmetic: + - * / % ^ **, parentheses, decimal/scientific/base literals, abs floor ceil round trunc min max gcd lcm fact. Maximum expression 4096 characters; rational parts 4096 digits; factorial up to 1000.', { expression: string(4096), places: precision }, ['expression']),
  tool('convert', 'Exact conversion of data, time, length, CSS pixels, mass, angle and C/F/K temperature units. Value is an arithmetic expression; radians are not exact and are not supported.', { value: string(4096), from: string(32), to: string(32), places: precision }, ['value','from','to']),
  tool('date', 'ISO/Unix/now date math with calendar month clamping, IANA zones, durations and intervals. Default UTC. Ambiguous or nonexistent local times require an explicit ISO offset.', { date: string(128), add: string(256), to: string(128), timeZone: string(128) }, []),
]
export const providerDescriptor = { id: 'calc', name: 'OFM local calculator', operationKinds: ['tool'], authMethods: [], models: [], actions: [], extensions: { execution: 'local; no account, credentials or network needed' } }
export function validateInput(toolId, input) {
  const definition = TOOLS.find(row => row.id === toolId)
  if (!definition) calcError('CALC_TOOL_UNKNOWN')
  if (!object(input)) calcError('CALC_INPUT_INVALID')
  const schema = definition.inputSchema
  for (const name of schema.required) if (!Object.hasOwn(input, name)) calcError('CALC_INPUT_INVALID')
  for (const name of Object.keys(input)) {
    const rule = Object.hasOwn(schema.properties, name) ? schema.properties[name] : null, value = input[name]
    if (!rule) calcError('CALC_INPUT_INVALID')
    if (rule.type === 'integer') { if (!Number.isInteger(value) || value < rule.minimum || value > rule.maximum) calcError('CALC_INPUT_INVALID') }
    else if (typeof value !== 'string' || !value.trim() || value.length > rule.maxLength || /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(value)) calcError('CALC_INPUT_INVALID')
  }
  return structuredClone(input)
}
export function executeTool(toolId, input, { signal, clock = () => Date.now() } = {}) {
  if (signal?.aborted) calcError('CANCELLED')
  const args = validateInput(toolId, input)
  if (toolId === 'date') return calculateDate(args, clock)
  const value = toolId === 'eval' ? evaluateExpression(args.expression) : convertUnits(args.value, args.from.trim(), args.to.trim())
  const result = formatNumber(value, args.places ?? 20)
  return toolId === 'convert' ? { ...result, unit: args.to.trim() } : result
}
export function accountScope(input = {}, context = {}, required = true) {
  const trusted = context.accountRef, requested = input.accountRef
  if (!trusted && !requested && !required) return null
  if (!object(trusted) || trusted.packageId !== PACKAGE_ID || trusted.providerId !== 'calc' || !localId(trusted.accountId) || requested && ['packageId','providerId','accountId'].some(key => requested[key] !== trusted[key])) calcError('CALC_ACCOUNT_SCOPE')
  return structuredClone(trusted)
}
export function prepareRequest(request, context = {}) {
  if (!object(request)) calcError('CALC_REQUEST_INVALID')
  accountScope(request, context)
  if (context.signal?.aborted) calcError('CANCELLED')
  if (!object(request) || !localId(request.requestId) || request.kind !== 'tool' || !object(request.input) || Object.keys(request.input).some(key => !['toolId','input'].includes(key))) calcError('CALC_REQUEST_INVALID')
  const { toolId, input } = request.input
  return { requestId: request.requestId, transport: 'local', toolId, input: validateInput(toolId, input) }
}
export function unknownUsage(input, context) {
  return { accountRef: accountScope(input, context), fetchedAt: null, state: 'unknown', windows: [{ id: 'local', state: 'unknown', unit: 'calls', used: null, limit: null, remaining: null, resetsAt: null }], plan: null, credits: null, calls: null }
}
/** Validate the package's actual local execution lifecycle, not an invented upstream stream. */
export async function* responseEvents(source, context = {}) {
  const requestId = localId(context.requestId) ? context.requestId : 'calc-result'
  let sequence = 0, terminal = false, finish, resultSeen = false
  const emit = value => ({ requestId, sequence: sequence++, ...value })
  if (context.signal?.aborted) { yield emit({ type: 'cancelled', reason: 'CANCELLED' }); return }
  yield emit({ type: 'start', payload: { transport: 'local' } })
  for await (const row of source) {
    if (context.signal?.aborted) { yield emit({ type: 'cancelled', reason: 'CANCELLED' }); return }
    if (terminal) calcError('CALC_STREAM_TERMINAL')
    if (row?.type === 'tool-result') { if (resultSeen) calcError('CALC_STREAM_TERMINAL'); resultSeen = true; yield emit({ type: row.type, payload: row.output }) }
    else if (row?.type === 'finish') { terminal = true; finish = { type: 'finish', reason: 'stop' } }
    else if (row?.type === 'error') { terminal = true; const code = typeof row.code === 'string' && /^(?:CALC_[A-Z_]+|CANCELLED)$/.test(row.code) ? row.code : 'CALC_EXECUTION_FAILED'; yield emit({ type: 'error', error: { code, message: code, stage: 'tool', retryable: false } }) }
    else calcError('CALC_STREAM_INVALID')
  }
  if (context.signal?.aborted) { yield emit({ type: 'cancelled', reason: 'CANCELLED' }); return }
  if (!terminal || finish && !resultSeen) calcError('CALC_STREAM_INCOMPLETE')
  if (finish) yield emit(finish)
}
export function executeRequest(request, context = {}) {
  const plan = prepareRequest(request, context)
  const rows = (async function* () {
    try { yield { type: 'tool-result', output: executeTool(plan.toolId, plan.input, context) }; yield { type: 'finish' } }
    catch (error) { yield { type: 'error', code: error.code } }
  })()
  return responseEvents(rows, { ...context, requestId: plan.requestId })
}
