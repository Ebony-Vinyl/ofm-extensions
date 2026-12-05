import test, { after } from 'node:test'
import strictAssert from 'node:assert/strict'
import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { spawnSync } from 'node:child_process'
import { assertContract } from '../../../sdk/index.mjs'
import { allVectors, vectors, anonymousVectors, expectedPage } from './fixtures.mjs'
let assertions = 0
const assert = new Proxy(strictAssert, { get(target, key) { const value = target[key]; return typeof value === 'function' ? (...args) => { assertions++; return value(...args) } : value } })
after(() => console.log(`contractAssertions ${assertions}`))
let loaded
async function subject() {
  assert.ok(existsSync(new URL('../main.mjs', import.meta.url)), 'websearch entry point must exist')
  loaded ??= Promise.all([import('../main.mjs'),import('../protocol.mjs'),import('../host.mjs')]).then(([a,b,c]) => ({...a,...b,...c}))
  return loaded
}
const factory = { contract:'ofm-native-mechanism/1',packageId:'tools-websearch',version:'0.1.0' }
const ref = (id = 'anysearch') => ({packageId:factory.packageId,providerId:id,accountId:'fixture'})
const ctx = (id = 'anysearch') => ({accountRef:ref(id),requestId:'web-test',credentialRef:{id:'fixture-credential',revision:1},expectedRevision:1,signal:new AbortController().signal})
const request = (id = 'anysearch', input = {query:' search   fixture ',count:3}) => ({requestId:'web-test',kind:'tool',accountRef:ref(id),input:{toolId:'websearch',input}})
const code = value => ({code:value})
const collect = async rows => {const out=[];for await(const row of rows)out.push(row);return out}
async function* records(...rows) {yield* rows}
function wire(value, headers = {}, status = 200) {
  const bytes = new TextEncoder().encode(typeof value === 'string' ? value : JSON.stringify(value))
  return { status, headers:{'content-type':'application/json',...headers}, body:(async function*(){for(let n=0;n<bytes.length;n+=7)yield bytes.slice(n,n+7)})(), async cancel() {} }
}
function fixtureHost(p, vector, overrides = {}) {
  const calls = []
  let closedSessions = 0
  const transport = {
    async requestJson(plan, options) { calls.push({plan,options}); return structuredClone(vector.reply) },
    async requestStream(plan, options) {
      calls.push({plan,options})
      if(plan.method === 'DELETE') {closedSessions++;return wire('',{},204)}
      const id = plan.body?.id
      if(plan.body?.method === 'initialize') return wire({jsonrpc:'2.0',id,result:{protocolVersion:'2025-11-25',capabilities:{tools:{}}}},{'mcp-session-id':'fixture-session-private'})
      if(plan.body?.method === 'notifications/initialized') return wire('',{},202)
      if(plan.body?.method === 'tools/list') return wire({jsonrpc:'2.0',id,result:{tools:[{name:'web_search_prime',inputSchema:{type:'object',properties:{search_query:{type:'string'},count:{type:'integer'}},required:['search_query'],additionalProperties:false}}]}})
      return wire({jsonrpc:'2.0',id,result:vector.reply})
    },...overrides,
  }
  const host = p.createWebsearchHostServices({providerId:vector.id,transport})
  return {host,transport,calls,get closedSessions(){return closedSessions}}
}

