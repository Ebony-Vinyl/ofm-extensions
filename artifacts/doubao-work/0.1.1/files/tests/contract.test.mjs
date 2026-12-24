import assert from 'node:assert/strict'
import test from 'node:test'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { assertContract } from '../../../sdk/index.mjs'
const root = new URL('../', import.meta.url)
const load = () => import('../protocol.mjs')
const hostModule = () => import('../host.mjs')
const ref = { packageId: 'doubao-work', providerId: 'doubao-work', accountId: 'account-a' }
const ctx = (extra = {}) => ({ packageId: ref.packageId, providerId: ref.providerId, accountRef: ref, artifactDigest: 'a'.repeat(64), expectedRevision: 1, credentialRef: { id: 'cred-a', revision: 1 }, ...extra })
const req = (input = {}, extra = {}) => ({ requestId: 'req-a', accountRef: ref, kind: 'chat', modelId: 'auto', input: { messages: [{ role: 'user', content: '你好' }], ...input }, ...extra })
const collect = async source => { const out = []; for await (const event of source) { assertContract('ExecuteEvent', event); out.push(event) }; return out }
const auth = (extra = {}) => ({ transactionId: 'login-a', nonce: 'nonce-0123456789012345', method: { id: 'desktop-login' }, input: {}, ...extra })
async function fixture(extra = {}) {
  const { createDoubaoWorkHostServices } = await hostModule()
  const calls = [], cache = new Map()
  let reads = [{ reply: true, finished: true, text: 'Hello', reasoning: 'Think', usage: '{"messages":12}' }]
  const desktop = {
    async invoke(command, input, options) {
      calls.push({ command, input: structuredClone(input), launch: options.launch })
      if (command === 'open') return { platform: 'win32', app: 'doubaowork', profileId: 'isolated-a' }
      if (command === 'state') return { signedIn: true, name: 'user-a', input: true }
      if (command === 'catalog') return { rows: [{ label: '自动', key: '9' }, { label: 'GLM 5.3', key: 'glm-key', efforts: ['低', '高', '最高'], effort: '高' }] }
      if (command === 'read') return reads.length > 1 ? reads.shift() : reads[0]
      if (command === 'quota') return { status: 200, body: { code: 0, data: {} } }
      if (command === 'own-query') return true
      if (command === 'campaign') return { status: 200, body: { code: 0, data: { chosen_type: 0, tasks: [] } } }
      return { ok: true }
    },
    async close() { calls.push({ command: 'close' }) },
    ...extra.desktop,
  }
  const state = { async read(key) { return cache.get(key) ?? null }, async write(key, value) { cache.set(key, structuredClone(value)) } }
  const host = createDoubaoWorkHostServices({ desktop, state, configuration: { pollMs: 1 }, ...extra })
  return { host, calls, cache, setReads(value) { reads = value } }
}

