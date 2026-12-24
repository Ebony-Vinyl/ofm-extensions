import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { spawnSync } from 'node:child_process'
import { assertContract } from '../../../sdk/index.mjs'

const root = new URL('../', import.meta.url), id = path.basename(fileURLToPath(root))
const spec = {
  catpaw: ['CatPaw', 'catpaw', 'longcat-2.0', {}, 'https://ai.catpaw.meituan.com/api/agent/conversation/round'],
  nous: ['Nous', 'nous-portal', 'Hermes-4-70B', {}, 'https://inference-api.nousresearch.com/v1/chat/completions'],
  inkstone: ['Inkstone', 'intern-inkstone', 'Agents-A1', {}, 'https://discovery-api.intern-ai.org.cn/v1/chat/completions'],
  'gcp-ai': ['GcpAi', 'gcp-ai', 'gemini-2.5-flash', { project: 'fixture-project', location: 'global' }, 'https://aiplatform.googleapis.com/v1beta1/projects/fixture-project/locations/global/publishers/google/models/gemini-2.5-flash:streamGenerateContent?alt=sse'],
  'cloudflare-workers-ai': ['CloudflareWorkersAi', 'cloudflare-workers-ai', '@cf/meta/llama', { accountId: 'a'.repeat(32) }, `https://api.cloudflare.com/client/v4/accounts/${'a'.repeat(32)}/ai/v1/chat/completions`],
  'openai-decisions': ['OpenaiDecisions', 'openai-decisions', 'gpt-6-luna', {}, 'https://api.openai.com/v1/decisions'],
}[id]
const [className, providerId, model, configuration, expectedUrl] = spec
const accountRef = { packageId: id, providerId, accountId: 'fixture-account' }, credentialRef = { id: 'opaque-fixture', revision: 1 }
const context = { accountRef, credentialRef, expectedRevision: 1, artifactDigest: 'a'.repeat(64), configuration }
const input = id === 'gcp-ai' ? { contents: [{ role: 'user', parts: [{ text: '你好' }] }], stream: true } : id === 'openai-decisions' ? { state: { text: '你好' }, questions: { q: { type: 'noul', instructions: 'true?' } } } : { messages: [{ role: 'user', content: '你好' }], stream: true }
const request = () => ({ requestId: 'fixture-request', accountRef, modelId: model, kind: id === 'openai-decisions' ? 'decision' : 'chat', input: structuredClone(input), extensions: { ofmCredentialRef: credentialRef } })
const present = fs.existsSync(new URL('main.mjs', root))
const loaded = present ? Promise.all([import('../main.mjs'), import('../protocol.mjs'), import('../host.mjs')]) : null
const api = async () => { assert.ok(loaded, 'provider implementation is not present'); return loaded }
const factory = module => module[`create${className}HostServices`]
const collect = async source => { const out = []; for await (const event of source) { assertContract('ExecuteEvent', event); out.push(event) }; return out }
const sse = rows => (async function* () { const bytes = new TextEncoder().encode(rows.map(row => `data: ${typeof row === 'string' ? row : JSON.stringify(row)}\n\n`).join('')); for (let i = 0; i < bytes.length; i += 7) yield bytes.subarray(i, i + 7) })()
function goodFrames() {
  if (id === 'catpaw') return [{ message: { model: 'longcat', content: [{ type: 'text', text: '你', reasoningContent: '想' }] } }, { message: { model: 'longcat', content: [{ type: 'text', text: '你好', reasoningContent: '想想' }] } }, '[DONE]']
  if (id === 'gcp-ai') return [{ candidates: [{ content: { parts: [{ text: '你好' }] }, finishReason: 'STOP' }], usageMetadata: { promptTokenCount: 2, candidatesTokenCount: 1 } }]
  return [{ choices: [{ delta: { content: '你好' }, finish_reason: null }] }, { choices: [{ delta: {}, finish_reason: 'stop' }], usage: { prompt_tokens: 2, completion_tokens: 1 } }, '[DONE]']
}
const decisionReply = { model: 'gpt-6-luna', answers: [{ name: 'q', type: 'predicate', probability: 0.75 }] }