test('manifest SDK contract, kind, provider descriptors, models and tool schemas match exactly',async()=>{
  const p=await subject(),m=JSON.parse(readFileSync(new URL('../ofm-plugin.json',import.meta.url),'utf8'))
  assert.doesNotThrow(()=>assertContract('ManifestV3',m));assert.equal(m.id,factory.packageId);assert.equal(m.version,factory.version);assert.equal(m.kind,'tool')
  assert.deepEqual(m.contributes.tools,p.TOOLS);assert.deepEqual(m.contributes.providers,p.providerDescriptors)
  assert.deepEqual(p.ENGINES.map(x=>x.id).sort(),vectors.map(x=>x.id).sort())
  assert.equal(p.providerDescriptors.length,25)
  const plugin=await p.createPlugin(factory)
  assert.deepEqual(Object.keys(plugin.providers),m.contributes.providers.map(x=>x.id));assert.deepEqual(Object.keys(plugin.tools),['websearch'])
  for(const row of p.providerDescriptors){assert.doesNotThrow(()=>assertContract('ProviderDescriptor',row));assert.deepEqual(plugin.providers[row.id]['models.list']({},ctx(row.id)),row.models)}
  for(const row of p.TOOLS)assert.doesNotThrow(()=>assertContract('ToolDescriptor',row))
})
for(const [field,value]of[['packageId','other'],['version','9.9.9'],['contract','wrong']])test(`factory rejects invalid ${field}`,async()=>{const p=await subject();await assert.rejects(p.createPlugin({...factory,[field]:value}),code('WEBSEARCH_FACTORY_SCOPE'))})
for(const vector of allVectors)test(`fixed request, credential policy and real response mapping: ${vector.id}`,async()=>{
  const p=await subject(),plan=p.prepareRequest(request(vector.id),ctx(vector.id))
  assert.doesNotThrow(()=>assertContract('PreparedRequest',plan))
  assert.equal(plan.url,vector.url);assert.equal(plan.method,vector.method??'POST')
  if(vector.session){assert.equal(plan.body.method,'initialize');assert.equal(plan.body.params.protocolVersion,'2025-11-25')}else assert.deepEqual(plan.body,vector.body)
  assert.equal(plan.headers.authorization,undefined);assert.equal(plan.headers['x-api-key'],undefined);assert.equal(new URL(plan.url).searchParams.has('api_key'),false)
  if(vector.id.endsWith('-public'))assert.equal(plan.credentialRef,undefined);else assert.deepEqual(plan.credentialRef,ctx(vector.id).credentialRef)
  const h=fixtureHost(p,vector),profile=Object.values(h.host.requestProfiles).find(x=>x.method==='POST'||x.method===plan.method)
  assert.equal(profile.origin,new URL(plan.url).origin);assert.equal(profile.path,new URL(plan.url).pathname)
  if(vector.id.endsWith('-public'))assert.deepEqual(h.host.credentialBindings,[])
  else {assert.equal(h.host.credentialBindings[0].secret,'apiKey');assert.equal(h.host.credentialBindings[0].target,vector.id==='serpapi'?'query':'header')}
  const output=await h.host.services.tools.call({toolId:'websearch',input:{query:' search   fixture ',count:3}},ctx(vector.id))
  assert.deepEqual(output,{results:[{...expectedPage,age:vector.age??expectedPage.age}]})
  assert.ok(h.calls.length>=1);assert.equal(h.calls[0].options.signal instanceof AbortSignal,true)
  if(vector.session){assert.equal(h.closedSessions,1);assert.deepEqual(h.calls.map(x=>x.plan.body?.method??x.plan.method),['initialize','notifications/initialized','tools/list','tools/call','DELETE']);assert.deepEqual(h.calls[3].plan.body.params.arguments,{search_query:'search fixture',count:3});assert.equal(h.calls[3].plan.headers['mcp-session-id'],'fixture-session-private')}
  assert.doesNotMatch(JSON.stringify(output),/fixture-session-private|fixture-credential/)
  await h.host.close()
})
test('every network origin and every credential target is declared, without wildcard origins',async()=>{
  const p=await subject(),m=JSON.parse(readFileSync(new URL('../ofm-plugin.json',import.meta.url),'utf8'))
  for(const vector of allVectors){const h=fixtureHost(p,vector);for(const profile of Object.values(h.host.requestProfiles)){assert.ok(m.permissions.network.includes(profile.origin));assert.ok(!profile.origin.includes('*'))}}
  const serp=fixtureHost(p,vectors.find(x=>x.id==='serpapi')).host
  assert.deepEqual(serp.credentialBindings,[{target:'query',name:'api_key',secret:'apiKey'}]);assert.equal(Object.values(serp.requestProfiles)[0].privateQuery,true)
  const serper=fixtureHost(p,vectors.find(x=>x.id==='serper')).host
  assert.equal(serper.credentialBindings[0].name,'x-api-key')
})
test('all invalid inputs fail before any host call; no user endpoint or credential injection',async()=>{
  const p=await subject(),h=fixtureHost(p,vectors[0])
  for(const key of['url','headers','apiKey','providerId','accountRef','__proto__']){const input=JSON.parse(`{"query":"fixture","${key}":"injected"}`);await assert.rejects(h.host.services.tools.call({toolId:'websearch',input},ctx()),code('WEBSEARCH_INPUT_INVALID'))}
  for(const input of[{},[],null,{query:''},{query:'   '},{query:1},{query:'x',count:0},{query:'x',count:51},{query:'x',count:1.5},{query:'x',count:'2'},{query:'x'.repeat(2001)},{query:'x\u0000'}])assert.throws(()=>p.prepareRequest(request('anysearch',input),ctx()),code('WEBSEARCH_INPUT_INVALID'))
  assert.equal(h.calls.length,0)
  assert.throws(()=>p.prepareRequest(request('parallel',{query:'x'.repeat(201)}),ctx('parallel')),code('WEBSEARCH_QUERY_LIMIT'))
  assert.throws(()=>p.prepareRequest(request('zhipu',{query:'字'.repeat(71)}),ctx('zhipu')),code('WEBSEARCH_QUERY_LIMIT'))
  assert.throws(()=>p.prepareRequest({...request(),kind:'chat'},ctx()),code('WEBSEARCH_REQUEST_INVALID'))
})
test('account mismatch is rejected across prepare, tools, model and usage entry points',async()=>{
  const p=await subject(),plugin=await p.createPlugin(factory),other={...ref(),accountId:'other'},h=fixtureHost(p,vectors[0])
  assert.throws(()=>p.prepareRequest({...request(),accountRef:other},ctx()),code('WEBSEARCH_ACCOUNT_SCOPE'))
  assert.throws(()=>p.prepareRequest(request(),{}),code('WEBSEARCH_ACCOUNT_SCOPE'))
  assert.throws(()=>plugin.providers.anysearch['models.list']({accountRef:other},ctx()),code('WEBSEARCH_ACCOUNT_SCOPE'))
  assert.throws(()=>plugin.providers.anysearch['usage.read']({accountRef:other},ctx()),code('WEBSEARCH_ACCOUNT_SCOPE'))
  await assert.rejects(h.host.services.tools.call({toolId:'websearch',input:{query:'x'},accountRef:other},ctx()),code('WEBSEARCH_ACCOUNT_SCOPE'))
  assert.equal(h.calls.length,0)
})
test('host missing ports, invalid registration identity and closed lifecycle have explicit errors',async()=>{
  const p=await subject()
  assert.throws(()=>p.createWebsearchHostServices(),code('WEBSEARCH_TRANSPORT_REQUIRED'))
  assert.throws(()=>p.createWebsearchHostServices({providerId:'undeclared',useContextTransport:true}),code('WEBSEARCH_PROVIDER_UNKNOWN'))
  assert.throws(()=>p.createWebsearchProviderRegistration({providerId:'anysearch'}),code('WEBSEARCH_ARTIFACT_BINDING_REQUIRED'))
  const registration=p.createWebsearchProviderRegistration({providerId:'anysearch',artifactDigest:'a'.repeat(64)})
  assert.equal(registration.packageId,factory.packageId);assert.equal(registration.providerId,'anysearch')
  await assert.rejects(registration.services.tools.call({toolId:'websearch',input:{query:'x'}},ctx()),code('WEBSEARCH_TRANSPORT_REQUIRED'))
  const h=fixtureHost(p,vectors[0]);await h.host.close();await assert.rejects(h.host.services.tools.call({toolId:'websearch',input:{query:'x'}},ctx()),code('WEBSEARCH_CLOSED'))
})
test('key auth is private and anonymous accounts are explicit, with no credential downgrade',async()=>{
  const p=await subject(),h=fixtureHost(p,vectors[0]),auth={packageId:factory.packageId,providerId:'anysearch',method:{id:'api-key'},input:{apiKey:'  fixture-private-key  '}}
  assert.equal((await h.host.adapter.begin({...auth,input:{}})).state,'waiting')
  assert.deepEqual((await h.host.adapter.step(auth)).credential.secrets,{apiKey:'fixture-private-key'})
  await assert.rejects(h.host.adapter.step({...auth,input:{apiKey:'bad\nkey'}}),code('WEBSEARCH_AUTH_INVALID'))
  await assert.rejects(h.host.adapter.step({...auth,input:{apiKey:'valid',url:'https://evil.invalid'}}),code('WEBSEARCH_AUTH_INVALID'))
  const anonymous=fixtureHost(p,anonymousVectors[0]).host
  assert.deepEqual((await anonymous.adapter.begin({packageId:factory.packageId,providerId:'anysearch-public',method:{id:'anonymous'},input:{}})).credential.secrets,{})
  const failed=fixtureHost(p,vectors[0],{async requestJson(){throw Object.assign(new Error('fixture-private-key'),{status:401})}})
  await assert.rejects(failed.host.services.tools.call({toolId:'websearch',input:{query:'x'}},ctx()),code('WEBSEARCH_HTTP_401'))
})
test('unknown quota keeps null usage and model list stays empty',async()=>{
  const p=await subject(),plugin=await p.createPlugin(factory),usage=plugin.providers.anysearch['usage.read']({},ctx())
  assert.doesNotThrow(()=>assertContract('UsageSnapshot',usage));assert.equal(usage.state,'unknown');assert.equal(usage.windows[0].used,null);assert.equal(usage.credits,null);assert.equal(usage.calls,null)
})
test('strict REST result semantics distinguish valid empty results, upstream errors and malformed payloads',async()=>{
  const p=await subject()
  assert.deepEqual(p.parseSearchResponse('anysearch',{code:0,data:{results:[]}},3),[])
  assert.deepEqual(p.parseSearchResponse('serpapi',{search_metadata:{status:'Success'},search_information:{organic_results_state:'Fully empty'},error:'No results'},3),[])
  for(const [id,value]of[['anysearch',{code:1,data:{results:[]}}],['jina',{code:401,data:[]}],['bocha',{code:500,data:{webPages:{value:[]}}}],['querit',{error_code:403,results:{result:[]}}],['serpapi',{search_metadata:{status:'Processing'}}],['ollama',{error:'failure',results:[]}],['zai',{error:{code:'x'},search_result:[]}]])assert.throws(()=>p.parseSearchResponse(id,value,3),error=>/^WEBSEARCH_/.test(error.code))
  for(const value of[null,{},[],{code:0,data:{results:null}},{code:0,data:{results:[{url:'file:///secret'}]}}])assert.throws(()=>p.parseSearchResponse('anysearch',value,3),code('WEBSEARCH_RESPONSE_INVALID'))
  const rows=[{url:'http://127.0.0.1/'},{url:'javascript:alert(1)'},{url:'https://user:pass@example.com/'},...Array.from({length:5},()=>({title:'a',url:'https://example.com/',content:'😀'.repeat(4001)}))]
  const parsed=p.parseSearchResponse('anysearch',{code:0,data:{results:rows}},2)
  assert.equal(parsed.length,2);assert.equal([...parsed[0].text].length,4001);assert.ok(parsed[0].text.endsWith('…'))
})
test('byte JSON and SSE parsers decode split UTF-8, reject malformed, duplicate RPC and silent EOF',async()=>{
  const p=await subject()
  assert.deepEqual(await p.readWire(wire({hello:'说明 😀'})),{hello:'说明 😀'})
  const message={jsonrpc:'2.0',id:'rpc',result:{content:[{type:'text',text:'说明 😀'}]}}
  const sse=': heartbeat\r\nevent: message\r\ndata: '+JSON.stringify({jsonrpc:'2.0',method:'notifications/progress'})+'\r\n\r\ndata: '+JSON.stringify(message)+'\r\n\r\n'
  assert.deepEqual(await p.readWire(wire(sse,{'content-type':'text/event-stream'}),{rpcId:'rpc'}),message.result)
  for(const response of[wire(''),wire('   '),wire('{'),wire('{} {}')])await assert.rejects(p.readWire(response),error=>/^WEBSEARCH_/.test(error.code))
  await assert.rejects(p.readWire(wire(sse+'data: '+JSON.stringify(message)+'\n\n',{'content-type':'text/event-stream'}),{rpcId:'rpc'}),code('WEBSEARCH_RPC_DUPLICATE'))
  await assert.rejects(p.readWire(wire({jsonrpc:'2.0',id:'wrong',result:{}}),{rpcId:'rpc'}),code('WEBSEARCH_RPC_MISSING'))
  await assert.rejects(p.readWire(wire({jsonrpc:'2.0',id:'rpc',error:{code:-1,message:'private'}}),{rpcId:'rpc'}),code('WEBSEARCH_RPC_ERROR'))
})
test('MCP tool errors, session negotiation failures and unknown required arguments fail closed with cleanup',async()=>{
  const p=await subject(),v=vectors.find(x=>x.id==='zai-coding')
  assert.throws(()=>p.parseSearchResponse('parallel-public',{isError:true,content:[{type:'text',text:'private'}]},3),code('WEBSEARCH_TOOL_ERROR'))
  const h=fixtureHost(p,v,{async requestStream(plan){if(plan.body?.method==='initialize')return wire({jsonrpc:'2.0',id:plan.body.id,result:{protocolVersion:'1999-01-01'}},{'mcp-session-id':'private'});return wire('',{},204)}})
  await assert.rejects(h.host.services.tools.call({toolId:'websearch',input:{query:'x'}},ctx(v.id)),code('WEBSEARCH_MCP_VERSION'))
  const noTool=fixtureHost(p,v,{async requestStream(plan){if(plan.method==='DELETE')return wire('',{},204);if(plan.body.method==='initialize')return wire({jsonrpc:'2.0',id:plan.body.id,result:{protocolVersion:'2025-11-25'}},{'mcp-session-id':'private'});if(plan.body.method==='notifications/initialized')return wire('',{},202);return wire({jsonrpc:'2.0',id:plan.body.id,result:{tools:[{name:'web_search_prime',inputSchema:{properties:{search_query:{type:'string'}},required:['search_query','untrusted']}}]}})}})
  await assert.rejects(noTool.host.services.tools.call({toolId:'websearch',input:{query:'x'}},ctx(v.id)),code('WEBSEARCH_MCP_SCHEMA'))
})
test('HTTP failures retain safe retry metadata and never retain raw key, body or URL',async()=>{
  const p=await subject(),h=fixtureHost(p,vectors[0],{async requestJson(){throw Object.assign(new Error('https://evil.invalid/?api_key=fixture-private-key'),{status:429,retryAfter:'7'})}})
  await assert.rejects(h.host.services.tools.call({toolId:'websearch',input:{query:'x'}},ctx()),error=>{assert.equal(error.code,'WEBSEARCH_HTTP_429');assert.equal(error.retryable,true);assert.equal(error.retryAfter,'7');assert.equal(error.cause,undefined);assert.doesNotMatch(JSON.stringify(error)+error.message,/fixture-private-key|evil/);return true})
})
test('AbortSignal cancels before dispatch, during a host request and during byte parsing',async()=>{
  const p=await subject(),controller=new AbortController(),h=fixtureHost(p,vectors[0],{async requestJson(_plan,options){controller.abort();throw new Error('private')}})
  await assert.rejects(h.host.services.tools.call({toolId:'websearch',input:{query:'x'}},{...ctx(),signal:controller.signal}),code('CANCELLED'))
  assert.throws(()=>p.prepareRequest(request(),{...ctx(),signal:controller.signal}),code('CANCELLED'))
  await assert.rejects(p.readWire(wire({ok:true}),{signal:controller.signal}),code('CANCELLED'))
  const active=new AbortController(),hanging=fixtureHost(p,vectors[0],{requestJson(){active.abort();return new Promise(()=>{})}})
  await assert.rejects(hanging.host.services.tools.call({toolId:'websearch',input:{query:'x'}},{...ctx(),signal:active.signal}),code('CANCELLED'))
})
test('actual event facade finishes once, never after error, and rejects duplicate terminal and empty stream',async()=>{
  const p=await subject(),events=await collect(p.responseEvents(records({type:'tool-result',output:{results:[]}},{type:'finish'}),ctx()))
  assert.deepEqual(events.map(x=>x.type),['start','tool-result','finish']);for(const e of events)assert.doesNotThrow(()=>assertContract('ExecuteEvent',e))
  const failures=await collect(p.responseEvents(records({type:'error',code:'WEBSEARCH_RESPONSE_INVALID'}),ctx()))
  assert.deepEqual(failures.map(x=>x.type),['start','error'])
  await assert.rejects(collect(p.responseEvents(records({type:'finish'},{type:'finish'}),ctx())),code('WEBSEARCH_STREAM_TERMINAL'))
  await assert.rejects(collect(p.responseEvents(records(),ctx())),code('WEBSEARCH_STREAM_INCOMPLETE'))
  const seen=[];await assert.rejects(async()=>{for await(const e of p.responseEvents(records({type:'error',code:'WEBSEARCH_RPC_ERROR'},{type:'finish'}),ctx()))seen.push(e.type)},code('WEBSEARCH_STREAM_TERMINAL'));assert.equal(seen.includes('finish'),false)
})
test('native tool envelope and trusted context transport perform the real mapping',async()=>{
  const p=await subject(),plugin=await p.createPlugin(factory),h=fixtureHost(p,vectors[0])
  assert.deepEqual(await plugin.tools.websearch.call({input:{query:'search fixture',count:3},context:{}},{...ctx(),transport:h.transport}),{results:[{...expectedPage,age:''}]})
  const host=p.createWebsearchHostServices({providerId:'anysearch',useContextTransport:true})
  assert.deepEqual(await host.services.search.execute({query:'search fixture',count:3},{...ctx(),transport:h.transport}),[{...expectedPage,age:''}])
})
test('malformed status fields are protocol errors rather than coercible successes',async()=>{
  const p=await subject()
  for(const codeValue of [null,false,''])assert.throws(()=>p.parseSearchResponse('anysearch',{code:codeValue,data:{results:[]}},3),code('WEBSEARCH_RESPONSE_INVALID'))
  assert.throws(()=>p.parseSearchResponse('serpapi',{search_metadata:{status:'Success'},search_information:{organic_results_state:99}},3),code('WEBSEARCH_RESPONSE_INVALID'))
})
test('invalid credential references never allocate a request timer or dispatch',async()=>{
  const p=await subject(),h=fixtureHost(p,vectors[0]),timers=()=>process.getActiveResourcesInfo().filter(name=>name==='Timeout').length,before=timers()
  await assert.rejects(h.host.services.tools.call({toolId:'websearch',input:{query:'x'}},{...ctx(),credentialRef:{id:'bad',revision:-1}}),code('WEBSEARCH_CREDENTIAL_REF_INVALID'))
  assert.equal(timers(),before);assert.equal(h.calls.length,0)
})
test('closing an active host aborts its port and suppresses all results',async()=>{
  const p=await subject();let started,receivedSignal
  const ready=new Promise(resolve=>{started=resolve}),h=fixtureHost(p,vectors[0],{requestJson(_plan,options){receivedSignal=options.signal;started();return new Promise(()=>{})}})
  const pending=h.host.services.tools.call({toolId:'websearch',input:{query:'x'}},ctx())
  await ready;await h.host.close();await assert.rejects(pending,code('CANCELLED'));assert.equal(receivedSignal.aborted,true)
})
test('build inventory exactly matches files including contract and sandbox coverage',async()=>{
  await subject();const root=new URL('../',import.meta.url),build=JSON.parse(readFileSync(new URL('ofm-build.json',root),'utf8'))
  const walk=(url,prefix='')=>readdirSync(url,{withFileTypes:true}).flatMap(row=>row.isDirectory()?walk(new URL(row.name+'/',url),prefix+row.name+'/'):[prefix+row.name])
  assert.deepEqual([...build.files].sort(),walk(root).sort());assert.ok(build.files.includes('tests/contract.test.mjs'))
})
test('VM executes preparation, actual injected host calls, byte parsing, errors and cancellation',async()=>{
  await subject();const file=fileURLToPath(new URL('./sandbox.mjs',import.meta.url));assert.ok(existsSync(file))
  const child=spawnSync(process.execPath,['--experimental-vm-modules',file],{encoding:'utf8',timeout:20000,cwd:fileURLToPath(new URL('../',import.meta.url)),env:{...process.env,NODE_TEST_CONTEXT:''}})
  assert.equal(child.status,0,child.stdout+child.stderr);assert.match(child.stdout,/WEBSEARCH_VM_PASS/)
})