test('nine-file API3 source package exists', () => {
  for (const name of ['ofm-plugin.json', 'ofm-build.json', 'main.mjs', 'protocol.mjs', 'host.mjs', 'source.json', 'LICENSE', 'NOTICE.md', 'tests/contract.test.mjs']) assert.ok(fs.existsSync(new URL(name, root)), name)
})
test('manifest, exact build files, provenance and descriptor agree', async () => {
  const manifest = JSON.parse(fs.readFileSync(new URL('ofm-plugin.json', root)))
  const build = JSON.parse(fs.readFileSync(new URL('ofm-build.json', root)))
  const source = JSON.parse(fs.readFileSync(new URL('source.json', root)))
  assertContract('ManifestV3', manifest)
  assert.equal(manifest.id, ref.packageId); assert.equal(manifest.kind, 'provider'); assert.equal(manifest.version, '0.1.1')
  assert.deepEqual(build.files.sort(), manifest.files.sort()); assert.equal(build.files.length, 9)
  for (const file of build.files) assert.ok(fs.existsSync(new URL(file, root)))
  assert.deepEqual(manifest.contributes.providers, [(await load()).descriptor])
  assert.equal(source.upstream.version, '0.1.32'); assert.equal(source.upstream.license, 'MIT'); assert.equal(source.taskId, 'C007'); assert.equal(source.acceptance.realUpstream, 'NOT_RUN')
})
test('factory validates id, version and both supported contract envelopes', async () => {
  const { createPlugin } = await import('../main.mjs')
  for (const contract of ['ofm-native-mechanism/1', 'ofm-provider-api/3']) {
    const p = await createPlugin({ contract, packageId: ref.packageId, version: '0.1.1' })
    assert.equal(typeof p.providers[ref.providerId]['request.prepare'], 'function')
  }
  for (const bad of [{ packageId: 'other' }, { version: '9.0.0' }, { contract: 'bad' }]) await assert.rejects(createPlugin({ contract: 'ofm-provider-api/3', packageId: ref.packageId, version: '0.1.1', ...bad }), /FACTORY/)
})
test('unknown configuration and unsupported desktop ports fail closed', async () => {
  const { createDoubaoWorkHostServices } = await hostModule()
  assert.throws(() => createDoubaoWorkHostServices({ configuration: { url: 'https://evil.test' } }), /CONFIGURATION/)
  const h = createDoubaoWorkHostServices()
  await assert.rejects(h.adapter.begin(auth()), /DESKTOP_PORT_NOT_READY/)
  assert.equal(h.integrationStatus.desktop, 'NOT_READY'); await h.close()
})
test('registration requires immutable artifact digest and exposes no tools or ambient powers', async () => {
  const { createDoubaoWorkProviderRegistration } = await import('../main.mjs')
  assert.throws(() => createDoubaoWorkProviderRegistration({ artifactDigest: 'bad' }), /ARTIFACT/)
  const h = createDoubaoWorkProviderRegistration({ artifactDigest: 'b'.repeat(64) })
  assert.equal(h.providerId, ref.providerId); assert.equal(h.services.tools, undefined); assert.equal(h.services.operations, undefined)
  assert.deepEqual(h.requestProfiles, {}); assert.deepEqual(h.credentialBindings, [])
  await h.close()
})
test('brief-list chooses office mode, shared supports and ignores chat menu', async () => {
  const { catalogRows, modelTable, modelsFromTable } = await load()
  const data = { conf: { mode_list: { item_list: [{ mode_id: '1', model_list: { item_list: [{ name: '快速' }] } }, { mode_id: '3', support_models: [{ model_item_key: 'g' }] }] }, model_list: { item_list: [{ name: 'GLM 5.3', model_item_key: 'g' }] } } }
  const table = modelTable(catalogRows(data))
  assert.deepEqual(Object.keys(table), ['glm-5.3'])
  const models = modelsFromTable(table, ref, 1)
  assertContract('ModelDescriptor', models[0]); assert.equal(models[0].contextWindow, 256000); assert.equal(models[0].tools, true)
  assert.equal(catalogRows({ conf: { mode_list: { item_list: [{ mode_id: '1' }] } } }), null)
})
test('model ids, collisions, rate and nearest effort retain upstream semantics', async () => {
  const { modelTable, selectEffort, findModel } = await load()
  const t = modelTable([{ label: 'Kimi K3.1 Pro' }, { label: 'Kimi K3.1 Pro 高速', lines: ['×0.5'] }, { label: '星火 4.0 快' }, { label: '星火 4.0 慢' }])
  assert.equal(t['kimi-k3.1-pro-fast'].rate, 0.5); assert.equal(Object.keys(t).length, 4)
  assert.equal(findModel(t, 'Kimi K3.1 Pro 高速').id, 'kimi-k3.1-pro-fast')
  assert.equal(selectEffort('medium', ['低', '高', '最高']), '高'); assert.equal(selectEffort('none', ['低', '高']), '低')
  assert.equal(selectEffort('', ['低', '高']), '')
})
test('request builds only a desktop plan and rejects other wire operations', async () => {
  const { prepareRequest } = await load()
  const p = prepareRequest(req(), ctx())
  assertContract('PreparedRequest', p); assert.equal(p.url, 'https://doubao-work.invalid/v1/chat/completions'); assert.equal(p.body.model, 'auto')
  assert.match(p.body.prompt, /你好/); assert.equal(p.responseProtocol, 'doubao-desktop/1')
  for (const kind of ['messages', 'responses']) assert.throws(() => prepareRequest(req({}, { kind }), ctx()), /UNSUPPORTED/)
  assert.throws(() => prepareRequest(req({}, { accountRef: { ...ref, accountId: 'b' } }), ctx()), /SCOPE/)
  assert.throws(() => prepareRequest(req({ url: 'https://evil.test' }), ctx()), /INPUT/)
})
test('prompt includes history, selected tools and JSON schema but never sends images', async () => {
  const { flattenPrompt } = await load()
  const body = { messages: [{ role: 'system', content: 'brief' }, { role: 'user', content: [{ type: 'text', text: 'hello' }, { type: 'image_url', image_url: { url: 'SECRET_IMAGE' } }] }, { role: 'assistant', content: null, tool_calls: [{ id: 'c', function: { name: 'read', arguments: '{"path":"a"}' } }] }, { role: 'tool', tool_call_id: 'c', content: 'result' }], tools: [{ function: { name: 'read', parameters: { type: 'object' } } }], tool_choice: 'required', response_format: { type: 'json_schema', json_schema: { schema: { type: 'object' } } } }
  const p = flattenPrompt(body)
  for (const text of ['brief', 'hello', 'read', 'result', 'JSON', '<tool_call>']) assert.ok(p.includes(text))
  assert.ok(!p.includes('SECRET_IMAGE')); assert.ok(!flattenPrompt({ ...body, tool_choice: 'none' }).includes('## read'))
})
test('tool replies parse tagged and standalone JSON calls but leave prose, fences and invalid calls intact', async () => {
  const { splitReply } = await load()
  assert.equal(splitReply('ok<tool_call>{"name":"read","arguments":{"a":1}}</tool_call>').calls[0].function.arguments, '{"a":1}')
  assert.equal(splitReply('{"tool_calls":[{"name":"read","arguments":{}}]}').calls.length, 1)
  assert.equal(splitReply('before {"tool_calls":[{"name":"read"}]}').calls.length, 0)
  assert.equal(splitReply('```json\n{"tool_calls":[{"name":"read"}]}\n```').calls.length, 0)
  assert.equal(splitReply('<tool_call>broken</tool_call>').text, '<tool_call>broken</tool_call>')
})
test('rejects payload pollution recursively including configuration and tool output', async () => {
  const { prepareRequest, splitReply } = await load()
  const bad = JSON.parse('{"messages":[{"role":"user","content":{"__proto__":{"pwned":1}}}]}')
  assert.throws(() => prepareRequest(req(bad), ctx()), /UNSAFE/)
  assert.throws(() => splitReply('<tool_call>{"name":"read","arguments":{"constructor":{"prototype":{"p":1}}}}</tool_call>'), /UNSAFE/)
  const { createDoubaoWorkHostServices } = await hostModule()
  assert.throws(() => createDoubaoWorkHostServices({ configuration: JSON.parse('{"__proto__":{}}') }), /UNSAFE/)
  assert.equal({}.pwned, undefined)
})
test('authentication binds isolated desktop identity and performs model discovery', async () => {
  const { host, calls } = await fixture()
  const r = await host.adapter.begin(auth())
  assert.equal(r.state, 'completed'); assert.equal(r.credential.secrets.desktopProfile, 'isolated-a')
  assert.ok(calls.find(row => row.command === 'open').input.isolatedProfile)
  assert.ok(calls.some(row => row.command === 'catalog')); await host.close()
})
test('waiting login is transaction-bound, cancellable and rejects unsupported platforms', async () => {
  const { host } = await fixture({ desktop: { async invoke(command) { if (command === 'open') return { platform: 'win32', profileId: 'p' }; if (command === 'state') return { signedIn: false }; return {} }, async close() {} } })
  const r = await host.adapter.begin(auth()); assert.equal(r.state, 'waiting')
  await assert.rejects(host.adapter.step(auth({ privateState: r.privateState, nonce: 'wrong-0123456789012345' })), /TRANSACTION/)
  await host.adapter.cancel(auth({ privateState: r.privateState })); await assert.rejects(host.adapter.step(auth({ privateState: r.privateState })), /TRANSACTION/); await host.close()
  const bad = await fixture({ desktop: { async invoke() { return { platform: 'linux' } }, async close() {} } })
  await assert.rejects(bad.host.adapter.begin(auth()), /PLATFORM/); await bad.host.close()
})
test('models, quota and checkin never launch a desktop window', async () => {
  const { host, calls } = await fixture()
  const models = await host.services.read.methods['models.list']({ accountRef: ref }, ctx())
  assert.equal(models.length, 2)
  const u = await host.services.read.methods['usage.read']({ accountRef: ref }, ctx()); assertContract('UsageSnapshot', u); assert.equal(u.state, 'unknown'); assert.equal(u.windows[0].used, null)
  const a = await host.services.actions.invoke({ requestId: 'check-a', actionId: 'checkin', accountRef: ref, input: {}, idempotencyKey: 'key-a' }, ctx())
  assertContract('ActionInvocation', a); assert.equal(a.result.outcome, 'inactive')
  assert.ok(calls.every(row => row.launch === false)); await host.close()
})
test('desktop execution enforces new task, cloud mode, model and effort before send', async () => {
  const { host, calls } = await fixture()
  const ev = await collect(host.services.execute(req({}, { modelId: 'glm-5.3' }), ctx()))
  assert.equal(ev.at(-1).type, 'finish'); assert.equal(ev.find(row => row.type === 'text').payload.text, 'Hello')
  const names = calls.map(row => row.command)
  assert.ok(names.indexOf('new-task') < names.indexOf('cloud')); assert.ok(names.indexOf('cloud') < names.indexOf('model')); assert.ok(names.indexOf('model') < names.indexOf('effort')); assert.ok(names.indexOf('effort') < names.indexOf('send'))
  assert.equal(calls.find(row => row.command === 'effort').input.level, '高'); await host.close()
})
test('response snapshots stream monotonic deltas, hold tool fragments and reject truncated or duplicate finish', async () => {
  const { responseEvents } = await load()
  const snapshots = async function* () { yield { text: 'Reading.<tool', reasoning: 'think' }; yield { text: 'Reading.<tool_call>{"name":"read","arguments":{}}</tool_call>', reasoning: 'think', finished: true } }
  const ev = await collect(responseEvents(snapshots(), { requestId: 'req-a', accountRef: ref, prompt: 'abc' }))
  assert.equal(ev.filter(row => row.type === 'text').map(row => row.payload.text).join(''), 'Reading.')
  assert.equal(ev.find(row => row.type === 'tool-call').payload.name, 'read'); assert.equal(ev.at(-1).reason, 'tool_calls')
  await assert.rejects(collect(responseEvents((async function* () {})(), { requestId: 'req-a', accountRef: ref })), /TRUNCATED/)
  await assert.rejects(collect(responseEvents((async function* () { yield { text: 'a', finished: true }; yield { finished: true } })(), { requestId: 'req-a', accountRef: ref })), /DUPLICATE/)
})
test('quota notice is a 429 with Beijing reset, never answer text or finish', async () => {
  const { responseEvents, allowanceNotice } = await load()
  const text = '本月额度已用完，下个月恢复为你服务。升级正式订阅'
  assert.equal(allowanceNotice('本月额度已用完时可以升级'), null)
  const events = []
  await assert.rejects(async () => { for await (const e of responseEvents((async function* () { yield { text: '本月额度' }; yield { text, finished: true } })(), { requestId: 'req-a', accountRef: ref, now: () => Date.parse('2026-11-26T10:00:00Z') })) events.push(e) }, e => e.status === 429 && e.resetsAt === Date.parse('2026-12-01T00:00:00+08:00'))
  assert.ok(!events.some(e => ['text', 'finish'].includes(e.type)))
})
test('all quota sections preserve amounts and unknown is not zero', async () => {
  const { usageFromQuota } = await load()
  const u = usageFromQuota({ body: { data: { current_subscription: { display: { short_name: 'free' } }, incentive_quota_section: { window_limit_groups: [{ window_limits: [{ used_percent: 53, used_amount: '1,400', total_amount: '2,600', end_time: 1796625182986 }] }] }, new_section: { window_limit_groups: [{ window_limits: [{ used_percent: 7 }] }] } } } }, ref, 1)
  assertContract('UsageSnapshot', u); assert.equal(u.windows.length, 2); assert.equal(u.windows[0].used, 1400); assert.equal(u.windows[1].unit, 'percent')
  assert.equal(usageFromQuota({}, ref, 1).windows[0].used, null)
})
test('checkin prioritizes daily task, is idempotent and missing own-query is not inactive', async () => {
  const { performCheckin } = await load()
  const seen = []
  const out = await performCheckin(async (endpoint, body) => { seen.push([endpoint, body]); if (endpoint === 'detail') return { body: { code: 0, data: { tasks: [{ campaign_code: 'daily_signin', daily_checkin: { checked_in_today: true, continuous_days: 4, reward: { reward_amount: 200 } } }] } } }; throw Error('must not press') })
  assert.equal(out.outcome, 'done'); assert.equal(out.credit, 200); assert.equal(seen.length, 1)
  const unknown = await performCheckin(async () => ({ body: { code: 0, data: { tasks: [], chosen_type: 0 } } }), { complete: false })
  assert.equal(unknown.outcome, 'failed')
})
test('application errors, cancellation and cleanup do not invent finish or leak controllers', async () => {
  const { host } = await fixture({ desktop: { async invoke(command) { if (command === 'open') throw Object.assign(Error('missing'), { code: 'app_missing' }); return {} }, async close() {} } })
  const ev = await collect(host.services.execute(req(), ctx()))
  assert.equal(ev.at(-1).type, 'error'); assert.equal(ev.at(-1).error.details.status, 503); assert.ok(!ev.some(e => e.type === 'finish'))
  await host.close(); await host.close()
  await assert.rejects(host.services.read.methods['models.list']({ accountRef: ref }, ctx()), /CLOSED/)
  const f = await fixture(); const abort = new AbortController(); abort.abort()
  await assert.rejects(f.host.adapter.begin(auth({ signal: abort.signal })), /CANCELLED/); await f.host.close()
})
test('daily checkin press is separate from landing instrumentation and preserves idempotency and reward failure', async () => {
  const { performCheckin } = await load(), seen = []
  const result = await performCheckin(async (endpoint, body) => { seen.push([endpoint, body]); return endpoint === 'detail' ? { body: { code: 0, data: { tasks: [{ campaign_code: 'daily_signin', daily_checkin: { checked_in_today: false, reward: { reward_amount: 200 } } }] } } } : { body: { code: 0, data: { checked_in: true, idempotent: true, continuous_days: 4, reward_amount: 200 } } } })
  assert.equal(result.outcome, 'done'); assert.equal(result.credit, 200); assert.deepEqual(seen.map(s => s[0]), ['detail', 'checkin'])
  const lost = await performCheckin(async endpoint => endpoint === 'detail' ? { body: { code: 0, data: { tasks: [{ campaign_code: 'daily_signin', daily_checkin: { reward: { reward_amount: 200 }, reward_status: 4 } }] } } } : { body: { code: 0, data: { checked_in: true, reward_status: 4 } } })
  assert.equal(lost.credit, undefined); assert.equal(lost.outcome, 'claimed')
})
test('untrusted app command result never sends a local-computer task after failed transition or reload', async () => {
  for (const failCommand of ['new-task', 'cloud', 'model']) {
    const calls = [], f = await fixture({ desktop: { async invoke(command) {
      calls.push(command)
      if (command === 'open') return { platform: 'win32', profileId: 'p' }
      if (command === 'state') return { signedIn: true }
      if (command === 'catalog') return { rows: [{ label: '自动' }] }
      if (command === failCommand) return { ok: false }
      if (command === 'read') return { reply: true, text: 'bad', finished: true }
      return { ok: true }
    }, async close() {} } })
    const events = await collect(f.host.services.execute(req(), ctx()))
    assert.equal(events.at(-1).type, 'error'); assert.ok(!calls.includes('prompt')); assert.ok(!calls.includes('send')); await f.host.close()
  }
})
test('desktop port that ignores cancellation cannot hang close or execution', async () => {
  let closed = 0
  const f = await fixture({ desktop: { async invoke() { return new Promise(() => {}) }, async close() { closed++ } } })
  const source = f.host.services.execute(req(), ctx()), pending = source.next()
  await new Promise(resolve => setTimeout(resolve, 1)); await f.host.close()
  const result = await Promise.race([pending, new Promise(resolve => setTimeout(() => resolve('hung'), 50))])
  assert.notEqual(result, 'hung'); assert.equal(result.value.type, 'cancelled'); await source.return(); assert.equal(closed, 1)
})
test('scope and unsafe inherited payload are rejected before any desktop effect', async () => {
  const f = await fixture(), { prepareRequest } = await load()
  await assert.rejects(f.host.services.read.methods['models.list']({ accountRef: { ...ref, accountId: 'other' } }, ctx()), /SCOPE/)
  const inherited = Object.create(Object.assign(Object.create(null), { messages: [] }))
  assert.throws(() => prepareRequest({ ...req(), input: inherited }, ctx()), /UNSAFE/); assert.equal(f.calls.length, 0); await f.host.close()
})
test('quota HTTP rejection and missing percentage are unknown, never a fabricated zero', async () => {
  const { usageFromQuota } = await load()
  const raw = { status: 401, body: { data: { window_limit_section: { window_limit_groups: [{ window_limits: [{ used_percent: 0 }] }] } } } }
  assert.equal(usageFromQuota(raw, ref, 1).state, 'unknown')
  const unknown = usageFromQuota({ body: { data: { window_limit_section: { window_limit_groups: [{ window_limits: [{}] }] } } } }, ref, 1)
  assert.equal(unknown.windows[0].used, null)
})
test('real host VM globals execute prepare, response decode and cancellation without Node globals', () => {
  const script = `import assert from 'node:assert/strict'; import fs from 'node:fs'; import {SourceTextModule,createContext} from 'node:vm';
const root=new URL(${JSON.stringify(root.href)}), modules=new Map(), context=createContext({setTimeout,clearTimeout,TextEncoder,TextDecoder,AbortController,URL,URLSearchParams,structuredClone,console:{log(){},warn(){},error(){}}},{codeGeneration:{strings:false,wasm:false}});
async function load(url){if(modules.has(url.href))return modules.get(url.href); const m=new SourceTextModule(fs.readFileSync(url,'utf8'),{context,identifier:url.href,importModuleDynamically(){throw Error('DYNAMIC_IMPORT_DENIED')}});modules.set(url.href,m);await m.link(s=>{assert.ok(s.startsWith('./')||s.startsWith('../'));return load(new URL(s,url))});return m}
const main=await load(new URL('main.mjs',root));await main.evaluate(); const plugin=await main.namespace.createPlugin({contract:'ofm-native-mechanism/1',packageId:'doubao-work',version:'0.1.1'});
const ref=${JSON.stringify(ref)}, request=${JSON.stringify(req())};assert.equal(plugin.providers['doubao-work']['request.prepare'](request,{accountRef:ref}).body.model,'auto');
const p=modules.get(new URL('protocol.mjs',root).href).namespace;let events=[];for await(const e of p.responseEvents((async function*(){yield {text:new TextDecoder().decode(new TextEncoder().encode('你好')),finished:true}})(),{requestId:'req-a',accountRef:ref}))events.push(e);assert.equal(events.at(-1).type,'finish');const ac=new AbortController();ac.abort();assert.throws(()=>p.prepareRequest(request,{accountRef:ref,signal:ac.signal}),/CANCELLED/);`
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'doubao-work-vm-')), scriptPath = path.join(dir, 'vm-check.mjs')
  fs.writeFileSync(scriptPath, script)
  let result
  try { result = spawnSync(process.execPath, ['--experimental-vm-modules', scriptPath], { encoding: 'utf8', timeout: 15000, windowsHide: true }) }
  finally { fs.rmSync(dir, { recursive: true, force: true }) }
  assert.equal(result.status, 0, result.error ? String(result.error) : result.stderr || result.stdout)
})

