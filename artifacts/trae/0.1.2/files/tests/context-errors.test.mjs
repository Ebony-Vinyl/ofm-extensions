import test from 'node:test'
import assert from 'node:assert/strict'
import { assertUpstream, parseModels, prepare, selectOrigins } from '../protocol.mjs'
import { createTraeHostServices } from '../host.mjs'
import { transformSoloStream } from '../stream.mjs'
import { assertContract } from '../../../sdk/index.mjs'
import { adapters } from './host-adapters.mjs'

const accountRef = { packageId: 'trae', providerId: 'trae-cn', accountId: 'offline-account' }
const credentialRef = { id: 'offline-credential', revision: 1 }
const origins = selectOrigins(accountRef.providerId)
const model = { config_name: 'offline-model', display_config: { max_mode: true }, context_window_tokens: { dev: 200000, max: 1000000 }, model_detail_list: [{ model_name: 'offline-model__dev', max_tokens: 64000 }] }
const catalog = entry => ({ code: 0, data: { function_configs: [{ function: 'solo_coder', config_info_list: [entry] }] } })
const listed = (entry = model, traeMaxContext = false) => parseModels(catalog(entry), accountRef, origins, 1000, { traeMaxContext })[0]
function plan(entry, preference, input = {}) {
  return prepare({ requestId: 'offline-request', modelId: entry.id, accountRef, kind: 'chat', input: { messages: [{ role: 'user', content: 'offline' }], ...input }, extensions: { ofmCredentialRef: credentialRef, ofmModelMetadata: entry.extensions, ...(preference === undefined ? {} : { traeMaxContext: preference }) } })
}
async function output(value, event = 'error') {
  const bytes = async function* () { yield new TextEncoder().encode(`event: ${event}\ndata: ${JSON.stringify(value)}\n\n`) }
  for await (const chunk of transformSoloStream(bytes(), { adapters })) assert.ok(chunk)
}

test('host SSE adapter preserves split BOM, CR frames, strict UTF8 and terminal boundaries', async () => {
  const convert = async value => {
    const bytes = async function* () { for (const byte of value) yield Uint8Array.of(byte) }
    let result = ''
    for await (const chunk of transformSoloStream(bytes(), { adapters })) result += new TextDecoder().decode(chunk)
    return result
  }
  const encoder = new TextEncoder()
  const converted = await convert(encoder.encode('\uFEFFevent: output\rdata: {"response":"离线"}\r\revent: done\rdata: {}\r\r'))
  assert.match(converted, /离线/)
  assert.match(converted, /\[DONE\]/)
  await assert.rejects(convert(encoder.encode('event: done\ndata: {}')), { code: 'TRAE_STREAM_TRUNCATED' })
  const invalid = [...encoder.encode('event: output\ndata: {"response":"'), 255, ...encoder.encode('"}\n\n')]
  await assert.rejects(convert(invalid), { code: 'TRAE_INVALID_FRAME' })
})

test('live 200K/1M declarations and the selected route agree with explicit Max preference', () => {
  const dev = listed(), max = listed(model, true)
  for (const entry of [dev, max]) {
    assertContract('ModelDescriptor', entry)
    assert.deepEqual(entry.extensions.contextWindowTokens, { dev: 200000, max: 1000000 })
    assert.equal(entry.extensions.maxMode, true)
    assert.equal(entry.extensions.maxContextWindow, 1000000)
  }
  assert.equal(dev.contextWindow, 200000)
  assert.equal(dev.extensions.effectiveMaxMode, false)
  assert.equal(max.contextWindow, 1000000)
  assert.equal(max.extensions.effectiveMaxMode, true)
  assert.equal(max.maxOutput, 32000)
  const ordinary = plan(dev, false), expanded = plan(max, true)
  assertContract('PreparedRequest', expanded)
  assert.equal(ordinary.body.model_selection_strategy, undefined)
  assert.equal(ordinary.body.context_window_size, undefined)
  assert.deepEqual(expanded.body.model_auto_selection, { strategy: 'max', fallback_to_advance_model: null, entitlement_id: null })
  assert.equal(expanded.body.model_selection_strategy, 'max')
  assert.equal(expanded.body.mode_type, 1)
  assert.equal(expanded.body.context_window_size, max.contextWindow)
  assert.equal(expanded.body.max_tokens, 32000)
  assert.equal(expanded.body.prompt_max_tokens, 968000)
  assert.equal(plan(max, true, { max_completion_tokens: 8000 }).body.prompt_max_tokens, 992000)
  assert.equal(plan(dev, undefined, { trae_max_context: true }).body.context_window_size, 1000000)
  assert.equal(plan(max, false, { trae_max_context: true }).body.context_window_size, undefined)
  assert.equal(plan(max, undefined).body.context_window_size, undefined)
  assert.equal(plan(max, 'true').body.context_window_size, undefined)
})

