import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { assertContract } from '../../../sdk/index.mjs'
const meta = {"id": "sap-aicore", "pid": "sap-aicore", "factory": "SapAICore", "kind": "responses", "model": "gpt-6", "input": {"input": "hello"}, "url": "https://api.ai.prod.eu10.hana.ondemand.com/v2/inference/deployments/d1/responses", "method": "service-key", "auth": {"authUrl": "https://tenant.authentication.eu10.hana.ondemand.com", "baseUrl": "https://api.ai.prod.eu10.hana.ondemand.com", "clientId": "client", "clientSecret": "client-secret", "resourceGroup": "default"}}
const ID = meta.id, PID = meta.pid, root = new URL('../', import.meta.url)
const accountRef = { packageId: ID, providerId: PID, accountId: 'fixture-a' }
const credentialRef = { id: 'fixture-credential', revision: 1 }
const envelope = () => ({ requestId: 'request-1', kind: meta.kind, modelId: meta.model, accountRef: structuredClone(accountRef), input: structuredClone(meta.input), extensions: { ofmCredentialRef: structuredClone(credentialRef) } })
const deployment = { id: 'gpt-6', deploymentId: 'd1', aiOrigin: 'https://api.ai.prod.eu10.hana.ondemand.com', wire: 'openai-responses', resourceGroup: 'default', activeVersion: '2026-11-01', upstreamId: 'gpt-6', contextWindow: null, maxOutput: null, inputModalities: ['text'] }
const call = (extra = {}) => ({ packageId: ID, providerId: PID, artifactDigest: 'a'.repeat(64), accountRef: structuredClone(accountRef), credentialRef: structuredClone(credentialRef), expectedRevision: 1, catalogModels: [structuredClone(deployment)], ...extra })
async function modules() {
  assert.ok(fs.existsSync(new URL('main.mjs', root)), 'the assigned provider implementation must exist')
  return { main: await import('../main.mjs'), p: await import('../protocol.mjs'), h: await import('../host.mjs') }
}
const fixtureCatalog = () => ID === 'river' ? { data: [{ id: meta.model }, { id: 'future-model' }] } : ID === 'astudio' ? { data: { models: [{ slug: meta.model, context_window: 1234, max_output_tokens: 321, supported_reasoning_levels: [{ effort: 'high' }] }] } } : {}
function ports(extra = {}) { return { authPorts: { bootstrapJson: async () => fixtureCatalog(), withCredential: async (_ref, callback) => callback({ credential: { secrets: { accessToken: 'fixture-key', modelBearerToken: 'fixture-key' } } }) }, sapPort: { exchange: async () => ({ access_token: 'sap-token', expires_in: 3600, token_type: 'Bearer' }), discover: async () => ({ deployments: [], configurations: [], catalog: { resources: [] } }), requestStream: async () => chunks(successWire()) }, ...extra } }
const factory = h => h['create' + meta.factory + 'HostServices']
const register = m => m['create' + meta.factory + 'ProviderRegistration']
async function collect(stream) { const out = []; for await (const event of stream) { assertContract('ExecuteEvent', event); out.push(event) }; return out }
async function* chunks(text) { const b = new TextEncoder().encode(text); for (let i = 0; i < b.length; i += 3) yield b.subarray(i, i + 3) }
const sse = rows => rows.map(row => 'data: ' + (typeof row === 'string' ? row : JSON.stringify(row)) + '\n\n').join('')
function successWire() {
  if (ID === 'magnific-api') return JSON.stringify({ data: { task_id: 'task1', status: 'COMPLETED', generated: ['https://cdn.example/image.png'] } })
  if (ID === 'orcaterm') return sse([{ content: '你好' }, '[DONE]'])
  if (meta.kind === 'responses') return sse([{ type: 'response.output_text.delta', delta: '你好' }, { type: 'response.completed', response: { status: 'completed' } }])
  return sse([{ choices: [{ delta: { content: '你好' }, finish_reason: null }] }, { choices: [{ delta: {}, finish_reason: 'stop' }] }, '[DONE]'])
}
test('manifest identity, provider descriptor and permission contract', async () => { const { p } = await modules(), m = JSON.parse(fs.readFileSync(new URL('ofm-plugin.json', root), 'utf8')); assertContract('ManifestV3', m); assert.equal(m.id, ID); assert.equal(m.version, '0.1.1'); assert.equal(m.kind, 'provider'); assert.deepEqual(m.contributes.providers, [p.descriptor]); assert.equal(m.permissions.storage, false); assert.deepEqual(m.permissions.helpers, []) })
test('exact nine-file build contains contract test and true provenance', async () => { const b = JSON.parse(fs.readFileSync(new URL('ofm-build.json', root), 'utf8')); assert.equal(b.files.length, 9); assert.ok(b.files.includes('tests/contract.test.mjs')); for (const f of b.files) assert.ok(fs.statSync(new URL(f, root)).isFile()); const s = JSON.parse(fs.readFileSync(new URL('source.json', root), 'utf8')); assert.equal(s.upstream.repository.directory, 'packages/' + ID); assert.equal(s.upstream.commit, 'd065859462647722214164d5112279815d70d0c5'); assert.equal(s.verification.npmRegistry, 'HTTP_404_NOT_PUBLISHED'); assert.equal(s.acceptance.realUpstream, 'NOT_RUN') })
test('factory validates all identity fields and both loader contracts', async () => { const { main } = await modules(); for (const contract of ['ofm-provider-api/3', 'ofm-native-mechanism/1']) { const p = await main.createPlugin({ packageId: ID, version: '0.1.1', contract }); assert.equal(typeof p.providers[PID]['request.prepare'], 'function') }; for (const bad of [{ packageId: 'other' }, { version: '9.0.0' }, { contract: 'bad' }]) await assert.rejects(main.createPlugin({ packageId: ID, version: '0.1.1', contract: 'ofm-provider-api/3', ...bad })) })
test('registration binds an artifact digest', async () => { const { main } = await modules(); assert.throws(() => register(main)({ artifactDigest: 'bad', ...ports() })); const r = register(main)({ artifactDigest: 'a'.repeat(64), ...ports() }); assert.equal(r.packageId, ID); assert.equal(r.providerId, PID); assert.equal(r.artifactDigest.length, 64); await r.close() })
test('missing host ports fail explicitly', async () => { const { h } = await modules(); assert.throws(() => factory(h)(), /PORT|REQUIRED|READY/) })
test('unknown and inherited configurations are refused', async () => { const { h } = await modules(); for (const configuration of [{ url: 'https://evil.example' }, { headers: {} }, Object.create({ arbitrary: true }), JSON.parse('{"__proto__":{"polluted":true}}')]) assert.throws(() => factory(h)({ ...ports(), configuration })) })
test('request constructs exact reviewed URL method body and credential reference', async () => { const { p } = await modules(); const r = envelope(), copy = structuredClone(r), plan = p.prepareRequest(r, call()); assertContract('PreparedRequest', plan); assert.equal(plan.method, 'POST'); assert.equal(plan.url, meta.url); assert.deepEqual(plan.credentialRef, credentialRef); assert.deepEqual(r, copy); assert.ok(!JSON.stringify(plan).includes('fixture-key')); assert.ok(!('authorization' in (plan.headers ?? {}))) })
test('account substitution and missing credential are refused', async () => { const { p } = await modules(); assert.throws(() => p.prepareRequest(envelope(), call({ accountRef: { ...accountRef, accountId: 'other' } }))); const r = envelope(); delete r.extensions; assert.throws(() => p.prepareRequest(r, call())) })
test('authority and credential injection are refused', async () => { const { p } = await modules(); for (const key of ['url', 'headers', 'apiKey', 'base_url']) { const r = envelope(); r.input[key] = 'injected'; assert.throws(() => p.prepareRequest(r, call())) }; const r = envelope(); r.url = 'https://evil.example'; assert.throws(() => p.prepareRequest(r, call())) })
test('nested prototype pollution is rejected', async () => { const { p } = await modules(); const r = envelope(); r.input.extra = JSON.parse('{"nested":{"constructor":{"prototype":{"polluted":true}}}}'); assert.throws(() => p.prepareRequest(r, call())); assert.equal({}.polluted, undefined) })
test('model catalog is account scoped and keeps unknown facts unknown', async () => { const { p } = await modules(); const rows = p.listModels(fixtureCatalog(), accountRef, 123); assert.ok(Array.isArray(rows)); for (const m of rows) { assertContract('ModelDescriptor', m); assert.equal(m.providerId, PID); assert.deepEqual(m.accountRef, accountRef) }; if (ID === 'river') assert.equal(rows.find(m => m.id === 'future-model').contextWindow, null); if (ID === 'orcaterm') { assert.equal(rows.length, 9); assert.ok(rows.every(m => m.contextWindow === null && m.tools === false)) }; if (ID === 'magnific-api') assert.equal(rows.length, 20); if (ID === 'sap-aicore') assert.equal(rows.length, 0) })
test('unknown quota never becomes a synthetic zero', async () => { const { p } = await modules(); const u = p.usageFromPayload({}, accountRef, 123); assertContract('UsageSnapshot', u); assert.equal(u.state, 'unknown'); assert.equal(u.credits, null); assert.ok(u.windows.every(w => w.used === null)) })
test('split multibyte response finishes exactly once', async () => { const { p } = await modules(); const e = await collect(p.responseEvents(chunks(successWire()), envelope(), {})); assert.equal(e.filter(x => x.type === 'finish').length, 1); assert.equal(e.filter(x => x.type === 'error').length, 0); if (ID !== 'magnific-api') assert.ok(e.some(x => x.type === 'text' && x.payload.text.includes('你好'))) })
test('error is terminal and does not leak diagnostic text', async () => { const { p } = await modules(); const e = await collect(p.responseEvents(chunks(sse([{ error: { message: 'secret must not leak' } }])), envelope(), {})); assert.ok(e.some(x => x.type === 'error')); assert.ok(!e.some(x => x.type === 'finish')); assert.ok(!JSON.stringify(e).includes('secret must not leak')) })
test('silent EOF is not success', async () => { const { p } = await modules(); const e = await collect(p.responseEvents(chunks(''), envelope(), {})); assert.equal(e.at(-1).type, 'error'); assert.ok(!e.some(x => x.type === 'finish')) })
test('duplicate terminals are rejected', async () => { const { p } = await modules(); const e = await collect(p.responseEvents(chunks(sse(['[DONE]', '[DONE]'])), envelope(), {})); assert.equal(e.at(-1).type, 'error'); assert.ok(!e.some(x => x.type === 'finish')) })
test('cancellation cannot finish', async () => { const { p } = await modules(); const c = new AbortController(); c.abort(); const e = await collect(p.responseEvents(chunks(successWire()), envelope(), { signal: c.signal })); assert.equal(e.at(-1).type, 'cancelled'); assert.ok(!e.some(x => x.type === 'finish')) })
test('authentication returns secrets only in private credential result', async () => { const { h } = await modules(), host = factory(h)(ports()); const r = await host.adapter.begin({ transactionId: 'txn', nonce: 'n'.repeat(24), method: { id: meta.method }, input: structuredClone(meta.auth) }); assert.equal(r.state, 'completed'); assert.ok(Object.keys(r.credential.secrets).length); assert.ok(!JSON.stringify(r.presentation ?? {}).includes('fixture-key')); await host.close() })
test('authentication rejects unknown method and unknown input', async () => { const { h } = await modules(), host = factory(h)(ports()); for (const patch of [{ method: { id: 'other' } }, { input: { ...meta.auth, url: 'https://evil.example' } }]) await assert.rejects(host.adapter.begin({ transactionId: 'txn', nonce: 'n'.repeat(24), method: { id: meta.method }, input: meta.auth, ...patch })); await host.close() })
test('read services validate account scope before I/O', async () => { const { h } = await modules(), host = factory(h)(ports()); await assert.rejects(host.services.read.methods['models.list']({ accountRef: { ...accountRef, accountId: 'other' } }, call())); await host.close() })
test('cleanup is idempotent and denies future work', async () => { const { h } = await modules(), host = factory(h)(ports()); await host.close(); await host.close(); await assert.rejects(host.services.read.methods['models.list']({ accountRef }, call()), /CLOSED/); await assert.rejects(host.adapter.begin({ transactionId: 'txn', nonce: 'n'.repeat(24), method: { id: meta.method }, input: meta.auth }), /CLOSED/) })
test('entry graph has no ambient authority or dynamic imports', async () => { await modules(); const seen = new Set(); function scan(url) { if (seen.has(url.href)) return; seen.add(url.href); const code = fs.readFileSync(url, 'utf8'); assert.doesNotMatch(code, /\b(?:Buffer|process|require|fetch|crypto|setInterval|queueMicrotask|atob|btoa|WebAssembly)\b|\b(?:eval|Function|import)\s*\(/); for (const m of code.matchAll(/(?:from\s*|import\s*)['"]([^'"]+)['"]/g)) { assert.match(m[1], /^\.\.?\//); const next = new URL(m[1], url); assert.ok(next.href.startsWith(root.href)); scan(next) } }; scan(new URL('main.mjs', root)); assert.ok(seen.size >= 2) })
test('temporary-file VM validates actual request response and cancellation paths', async () => {
  await modules()
  const script = `
    import assert from 'node:assert/strict'
    import fs from 'node:fs'
    import { SourceTextModule, createContext } from 'node:vm'
    const root = new URL(${JSON.stringify(root.href)})
    const context = createContext({ setTimeout, clearTimeout, TextEncoder, TextDecoder, AbortController, URL, URLSearchParams, structuredClone, console: Object.freeze({ log() {}, warn() {}, error() {} }) }, { codeGeneration: { strings: false, wasm: false } }), modules = new Map()
    function load(url) { if (modules.has(url.href)) return modules.get(url.href); const m = new SourceTextModule(fs.readFileSync(url, 'utf8'), { context, identifier: url.href, importModuleDynamically() { throw new Error('DYNAMIC_IMPORT_DENIED') } }); modules.set(url.href, m); return m }
    const entry = load(new URL('main.mjs', root)); await entry.link((s, ref) => { if (!s.startsWith('./') && !s.startsWith('../')) throw new Error('HOST_IMPORT_DENIED'); return load(new URL(s, ref.identifier)) }); await entry.evaluate()
    const plugin = await entry.namespace.createPlugin(${JSON.stringify({ packageId: ID, version: '0.1.1', contract: 'ofm-native-mechanism/1' })})
    const raw = ${JSON.stringify(envelope())}, call = ${JSON.stringify(call())}
    assert.equal(plugin.providers[${JSON.stringify(PID)}]['request.prepare'](raw, call).url, ${JSON.stringify(meta.url)})
    const p = load(new URL('protocol.mjs', root)).namespace, collect = async s => { const a=[]; for await(const e of s) a.push(e); return a }
    const source = async function*(){ yield new TextEncoder().encode(${JSON.stringify(successWire())}) }
    assert.equal((await collect(p.responseEvents(source(), raw, {}))).at(-1).type, 'finish')
    assert.equal((await collect(p.responseEvents((async function*(){})(), raw, {}))).at(-1).type, 'error')
    const c = new AbortController(); c.abort(); assert.equal((await collect(p.responseEvents(source(), raw, { signal: c.signal }))).at(-1).type, 'cancelled')
  `
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'provider-vm-'))
  const scriptPath = path.join(dir, 'vm-check.mjs')
  fs.writeFileSync(scriptPath, script)
  let result
  try { result = spawnSync(process.execPath, ['--experimental-vm-modules', scriptPath], { encoding: 'utf8', timeout: 15000, windowsHide: true }) }
  finally { fs.rmSync(dir, { recursive: true, force: true }) }
  assert.equal(result.status, 0, result.error ? String(result.error) : (result.stderr || result.stdout))
})

test('credential reference must match the scoped host lease', async () => { const { p } = await modules(); const r=envelope();r.extensions.ofmCredentialRef={id:'other-credential',revision:2};assert.throws(()=>p.prepareRequest(r,call()),/CREDENTIAL|SCOPE/) })
test('request bodies are bounded and accessors are never evaluated', async () => {const {p}=await modules();let called=false;const r=envelope();Object.defineProperty(r.input,'url',{enumerable:true,get(){called=true;return 'https://evil.example'}});assert.throws(()=>p.prepareRequest(r,call()));assert.equal(called,false);const huge=envelope();if(meta.kind==='image')huge.input.prompt='x'.repeat(1100000);else if(meta.kind==='responses')huge.input.input='x'.repeat(1100000);else huge.input.messages[0].content='x'.repeat(1100000);assert.throws(()=>p.prepareRequest(huge,call()),/LARGE|LIMIT/)})
test('error after explicit completion cannot emit finish',async()=>{const {p}=await modules();const e=await collect(p.responseEvents(chunks(sse(['[DONE]',{error:{message:'failed'}}])),envelope(),{}));assert.equal(e.at(-1).type,'error');assert.ok(!e.some(row=>row.type==='finish'))})
test('abort interrupts a pending iterator and releases it',async()=>{const {p}=await modules();const controller=new AbortController();let returned=0;const source={[Symbol.asyncIterator](){return this},next(){return new Promise(()=>{})},return(){returned++;return Promise.resolve({done:true})}};const reading=collect(p.responseEvents(source,envelope(),{signal:controller.signal}));await new Promise(resolve=>setTimeout(resolve,5));controller.abort();const events=await reading;assert.equal(events.at(-1).type,'cancelled');assert.equal(returned,1)})

function sapDiscovery(name='gpt-6',executable='azure-openai',version='2026-11-01'){return{deployments:[{id:'d1',configurationId:'c1',status:'RUNNING',deploymentUrl:deployment.aiOrigin+'/v2/inference/deployments/d1',details:{resources:{backendDetails:{model:{name,version}}}}}],configurations:[{id:'c1',scenarioId:'foundation-models',executableId:executable,parameterBindings:[{key:'modelName',value:name},{key:'modelVersion',value:version}]}],catalog:{resources:[{model:name,...(executable==='aws-bedrock'?{provider:'Anthropic',displayName:'Claude Opus 4.8'}:{}),allowedScenarios:[{scenarioId:'foundation-models',executableId:executable}],versions:[{name:version,streamingSupported:true,inputTypes:['text'],contextLength:200000}]}]}}}
const sapScope={aiOrigin:deployment.aiOrigin,resourceGroup:'default'}
test('SAP destinations and credential JSON are bounded to reviewed tenant host families',async()=>{const {p}=await modules();assert.equal(p.serviceKey(meta.auth).aiOrigin,deployment.aiOrigin);for(const baseUrl of ['https://evil.example','http://api.ai.prod.eu10.hana.ondemand.com','https://api.ai.prod.eu10.hana.ondemand.com/../admin','https://api.ai.prod.eu10.hana.ondemand.com/v2?x=1','https://api.ai.prod.eu10.hana.ondemand.com:443/']){assert.throws(()=>p.serviceKey({...meta.auth,baseUrl}))};assert.throws(()=>p.serviceKey({...meta.auth,clientId:'has:colon'}))})
test('pure JS Basic encoding matches RFC 4648 vectors',async()=>{const {p}=await modules();for(const [raw,encoded]of [['',''],['f','Zg=='],['fo','Zm8='],['foo','Zm9v'],['foobar','Zm9vYmFy']])assert.equal(p.encodeBase64(raw),encoded)})
test('SAP discovery requires deployment configuration catalog and active-version agreement',async()=>{const {p}=await modules(),payload=sapDiscovery(),rows=p.listModels(payload,accountRef,Date.now(),sapScope);assert.equal(rows.length,1);assertContract('ModelDescriptor',rows[0]);assert.equal(rows[0].id,'gpt-6');assert.equal(rows[0].contextWindow,200000);const wrong=sapDiscovery();wrong.deployments[0].details.resources.backendDetails.model.version='different';assert.deepEqual(p.listModels(wrong,accountRef,Date.now(),sapScope),[]);const redirected=sapDiscovery();redirected.deployments[0].deploymentUrl='https://evil.example/v2/inference/deployments/d1';assert.deepEqual(p.listModels(redirected,accountRef,Date.now(),sapScope),[]);assert.deepEqual(p.listModels(sapDiscovery('gpt-5'),accountRef,Date.now(),sapScope),[])})
test('SAP Claude canonical identity and version-one request policy are preserved',async()=>{const {p}=await modules();assert.equal(p.claudeIdentity('anthropic--claude-4.8-opus','Claude Opus 4.8'),'claude-opus-4-8');assert.throws(()=>p.claudeIdentity('anthropic--claude-4.8-opus','Claude Sonnet 4.6'));const rows=p.listModels(sapDiscovery('anthropic--claude-4.8-opus','aws-bedrock','1'),accountRef,Date.now(),sapScope);assert.equal(rows[0].maxOutput,128000);const request={...envelope(),kind:'messages',modelId:rows[0].id,input:{messages:[{role:'user',content:'hello'}],max_tokens:100,stream:true,metadata:{user_id:'client-only'}}};const prepared=p.prepareRequest(request,call({catalogModels:rows}));assert.ok(prepared.url.endsWith('/invoke-with-response-stream'));assert.equal(prepared.body.anthropic_version,'bedrock-2023-05-31');assert.equal(prepared.body.model,undefined);assert.equal(prepared.body.metadata,undefined);request.input.temperature=1;assert.throws(()=>p.prepareRequest(request,call({catalogModels:rows})),/POLICY/);const newer=p.listModels(sapDiscovery('anthropic--claude-4.8-opus','aws-bedrock','2'),accountRef,Date.now(),sapScope);assert.equal(newer[0].maxOutput,null)})
test('SAP selects lowest compatible deployment ID and excludes retired catalog versions',async()=>{const {p}=await modules(),data=sapDiscovery();data.deployments.push({...structuredClone(data.deployments[0]),id:'d0',deploymentUrl:deployment.aiOrigin+'/v2/inference/deployments/d0'});assert.equal(p.listModels(data,accountRef,Date.now(),sapScope)[0].extensions.deploymentId,'d0');data.catalog.resources[0].versions[0].retirementDate='2020-01-01';assert.deepEqual(p.listModels(data,accountRef,Date.now(),sapScope),[])})
test('SAP host binds OAuth form policy and discovery to private account credentials',async()=>{const {h}=await modules();let exchanged;const creds={secrets:{aiOrigin:deployment.aiOrigin,resourceGroup:'default',accessToken:'private-access'}};const host=factory(h)({authPorts:{withCredential:async(_ref,fn)=>fn({credential:creds})},sapPort:{exchange:async(plan,options)=>{exchanged={plan,options};return{access_token:'private-access',expires_in:3600}},discover:async(plan,options)=>{assert.equal(plan.origin,deployment.aiOrigin);assert.equal(plan.limits.maxRows,4096);assert.equal(options.credential.secrets.accessToken,'private-access');return sapDiscovery()},requestStream:async()=>chunks(successWire())}});const signed=await host.adapter.begin({transactionId:'txn',nonce:'n'.repeat(24),method:{id:'service-key'},input:meta.auth});assert.equal(exchanged.plan.authentication.kind,'basic');assert.equal(exchanged.plan.body,'grant_type=client_credentials');assert.equal(exchanged.options.redirect,'error');assert.ok(!JSON.stringify(exchanged.plan).includes('client-secret'));assert.equal(signed.credential.secrets.accessToken,'private-access');const rows=await host.services.read.methods['models.list']({accountRef},call());assert.equal(rows[0].id,'gpt-6');const events=await collect(host.services.execute(envelope(),call()));assert.equal(events.at(-1).type,'finish');await host.close()})
test('SAP token usage from native Responses is not fabricated',async()=>{const {p}=await modules(),wire=sse([{type:'response.output_text.delta',delta:'ok'},{type:'response.completed',response:{status:'completed',usage:{input_tokens:7,output_tokens:5,total_tokens:12}}}]),events=await collect(p.responseEvents(chunks(wire),envelope(),{}));assert.equal(events.find(row=>row.type==='usage')?.usage.windows[0].used,12)})

test('native request profiles preserve prepared headers and unambiguous bounded paths',async()=>{const {p,h}=await modules(),host=factory(h)(ports());const signatures=new Set();for(const profile of Object.values(host.requestProfiles)){const signature=JSON.stringify([profile.origin,profile.method,profile.path,profile.queryValues??{}]);assert.ok(!signatures.has(signature),'duplicate profile '+signature);signatures.add(signature);for(const part of profile.path.split('/'))if(/^\{.*\}$/.test(part)){const name=part.slice(1,-1);assert.equal(typeof profile.pathParams?.[name]?.pattern,'string','path parameter must be bounded')}}if(ID!=='sap-aicore'){const prepared=p.prepareRequest(envelope(),call()),url=new URL(prepared.url),candidates=Object.values(host.requestProfiles).filter(profile=>profile.origin===url.origin&&profile.path===url.pathname&&profile.method===prepared.method);assert.equal(candidates.length,1);const profile=candidates[0],fixed=Object.fromEntries(Object.entries({...profile.staticHeaders,...profile.fixedHeaders}).map(([k,v])=>[k.toLowerCase(),v]));for(const [key,value]of Object.entries(prepared.headers)){if(fixed[key]!==undefined)assert.equal(fixed[key],value);else{const rule=profile.headers?.[key];assert.ok(rule,'prepared header must survive native policy');if(rule.const!==undefined)assert.equal(rule.const,value);if(rule.enum)assert.ok(rule.enum.includes(value))}}}await host.close()})

test('SAP Responses validation enforces stateless storage, tools, reasoning include and image capability',async()=>{
 const {p}=await modules(), req=input=>({...envelope(),input})
 const prepared=p.prepareRequest(req({input:'hello',reasoning:{effort:'low'},tools:[{type:'function',name:'lookup',parameters:{type:'object'}}],background:false}),call())
 assert.equal(prepared.body.store,false); assert.equal(prepared.body.background,false); assert.deepEqual(prepared.body.include,['reasoning.encrypted_content'])
 assert.throws(()=>p.prepareRequest(req({input:'hello',store:true}),call()),/INVALID_STORE/)
 assert.throws(()=>p.prepareRequest(req({input:'hello',background:true}),call()),/INVALID_BACKGROUND/)
 assert.throws(()=>p.prepareRequest(req({input:'hello',include:['other']}),call()),/INVALID_INCLUDE/)
 assert.throws(()=>p.prepareRequest(req({input:'hello',tools:[{type:'web_search'}]}),call()),/INVALID_TOOLS/)
 assert.throws(()=>p.prepareRequest(req({input:'hello',tool_choice:{type:'function',name:'missing'}}),call()),/INVALID_TOOL_CHOICE/)
 const imageInput={input:[{role:'user',content:[{type:'input_image',image_url:'data:image/png;base64,YWJj',detail:'auto'}]}]}
 assert.throws(()=>p.prepareRequest(req(imageInput),call()),/IMAGE_UNSUPPORTED/)
 const capable={...structuredClone(deployment),inputModalities:['text','image']}
 const withImage=p.prepareRequest(req(imageInput),call({catalogModels:[capable]})); assert.deepEqual(withImage.body.input[0].content[0].type,'input_image')
 assert.throws(()=>p.prepareRequest(req({input:[{type:'function_call_output',call_id:'c1',output:[{type:'input_image',image_url:'https://example.com/a.png'}]}]}),call()),/IMAGE_UNSUPPORTED/)
})

test('SAP Responses accepts standard role-specific text blocks and gates multimodal tool results',async()=>{
 const {p}=await modules(), req=input=>({...envelope(),input}), capable={...structuredClone(deployment),inputModalities:['text','image']}
 const mixed={input:[{role:'user',content:[{type:'input_text',text:'describe'},{type:'input_image',image_url:'data:image/png;base64,YWJj',detail:'auto'}]}]}
 assert.throws(()=>p.prepareRequest(req(mixed),call()),/IMAGE_UNSUPPORTED/)
 const prepared=p.prepareRequest(req(mixed),call({catalogModels:[capable]}))
 assert.deepEqual(prepared.body.input[0].content.map(part=>part.type),['input_text','input_image'])
 const history={input:[{type:'message',role:'developer',content:[{type:'input_text',text:'rules'}]},{role:'user',content:[{type:'text',text:'question'}]},{type:'message',role:'assistant',content:[{type:'output_text',text:'answer'},{type:'text',text:'continued'},{type:'refusal',refusal:'declined'}]}]}
 const accepted=p.prepareRequest(req(history),call())
 assert.deepEqual(accepted.body.input.map(item=>item.role),['developer','user','assistant'])
 assert.deepEqual(accepted.body.input[2].content.map(part=>part.type),['output_text','text','refusal'])
 const tool={input:[{type:'function_call_output',call_id:'c1',output:[{type:'input_text',text:'result'},{type:'input_image',image_url:'https://example.com/a.png'}]}]}
 assert.throws(()=>p.prepareRequest(req(tool),call()),/IMAGE_UNSUPPORTED/)
 const toolOutput=p.prepareRequest(req(tool),call({catalogModels:[capable]}))
 assert.deepEqual(toolOutput.body.input[0].output.map(part=>part.type),['input_text','input_image'])
 for(const input of [
  [{role:'user',content:[{type:'output_text',text:'wrong direction'}]}],
  [{role:'assistant',content:[{type:'input_text',text:'wrong direction'}]}],
  [{role:'assistant',content:[{type:'refusal',refusal:42}]}],
  [{type:'function_call_output',call_id:'c1',output:[{type:'output_text',text:'wrong direction'}]}]
 ]) assert.throws(()=>p.prepareRequest(req({input}),call({catalogModels:[capable]})),/UNSUPPORTED_CONTENT|INVALID_CONTENT/)
})

test('SAP Claude Messages validation covers thinking, tools, multimodal gating and baseline policy',async()=>{
 const {p}=await modules(), rows=p.listModels(sapDiscovery('anthropic--claude-4.8-opus','aws-bedrock','1'),accountRef,Date.now(),sapScope), messagesRequest=input=>({...envelope(),kind:'messages',modelId:rows[0].id,input})
 const base={messages:[{role:'user',content:[{type:'text',text:'hello'}]}],max_tokens:100}
 const prepared=p.prepareRequest(messagesRequest({...base,thinking:{type:'adaptive'},tools:[{type:'custom',name:'lookup',input_schema:{type:'object'},eager_input_streaming:true}],tool_choice:{type:'tool',name:'lookup'}}),call({catalogModels:rows}))
 assert.equal(prepared.body.tools[0].eager_input_streaming,undefined); assert.equal(prepared.body.tool_choice.name,'lookup')
 const newerRows=p.listModels(sapDiscovery('anthropic--claude-4.8-opus','aws-bedrock','2'),accountRef,Date.now(),sapScope)
 assert.throws(()=>p.prepareRequest(messagesRequest({...base,thinking:{type:'enabled'}}),call({catalogModels:newerRows})),/INVALID_THINKING/)
 assert.throws(()=>p.prepareRequest(messagesRequest({...base,thinking:{type:'disabled',budget_tokens:10}}),call({catalogModels:newerRows})),/INVALID_THINKING/)
 assert.throws(()=>p.prepareRequest(messagesRequest({...base,tools:[{type:'web_search',name:'web',input_schema:{}}]}),call({catalogModels:rows})),/INVALID_TOOLS/)
 assert.throws(()=>p.prepareRequest(messagesRequest({...base,tool_choice:{type:'tool',name:'missing'}}),call({catalogModels:rows})),/INVALID_TOOL_CHOICE/)
 const imageBlock={type:'image',source:{type:'base64',media_type:'image/png',data:'YWJj'}}
 assert.throws(()=>p.prepareRequest(messagesRequest({...base,messages:[{role:'user',content:[imageBlock]}]}),call({catalogModels:rows})),/IMAGE_UNSUPPORTED/)
 const payload=sapDiscovery('anthropic--claude-4.8-opus','aws-bedrock','1'); payload.catalog.resources[0].versions[0].inputTypes=['text','image']
 const capableRows=p.listModels(payload,accountRef,Date.now(),sapScope), accepted=p.prepareRequest(messagesRequest({...base,messages:[{role:'user',content:[imageBlock]}]}),call({catalogModels:capableRows}))
 assert.equal(accepted.body.messages[0].content[0].type,'image')
})

test('SAP discovery cache reuses successful results until refresh and expiry',async()=>{
 const {h}=await modules(); let discoveries=0
 const host=factory(h)(ports({authPorts:{withCredential:async(_ref,fn)=>fn({credential:{secrets:{aiOrigin:deployment.aiOrigin,resourceGroup:'default',accessToken:'private-access'}}})},sapPort:{exchange:async()=>({access_token:'sap-token',expires_in:3600}),discover:async()=>{discoveries++;return sapDiscovery()},requestStream:async()=>chunks(successWire())}}))
 const first=await host.services.read.methods['models.list']({accountRef},call()), second=await host.services.read.methods['models.list']({accountRef},call())
 assert.equal(discoveries,1); assert.equal(second[0].id,first[0].id)
 await host.services.read.methods['models.refresh']({accountRef},call()); assert.equal(discoveries,2)
 await host.close()
})
