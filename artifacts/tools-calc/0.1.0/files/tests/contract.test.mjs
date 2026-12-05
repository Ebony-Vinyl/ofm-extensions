import test, { after } from 'node:test'
import strictAssert from 'node:assert/strict'
import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { assertContract } from '../../../sdk/index.mjs'

let assertions = 0
const assert = new Proxy(strictAssert, { get(target, key) { const value = target[key]; return typeof value === 'function' ? (...args) => { assertions++; return value(...args) } : value } })
after(() => console.log(`contractAssertions ${assertions}`))
let loaded
async function subject() {
  assert.ok(existsSync(new URL('../main.mjs', import.meta.url)), 'calculator entry point must exist')
  loaded ??= Promise.all([import('../main.mjs'), import('../protocol.mjs'), import('../host.mjs')]).then(([main, protocol, host]) => ({ ...main, ...protocol, ...host }))
  return loaded
}
const manifest = () => JSON.parse(readFileSync(new URL('../ofm-plugin.json', import.meta.url), 'utf8'))
const factory = { packageId: 'tools-calc', version: '0.1.0', contract: 'ofm-native-mechanism/1' }
const accountRef = { packageId: factory.packageId, providerId: 'calc', accountId: 'local-test' }
const context = () => ({ accountRef, requestId: 'calc-test', signal: new AbortController().signal })
const request = (toolId = 'eval', input = { expression: '0.1+0.2' }) => ({ requestId: 'calc-test', kind: 'tool', accountRef, input: { toolId, input } })
const code = value => ({ code: value })
const collect = async iterable => { const out = []; for await (const item of iterable) out.push(item); return out }
async function* records(...rows) { yield* rows }

test('manifest and local provider/tool descriptors satisfy the SDK and exactly match runtime', async () => {
  const p = await subject(), m = manifest()
  assert.doesNotThrow(() => assertContract('ManifestV3', m))
  assert.equal(m.id, factory.packageId); assert.equal(m.version, factory.version); assert.equal(m.kind, 'tool')
  assert.deepEqual(m.contributes.tools, p.TOOLS); assert.deepEqual(m.contributes.providers, [p.providerDescriptor])
  assert.deepEqual(m.permissions, { network: [], secrets: [], storage: false })
  for (const row of m.contributes.tools) { assert.doesNotThrow(() => assertContract('ToolDescriptor', row)); assert.equal(row.accountRequired, false) }
  const plugin = await p.createPlugin(factory)
  assert.deepEqual(Object.keys(plugin.tools), ['eval', 'convert', 'date'])
  assert.deepEqual(await plugin.providers.calc['models.list']({}, context()), [])
  assert.deepEqual(await plugin.providers.calc['models.refresh']({}, context()), [])
})
for (const [field, value] of [['packageId', 'other'], ['version', '9.0.0'], ['contract', 'wrong']]) test(`factory rejects mismatched ${field}`, async () => {
  const p = await subject(); await assert.rejects(p.createPlugin({ ...factory, [field]: value }), code('CALC_FACTORY_SCOPE'))
})