test('Max requires remote permission and a valid declared window; missing data never becomes 1M', () => {
  for (const entry of [
    { ...model, display_config: {} },
    { ...model, display_config: { max_mode: false } },
    { ...model, display_config: { max_mode: 'true' } },
    { ...model, context_window_tokens: { dev: 200000 } },
    ...[0, -1, 'unavailable', 1000000.5].map(max => ({ ...model, context_window_tokens: { dev: 200000, max } })),
  ]) {
    const descriptor = listed(entry, true)
    assert.equal(descriptor.contextWindow, 200000)
    assert.equal(descriptor.extensions.effectiveMaxMode, false)
    assert.equal(plan(descriptor, true).body.model_selection_strategy, undefined)
  }
  const maxOnly = listed({ ...model, context_window_tokens: { max: 750000 } }, true)
  assert.deepEqual(maxOnly.extensions.contextWindowTokens, { dev: null, max: 750000 })
  assert.equal(maxOnly.contextWindow, 750000)
  assert.equal(plan(maxOnly, true).body.context_window_size, 750000)
  assert.equal(plan(maxOnly, false).body.context_window_size, undefined)
  assert.equal(listed({ ...model, context_window_tokens: undefined }, true).contextWindow, null)
  const remoteLarger = listed({ ...model, context_window_tokens: { dev: 200000, max: 2000000 } }, true)
  assert.equal(remoteLarger.extensions.contextWindowTokens.max, 2000000)
  assert.equal(remoteLarger.contextWindow, 1000000)
  assert.equal(plan(remoteLarger, true).body.context_window_size, remoteLarger.contextWindow)
})

test('host caches catalogs by the requested Max preference and fails closed on upstream rejection', async t => {
  let rejected = false, requests = 0
  const host = createTraeHostServices({ clock: () => 1000, authPorts: { async withCredential(_ref, operation) { return operation({ credential: { secrets: { providerId: 'trae-cn' } } }) } } })
  t.after(() => host.close())
  const context = { accountRef, providerId: 'trae-cn', credentialRef, expectedRevision: 1, artifactDigest: 'a'.repeat(64), transport: { async requestJson() { requests++; return rejected ? { code: 401, message: 'fixture-secret quota 4008' } : catalog(model) } } }
  const list = (traeMaxContext, refresh = false) => host.services.read.methods[refresh ? 'models.refresh' : 'models.list']({ accountRef, extensions: { traeMaxContext } }, context)
  assert.equal((await list(false))[0].contextWindow, 200000)
  assert.equal((await list(true))[0].contextWindow, 1000000)
  assert.equal((await list(false))[0].contextWindow, 200000)
  assert.equal(requests, 2)
  rejected = true
  await assert.rejects(list(true, true), { code: 'TRAE_AUTH_EXPIRED' })
  assert.equal(requests, 3)
})

