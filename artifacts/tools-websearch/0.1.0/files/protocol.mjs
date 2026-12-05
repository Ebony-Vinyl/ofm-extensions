export const PACKAGE_ID = 'tools-websearch', VERSION = '0.1.0'
export function fail(code, fields = {}) { throw Object.assign(new Error(code), { code, ...fields }) }
export const record = value => value !== null && typeof value === 'object' && !Array.isArray(value)
export const validId = value => typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(value)
export const checkAbort = signal => { if (signal?.aborted) fail('CANCELLED') }
const entries = [
  ['anysearch','https://api.anysearch.com/v1/search',10],
  ['bocha','https://api.bochaai.com/v1/web-search',50],
  ['jina','https://s.jina.ai/search',10],
  ['kagi','https://kagi.com/api/v1/search',50],
  ['keenable','https://api.keenable.ai/v1/search',50,'x-api-key'],
  ['linkup','https://api.linkup.so/v1/search',50],
  ['metaso','https://metaso.cn/api/v1/search',50],
  ['moonshot','https://api.moonshot.ai/v1/tools/search',20],
  ['moonshot-cn','https://api.moonshot.cn/v1/tools/search',20],
  ['ollama','https://ollama.com/api/web_search',10],
  ['parallel','https://api.parallel.ai/v1/search',20,'x-api-key'],
  ['perplexity','https://api.perplexity.ai/search',20],
  ['querit','https://api.querit.ai/v1/search',50],
  ['serpapi','https://serpapi.com/search',10,'api_key','GET'],
  ['serper','https://google.serper.dev/search',10,'x-api-key'],
  ['stepfun','https://api.stepfun.com/v1/search',20],
  ['tinyfish','https://api.search.tinyfish.ai/',50,'x-api-key','GET'],
  ['zai','https://api.z.ai/api/paas/v4/web_search',50],
  ['zhipu','https://open.bigmodel.cn/api/paas/v4/web_search',50],
  ['zai-coding','https://api.z.ai/api/mcp/web_search_prime/mcp',10],
  ['zhipu-coding','https://open.bigmodel.cn/api/mcp/web_search_prime/mcp',10],
]
export const ENGINES = entries.map(([id,url,maxCount,authName = 'authorization',method = 'POST']) => ({ id,url,maxCount,authName,method,session:id.endsWith('-coding') }))
const publicEndpoints = { anysearch:'https://api.anysearch.com/v1/search', keenable:'https://api.keenable.ai/v1/search/public', parallel:'https://mcp.parallel.ai/mcp', tinyfish:'https://agent.tinyfish.ai/mcp' }
export const PROVIDERS = [...ENGINES.map(row => ({...row,engine:row.id,anonymous:false})), ...Object.entries(publicEndpoints).map(([engine,url]) => ({...ENGINES.find(row=>row.id===engine),id:engine+'-public',engine,url,method:'POST',anonymous:true}))]
export function providerFor(id) { const row = PROVIDERS.find(item => item.id === id); if (!row) fail('WEBSEARCH_PROVIDER_UNKNOWN'); return row }
const authInput = { type:'object',properties:{apiKey:{type:'string',minLength:1,maxLength:8192,format:'password'}},required:['apiKey'],additionalProperties:false }
export const providerDescriptors = PROVIDERS.map(row => ({id:row.id,name:`${row.engine}${row.anonymous?' (anonymous)':''} web search`,operationKinds:['tool'],authMethods:[row.anonymous?{id:'anonymous',label:'Explicit anonymous access',kind:'manual',resumable:false,inputSchema:{type:'object',properties:{},additionalProperties:false}}:{id:'api-key',label:'API key for this service',kind:'api-key',resumable:true,inputSchema:structuredClone(authInput)}],models:[],actions:[]}))
export const TOOLS = [{id:'websearch',name:'websearch',description:'Search using the selected account’s fixed service endpoint. Supports 21 reviewed backends; four explicit anonymous account types never receive or downgrade a key. Returns title, URL, text and age; no chat models.',inputSchema:{type:'object',properties:{query:{type:'string',minLength:1,maxLength:2000},count:{type:'integer',minimum:1,maximum:50}},required:['query'],additionalProperties:false},permissions:['network'],accountRequired:true,idempotent:true,source:{version:VERSION,source:'@guotree/magpie-websearch@0.7.3 protocol review; independent OFM implementation',verifiedAt:null}}]
export function accountScope(input = {}, context = {}, expectedProvider) {
  const trusted=context?.accountRef,requested=input?.accountRef
  if (!record(trusted)||trusted.packageId!==PACKAGE_ID||!PROVIDERS.some(row=>row.id===trusted.providerId)||!validId(trusted.accountId)||expectedProvider&&trusted.providerId!==expectedProvider||requested&&['packageId','providerId','accountId'].some(key=>requested[key]!==trusted[key])) fail('WEBSEARCH_ACCOUNT_SCOPE')
  return structuredClone(trusted)
}
export function toolArguments(input, providerId) {
  if (!record(input)||Object.keys(input).some(key=>!['query','count'].includes(key))||typeof input.query!=='string'||!input.query.trim()||input.query.length>2000||/[\u0000-\u001f\u007f]/.test(input.query)||input.count!==undefined&&(!Number.isInteger(input.count)||input.count<1||input.count>50)) fail('WEBSEARCH_INPUT_INVALID')
  const provider=providerFor(providerId),query=input.query.trim().replace(/\s+/gu,' ')
  if (provider.engine==='parallel'&&[...query].length>200||provider.engine==='zhipu'&&[...query].length>70) fail('WEBSEARCH_QUERY_LIMIT')
  return {query,count:Math.min(input.count??10,provider.maxCount)}
}
export function credentialBindings(providerId) {
  const provider=providerFor(providerId)
  return provider.anonymous?[]:[{target:provider.engine==='serpapi'?'query':'header',name:provider.authName,secret:'apiKey',...(provider.authName==='authorization'?{prefix:'Bearer '}:{})}]
}
export function rpcMessage(id, method, params) { return {jsonrpc:'2.0',...(id===undefined?{}:{id}),method,...(params===undefined?{}:{params})} }
export function prepareRequest(request, context = {}, expectedProvider) {
  const ref=accountScope(request,context,expectedProvider)
  checkAbort(context.signal)
  if(!record(request)||!validId(request.requestId)||request.kind!=='tool'||Object.keys(request).some(key=>!['requestId','accountRef','kind','input','timeoutMs','sessionId','turnId','extensions'].includes(key))||!record(request.input)||Object.keys(request.input).some(key=>!['toolId','input'].includes(key))||request.input.toolId!=='websearch') fail('WEBSEARCH_REQUEST_INVALID')
  const provider=providerFor(ref.providerId),{query,count}=toolArguments(request.input.input,ref.providerId),url=new URL(provider.url)
  const headers={accept:'application/json',...(provider.method==='POST'?{'content-type':'application/json'}:{})}
  let body
  switch(provider.engine){
    case 'anysearch':body={query,max_results:count,format:'markdown'};break
    case 'bocha':body={query,count,summary:false};break
    case 'jina':body={q:query,num:count};headers['x-respond-with']='no-content';break
    case 'kagi':body={query,workflow:'search',limit:count};break
    case 'keenable':body={query,max_results:count};headers['x-keenable-title']='ofm-websearch';break
    case 'linkup':body={q:query,depth:'fast',outputType:'searchResults',maxResults:count};break
    case 'metaso':body={q:query,scope:'webpage',size:count,concise:true};break
    case 'moonshot':case 'moonshot-cn':body={text_query:query,limit:count};break
    case 'ollama':body={query,max_results:count};break
    case 'parallel':body=provider.anonymous?rpcMessage(request.requestId,'tools/call',{name:'web_search',arguments:{objective:query,search_queries:[query]}}):{objective:query,search_queries:[query],mode:'fast',advanced_settings:{max_results:count,excerpt_settings:{max_chars_per_result:4000}}};break
    case 'perplexity':body={query,max_results:count,search_type:'web'};break
    case 'querit':body={query,count};break
    case 'serpapi':url.searchParams.set('engine','google');url.searchParams.set('output','json');url.searchParams.set('q',query);break
    case 'serper':body={q:query,num:10};break
    case 'stepfun':body={query,n:count};break
    case 'tinyfish':if(provider.anonymous){body=rpcMessage(request.requestId,'tools/call',{name:'search',arguments:{query,domain_type:'web'}});headers['x-tinyfish-access-mode']='keyless'}else{url.searchParams.set('query',query);url.searchParams.set('domain_type','web')}break
    case 'zai':body={search_query:query,search_engine:'search-prime',count};break
    case 'zhipu':body={search_query:query,search_engine:'search_std',search_intent:false,count};break
    default:body=rpcMessage(request.requestId,'initialize',{protocolVersion:'2025-11-25',capabilities:{},clientInfo:{name:'ofm-websearch',version:VERSION}})
  }
  const mcp=provider.session||provider.anonymous&&['parallel','tinyfish'].includes(provider.engine)
  if(mcp)headers.accept='application/json, text/event-stream'
  if(context.credentialRef!==undefined&&!provider.anonymous&&(!record(context.credentialRef)||!validId(context.credentialRef.id)||!Number.isSafeInteger(context.credentialRef.revision)||context.credentialRef.revision<0))fail('WEBSEARCH_CREDENTIAL_REF_INVALID')
  return {requestId:request.requestId,transport:'http',url:url.href,method:provider.method,headers,...(body===undefined?{}:{body}),responseProtocol:mcp?'ofm-websearch-mcp/1':'json',...(!provider.anonymous&&context.credentialRef?{credentialRef:structuredClone(context.credentialRef)}:{})}
}
export function requestProfiles(providerId) {
  const provider=providerFor(providerId),ref={packageId:PACKAGE_ID,providerId,accountId:'profile'},plan=prepareRequest({requestId:'profile',kind:'tool',accountRef:ref,input:{toolId:'websearch',input:{query:'profile'}}},{accountRef:ref})
  const target=new URL(provider.url),profile={origin:target.origin,path:target.pathname,method:provider.method,staticHeaders:plan.headers,credentialBindings:credentialBindings(providerId),...(provider.engine==='serpapi'?{queryKeys:['q'],queryValues:{engine:'google',output:'json'},privateQuery:true}:provider.engine==='tinyfish'&&!provider.anonymous?{queryKeys:['query'],queryValues:{domain_type:'web'}}:{})}
  if(provider.session)profile.headers={'mcp-session-id':{},'mcp-protocol-version':{enum:['2024-11-05','2025-03-26','2025-06-18','2025-11-25']}}
  return {search:profile,...(provider.session?{'session-close':{...structuredClone(profile),method:'DELETE'}}:{})}
}
function resultURL(value) {
  if(typeof value!=='string'||!value.trim())return null
  let url;try{url=new URL(value.trim())}catch{return null}
  const host=url.hostname.toLowerCase(),v4=host.split('.').map(Number)
  if(!['https:','http:'].includes(url.protocol)||url.username||url.password||!host.includes('.')&&!host.startsWith('[')||host==='localhost'||host.endsWith('.localhost')||host.endsWith('.local')||host.startsWith('[')||v4.length===4&&v4.every(Number.isInteger)&&(v4[0]===0||v4[0]===10||v4[0]===127||v4[0]===169&&v4[1]===254||v4[0]===192&&v4[1]===168||v4[0]===172&&v4[1]>=16&&v4[1]<=31))return null
  return url.href
}
function text(value) {return typeof value==='string'?value:''}
function clipped(value){const points=[...text(value)];return points.length>4000?points.slice(0,4000).join('')+'…':text(value)}
function mcpPayload(value, depth = 0) {
  if(depth>3)fail('WEBSEARCH_RESPONSE_INVALID')
  if(typeof value==='string'){let decoded;try{decoded=JSON.parse(value.replace(/^```(?:json)?\s*|\s*```$/g,''))}catch{fail('WEBSEARCH_RESPONSE_INVALID')}return mcpPayload(decoded,depth+1)}
  if(!record(value))fail('WEBSEARCH_RESPONSE_INVALID')
  if(value.isError===true)fail('WEBSEARCH_TOOL_ERROR')
  if(Array.isArray(value.results)||Array.isArray(value.search_result))return value
  if(value.structuredContent!==undefined)return mcpPayload(value.structuredContent,depth+1)
  if(Array.isArray(value.content)){const pieces=value.content.filter(item=>item?.type==='text'&&typeof item.text==='string');if(pieces.length===1)return mcpPayload(pieces[0].text,depth+1)}
  fail('WEBSEARCH_RESPONSE_INVALID')
}
export function parseSearchResponse(providerId, payload, count = 10) {
  const provider=providerFor(providerId),engine=provider.engine
  if(provider.session||provider.anonymous&&['parallel','tinyfish'].includes(engine))payload=mcpPayload(payload)
  if(!record(payload)||engine==='anysearch'&&(payload.code===undefined||!['string','number'].includes(typeof payload.code)||payload.code===''))fail('WEBSEARCH_RESPONSE_INVALID')
  if(engine==='serpapi'&&payload.search_information?.organic_results_state!==undefined&&typeof payload.search_information.organic_results_state!=='string')fail('WEBSEARCH_RESPONSE_INVALID')
  const emptySerp=engine==='serpapi'&&payload.search_metadata?.status==='Success'&&payload.search_information?.organic_results_state?.toLowerCase()==='fully empty'&&(payload.organic_results===undefined||Array.isArray(payload.organic_results)&&payload.organic_results.length===0)
  if(payload.error&&!emptySerp||engine==='anysearch'&&(payload.code===undefined||Number(payload.code)!==0)||engine==='bocha'&&payload.code!==undefined&&Number(payload.code)!==200||engine==='jina'&&(payload.code!==undefined&&payload.code!==200||payload.status!==undefined&&payload.status!==20000)||engine==='querit'&&payload.error_code!==undefined&&Number(payload.error_code)!==200||engine==='serpapi'&&payload.search_metadata?.status!==undefined&&payload.search_metadata.status!=='Success')fail('WEBSEARCH_UPSTREAM_ERROR')
  let rows
  switch(engine){
    case 'anysearch':rows=payload.data?.results;break
    case 'bocha':rows=record(payload.data)?payload.data.webPages==null?[]:payload.data.webPages.value:undefined;break
    case 'jina':rows=payload.data;break
    case 'kagi':rows=record(payload.data)?payload.data.search===undefined?[]:payload.data.search:undefined;break
    case 'metaso':rows=payload.webpages??payload.results??payload.papers??payload.documents??payload.data;break
    case 'moonshot':case 'moonshot-cn':rows=payload.search_results;break
    case 'querit':rows=payload.results?.result;break
    case 'serpapi':rows=payload.organic_results??(emptySerp?[]:undefined);break
    case 'serper':rows=payload.organic;break
    case 'zai':case 'zhipu':rows=payload.search_result;break
    case 'zai-coding':case 'zhipu-coding':rows=payload.search_result??payload.results;break
    default:rows=payload.results
  }
  if(!Array.isArray(rows))fail('WEBSEARCH_RESPONSE_INVALID')
  const output=[]
  for(const item of rows){
    if(!record(item)||engine==='linkup'&&item.type==='image')continue
    const url=resultURL(item.url)??resultURL(item.link)
    if(!url)continue
    let title=item.title,body=item.snippet,age=item.date
    switch(engine){
      case 'anysearch':body=item.content??item.snippet;age='';break
      case 'bocha':title=item.name;age=item.datePublished??item.dateLastCrawled;break
      case 'jina':body=item.description;age=item.publishedTime;break
      case 'kagi':age=item.time;break
      case 'keenable':body=item.snippet||item.description;age=item.published_at;break
      case 'linkup':title=item.name;body=item.content;age='';break
      case 'metaso':body=item.snippet??item.content;break
      case 'ollama':body=item.content;age='';break
      case 'parallel':body=Array.isArray(item.excerpts)?item.excerpts.filter(part=>typeof part==='string').join('\n\n'):'';age=item.publish_date;break
      case 'perplexity':age=item.date??item.last_updated;break
      case 'querit':body=item.snippet??(Array.isArray(item.sentence)?item.sentence.filter(part=>typeof part==='string').join(' '):'');age=item.page_age;break
      case 'stepfun':body=item.snippet||item.content;age=item.time;break
      case 'zai':case 'zhipu':case 'zai-coding':case 'zhipu-coding':body=item.content??item.snippet;age=item.publish_date;break
    }
    output.push({title:text(title).trim()||url,url,text:clipped(body),age:text(age)})
  }
  if(rows.length&&!output.length&&!(engine==='linkup'&&rows.every(item=>item?.type==='image')))fail('WEBSEARCH_RESPONSE_INVALID')
  return output.slice(0,Math.min(Number.isInteger(count)&&count>0?count:10,provider.maxCount))
}
export function headerValue(headers, name) {return typeof headers?.get==='function'?headers.get(name):Object.entries(headers??{}).find(([key])=>key.toLowerCase()===name.toLowerCase())?.[1]}
export function waitFor(value, signal) {
  if(signal?.aborted){Promise.resolve(value).catch(() => {});fail('CANCELLED')}
  if(!signal)return Promise.resolve(value)
  return new Promise((resolve,reject)=>{
    const cancel=()=>reject(Object.assign(new Error('CANCELLED'),{code:'CANCELLED'}))
    signal.addEventListener('abort',cancel,{once:true})
    Promise.resolve(value).then(resolve,reject).finally(()=>signal.removeEventListener('abort',cancel))
    if(signal.aborted)cancel()
  })
}
export async function readWire(response, {signal,rpcId} = {}) {
  checkAbort(signal)
  let source='',size=0
  const decoder=new TextDecoder('utf-8',{fatal:true}),iterator=response?.body?.[Symbol.asyncIterator]?.()
  if(!iterator)fail('WEBSEARCH_RESPONSE_INVALID')
  try{
    while(true){const part=await waitFor(iterator.next(),signal);if(part.done)break;if(!ArrayBuffer.isView(part.value)||part.value.BYTES_PER_ELEMENT!==1)fail('WEBSEARCH_RESPONSE_INVALID');size+=part.value.byteLength;if(size>1048576)fail('WEBSEARCH_RESPONSE_TOO_LARGE');source+=decoder.decode(part.value,{stream:true})}
    source+=decoder.decode();checkAbort(signal)
  }catch(error){if(signal?.aborted)fail('CANCELLED');if(error?.code?.startsWith('WEBSEARCH_'))throw error;fail('WEBSEARCH_RESPONSE_INVALID')}
  if(!source.trim())fail('WEBSEARCH_RESPONSE_EMPTY')
  let messages
  try{
    if(String(headerValue(response.headers,'content-type')??'').includes('text/event-stream')){messages=[];for(const block of source.replace(/\r\n/g,'\n').replace(/\r/g,'\n').split('\n\n')){const data=block.split('\n').filter(line=>line.startsWith('data:')).map(line=>line.slice(5).replace(/^ /,'')).join('\n');if(data)messages.push(JSON.parse(data))}}
    else messages=[JSON.parse(source)]
  }catch{fail('WEBSEARCH_RESPONSE_INVALID')}
  if(rpcId===undefined){if(messages.length!==1)fail('WEBSEARCH_RESPONSE_INVALID');return messages[0]}
  const matched=messages.filter(message=>record(message)&&message.id===rpcId)
  if(matched.length>1)fail('WEBSEARCH_RPC_DUPLICATE')
  if(!matched.length)fail('WEBSEARCH_RPC_MISSING')
  const reply=matched[0]
  if(reply.jsonrpc!=='2.0'||Object.hasOwn(reply,'error'))fail('WEBSEARCH_RPC_ERROR')
  if(!Object.hasOwn(reply,'result'))fail('WEBSEARCH_RESPONSE_INVALID')
  return reply.result
}
export function unknownUsage(input,context,expectedProvider){return {accountRef:accountScope(input,context,expectedProvider),fetchedAt:null,state:'unknown',windows:[{id:'quota',state:'unknown',unit:'searches',used:null,limit:null,remaining:null,resetsAt:null}],plan:null,credits:null,calls:null}}
export async function* responseEvents(source,context={}){
  const requestId=validId(context.requestId)?context.requestId:'websearch-result';let sequence=0,terminal=false,resultSeen=false,finish=false
  const emit=value=>({requestId,sequence:sequence++,...value})
  if(context.signal?.aborted){yield emit({type:'cancelled',reason:'CANCELLED'});return}
  yield emit({type:'start',payload:{transport:'http'}})
  for await(const row of source){
    if(context.signal?.aborted){yield emit({type:'cancelled',reason:'CANCELLED'});return}
    if(terminal)fail('WEBSEARCH_STREAM_TERMINAL')
    if(row?.type==='tool-result'){if(resultSeen)fail('WEBSEARCH_STREAM_TERMINAL');resultSeen=true;yield emit({type:'tool-result',payload:row.output})}
    else if(row?.type==='finish'){terminal=true;finish=true}
    else if(row?.type==='error'){terminal=true;const code=typeof row.code==='string'&&/^WEBSEARCH_[A-Z_0-9]+$/.test(row.code)?row.code:'WEBSEARCH_EXECUTION_FAILED';yield emit({type:'error',error:{code,message:code,stage:'tool',retryable:false}})}
    else fail('WEBSEARCH_STREAM_INVALID')
  }
  if(context.signal?.aborted){yield emit({type:'cancelled',reason:'CANCELLED'});return}
  if(!terminal||finish&&!resultSeen)fail('WEBSEARCH_STREAM_INCOMPLETE')
  if(finish)yield emit({type:'finish',reason:'stop'})
}