test('implementation exists before exercising the contract', () => assert.ok(present, 'provider implementation is not present'))
test('manifest and build describe exactly nine real files', async () => {
  const manifest = JSON.parse(fs.readFileSync(new URL('ofm-plugin.json', root)))
  assertContract('ManifestV3', manifest); assert.equal(manifest.id, id); assert.equal(manifest.version, '0.1.1'); assert.equal(manifest.kind, 'provider')
  const build = JSON.parse(fs.readFileSync(new URL('ofm-build.json', root)))
  assert.equal(build.files.length, 9); assert.deepEqual([...build.files].sort(), [...manifest.files].sort())
  for (const file of build.files) assert.ok(fs.statSync(new URL(file, root)).isFile(), file)
  assert.deepEqual(build.licenseFiles, ['LICENSE']); assert.deepEqual(build.noticeFiles, ['NOTICE.md'])
  const source = JSON.parse(fs.readFileSync(new URL('source.json', root)))
  assert.equal(source.upstream.repository.directory, `packages/${id}`); assert.equal(source.upstream.commit, 'd065859462647722214164d5112279815d70d0c5')
  assert.equal(source.verification.npmRegistry, 'HTTP_404_NOT_PUBLISHED'); assert.equal(source.acceptance.realUpstream, 'NOT_RUN')
})
test('factory validates package, version and both supported contracts', async () => {
  const [main] = await api()
  for (const contract of ['ofm-provider-api/3', 'ofm-native-mechanism/1']) { const plugin = await main.createPlugin({ packageId: id, version: '0.1.1', contract }); assert.equal(typeof plugin.providers[providerId]['request.prepare'], 'function') }
  for (const wrong of [{ packageId: 'other' }, { version: '9.0.0' }, { contract: 'wrong' }]) await assert.rejects(main.createPlugin({ packageId: id, version: '0.1.1', contract: 'ofm-provider-api/3', ...wrong }), /FACTORY/)
})
test('unknown configuration and host ports fail closed', async () => {
  const [,, host] = await api(); assert.throws(() => factory(host)({ configuration: { endpoint: 'https://evil.invalid' } }), /CONFIGURATION/)
  assert.throws(() => factory(host)({ fetch: () => {} }), /PORT/)
})
test('descriptor and seed models agree with manifest and preserve unknown limits', async () => {
  const [,protocol] = await api(); const manifest = JSON.parse(fs.readFileSync(new URL('ofm-plugin.json', root)))
  assert.deepEqual(protocol.descriptor, manifest.contributes.providers[0]); assertContract('ProviderDescriptor', protocol.descriptor)
  const models = protocol.seedModels(accountRef); assert.ok(Array.isArray(models)); for (const item of models) { assertContract('ModelDescriptor', item); assert.equal(item.providerId, providerId) }
  if (['catpaw', 'nous', 'openai-decisions'].includes(id)) for (const item of models) assert.equal(item.contextWindow, null)
})
test('request binds URL, method, credential and an immutable body', async () => {
  const [,protocol] = await api(); const original = request(), snapshot = structuredClone(original)
  const plan = protocol.prepareRequest(original, { ...context, randomId: () => '12345678-1234-4321-8123-123456789abc' })
  assertContract('PreparedRequest', plan); assert.equal(plan.url, expectedUrl); assert.equal(plan.method, 'POST'); assert.deepEqual(plan.credentialRef, credentialRef); assert.deepEqual(original, snapshot)
  assert.equal(plan.headers.authorization, undefined); assert.equal(plan.headers.cookie, undefined)
  if (id === 'catpaw') { assert.equal(plan.body.source, 'CatX'); assert.equal(plan.body.mode, 'CATX_APP'); assert.equal(plan.body.modelType, 77) }
  if (id === 'gcp-ai') assert.deepEqual(plan.body.contents[0].parts, input.contents[0].parts)
  if (id === 'openai-decisions') assert.equal(plan.body.questions[0].type, 'predicate')
})
test('account escape and endpoint or credential injection are rejected', async () => {
  const [,protocol] = await api()
  assert.throws(() => protocol.prepareRequest({ ...request(), accountRef: { ...accountRef, accountId: 'other' } }, context), /ACCOUNT/)
  for (const key of ['url', 'headers', 'apiKey', 'base_url']) assert.throws(() => protocol.prepareRequest({ ...request(), input: { ...input, [key]: 'foreign' } }, context), /INPUT|FIELD|REQUEST/)
  assert.throws(() => protocol.prepareRequest({ ...request(), extensions: {} }, context), /CREDENTIAL/)
})
test('nested pollution keys and custom prototypes are rejected', async () => {
  const [,,host] = await api(); const [,protocol] = await api()
  for (const key of ['__proto__', 'constructor', 'prototype']) {
    const poisoned = JSON.parse(`{"nested":{"${key}":{"polluted":true}}}`)
    assert.throws(() => factory(host)({ configuration: poisoned }), /UNSAFE|CONFIGURATION/)
    assert.throws(() => protocol.prepareRequest({ ...request(), input: { ...input, extra: poisoned } }, context), /UNSAFE|FIELD|INPUT/)
  }
  assert.throws(() => factory(host)({ configuration: Object.create({ project: 'inherited' }) }), /UNSAFE|CONFIGURATION/); assert.equal({}.polluted, undefined)
})
test('auth rejects undeclared methods and secrets stay out of public services', async () => {
  const [,,host] = await api(); const service = factory(host)({ configuration })
  assert.ok(service.providerDescriptor); assert.ok(service.integrationStatus); assert.ok(Array.isArray(service.credentialBindings)); assert.ok(Object.keys(service.requestProfiles).length)
  await assert.rejects(service.adapter.begin({ method: { id: 'unknown' }, input: {}, transactionId: 'tx', nonce: 'nonce' }), /AUTH/)
  const method = id === 'catpaw' ? 'token' : ['inkstone','openai-decisions'].includes(id) ? 'api-key' : id === 'cloudflare-workers-ai' ? 'api-token' : null
  if (method) {
    const done = await service.adapter.begin({ method: { id: method }, input: id === 'catpaw' ? { token: 'fixture-private' } : id === 'cloudflare-workers-ai' ? { token: 'fixture-private', accountId: 'a'.repeat(32) } : { apiKey: 'fixture-private' }, transactionId: 'tx', nonce: 'nonce' })
    assert.equal(done.state, 'completed'); assert.ok(Object.values(done.credential.secrets).includes('fixture-private'))
    assert.ok(!JSON.stringify({ descriptor: service.providerDescriptor, profiles: service.requestProfiles }).includes('fixture-private'))
  } else await assert.rejects(service.adapter.begin({ method: { id: id === 'nous' ? 'device-code' : 'gcloud' }, input: {}, transactionId: 'tx', nonce: 'nonce' }), /PORT.*REQUIRED|REQUIRED.*PORT/)
  await service.close()
})
test('unknown usage is not a fabricated zero', async () => {
  const [,protocol] = await api(); const usage = protocol.usageFromResponse({}, accountRef, 1000)
  assertContract('UsageSnapshot', usage); assert.equal(usage.state, 'unknown'); assert.equal(usage.credits, null); for (const window of usage.windows) assert.equal(window.used, null)
})
test('response events are sequential and preserve text or decision probability', async () => {
  const [,protocol] = await api(); const events = await collect(protocol.responseEvents(id === 'openai-decisions' ? decisionReply : sse(goodFrames()), request(), context))
  assert.equal(events[0].type, 'start'); assert.equal(events.at(-1).type, 'finish'); events.forEach((event, index) => assert.equal(event.sequence, index))
  if (id !== 'openai-decisions') assert.equal(events.filter(event => event.type === 'text').map(event => event.payload.text).join(''), '你好')
  else assert.equal(events.at(-1).result.output.answers.q.noul, 0.75)
})
test('errors terminate without finish or secret disclosure', async () => {
  const [,protocol] = await api(); const source = id === 'openai-decisions' ? { error: { message: 'fixture-private', code: 'bad' } } : sse([{ error: { message: 'fixture-private', code: 'bad' } }, ...goodFrames()])
  const events = await collect(protocol.responseEvents(source, request(), context)); assert.equal(events.at(-1).type, 'error'); assert.ok(!events.some(event => event.type === 'finish')); assert.ok(!JSON.stringify(events).includes('fixture-private'))
})
test('silent EOF and duplicate terminal markers cannot finish successfully', async () => {
  const [,protocol] = await api(); const empty = await collect(protocol.responseEvents(sse([]), request(), context)); assert.equal(empty.at(-1).type, 'error')
  if (id !== 'openai-decisions') { const duplicated = await collect(protocol.responseEvents(sse([...goodFrames(), ...goodFrames()]), request(), context)); assert.equal(duplicated.at(-1).type, 'error'); assert.ok(!duplicated.some(event => event.type === 'finish')) }
})
test('abort produces a terminal cancelled event', async () => {
  const [,protocol] = await api(); const controller = new AbortController(); controller.abort()
  const events = await collect(protocol.responseEvents(sse(goodFrames()), request(), { ...context, signal: controller.signal })); assert.equal(events.at(-1).type, 'cancelled'); assert.ok(!events.some(event => event.type === 'finish'))
})
test('cleanup is idempotent and later work is refused', async () => {
  const [,,host] = await api(); const service = factory(host)({ configuration }); await service.close(); await service.close()
  await assert.rejects(service.services.read.methods['models.list']({ accountRef }, context), /CLOSED/)
  await assert.rejects(service.adapter.begin({ method: { id: 'api-key' }, input: { apiKey: 'secret' } }), /CLOSED/)
})
test('registration binds the immutable artifact identity', async () => {
  const [main] = await api(); const registration = main[`create${className}ProviderRegistration`]
  assert.throws(() => registration({ artifactDigest: 'bad', configuration }), /ARTIFACT/)
  const result = registration({ artifactDigest: 'a'.repeat(64), configuration }); assert.equal(result.packageId, id); assert.equal(result.providerId, providerId); assert.equal(result.artifactDigest, 'a'.repeat(64)); await result.close()
})
test('entry graph has no ambient authority or nonrelative imports', async () => {
  await api()
  for (const file of ['main.mjs', 'protocol.mjs', 'host.mjs']) {
    const source = fs.readFileSync(new URL(file, root), 'utf8')
    assert.doesNotMatch(source, /(?<![-\w])(?:Buffer|process|require|fetch|crypto|setInterval|queueMicrotask|atob|btoa|WebAssembly)\b|\b(?:eval|Function)\s*\(|\bimport\s*\(/)
    for (const match of source.matchAll(/\bfrom\s*['"]([^'"]+)['"]/g)) assert.match(match[1], /^\.\.?\//)
  }
})
test('factory, preparation, response decoding and cancellation run inside restricted VM', async () => {
  await api()
  const script = `
    import assert from 'node:assert/strict'
    import fs from 'node:fs'
    import { SourceTextModule, createContext } from 'node:vm'
    const root = new URL(${JSON.stringify(root.href)})
    const modules = new Map(), context = createContext({ setTimeout, clearTimeout, TextEncoder, TextDecoder, AbortController, URL, URLSearchParams, structuredClone, console: Object.freeze({log(){},warn(){},error(){}}) }, { codeGeneration: { strings: false, wasm: false } })
    const moduleFor = url => { if (modules.has(url.href)) return modules.get(url.href); const module = new SourceTextModule(fs.readFileSync(url, 'utf8'), { context, identifier: url.href, importModuleDynamically(){throw Error('DYNAMIC_IMPORT_DENIED')} }); modules.set(url.href, module); return module }
    const entry = moduleFor(new URL('main.mjs', root)); await entry.link((specifier, ref) => { if (!specifier.startsWith('./') && !specifier.startsWith('../')) throw Error('HOST_IMPORT_DENIED'); return moduleFor(new URL(specifier, ref.identifier)) }); await entry.evaluate()
    const plugin = await entry.namespace.createPlugin(${JSON.stringify({ contract: 'ofm-native-mechanism/1', packageId: id, version: '0.1.1' })})
    const request = ${JSON.stringify(request())}, call = ${JSON.stringify(context)}
    const plan = plugin.providers[${JSON.stringify(providerId)}]['request.prepare'](request, call); assert.equal(plan.url, ${JSON.stringify(expectedUrl)})
    const protocol = moduleFor(new URL('protocol.mjs', root)).namespace
    const rows = ${JSON.stringify(id === 'openai-decisions' ? null : goodFrames())}
    const source = rows ? (async function*(){yield new TextEncoder().encode(rows.map(row => 'data: '+(typeof row === 'string' ? row : JSON.stringify(row))+'\\n\\n').join(''))})() : ${JSON.stringify(decisionReply)}
    let last; for await (const event of protocol.responseEvents(source, request, call)) last=event; assert.equal(last.type,'finish')
    const controller = new AbortController(); controller.abort(); for await (const event of protocol.responseEvents((async function*(){})(), request, {...call,signal:controller.signal})) last=event; assert.equal(last.type,'cancelled')
  `
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `${id}-vm-`))
  const scriptPath = path.join(dir, 'vm-check.mjs')
  fs.writeFileSync(scriptPath, script)
  let result
  try {
    result = spawnSync(process.execPath, ['--experimental-vm-modules', scriptPath], { encoding: 'utf8', timeout: 15000, windowsHide: true })
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
  assert.equal(result.status, 0, result.error ? String(result.error) : (result.stderr || result.stdout))
})

test('host models are account-scoped and use controlled metadata plans', async () => {
 const [,,module]=await api(),seen=[]
 const payload=id==='catpaw'?{code:0,data:[{modelTypeId:102,modelTypeName:'LongCat-2.5'}]}:id==='nous'?{data:[{id:'live-hermes'}]}:id==='inkstone'?{data:[{id:'live-ink',context_length:8192}]}:id==='gcp-ai'?{publisherModels:[{name:'publishers/google/models/gemini-live'}]}:id==='cloudflare-workers-ai'?{'cloudflare-workers-ai':{models:{'@cf/live':{name:'Live',tool_call:true,limit:{context:8192}}}}}:{}
 const host=factory(module)({configuration})
 const call={...context,transport:{async requestJson(plan){seen.push(plan);if(plan.url.endsWith(':countTokens'))return {totalTokens:1};return payload}}}
 const rows=await host.services.read.methods['models.list']({accountRef},call)
 assert.ok(rows.length);for(const row of rows){assertContract('ModelDescriptor',row);assert.deepEqual(row.accountRef,accountRef)}
 if(id!=='openai-decisions')assert.ok(seen.length)
 await assert.rejects(host.services.read.methods['models.list']({accountRef:{...accountRef,accountId:'foreign'}},call),/ACCOUNT/)
 await host.close()
})
test('controlled host execution preserves route order and closes the response', async () => {
 const [,,module]=await api(),seen=[];let cancelled=0
 const host=factory(module)({configuration}),call={...context,transport:{
  async requestJson(plan){seen.push(plan);return id==='catpaw'?{code:0}:decisionReply},
  async requestStream(plan){seen.push(plan);return {status:200,body:sse(goodFrames()),async cancel(){cancelled++}}},
 }}
 const events=await collect(host.services.execute(request(),call))
 assert.equal(events.at(-1).type,'finish')
 if(id==='catpaw')assert.deepEqual(seen.map(plan=>new URL(plan.url).pathname.split('/').at(-1)),['round','event','turn'])
 else assert.equal(seen.length,1)
 if(id!=='openai-decisions')assert.equal(cancelled,1)
 for(const plan of seen){assertContract('PreparedRequest',plan);assert.deepEqual(plan.credentialRef,credentialRef)}
 await host.close()
})
test('close aborts active model reads without publishing a late result', async () => {
 if(id==='openai-decisions'){const [,,module]=await api(),host=factory(module)();await host.close();await assert.rejects(host.services.read.methods['models.list']({accountRef},context),/CLOSED/);return}
 const [,,module]=await api(),host=factory(module)({configuration});let started
 const ready=new Promise(resolve=>{started=resolve})
 const reading=host.services.read.methods['models.list']({accountRef},{...context,transport:{requestJson(){started();return new Promise(()=>{})}}})
 await ready;await host.close();await assert.rejects(reading,/CLOSED|CANCELLED/)
})
test('aborting a stalled stream completes promptly without waiting for its producer', async () => {
 const [,protocol]=await api(),controller=new AbortController();let started
 const ready=new Promise(resolve=>{started=resolve})
 const source={ [Symbol.asyncIterator](){return {next(){started();return new Promise(()=>{})},return(){return Promise.resolve({done:true})}}} }
 const reading=collect(protocol.responseEvents(source,request(),{...context,signal:controller.signal}))
 await ready;controller.abort();const events=await reading;assert.equal(events.at(-1).type,'cancelled')
})

test('Cloudflare discovery marks paid-only models without inventing missing limits',async()=>{const [,p]=await api();const models=p.modelsFromResponse({'cloudflare-workers-ai':{models:{'@cf/zai-org/glm-5.3':{name:'GLM',reasoning:true},'@cf/free':{name:'Other',limit:{context:8192},tool_call:true}}}},accountRef);assert.match(models[0].name,/Paid/);assert.equal(models[0].contextWindow,null);assert.equal(models[0].pricing,null);assert.equal(models[1].tools,true)})
test('Cloudflare account IDs and custom endpoints are never caller-controlled',async()=>{const [,p]=await api();assert.throws(()=>p.prepareRequest(request(),{...context,configuration:{accountId:'../../other'}}),/CONFIGURATION/);assert.throws(()=>p.prepareRequest({...request(),input:{...input,baseTemplate:'https://evil.invalid'}},context),/FIELDS/);assert.throws(()=>p.analyticsBody('bad" } injected'),/CONFIGURATION/)})
test('Cloudflare neurons distinguish empty buckets from unreadable or malformed buckets',async()=>{
 const [,p]=await api(),wrap=rows=>({data:{viewer:{accounts:[{aiInferenceAdaptiveGroups:rows}]}}})
 const zero=p.usageFromResponse(wrap([]),accountRef,1000);assertContract('UsageSnapshot',zero);assert.equal(zero.windows[0].used,0)
 assert.equal(p.usageFromResponse(wrap([{sum:{}}]),accountRef,1000).state,'unknown')
 const observed=p.usageFromResponse({analytics:wrap([{sum:{totalNeurons:123}}]),account:{result:{plan:{name:'Workers Paid'}}}},accountRef,1000);assert.equal(observed.windows[0].remaining,9877);assert.equal(observed.extensions.hardCap,false)
 assert.equal(p.usageFromResponse({...wrap([]),errors:[{message:'scope'}]},accountRef,1000).state,'unknown')
})
test('Cloudflare only spent-allocation code 3036 rests until UTC midnight',async()=>{const [,p]=await api();const at=Date.parse('2026-11-29T23:59:00Z');const spent=p.classifyFailure(429,{errors:[{code:3036}]},at),rate=p.classifyFailure(429,{errors:[{code:999}]},at);assert.equal(spent.details.retryAfterSeconds,60);assert.match(spent.code,/DAILY_ALLOCATION/);assert.equal(rate.details.retryAfterSeconds,undefined);assert.match(rate.code,/RATE_LIMIT/)})
test('Cloudflare generation never refreshes models.dev',async()=>{
 const [,,module]=await api();let catalogCalls=0;const host=factory(module)({configuration})
 await collect(host.services.execute(request(),{...context,transport:{requestJson:async()=>{catalogCalls++;throw Error('catalog unavailable')},requestStream:async()=>({status:200,body:sse(goodFrames()),cancel:async()=>{}})}}))
 assert.equal(catalogCalls,0);await host.close()
})
test('Cloudflare plan/analytics permission failure is unknown rather than free',async()=>{const [,,module]=await api();const host=factory(module)({configuration});const usage=await host.services.read.methods['usage.read']({accountRef},{...context,transport:{requestJson:async()=>{throw Error('forbidden')}}});assertContract('UsageSnapshot',usage);assert.equal(usage.state,'unknown');assert.equal(usage.credits,null);await host.close()})

test('blank or nonnumeric quota observations remain unknown',async()=>{const [,p]=await api();for(const value of [null,undefined,'','  ','not-a-number',false])assert.equal(p.numberOrNull(value),null);assert.equal(p.numberOrNull('0'),0)})

test('OpenAI text, tools and token usage match the product event consumer',async()=>{
 const [,p]=await api(),frames=[{choices:[{index:0,delta:{tool_calls:[{index:0,id:'call-1',function:{name:'lookup',arguments:'{"q":1}'}}]},finish_reason:null}]},{choices:[{index:0,delta:{},finish_reason:'tool_calls'}],usage:{prompt_tokens:10,completion_tokens:4,prompt_tokens_details:{cached_tokens:3},completion_tokens_details:{reasoning_tokens:2}}},'[DONE]']
 const events=await collect(p.responseEvents(sse(frames),request(),context)),tool=events.find(e=>e.type==='tool-call').payload,usage=events.find(e=>e.type==='usage').usage
 assert.equal(tool.toolId,'call-1');assert.equal(tool.name,'lookup');assert.equal(tool.fragment,'{"q":1}');assert.equal(tool.index,0)
 assert.equal(usage.windows.find(row=>row.id==='input_tokens').used,10);assert.equal(usage.windows.find(row=>row.id==='cache_read_tokens').used,3);assert.equal(usage.windows.find(row=>row.id==='reasoning_tokens').used,2)
})

const accountPath = '@cf/google/embeddinggemma-2', plainEmbedding = '@cf/baai/bge-m3'
const embeddingRequest = (model = plainEmbedding, body = { input: ['x'] }) => ({ requestId: 'fixture-embed', accountRef, modelId: model, kind: 'embedding', input: body, extensions: { ofmCredentialRef: credentialRef } })
const embeddingBase = 'https://api.cloudflare.com/client/v4/accounts/' + configuration.accountId
test('Cloudflare embeddings stay on /ai/v1 unless embeddinggemma-2 needs /ai/run', async () => {
  const [, p] = await api()
  const plain = p.prepareRequest(embeddingRequest(), context)
  assertContract('PreparedRequest', plain)
  assert.equal(plain.url, embeddingBase + '/ai/v1/embeddings')
  assert.equal(plain.transport, 'http'); assert.equal(plain.responseProtocol, 'openai-embedding')
  assert.equal(plain.headers.accept, 'application/json')
  const run = p.prepareRequest(embeddingRequest(accountPath), context)
  assert.equal(run.url, embeddingBase + '/ai/run/' + accountPath)
  assert.deepEqual(run.body, { input: ['x'], model: accountPath })
  assert.equal(p.runEndpoint(embeddingBase + '/ai/v1', plainEmbedding), null)
})
test('Cloudflare embeddings skip the chat catalog guard that still refuses an unknown chat model', async () => {
  const [, p] = await api()
  const models = [{ id: '@cf/other-model' }]
  assert.doesNotThrow(() => p.prepareRequest(embeddingRequest('@cf/intl/not-in-catalog'), { ...context, models }))
  assert.throws(() => p.prepareRequest(request(), { ...context, models }), /MODEL_UNKNOWN/)
  assert.doesNotThrow(() => p.prepareRequest(request(), { ...context, models: [] }))
})
test('Cloudflare unwraps the run endpoint result and keeps a bare reply as it came', async () => {
  const [, p] = await api()
  const list = { object: 'list', data: [{ object: 'embedding', index: 0, embedding: [0.5, 0.25] }], usage: { prompt_tokens: 3, total_tokens: 3 } }
  assert.deepEqual(p.unwrapRunPayload({ result: list, success: true, errors: [] }), list)
  assert.deepEqual(p.unwrapRunPayload(list), list)
  assert.deepEqual(p.unwrapRunPayload({ result: list, success: false }), { result: list, success: false })
  const events = await collect(p.responseEvents({ result: list, success: true, errors: [], messages: [] }, embeddingRequest(accountPath), context))
  assert.equal(events.at(-1).type, 'finish')
  assert.deepEqual(events.at(-1).result.output.data, [{ index: 0, embedding: [0.5, 0.25] }])
  assert.equal(events.find(e => e.type === 'usage').usage.windows[0].used, 3)
  const bare = await collect(p.responseEvents(list, embeddingRequest(), context))
  assert.deepEqual(bare.at(-1).result.output.data, [{ index: 0, embedding: [0.5, 0.25] }])
})
test('Cloudflare refuses a malformed embedding payload', async () => {
  const [, p] = await api()
  const bad = await collect(p.responseEvents({ data: [{ embedding: ['x'] }] }, embeddingRequest(), context))
  assert.equal(bad.at(-1).type, 'error')
  assert.ok(!bad.some(event => event.type === 'finish'))
})
test('Cloudflare accepts one embedding payload and refuses a second one for the same state', async () => {
  const [, p] = await api()
  const single = await collect(p.responseEvents({ data: [{ embedding: [0.1] }] }, embeddingRequest(), context))
  assert.equal(single.at(-1).type, 'finish')
  const state = {}, request_ = embeddingRequest()
  p.decodePayload({ data: [{ embedding: [0.1] }] }, state, request_)
  assert.throws(() => p.decodePayload({ data: [{ embedding: [0.2] }] }, state, request_), /DUPLICATE_FINISH/)
})
test('Cloudflare marks inkling-2-small as a paid model', async () => {
  const [, p] = await api()
  const rows = p.modelsFromResponse({ 'cloudflare-workers-ai': { models: { '@cf/thinkingmachines/inkling-2-small': { name: 'Inkling 2 Small' } } } }, accountRef)
  assert.equal(rows[0].extensions.paidOnly, true)
  assert.match(rows[0].name, /Paid/)
})
test('Cloudflare embedding input rejects undeclared fields and an empty input', async () => {
  const [, p] = await api()
  assert.throws(() => p.prepareRequest(embeddingRequest(plainEmbedding, { input: [] }), context), /INPUT_EMBEDDING/)
  assert.throws(() => p.prepareRequest(embeddingRequest(plainEmbedding, { input: 'x', stream: true }), context), /INPUT|FIELD/)
})