test('Max metadata is preserved when the declaring channel is not the selected display entry', () => {
  const entry = (channel, patch) => ({ function: channel, config_info_list: [{ ...model, ...patch }] })
  const catalog = {
    code: 0,
    data: {
      function_configs: [
        entry('solo_work_lite', {
          display_config: { display_name: 'cross-channel', max_mode: false },
          context_window_tokens: { dev: 116000 },
        }),
        entry('solo_agent', {
          display_config: { display_name: 'cross-channel', max_mode: true },
          context_window_tokens: { dev: 200000, max: 1000000 },
        }),
      ],
    },
  }
  const ordinary = parseModels(catalog, accountRef, origins, 1000, { traeMaxContext: false })[0]
  const expanded = parseModels(catalog, accountRef, origins, 1000, { traeMaxContext: true })[0]
  assert.equal(ordinary.contextWindow, 200000)
  assert.equal(ordinary.extensions.maxMode, true)
  assert.deepEqual(ordinary.extensions.contextWindowTokens, { dev: 200000, max: 1000000 })
  assert.equal(expanded.contextWindow, 1000000)
  assert.equal(expanded.extensions.effectiveMaxMode, true)
  assert.equal(ordinary.extensions.functionName, 'solo_agent')
  const prepared = plan(expanded, true)
  assert.equal(prepared.body.function, 'solo_agent')
  assert.equal(prepared.body.context_window_size, 1000000)
  assert.equal(prepared.body.model_selection_strategy, 'max')
})

test('all callable channels are parsed and hidden entries are filtered for every region', () => {
  const catalog = {
    code: 0,
    data: {
      function_configs: [
        {
          function: 'solo_agent_remote',
          config_info_list: [
            { config_name: 'remote-only', display_config: { display_name: 'Remote' }, context_window_tokens: { dev: 200000, max: 1000000 }, display_config: { display_name: 'Remote', max_mode: true } },
            { config_name: 'hidden', is_invisible_to_user: true, context_window_tokens: { dev: 200000 } },
            { config_name: 'disabled', config_switch: false, context_window_tokens: { dev: 200000 } },
          ],
        },
      ],
    },
  }
  const cn = parseModels(catalog, accountRef, origins, 1000, { traeMaxContext: true })
  assert.deepEqual(cn.map(row => row.id), ['remote-only'])
  assert.equal(cn[0].extensions.functionName, 'solo_agent_remote')
  assert.equal(cn[0].contextWindow, 1000000)
})

const failures = [[401, 'TRAE_AUTH_EXPIRED'], [1005, 'TRAE_QUOTA_1005'], [4008, 'TRAE_QUOTA_4008'], [4011, 'TRAE_RATE_LIMIT_4011'], [4001, 'TRAE_UPSTREAM_4001']]
for (const [upstreamCode, code] of failures) test(`HTTP, JSON and SOLO preserve ${upstreamCode} without exposing response secrets`, async t => {
  const host = createTraeHostServices()
  t.after(() => host.close())
  for (const value of [upstreamCode, String(upstreamCode)]) {
    const diagnostic = { code: value, message: 'fixture-secret Cloud-IDE-JWT fixture-token quota 4008' }
    const check = error => {
      assert.equal(error.code, code)
      assert.equal(error.details.upstreamCode, value)
      assert.equal(error.retryable, upstreamCode === 4011)
      assert.ok(error.message.length > 10)
      assert.doesNotMatch(JSON.stringify(error), /fixture-secret|fixture-token|Cloud-IDE-JWT/)
      return true
    }
    for (const body of [diagnostic, JSON.stringify(diagnostic), { error: diagnostic }, { ResponseMetadata: { Error: { Code: value, Message: diagnostic.message } } }]) {
      const result = host.onHttpFailure({ status: upstreamCode === 401 ? 401 : 403, diagnostic: body })
      assertContract('ContractError', result)
      check(result)
      assert.throws(() => assertUpstream(body), check)
      if (typeof body !== 'string') await assert.rejects(output(body), check)
    }
    await assert.rejects(output({ code: value }, 'output'), check)
  }
})