test('catalog rows carry tag_list rate text and cache format 3 refreshes v2 rows once', async () => {
  const { catalogRows, modelTable } = await load()
  const rows = catalogRows({ conf: { mode_list: { item_list: [{ mode_id: '3', model_list: { item_list: [
    { name: '豆包 2.1 Pro', model_item_key: '5', tag_list: [{ text: '0.65x' }] },
    { name: 'GLM 5.4', model_item_key: 'g', tag_list: [{ text: '新上线 0.80x' }] },
    { name: '自动', model_item_key: '9', tag_list: [{ text: '小额免费' }] },
  ] } }] } } })
  const table = modelTable(rows)
  assert.equal(table['doubao-2.1-pro'].rate, 0.65); assert.equal(table['glm-5.4'].rate, 0.8); assert.equal(table.auto.rate, undefined)
  const cache = new Map([['models:key', { version: 2, at: 123, rows: [{ label: '旧模型', rate: 0.5 }] }]])
  const f = await fixture({ state: { async read(key) { return cache.get(key) ?? null }, async write(key, value) { cache.set(key, structuredClone(value)) } } })
  const models = await f.host.services.read.methods['models.list']({ accountRef: ref }, ctx())
  assert.ok(models.length > 0); assert.equal(cache.get('models:' + JSON.stringify([JSON.stringify([ref.packageId, ref.providerId, ref.accountId]), 1])).version, 3)
  await f.host.close()
})

