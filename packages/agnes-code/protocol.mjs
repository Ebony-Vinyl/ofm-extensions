export const ID = "agnes-code"
export const APP = "agnes_code"
export const VERSION = "0.1.1"
export const PROVIDER_IDS = ["agnes-code", "agnes-code-cn"]
export const OPERATIONS = ["chat"]
export const ORIGINS = {"agnes-code": "https://api-agnes-code.agnes-ai.com", "agnes-code-cn": "https://api-agnes-code.agnes-ai.cn"}
export const BASE_PATH = "/v1"
export const EVIDENCE = {"version": "0.3.5", "source": "@magpie-community/opencode-agnes-code-auth at 545c080afdd20d38bc42181e1708f13b64064b82; offline static review only", "verifiedAt": null}
const DESCRIPTORS = [{"id": "agnes-code", "name": "Agnes Code", "regions": ["global"], "plans": [], "operationKinds": ["chat"], "authMethods": [{"id": "browser", "label": "Isolated browser loopback login", "kind": "browser", "inputSchema": {"type": "object", "properties": {}, "required": [], "additionalProperties": false}, "resumable": false, "expiresInMs": 300000}, {"id": "desktop-session", "label": "Consent-based Windows session import", "kind": "manual", "inputSchema": {"type": "object", "properties": {}, "required": [], "additionalProperties": false}, "resumable": false, "expiresInMs": 300000}, {"id": "access-token", "label": "Paste access token", "kind": "api-key", "inputSchema": {"type": "object", "properties": {"accessToken": {"type": "string"}}, "required": ["accessToken"], "additionalProperties": false}, "resumable": false, "expiresInMs": 300000}], "actions": [{"id": "checkin", "label": "Daily check-in", "kind": "checkin", "inputSchema": {"type": "object", "properties": {}, "required": [], "additionalProperties": false}, "outputSchema": {"type": "object"}, "idempotent": true, "reentrant": false, "sideEffects": ["Account-scoped upstream daily reward or balance observation. Human verification is never solved automatically."], "requiredCapabilities": []}], "models": [], "requiredCapabilities": [], "optionalCapabilities": ["sse", "tools"], "evidence": {"version": "0.3.5", "source": "@magpie-community/opencode-agnes-code-auth at 545c080afdd20d38bc42181e1708f13b64064b82; offline static review only", "verifiedAt": null}, "extensions": {"realUpstream": "NOT_RUN", "production": "NOT_CONNECTED"}}, {"id": "agnes-code-cn", "name": "Agnes Code · China", "regions": ["cn"], "plans": [], "operationKinds": ["chat"], "authMethods": [{"id": "browser", "label": "Isolated browser loopback login", "kind": "browser", "inputSchema": {"type": "object", "properties": {}, "required": [], "additionalProperties": false}, "resumable": false, "expiresInMs": 300000}, {"id": "desktop-session", "label": "Consent-based Windows session import", "kind": "manual", "inputSchema": {"type": "object", "properties": {}, "required": [], "additionalProperties": false}, "resumable": false, "expiresInMs": 300000}, {"id": "access-token", "label": "Paste access token", "kind": "api-key", "inputSchema": {"type": "object", "properties": {"accessToken": {"type": "string"}}, "required": ["accessToken"], "additionalProperties": false}, "resumable": false, "expiresInMs": 300000}], "actions": [{"id": "checkin", "label": "Daily check-in", "kind": "checkin", "inputSchema": {"type": "object", "properties": {}, "required": [], "additionalProperties": false}, "outputSchema": {"type": "object"}, "idempotent": true, "reentrant": false, "sideEffects": ["Account-scoped upstream daily reward or balance observation. Human verification is never solved automatically."], "requiredCapabilities": []}], "models": [], "requiredCapabilities": [], "optionalCapabilities": ["sse", "tools"], "evidence": {"version": "0.3.5", "source": "@magpie-community/opencode-agnes-code-auth at 545c080afdd20d38bc42181e1708f13b64064b82; offline static review only", "verifiedAt": null}, "extensions": {"realUpstream": "NOT_RUN", "production": "NOT_CONNECTED"}}]
export function descriptorOf(id){const d=DESCRIPTORS.find(d=>d.id===id);if(!d)fail('PROVIDER_SCOPE');return copy(d)}
export const copy = value => structuredClone(value)
export function fail(code) { throw Object.assign(new Error(APP.toUpperCase() + '_' + code), { code: APP.toUpperCase() + '_' + code }) }
export const plain = value => {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const p = Object.getPrototypeOf(value)
  return p === null || Object.getPrototypeOf(p) === null && Object.getOwnPropertyDescriptor(p, 'constructor')?.value?.name === 'Object' && Object.getOwnPropertyNames(p).sort().join('|') === Object.getOwnPropertyNames(Object.prototype).sort().join('|')
}
export function safe(value) {
  const seen = new Set(); let budget = 100000
  function walk(v, depth) {
    if (--budget < 0 || depth > 32) fail('UNSAFE_DATA')
    if (v === null || ['string','boolean'].includes(typeof v) || typeof v === 'number' && Number.isFinite(v)) return
    if (typeof v !== 'object' || seen.has(v) || !Array.isArray(v) && !plain(v)) fail('UNSAFE_DATA')
    seen.add(v)
    if (Array.isArray(v) && (Object.getOwnPropertyNames(v).length !== v.length + 1 || Object.keys(v).some((k,i) => k !== String(i)))) fail('UNSAFE_DATA')
    for (const key of Reflect.ownKeys(v)) {
      if (Array.isArray(v) && key === 'length') continue
      if (typeof key !== 'string' || ['__proto__','prototype','constructor'].includes(key)) fail('UNSAFE_DATA')
      const d = Object.getOwnPropertyDescriptor(v,key)
      if (!Object.hasOwn(d,'value')) fail('UNSAFE_DATA')
      walk(d.value,depth+1)
    }
    seen.delete(v)
  }
  walk(value,0); return value
}
export function exact(v, keys, required=[]) { safe(v); if (!plain(v) || Object.keys(v).some(k=>!keys.includes(k)) || required.some(k=>!Object.hasOwn(v,k))) fail('INVALID_INPUT') }
const text = (v,max=512) => typeof v === 'string' && v.length > 0 && v.length <= max && v === v.trim() && !/[\u0000-\u001f\u007f]/.test(v) && !['__proto__','prototype','constructor'].includes(v)
export function configuration(v={}) { exact(v,ID==='tabbit'?['freeOnly']:[]); if(v.freeOnly!==undefined&&typeof v.freeOnly!=='boolean')fail('INVALID_CONFIGURATION');return copy(v) }
export function aborted(signal) { if(signal?.aborted) fail('CANCELLED') }
export async function wait(work,signal) {
  const pending=Promise.resolve(work); pending.catch(()=>{}); aborted(signal)
  let listener
  try { return await Promise.race([pending,new Promise((_,reject)=>{ listener=()=>{try{fail('CANCELLED')}catch(e){reject(e)}};signal?.addEventListener('abort',listener,{once:true});if(signal?.aborted)listener() })]) }
  finally { signal?.removeEventListener('abort',listener) }
}