test('HTTP status 401 takes precedence over untrusted quota text and unknown codes stay private', () => {
  const host = createTraeHostServices()
  try {
    assert.equal(host.onHttpFailure({ status: 401, diagnostic: { code: 4008, message: 'quota' } }).code, 'TRAE_AUTH_EXPIRED')
    assert.equal(host.onHttpFailure({ status: 429, diagnostic: 'busy' }).code, 'TRAE_RATE_LIMIT')
    const unknown = host.onHttpFailure({ status: 503, diagnostic: { code: 'fixture-secret', message: 'fixture-token' } })
    assert.equal(unknown.code, 'TRAE_UPSTREAM')
    assert.equal(unknown.retryable, true)
    assert.doesNotMatch(JSON.stringify(unknown), /fixture-secret|fixture-token/)
  } finally { host.close() }
})

test('1214 reasoning-only terminal streams are rejected without rejecting text, tools or truncation', async () => {
  const stream = frames => (async function* () { yield new TextEncoder().encode(frames) })()
  const collect = async (value, model) => {
    const chunks = []
    for await (const chunk of transformSoloStream(stream(value), { adapters, model })) chunks.push(new TextDecoder().decode(chunk))
    return chunks.join('')
  }
  const onlyReasoning = 'event: output\ndata: {"reasoning_content":"thinking"}\n\nevent: done\ndata: {"finish_reason":"stop"}\n\n'
  await assert.rejects(collect(onlyReasoning, 'deepseek-v4.1-flash-1214'), { code: 'TRAE_REASONING_ONLY' })
  assert.match(await collect(onlyReasoning, 'deepseek-v4.1-flash'), /reasoning_content/)
  const withText = 'event: output\ndata: {"reasoning_content":"thinking","response":"answer"}\n\nevent: done\ndata: {"finish_reason":"stop"}\n\n'
  assert.match(await collect(withText, 'deepseek-v4.1-flash-1214'), /answer/)
  const withTool = 'event: output\ndata: {"reasoning_content":"thinking","tool_calls":[{"index":0,"id":"call-1","function":{"name":"lookup","arguments":"{}"}}]}\n\nevent: done\ndata: {"finish_reason":"stop"}\n\n'
  assert.match(await collect(withTool, 'deepseek-v4.1-flash-1214'), /lookup/)
  const truncated = 'event: output\ndata: {"reasoning_content":"thinking"}\n\nevent: done\ndata: {"finish_reason":"length"}\n\n'
  assert.match(await collect(truncated, 'deepseek-v4.1-flash-1214'), /length/)
})

test('Max output uses the Max detail and falls back to the Dev declaration', () => {
  const entry = {
    config_name: 'output-model',
    display_config: { max_mode: true },
    context_window_tokens: { dev: 200000, max: 1000000 },
    model_detail_list: [
      { model_name: 'output-model__dev', max_tokens: 16000 },
      { model_name: 'output-model__max', max_tokens: 64000 },
    ],
  }
  const dev = listed(entry, false), max = listed(entry, true)
  assert.equal(dev.maxOutput, 16000)
  assert.equal(dev.extensions.maxOutput, 16000)
  assert.equal(max.maxOutput, 32000)
  assert.equal(max.extensions.maxOutput, 32000)
  assert.equal(plan(max, true, { max_completion_tokens: 48000 }).body.max_tokens, 32000)
  assert.equal(plan(dev, false, { max_completion_tokens: 48000 }).body.max_tokens, 16000)
  const declaredSmall = listed({
    ...entry,
    model_detail_list: [
      { model_name: 'output-model__dev', max_tokens: 8000 },
      { model_name: 'output-model__max', max_tokens: 16000 },
    ],
  }, true)
  assert.equal(declaredSmall.maxOutput, 16000)
  assert.equal(plan(declaredSmall, true, { max_completion_tokens: 48000 }).body.max_tokens, 16000)
})