test('acting blocks, runtime local and settled local mode stop an unfinished task; finished cloud task is not stopped', async () => {
  const { responseEvents } = await load()
  for (const snapshot of [{ text: 'bad', acts: ['运行代码'], finished: true }, { text: 'bad', runtime: 'local', finished: true }, { text: 'bad', mode: '本地运行', finished: true }]) {
    await assert.rejects(async () => { for await (const _ of responseEvents((async function* () { yield snapshot })(), { requestId: 'req-a', accountRef: ref, settleMs: 0 })) {} }, error => error.code === 'DOUBAO_ACTED' && error.status === 502)
  }
  const ok = await collect(responseEvents((async function* () { yield { text: 'hi', runtime: 'cloud', mode: '本地电脑', finished: true } })(), { requestId: 'req-a', accountRef: ref, settleMs: 0 }))
  assert.equal(ok.find(e => e.type === 'text').payload.text, 'hi')
  const calls = []
  const f = await fixture({ desktop: { async invoke(command) {
    calls.push(command)
    if (command === 'open') return { platform: 'win32', profileId: 'p' }
    if (command === 'state') return { signedIn: true }
    if (command === 'catalog') return { rows: [{ label: '自动' }] }
    if (command === 'read') return { reply: true, finished: false, text: 'working', acts: ['运行代码'] }
    if (command === 'stop') return { ok: true }
    return { ok: true }
  }, async close() {} } })
  const events = await collect(f.host.services.execute(req(), ctx()))
  assert.equal(events.at(-1).error.code, 'DOUBAO_ACTED'); assert.ok(calls.includes('stop')); await f.host.close()
})