const arithmetic = [
  ['0.1+0.2', '3/10', '0.3'], ['2^64', '18446744073709551616', '18446744073709551616'],
  ['2^3^2', '512', '512'], ['-2^2', '-4', '-4'], ['(-2)^2', '4', '4'], ['2^-3', '1/8', '0.125'],
  ['(17.5 * 3 - 2) / 7', '101/14', '7.21428571428571428571'],
  ['0xFF+0b10+0o7+1_000', '1264', '1264'], ['6.02e23/1e23', '301/50', '6.02'],
  ['.5 + 5.', '11/2', '5.5'], ['-7%3', '-1', '-1'], ['1.5%0.4', '3/10', '0.3'],
  ['abs(-2)+floor(-1.2)+ceil(-1.2)+trunc(-1.2)', '-2', '-2'],
  ['round(-2.5)+round(2.5)', '0', '0'], ['min(3,-2,8)+max(3,-2,8)', '6', '6'],
  ['gcd(1071,462)', '21', '21'], ['lcm(12,18)', '36', '36'], ['fact(20)', '2432902008176640000', '2432902008176640000'],
  ['gcd(0,0)+lcm(0,2)+fact(0)', '1', '1'], ['1e309/1e308', '10', '10'],
]
for (const [expression, exact, decimal] of arithmetic) test(`exact arithmetic: ${expression}`, async () => {
  const p = await subject(), result = p.executeTool('eval', { expression })
  assert.equal(result.exact, exact); assert.equal(result.decimal, decimal); assert.doesNotThrow(() => assertContract('JsonValue', result))
})
test('decimal rounding is explicit, half-away-from-zero and supports zero/1000 places', async () => {
  const p = await subject()
  assert.deepEqual(p.executeTool('eval', { expression: '1/3', places: 4 }), { exact: '1/3', decimal: '0.3333', rounded: 'to 4 places' })
  assert.deepEqual(p.executeTool('eval', { expression: '-1/8', places: 2 }), { exact: '-1/8', decimal: '-0.13', rounded: 'to 2 places' })
  assert.equal(p.executeTool('eval', { expression: '-1/2', places: 0 }).decimal, '-1')
  assert.equal(p.executeTool('eval', { expression: '1/3', places: 1000 }).decimal.length, 1002)
})
for (const expression of ['1/0', '0/0', '1%0', '0^-1']) test(`division by zero is rejected: ${expression}`, async () => {
  const p = await subject(); assert.throws(() => p.executeTool('eval', { expression }), code('CALC_DIVIDE_BY_ZERO'))
})
for (const expression of ['', '   ', '1+', '2 3', '(1+2', '2(3)', 'sqrt(2)', 'constructor(1)', 'min()', 'abs(1,2)', '1e', '1__2', '0xGG', 'NaN', 'Infinity', 'globalThis.constructor', '1;2', '(() => 1)()', 'gcd(1.5,2)', '2^0.5', 'fact(-1)']) test(`unsafe or invalid expression rejected: ${expression || '<empty>'}`, async () => {
  const p = await subject(); assert.throws(() => p.executeTool('eval', { expression }), error => typeof error.code === 'string' && /^CALC_/.test(error.code))
})
test('resource budgets reject oversized output, recursion, literals and factorial without floating infinity', async () => {
  const p = await subject()
  for (const expression of ['10^5000', '1e999999999', 'fact(1000000)', '2^1000000000']) assert.throws(() => p.executeTool('eval', { expression }), code('CALC_OVERFLOW'))
  assert.throws(() => p.executeTool('eval', { expression: '('.repeat(100) + '1' + ')'.repeat(100) }), code('CALC_COMPLEXITY_LIMIT'))
  assert.throws(() => p.executeTool('eval', { expression: '1'.repeat(4097) }), code('CALC_INPUT_INVALID'))
})
const conversions = [
  ['1', 'GiB', 'MB', '16777216/15625', '1073.741824'], ['8', 'bit', 'B', '1', '1'],
  ['3*1024', 'KiB', 'MiB', '3', '3'], ['1', 'in', 'cm', '127/50', '2.54'],
  ['1', 'lb', 'g', '45359237/100000', '453.59237'], ['1', 'pt', 'px', '4/3', '1.33333333333333333333'],
  ['180', 'deg', 'turn', '1/2', '0.5'], ['1', 'wk', 'h', '168', '168'],
  ['32', 'F', 'C', '0', '0'], ['100', 'C', 'F', '212', '212'], ['0', 'K', 'C', '-5463/20', '-273.15'],
]
for (const [value, from, to, exact, decimal] of conversions) test(`unit conversion ${value} ${from} to ${to}`, async () => {
  const p = await subject(), result = p.executeTool('convert', { value, from, to })
  assert.equal(result.exact, exact); assert.equal(result.decimal, decimal); assert.equal(result.unit, to)
})
test('units reject mismatched dimensions, unknown names and implicit type coercion', async () => {
  const p = await subject()
  for (const input of [{ value: '1', from: 'm', to: 's' }, { value: '1', from: 'radian', to: 'deg' }, { value: '1', from: 'constructor', to: 'm' }]) assert.throws(() => p.executeTool('convert', input), code('CALC_UNIT_INVALID'))
  assert.throws(() => p.executeTool('convert', { value: 1, from: 'm', to: 'km' }), code('CALC_INPUT_INVALID'))
})
test('date math clamps calendar months, handles leap years and produces known ISO-week vectors', async () => {
  const p = await subject()
  assert.equal(p.executeTool('date', { date: '2024-01-31', add: '1mo' }).iso, '2024-02-29T00:00:00.000Z')
  assert.equal(p.executeTool('date', { date: '2024-02-29', add: '1y' }).iso, '2025-02-28T00:00:00.000Z')
  const d = p.executeTool('date', { date: '2021-01-01' })
  assert.equal(d.weekday, 'Friday'); assert.equal(d.isoWeek, '2020-W53'); assert.equal(d.dayOfYear, 1)
  assert.equal(p.executeTool('date', { date: '0001-01-01' }).iso, '0001-01-01T00:00:00.000Z')
  assert.equal(p.executeTool('date', { date: '2026-01-01T08:00+08:00' }).iso, '2026-01-01T00:00:00.000Z')
})
test('date intervals support ISO/human durations, Unix times and injected now', async () => {
  const p = await subject()
  const result = p.executeTool('date', { date: '2024-01-01', add: 'P1DT2H', to: '2024-01-03T03:00Z' })
  assert.equal(result.iso, '2024-01-02T02:00:00.000Z'); assert.equal(result.between.hours, 25); assert.equal(result.between.calendar, '1d 1h')
  assert.equal(p.executeTool('date', { date: '2024-01-01', add: '-90m' }).iso, '2023-12-31T22:30:00.000Z')
  assert.equal(p.executeTool('date', { date: '0' }).unixMs, 0)
  assert.equal(p.executeTool('date', { date: '1704067200000' }).iso, '2024-01-01T00:00:00.000Z')
  assert.equal(p.executeTool('date', {}, { clock: () => 0 }).iso, '1970-01-01T00:00:00.000Z')
  assert.equal(p.executeTool('date', { date: '2024-03-01', to: '2024-02-01' }).between.days, -29)
})
test('IANA calendar days differ from elapsed hours at DST and invalid wall times are refused', async () => {
  const p = await subject(), zone = 'America/New_York'
  const base = { date: '2024-03-09T12:00', timeZone: zone }
  const day = p.executeTool('date', { ...base, add: '1d' }), hours = p.executeTool('date', { ...base, add: '24h' })
  assert.equal(day.iso, '2024-03-10T16:00:00.000Z'); assert.equal(hours.iso, '2024-03-10T17:00:00.000Z')
  assert.equal(day.local, '2024-03-10T12:00:00-04:00')
  assert.throws(() => p.executeTool('date', { date: '2024-03-10T02:30', timeZone: zone }), code('CALC_DATE_NONEXISTENT'))
  assert.throws(() => p.executeTool('date', { date: '2024-11-03T01:30', timeZone: zone }), code('CALC_DATE_AMBIGUOUS'))
})
for (const input of [{ date: '2023-02-29' }, { date: '2024-13-01' }, { date: '2024-01-01T24:00Z' }, { date: '2024-01-01T01:00+25:00' }, { date: 'NaN' }, { date: 'now', timeZone: 'Not/AZone' }, { date: '2024-01-01', add: '1.5mo' }, { date: '2024-01-01', add: 'P' }, { date: '2024-01-01', add: '999999999999y' }]) test(`invalid date/duration ${JSON.stringify(input)}`, async () => {
  const p = await subject(); assert.throws(() => p.executeTool('date', input), error => /^CALC_/.test(error.code))
})
test('all tools validate their exact declared schema and reject URL/header/credential injection', async () => {
  const p = await subject()
  for (const key of ['url', 'headers', 'apiKey', 'accountRef', '__proto__']) {
    const input = JSON.parse(`{"expression":"1+1","${key}":"injected"}`)
    assert.throws(() => p.executeTool('eval', input), code('CALC_INPUT_INVALID'))
  }
  for (const places of [-1, 1001, 1.5, '2', null, NaN, Infinity]) assert.throws(() => p.executeTool('eval', { expression: '1', places }), code('CALC_INPUT_INVALID'))
  assert.throws(() => p.executeTool('unknown', {}), code('CALC_TOOL_UNKNOWN'))
})
test('local prepareRequest is pure: no fabricated URL, credential or network permission', async () => {
  const p = await subject(), plan = p.prepareRequest(request(), context())
  assert.equal(plan.transport, 'local'); assert.equal(plan.toolId, 'eval'); assert.deepEqual(plan.input, { expression: '0.1+0.2' })
  assert.equal(plan.url, undefined); assert.equal(plan.credentialRef, undefined)
  assert.throws(() => p.prepareRequest({ ...request(), kind: 'chat' }, context()), code('CALC_REQUEST_INVALID'))
  const plugin = await p.createPlugin(factory)
  assert.deepEqual(plugin.providers.calc['request.prepare'](request(), context()), plan)
  assert.equal((await plugin.tools.eval.call({ input: { expression: '6*7' }, context: {} }, {})).exact, '42')
})
test('input.accountRef never overrides trusted context on prepare, usage or execution', async () => {
  const p = await subject(), other = { ...accountRef, accountId: 'another' }
  assert.throws(() => p.prepareRequest({ ...request(), accountRef: other }, context()), code('CALC_ACCOUNT_SCOPE'))
  const plugin = await p.createPlugin(factory)
  assert.throws(() => plugin.providers.calc['usage.read']({ accountRef: other }, context()), code('CALC_ACCOUNT_SCOPE'))
  assert.throws(() => p.prepareRequest(request(), {}), code('CALC_ACCOUNT_SCOPE'))
})
test('usage unknown is null, not zero, and matches the SDK', async () => {
  const p = await subject(), plugin = await p.createPlugin(factory), usage = plugin.providers.calc['usage.read']({}, context())
  assert.doesNotThrow(() => assertContract('UsageSnapshot', usage)); assert.equal(usage.state, 'unknown')
  assert.equal(usage.windows[0].used, null); assert.equal(usage.credits, null); assert.equal(usage.calls, null)
})
test('pure local host needs no external ports, reports invalid ports and closes deterministically', async () => {
  const p = await subject(), host = p.createCalcHostServices({ clock: () => 0 })
  for (const key of ['adapter', 'requestProfiles', 'credentialBindings', 'providerDescriptor', 'services', 'integrationStatus', 'close']) assert.ok(key in host)
  assert.deepEqual(host.requestProfiles, {}); assert.deepEqual(host.credentialBindings, [])
  assert.equal((await host.services.tools.call({ toolId: 'date', input: {} }, {})).unixMs, 0)
  assert.throws(() => p.createCalcHostServices({ clock: null }), code('CALC_CLOCK_PORT_INVALID'))
  await host.close(); await assert.rejects(host.services.tools.call({ toolId: 'eval', input: { expression: '1' } }, {}), code('CALC_CLOSED'))
})
test('successful provider execution yields valid result and exactly one finish', async () => {
  const p = await subject(), plugin = await p.createPlugin(factory), events = await collect(plugin.providers.calc['request.execute'](request(), context()))
  assert.deepEqual(events.map(x => x.type), ['start', 'tool-result', 'finish'])
  for (const event of events) assert.doesNotThrow(() => assertContract('ExecuteEvent', event))
  assert.equal(events[1].payload.exact, '3/10')
})
test('error paths never finish; duplicate finish and silent EOF are rejected', async () => {
  const p = await subject(), plugin = await p.createPlugin(factory)
  const failed = await collect(plugin.providers.calc['request.execute'](request('eval', { expression: '1/0' }), context()))
  assert.deepEqual(failed.map(x => x.type), ['start', 'error']); assert.equal(failed[1].error.code, 'CALC_DIVIDE_BY_ZERO')
  await assert.rejects(collect(p.responseEvents(records({ type: 'finish' }, { type: 'finish' }), context())), code('CALC_STREAM_TERMINAL'))
  await assert.rejects(collect(p.responseEvents(records(), context())), code('CALC_STREAM_INCOMPLETE'))
  const seen = []
  await assert.rejects(async () => { for await (const e of p.responseEvents(records({ type: 'error', code: 'CALC_INPUT_INVALID' }, { type: 'finish' }), context())) seen.push(e.type) }, code('CALC_STREAM_TERMINAL'))
  assert.equal(seen.includes('finish'), false)
})
test('cancellation before computation and during response parsing cannot produce success', async () => {
  const p = await subject(), controller = new AbortController(); controller.abort()
  assert.throws(() => p.executeTool('eval', { expression: '1+1' }, { signal: controller.signal }), code('CANCELLED'))
  const events = await collect(p.responseEvents(records({ type: 'finish' }), { ...context(), signal: controller.signal }))
  assert.deepEqual(events.map(x => x.type), ['cancelled'])
})
test('malformed scopes stay typed and date keywords trim surrounding whitespace', async () => {
  const p = await subject()
  assert.throws(() => p.prepareRequest(null, context()), code('CALC_REQUEST_INVALID'))
  assert.equal(p.executeTool('date', { date: ' now ' }, { clock: () => 0 }).unixMs, 0)
  const registration = p.createCalcProviderRegistration({ artifactDigest: 'b'.repeat(64) })
  assert.equal(registration.providerId, 'calc'); assert.equal(registration.packageId, 'tools-calc')
  assert.throws(() => p.createCalcProviderRegistration(), code('CALC_ARTIFACT_BINDING_REQUIRED'))
})
test('build list is the exact real file set including contract and VM regression', async () => {
  await subject()
  const root = new URL('../', import.meta.url), build = JSON.parse(readFileSync(new URL('ofm-build.json', root), 'utf8'))
  const walk = (url, prefix = '') => readdirSync(url, { withFileTypes: true }).flatMap(row => row.isDirectory() ? walk(new URL(row.name + '/', url), prefix + row.name + '/') : [prefix + row.name])
  assert.deepEqual([...build.files].sort(), walk(root).sort()); assert.ok(build.files.includes('tests/contract.test.mjs'))
})
test('actual entry graph executes in the host VM with code generation disabled', async () => {
  await subject()
  const file = fileURLToPath(new URL('./sandbox.mjs', import.meta.url))
  assert.ok(existsSync(file))
  const child = spawnSync(process.execPath, ['--experimental-vm-modules', file], { encoding: 'utf8', timeout: 20000, cwd: fileURLToPath(new URL('../', import.meta.url)), env: { ...process.env, NODE_TEST_CONTEXT: '' } })
  assert.equal(child.status, 0, child.stdout + child.stderr); assert.match(child.stdout, /CALC_VM_PASS/)
})