export function accountKey(ref) {exact(ref,['packageId','providerId','accountId'],['packageId','providerId','accountId']);if(ref.packageId!==ID||!PROVIDER_IDS.includes(ref.providerId)||!localId(ref.accountId))fail('ACCOUNT_SCOPE');return JSON.stringify([ref.packageId,ref.providerId,ref.accountId])}
export const localId=v=>typeof v==='string'&&/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(v)
export function scoped(input,context={}) {const key=accountKey(input.accountRef);if(key!==accountKey(context.accountRef))fail('ACCOUNT_SCOPE');return key}
export function credentialRefOf(request,context={}) {const ref=context.credentialRef??request.extensions?.ofmCredentialRef;exact(ref,['id','revision'],['id','revision']);if(!localId(ref.id)||!Number.isSafeInteger(ref.revision)||ref.revision<1)fail('CREDENTIAL_REFERENCE_REQUIRED');return copy(ref)}
export function bearer(secret='apiKey'){return [{target:'header',name:'authorization',secret,prefix:'Bearer '}]}
export function endpoint(providerId){if(!PROVIDER_IDS.includes(providerId))fail('PROVIDER_SCOPE');return ORIGINS[providerId]}
export function prepareRequest(request,context={}) {
  aborted(context.signal);safe(request);scoped(request,context)
  if(!localId(request.requestId)||!OPERATIONS.includes(request.kind))fail('INVALID_OPERATION')
  if(request.protocol!==undefined&&!['chat','openai-chat','responses','openai-responses','messages','anthropic-messages','embedding','openai-embedding'].includes(request.protocol))fail('INVALID_PROTOCOL')
  const allowed={chat:['model','messages','stream','stream_options','temperature','top_p','max_tokens','max_completion_tokens','stop','tools','tool_choice','parallel_tool_calls','reasoning_effort','response_format','seed','frequency_penalty','presence_penalty','user'],responses:['model','input','instructions','stream','tools','tool_choice','reasoning','text','max_output_tokens','temperature','top_p','previous_response_id','store'],messages:['model','messages','system','stream','max_tokens','tools','tool_choice','thinking','temperature','top_p','stop_sequences'],embedding:['model','input','encoding_format','dimensions','user']}[request.kind]
  exact(request.input,allowed)
  const input=request.input
  if(['chat','messages'].includes(request.kind)&&(!Array.isArray(input.messages)||!input.messages.length))fail('MESSAGES_REQUIRED')
  if(input.messages?.some(m=>!plain(m)||!['system','developer','user','assistant','tool','function'].includes(m.role)))fail('INVALID_MESSAGES')
  if(['responses','embedding'].includes(request.kind)&&input.input===undefined)fail('INVALID_INPUT')
  if(input.stream!==undefined&&typeof input.stream!=='boolean')fail('INVALID_INPUT')
  let model=request.modelId??input.model
  const pid=request.accountRef.providerId
  if(typeof model!=='string'||!model.trim()||model.length>256||/[\u0000-\u001f\u007f]/.test(model)||['__proto__','constructor','prototype'].includes(model))fail('INVALID_MODEL')
  if(model.startsWith(pid+'/'))model=model.slice(pid.length+1)
  if(input.model!==undefined&&String(input.model).replace(new RegExp('^'+pid+'/'),'')!==model)fail('MODEL_MISMATCH')
  if(ID==='tabbit'&&(input.tools?.length||input.tool_choice&&input.tool_choice!=='none'))fail('CLIENT_TOOLS_UNSUPPORTED')
  if(ID==='tabbit'&&input.messages.some(m=>typeof m.content!=='string'))fail('TEXT_ONLY')
  const path={chat:'/chat/completions',responses:'/responses',messages:'/messages',embedding:'/embeddings'}[request.kind]
  return {requestId:request.requestId,transport:input.stream===true?'sse':'http',url:endpoint(pid)+(ID==='tabbit'?'/api/v3/chat/rooms':BASE_PATH+path),method:'POST',headers:{'content-type':'application/json',accept:input.stream?'text/event-stream':'application/json',...(ID==='bailucode'?{'user-agent':'ofm-bailucode/0.1.0',...(request.kind==='messages'?{'anthropic-version':'2023-06-01'}:{})}:{})},body:{...copy(input),model},credentialRef:credentialRefOf(request,context),responseProtocol:ID==='tabbit'?'tabbit-room/1':request.kind==='chat'?'openai-chat':request.kind}
}
const capacity=n=>Number.isSafeInteger(n)&&n>0?n:null
export const number=v=>typeof v==='number'&&Number.isFinite(v)&&v>=0?v:typeof v==='string'&&/^\d+(?:\.\d+)?$/.test(v.trim())?Number(v.trim()):null
export function parseModels(payload,accountRef,settings={}) {
  accountKey(accountRef);safe(payload);configuration(settings)
  let rows
  if(ID==='tabbit')rows=payload.models
  else if(ID==='mclaw'){
    const agents=payload.agents?.data?.agentList??[];const agent=agents.find(a=>a.agentType==='mclaw');const rates=payload.rates?.data?.modelList??[]
    const source=agent?.modelList?.length?agent.modelList:rates
    rows=source.map(m=>({...m,...rates.find(r=>r.modelCode===m.modelCode),id:m.modelCode}))
  }else rows=Array.isArray(payload)?payload:payload.data??payload.models
  if(!Array.isArray(rows))fail('CATALOG_INVALID')
  const seen=new Set(),out=[]
  for(const row of rows){const m=typeof row==='string'?{id:row}:row;const id=ID==='tabbit'?m.display_name:m.id;if(typeof id!=='string'||!id.trim()||id.length>256||['__proto__','prototype','constructor'].includes(id))fail('CATALOG_INVALID');if(seen.has(id)||m.hidden||ID==='tabbit'&&settings.freeOnly&&!['free_unlimited','free_metered'].includes(m.model_access_type))continue;seen.add(id)
    out.push({id,name:typeof m.name==='string'?m.name.slice(0,200):m.modelName??id,providerId:accountRef.providerId,accountRef:copy(accountRef),upstreamId:id,wire:ID==='tabbit'?'tabbit-room/1':'openai-chat',operationKinds:copy(OPERATIONS),contextWindow:capacity(m.max_input_tokens??m.context_window??m.context_length??m.context),maxOutput:capacity(m.max_output_tokens??m.max_completion_tokens??m.max_tokens),inputModalities:ID==='tabbit'?['text']:m.vision===true?['text','image']:['text'],outputModalities:['text'],tools:ID!=='tabbit',pricing:null,source:copy(EVIDENCE),extensions:{reasoning:m.thinking_toggle===true||m.support_thinking===true,creditMultiplier:number(m.tokenRatio??m.display_multiplier),...(ID==='tabbit'?{access:m.model_access_type??null,serverTools:m.supports_tools===true}:{}),limits:'unknown-unless-explicit-upstream-fields'}})
  }
  if(!out.length&&!settings.freeOnly)fail('CATALOG_EMPTY');return out
}
function window(id,unit,used,limit,remaining,resetsAt=null){return {id,unit,state:[used,limit,remaining].some(v=>v!==null)?'known':'unknown',used,limit,remaining,resetsAt}}
export function parseUsage(raw,accountRef,fetchedAt=Date.now()) {
  accountKey(accountRef);safe(raw);const windows=[];let plan=null
  if(ID==='agnes-code'){
    const data=raw.data??raw;const balance=number(data.total_balance)
    if(balance!==null)windows.push(window('credits','credits',null,null,balance))
    for(const key of ['time_sensitive_balance','permanent_balance'])if(number(data[key])!==null)windows.push(window(key.replaceAll('_','-'),'credits',null,null,number(data[key])))
    plan=typeof data.level_name==='string'?data.level_name:null
  }else if(ID==='tabbit'){
    const pct=typeof raw.usage_percentage==='string'&&/^\d+(?:\.\d+)?%$/.test(raw.usage_percentage)?number(raw.usage_percentage.slice(0,-1)):null
    let reset=null;if(typeof raw.current_cycle_end==='string'&&/^\d{4}\.\d{2}\.\d{2}$/.test(raw.current_cycle_end)){const n=Date.parse(raw.current_cycle_end.replaceAll('.','-')+'T00:00:00+08:00');if(Number.isFinite(n))reset=n}
    if(pct!==null)windows.push(window('cycle','percent',pct,100,Math.max(0,100-pct),reset));plan=typeof raw.member_level==='string'?raw.member_level:null
  }else if(ID==='mclaw'){
    const item=raw.userAvailableBenefitList?.find(m=>m.benefitNo==='RHR135');const limit=number(item?.benefitValue),used=number(item?.benefitUsed)
    if(limit!==null&&used!==null){const end=raw.records?.[0]?.endTime;const at=typeof end==='string'&&/^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d$/.test(end)?Date.parse(end.replace(' ','T')+'+08:00'):null;windows.push(window('aitokens','tokens',used,limit,Math.max(0,limit-used),Number.isFinite(at)&&at>fetchedAt?at:null))}
  }else{
    const c=raw.code??{},api=raw.api??{};const quota=number(c.planQuota),remain=number(c.planRemain),addon=number(c.addonTokens)
    if(quota!==null&&remain!==null){const extra=(addon??0)/1000;windows.push(window('coding','credits',Math.max(0,quota-remain),quota+extra,remain+extra))}
    const used=number(api.usedEff??api.used),limit=number(api.quotaEff??api.quota)
    if(used!==null&&limit!==null)windows.push(window('api','tokens',used,limit,Math.max(0,limit-used)))
    for(const [i,p] of (raw.packs??[]).entries()){const u=number(p.u),q=number(p.q);if(u!==null&&q!==null)windows.push(window('pack-'+i,'tokens',u,q,Math.max(0,q-u)))}
    plan=windows.length?'白鹿通行证':null
  }
  if(!windows.length)windows.push(window('unknown','credits',null,null,null))
  return {accountRef:copy(accountRef),fetchedAt,state:windows.some(w=>w.state==='known')?'known':'unknown',windows,plan,credits:null,calls:null}
}
export function walletFromHtml(html) {
  if(typeof html!=='string'||html.length>2097152)fail('PORTAL_INVALID')
  const marker=/\bvar\s+S\s*=\s*\{/.exec(html);if(!marker)fail('PORTAL_INVALID')
  const start=marker.index+marker[0].lastIndexOf('{')
  // Try closed JSON candidates; JSON.parse, never script evaluation, is the authority.
  for(let end=html.indexOf('}',start);end>=0;end=html.indexOf('}',end+1)){
    let value;try{value=JSON.parse(html.slice(start,end+1))}catch{continue}
    safe(value);if(!plain(value))fail('PORTAL_INVALID');return value
  }
  fail('PORTAL_INVALID')
}
export function errorOf(error) {
  const status=Number(error?.status)||502,known=typeof error?.code==='string'&&error.code.startsWith(APP.toUpperCase()+'_')
  const code=known?error.code:APP.toUpperCase()+'_UPSTREAM_FAILED'
  return {code,message:code,stage:'request',retryable:status===429||status>=500,details:{status,...(status===401?{signIn:'expired'}:{}),...(status===403?{signIn:'kept'}:{})}}
}
// A refused reply's own words: JSON error fields first, else the body head.
// Tokens never survive: a JWT or a Bearer value becomes "…". Capped at 200
// characters so a card or a log line stays readable.
const SAID_MAX = 200
function saidWords(value) {
  if (!plain(value)) return ""
  const words = []
  const add = (label, v) => {
    if (typeof v === "number" && Number.isFinite(v)) v = String(v)
    if (typeof v !== "string" || (label === "code" && v.trim() === "0")) return
    v = v.replace(/\s+/g, " ").trim()
    if (v && !words.some(w => w.endsWith(v))) words.push(label ? label + " " + v : v)
  }
  const err = value.error, errObj = plain(err) ? err : null
  add("error", typeof err === "string" ? err : errObj?.message ?? errObj?.msg)
  if (errObj) add("code", errObj.code ?? errObj.type)
  add("", value.message ?? value.msg ?? value.error_description ?? value.error_msg)
  add("code", value.code ?? value.error_code ?? value.status_code)
  const br = plain(value.base_resp) ? value.base_resp : null
  if (br) { add("", br.status_msg); add("code", br.status_code) }
  const si = plain(value.statusInfo) ? value.statusInfo : null
  if (si) { add("", si.message ?? si.msg); add("code", si.code) }
  return words.join("; ")
}
export function replySaid(response) {
  const body = response?.body !== undefined ? response.body : response?.data
  let text = typeof body === "string" ? body : plain(body) ? saidWords(body) : ""
  if (!text) return ""
  let out = String(text)
  if (/^\s*</.test(out)) out = out.replace(/<(script|style)[^>]*>[\s\S]*?<\/\1>/gi, " ").replace(/<[^>]*>/g, " ")
  out = out.replace(/\s+/g, " ").trim()
  out = out.replace(/\beyJ[\w-]{6,}\.[\w-]{6,}\.[\w-]*/g, "…").replace(/\b(bearer)\s+[^\s"',;]+/gi, "$1 …")
  if (!out) return ""
  return out.length > SAID_MAX ? out.slice(0, SAID_MAX).trimEnd() + "…" : out
}
export function httpBody(response) {
  safe(response);if(!plain(response)&&!Array.isArray(response))fail('RESPONSE_INVALID')
  const wrapped=plain(response)&&Number.isInteger(response.status)&&(Object.hasOwn(response,'data')||Object.hasOwn(response,'body'))
  if(wrapped&&(response.status<200||response.status>=300)){throw Object.assign(Error('UPSTREAM_REJECTED'),{status:response.status,said:replySaid(response),code:APP.toUpperCase()+(response.status===401?'_SIGNED_OUT':response.status===403?'_ACCESS_DENIED':'_HTTP_FAILED')})}
  const data=wrapped?(Object.hasOwn(response,'body')?response.body:response.data):response
  safe(data);if(data?.error||data?.success===false||ID==='mclaw'&&data?.code!==undefined&&!['0','0000','000000','200'].includes(String(data.code))){const code=String(data.error?.code??data.code??'');throw Object.assign(Error('UPSTREAM_REJECTED'),{status:code==='01000002'?401:502,said:replySaid({data}),code:APP.toUpperCase()+(code==='01000002'?'_SIGNED_OUT':'_UPSTREAM_FAILED')})}
  return data
}
export async function* frames(source,signal) {
  const iterator=source?.[Symbol.asyncIterator]?.()??(Array.isArray(source)?source[Symbol.iterator]():null);if(!iterator)fail('STREAM_INVALID')
  const decoder=new TextDecoder('utf-8',{fatal:true});let pending='',event='message',data=[],mode=null,count=0
  const parse=(s,e)=>{if(s==='[DONE]')return {event:'done',data:null};let value;try{value=JSON.parse(s)}catch{fail('STREAM_INVALID')};safe(value);return {event:e,data:value}}
  try{
    for(;;){aborted(signal);const step=await wait(iterator.next(),signal);if(step.done)break;if(++count>200000)fail('STREAM_LIMIT');const chunk=step.value
      if(plain(chunk)){if(pending||data.length)fail('STREAM_INVALID');safe(chunk);yield Object.hasOwn(chunk,'event')?chunk:{event:'message',data:chunk};continue}
      if(typeof chunk!=='string'&&!ArrayBuffer.isView(chunk))fail('STREAM_INVALID')
      pending+=typeof chunk==='string'?decoder.decode()+chunk:decoder.decode(chunk,{stream:true});if(pending.length>2097152)fail('STREAM_LIMIT')
      if(!mode&&pending.trim())mode=pending.trimStart().startsWith('{')?'json':'sse'
      if(mode==='json')continue
      let at;while((at=pending.indexOf('\n'))>=0){const line=pending.slice(0,at).replace(/\r$/,'');pending=pending.slice(at+1);if(!line){if(data.length){yield parse(data.join('\n'),event);data=[]}event='message'}else if(line.startsWith('event:'))event=line.slice(6).trim();else if(line.startsWith('data:'))data.push(line.slice(5).replace(/^ /,''));else if(!line.startsWith(':')&&!line.startsWith('id:')&&!line.startsWith('retry:'))fail('STREAM_INVALID')}
    }
    pending+=decoder.decode();aborted(signal)
    if(mode==='json'){yield parse(pending,'message');return}
    if(pending.trim()){if(pending.startsWith('data:'))data.push(pending.slice(5).replace(/^ /,''));else fail('STREAM_TRUNCATED')}
    if(data.length)yield parse(data.join('\n'),event)
  }finally{try{Promise.resolve(iterator.return?.()).catch(()=>{})}catch{}}
}
export async function* responseEvents(source,{requestId,accountRef,kind='chat',signal,now=Date.now}={}) {
  accountKey(accountRef);let sequence=0,terminal=null,done=false,usage=null
  for await(const frame of frames(source,signal)){
    const v=frame.data,e=frame.event
    if(e==='done'){if(done)fail('DUPLICATE_FINISH');done=true;if(!terminal)terminal='stop';continue}
    if(done)fail('AFTER_FINISH');safe(v)
    if(v?.error||v?.type==='error'||e==='run_failed'||v?.type==='response.failed'||v?.type==='response.incomplete')throw Object.assign(Error('UPSTREAM_FAILED'),{status:String(v?.error?.code)==='01000002'?401:502,code:APP.toUpperCase()+'_UPSTREAM_FAILED'})
    const emit=(type,payload)=>({requestId,sequence:sequence++,type,payload})
    if(ID==='tabbit'){
      if(e==='run_completed'){if(terminal)fail('DUPLICATE_FINISH');terminal='stop'}
      else if(e==='assistant_message_delta'){if(terminal)fail('AFTER_FINISH');const text=v?.payload?.chunk_payload?.content;if(text)yield emit('text',{text})}
      else if(e==='event_message_chunk'&&v?.payload?.chunk_type==='thinking'){if(terminal)fail('AFTER_FINISH');const text=v.payload.chunk_payload?.reasoning_content;if(text)yield emit('reasoning',{text})}
      continue
    }
    if(Array.isArray(v?.choices)){
      for(const c of v.choices){const delta=c.delta??c.message??{};if(terminal&&(delta.content||delta.reasoning_content||delta.tool_calls))fail('AFTER_FINISH');if(delta.content)yield emit('text',{text:delta.content});if(delta.reasoning_content)yield emit('reasoning',{text:delta.reasoning_content});for(const call of delta.tool_calls??[])yield emit('tool-call',{id:call.id??'tool-'+call.index,name:call.function?.name??'',arguments:call.function?.arguments??'',index:call.index??0});if(c.finish_reason){if(terminal)fail('DUPLICATE_FINISH');terminal=c.finish_reason}}
    }else if(kind==='embedding'&&Array.isArray(v?.data)){if(terminal||v.data.some(r=>!Array.isArray(r.embedding)||r.embedding.some(n=>!Number.isFinite(n))))fail('RESPONSE_INVALID');terminal='stop';yield emit('progress',{embeddings:copy(v.data)})}
    else if(v?.type==='response.output_text.delta'){if(terminal)fail('AFTER_FINISH');yield emit('text',{text:v.delta})}
    else if(v?.type==='response.function_call_arguments.delta'){if(terminal)fail('AFTER_FINISH');yield emit('tool-call',{id:v.item_id??'tool',arguments:v.delta})}
    else if(v?.type==='response.completed'){if(terminal)fail('DUPLICATE_FINISH');terminal='stop';usage=v.response?.usage??usage}
    else if(v?.type==='content_block_delta'){if(terminal)fail('AFTER_FINISH');if(v.delta?.type==='text_delta')yield emit('text',{text:v.delta.text});else if(v.delta?.type==='thinking_delta')yield emit('reasoning',{text:v.delta.thinking});else if(v.delta?.type==='input_json_delta')yield emit('tool-call',{id:'tool-'+v.index,arguments:v.delta.partial_json})}
    else if(v?.type==='content_block_start'&&v.content_block?.type==='tool_use')yield emit('tool-call',{id:v.content_block.id,name:v.content_block.name,arguments:''})
    else if(v?.type==='message_stop'){if(terminal)fail('DUPLICATE_FINISH');terminal='stop'}
    else if(v?.type==='message'&&Array.isArray(v.content)&&v.stop_reason){if(terminal)fail('DUPLICATE_FINISH');for(const block of v.content){if(block.type==='text')yield emit('text',{text:block.text});else if(block.type==='tool_use')yield emit('tool-call',{id:block.id,name:block.name,arguments:JSON.stringify(block.input)})}terminal=v.stop_reason}
    else if(v?.object==='response'&&v.status==='completed'){if(terminal)fail('DUPLICATE_FINISH');for(const item of v.output??[])for(const part of item.content??[])if(part.type==='output_text')yield emit('text',{text:part.text});terminal='stop'}
    if(v?.usage)usage=v.usage
  }
  aborted(signal);if(!terminal)fail('STREAM_TRUNCATED')
  if(usage){safe(usage);yield {requestId,sequence:sequence++,type:'usage',usage:{accountRef:copy(accountRef),fetchedAt:now(),state:'unknown',windows:[],plan:null,credits:null,calls:null,extensions:{tokens:usage,estimated:false}}}}
  yield {requestId,sequence:sequence++,type:'finish',reason:terminal}
}
export function uuid(){return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g,ch=>{const n=Math.floor(Math.random()*16);return (ch==='x'?n:(n&3)|8).toString(16)})}
export function boundedPrompt(messages,max=18000){const text=messages.map(m=>'['+m.role+']\n'+m.content).join('\n\n');if(text.length<=max)return text;const note='\n[earlier conversation clipped]\n';return text.slice(0,Math.floor(max/3))+note+text.slice(-(max-Math.floor(max/3)-note.length))}
export function tabbitRunBody(content,model,parent=null,newId=uuid){const id='tab_'+newId();return {client_run_id:id,client_message_id:id,agent_plan_mode_enabled:true,input_payload:{task_name:'chat',content,parent_message_id:parent,selected_model:[model],references:[],metadatas:{html_content:'<p>'+content.replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;')+'</p>'},page_info_list:[],is_mobile:false,agent_mode:false}}}
export function checkinResult(status,result) {safe(status);if(result!==undefined)safe(result);const row=status.results?.find(r=>r.scene_code==='desktop_pet')??status.results?.[0];if(!row)return {outcome:'ineligible'};if(row.activity_open===false)return {outcome:'inactive'};if(row.signed_today===true)return {outcome:'done'};const answer=result?.results?.[0],word=answer?.sign_in_result;if(['signed','success','signed_in'].includes(word))return {outcome:'claimed',...(number(answer.reward?.amount)!==null?{credit:number(answer.reward.amount)}:{})};if(['already_signed','already','duplicate'].includes(word))return {outcome:'done'};return {outcome:'failed'}}