test('tool parser repairs bounded slips, enforces declared tools and rejects cut or unreadable calls', async () => {
  const { splitReply, responseEvents } = await load()
  const tools = [{ name: 'read', parameters: { type: 'object', required: ['path'] } }]
  const good = splitReply('<tool_call>{"name":"read","arguments":{"path":"a\\q"}}</tool_call>', undefined, { tools })
  assert.equal(good.calls[0].function.name, 'read'); assert.equal(JSON.parse(good.calls[0].function.arguments).path, 'a\\q')
  assert.equal(splitReply('<tool_call>{"name":"read","arguments":{"x":1}}]</tool_call>', undefined, { tools }).calls.length, 0)
  assert.equal(splitReply('<tool_call>{"name":"unknown","arguments":{"path":"a"}}]</tool_call>', undefined, { tools }).calls.length, 0)
  const cut = splitReply('<tool_call>{"name":"read","arguments":{"path":"a', undefined, { tools }); assert.equal(cut.broken, 'cut')
  await assert.rejects(async () => { for await (const _ of responseEvents((async function* () { yield { text: '<tool_call>{"name":"read","arguments":{"path":"a', finished: true } })(), { requestId: 'req-a', accountRef: ref, tools, toolChoice: 'auto' })) {} }, error => error.code === 'DOUBAO_TOOL_CALL_CUT' && error.status === 502)
  const streamed = await collect(responseEvents((async function* () { yield { text: 'Reading.<tool', reasoning: 'think' }; yield { text: 'Reading.<tool_call>{"name":"read","arguments":{"path":"a"}}</tool_call>', reasoning: 'think', finished: true } })(), { requestId: 'req-a', accountRef: ref, tools, toolChoice: 'auto' }))
  assert.equal(streamed.filter(e => e.type === 'text').map(e => e.payload.text).join(''), 'Reading.'); assert.equal(streamed.find(e => e.type === 'tool-call').payload.name, 'read')
})

test('check-in reports HTTP bodies, masks secrets and treats complete 710010702 as a server error with logId', async () => {
  const { performCheckin } = await load()
  let seen = 0
  const detail = async (endpoint) => { seen++; return endpoint === 'detail' ? { status: 200, body: { code: 0, data: { tasks: [{ campaign_code: 'daily_signin', daily_checkin: { checked_in_today: false } }] } } } : { status: 500, body: { code: 0, msg: 'server busy' } } }
  const http = await performCheckin(detail, { complete: true }); assert.equal(http.outcome, 'failed'); assert.match(http.message, /HTTP 500/); assert.match(http.message, /server busy/)
  const bad = async endpoint => endpoint === 'detail' ? { status: 502, text: '<html><script>bad</script>Bearer secret-token eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.signature123</html>' } : { status: 200, body: { code: 0, data: {} } }
  const html = await performCheckin(bad, { complete: true }); assert.equal(html.outcome, 'failed'); assert.match(html.message, /HTTP 502/); assert.ok(!html.message.includes('secret-token')); assert.ok(!html.message.includes('eyJhbGci'))
  const notJson = async endpoint => endpoint === 'detail' ? { status: 200, text: '<p>not json</p>' } : { status: 200, body: { code: 0, data: {} } }
  const n = await performCheckin(notJson, { complete: true }); assert.match(n.message, /不是 JSON/); assert.match(n.message, /not json/)
  const code = async endpoint => endpoint === 'detail' ? { status: 200, body: { code: 710010702, log_id: 'log-123', msg: '系统错误' } } : { status: 200, body: { code: 0, data: {} } }
  const complete = await performCheckin(code, { complete: true }); assert.match(complete.message, /服务端返回系统错误/); assert.match(complete.message, /code 710010702/); assert.match(complete.message, /logId log-123/)
  const incomplete = await performCheckin(code, { complete: false }); assert.match(incomplete.message, /没有认这次请求/); assert.ok(!incomplete.message.includes('logId'))
  assert.ok(seen > 0)
})

test('daily check-in is asked once per TTL and returns the cached result for a second caller', async () => {
  let campaigns = 0
  const f = await fixture({ desktop: { async invoke(command, input) {
    if (command === 'open') return { platform: 'win32', profileId: 'p' }
    if (command === 'state') return { signedIn: true }
    if (command === 'own-query') return true
    if (command === 'campaign') { campaigns++; return input.endpoint === 'detail' ? { status: 200, body: { code: 0, data: { tasks: [{ campaign_code: 'daily_signin', daily_checkin: { checked_in_today: false, reward: { reward_amount: 200 } } }] } } } : { status: 200, body: { code: 0, data: { checked_in: true, idempotent: true, continuous_days: 4, reward_amount: 200 } } } }
    return { ok: true }
  }, async close() {} } })
  const a = await f.host.services.actions.invoke({ requestId: 'one', actionId: 'checkin', accountRef: ref, input: {}, idempotencyKey: 'one' }, ctx())
  const b = await f.host.services.actions.invoke({ requestId: 'two', actionId: 'checkin', accountRef: ref, input: {}, idempotencyKey: 'two' }, ctx())
  assert.equal(a.result.outcome, 'done'); assert.deepEqual(b.result, a.result); assert.equal(campaigns, 2); assert.equal(b.requestId, 'two')
  await f.host.close()
})
