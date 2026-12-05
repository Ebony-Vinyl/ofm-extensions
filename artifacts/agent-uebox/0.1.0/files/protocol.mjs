export const ID = "agent-uebox"
export const APP = "uebox"
export const HOST_CONTRACT = "ofm-uebox-configuration/1"
export const ACTIVATION = "restart-or-reopen-settings-models"
export const TARGETS = ["@uebox-data/models.json"]
export const descriptor = {"id": "uebox", "name": "UEBox", "description": "Preview fixed-target gateway configuration; only authorized native ports may apply or restore it.", "tools": [], "hooks": [], "permissions": ["uebox.configure"], "sessionEvents": true, "inputSchema": {"anyOf": [{"type": "null"}, {"type": "object", "properties": {"requestId": {"type": "string"}, "action": {"enum": ["connect", "disconnect", "status"]}, "model": {"type": "object", "properties": {"id": {"type": "string"}, "name": {"type": "string"}, "context": {}, "output": {}, "images": {"type": "boolean"}, "tools": {"type": "boolean"}, "efforts": {"type": "array", "items": {"type": "string"}}, "defaultEffort": {"type": "string"}}, "required": ["id"], "additionalProperties": false}, "models": {"type": "array", "items": {"type": "object", "properties": {"id": {"type": "string"}, "name": {"type": "string"}, "context": {}, "output": {}, "images": {"type": "boolean"}, "tools": {"type": "boolean"}, "efforts": {"type": "array", "items": {"type": "string"}}, "defaultEffort": {"type": "string"}}, "required": ["id"], "additionalProperties": false}}, "accountRef": {"type": "object"}}, "required": ["requestId", "action"], "additionalProperties": false}]}}

export const VERSION = '0.1.0'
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
export function configuration(v={}) { exact(v,[]); return {} }
export function aborted(signal) { if(signal?.aborted) fail('CANCELLED') }
export async function wait(work,signal) {
  const pending=Promise.resolve(work); pending.catch(()=>{}); aborted(signal)
  let listener
  try { return await Promise.race([pending,new Promise((_,reject)=>{ listener=()=>{try{fail('CANCELLED')}catch(e){reject(e)}};signal?.addEventListener('abort',listener,{once:true});if(signal?.aborted)listener() })]) }
  finally { signal?.removeEventListener('abort',listener) }
}
export function owner(input,context) {
  const ref=context?.accountRef, keys=['packageId','providerId','accountId']
  exact(ref,keys,keys); if(!keys.every(k=>text(ref[k],128)))fail('ACCOUNT_SCOPE')
  if(input.accountRef!==undefined){exact(input.accountRef,keys,keys);if(keys.some(k=>ref[k]!==input.accountRef[k]))fail('ACCOUNT_SCOPE')}
  return copy(ref)
}
export function commandOf(input) {
  exact(input,['requestId','action','model','models','accountRef'],['requestId','action'])
  if(!text(input.requestId,128)||!['connect','disconnect','status'].includes(input.action))fail('INVALID_INPUT')
  function check(m){exact(m,['id','name','context','output','images','efforts','tools','defaultEffort'],['id']);if(!text(m.id)||m.name!==undefined&&!text(m.name,256))fail('INVALID_MODEL');if(m.efforts!==undefined&&(!Array.isArray(m.efforts)||m.efforts.length>128||m.efforts.some(x=>!text(x,32))))fail('INVALID_MODEL');for(const k of ['images','tools'])if(m[k]!==undefined&&typeof m[k]!=='boolean')fail('INVALID_MODEL')}
  if(input.action==='connect'){
    if(!['lorca','uebox'].includes(APP)||input.model!==undefined)check(input.model)
    if(input.models!==undefined){if(!Array.isArray(input.models)||input.models.length>4096)fail('INVALID_MODEL');input.models.forEach(check)}
  }else if(input.model!==undefined||input.models!==undefined)fail('INVALID_INPUT')
  return copy(input)
}
export function gatewayOf(value) {
  exact(value,['baseUrl','credentialRef'],['baseUrl','credentialRef']);if(!text(value.baseUrl,2048)||!text(value.credentialRef,128))fail('INVALID_GATEWAY')
  let u;try{u=new URL(value.baseUrl)}catch{fail('INVALID_GATEWAY')}
  const local=['127.0.0.1','localhost','[::1]'].includes(u.hostname)
  if(u.username||u.href.slice(u.protocol.length+2).split('/')[0].includes('@')||u.search||u.hash||!/^\/v1\/?$/.test(u.pathname)||!(u.protocol==='https:'||u.protocol==='http:'&&local)||APP==='meowcode'&&!local)fail('INVALID_GATEWAY')
  return {v1:u.origin+'/v1',origin:u.origin,credentialRef:value.credentialRef}
}
function catalog(input){const found=new Map();for(const m of [...(input.models??[]),...(input.model?[input.model]:[])])if(!found.has(m.id))found.set(m.id,copy(m));return [...found.values()]}
const capacity=n=>Number.isSafeInteger(n)&&n>0&&n<=4294967295?n:null
function optionalLimits(m,contextKey,outputKey){const r={};if(capacity(m.context))r[contextKey]=m.context;if(capacity(m.output))r[outputKey]=Math.min(m.output,capacity(m.context)??m.output);return r}
export function planConfiguration(value,context={}) {
  aborted(context.signal); const input=commandOf(value);owner(input,context)
  const p={targetId:APP,action:input.action,targets:copy(TARGETS),activation:ACTIVATION,patches:[],privateBindings:[],preserveUnrelated:true,restorePolicy:'restore-original-owned-values-if-unchanged',transaction:{idempotencyKey:input.requestId,compareRevision:true,privateJournal:true,refuseUnownedCollision:true},launch:{execute:false},disconnectBeforeUninstall:true}
  if(input.action==='connect'){
    const gateway=context.gateway===undefined?null:gatewayOf(context.gateway)
    configure(p,input,gateway,catalog(input))
  }
  return p
}
export function prepareRequest(value,context={}) {
  const plan=planConfiguration(value,context)
  if(plan.action==='connect'&&context.gateway===undefined)fail('INVALID_GATEWAY')
  return {requestId:value.requestId,transport:'host',url:'ofm-host://'+APP+'/configuration',method:plan.action==='status'?'GET':'PATCH',body:plan,responseProtocol:HOST_CONTRACT,credentialRef:plan.action==='connect'?context.gateway.credentialRef:null}
}
export async function onSessionEvent(event,context={}) {
  aborted(context.signal);safe(event)
  if(!plain(event)||!text(event.sessionId,128)||!text(event.type,64)||!Object.hasOwn(event,'payload'))fail('INVALID_EVENT')
  owner(event,context)
  if(event.type==='session-end')return {agentId:APP,status:'observed',applied:false,disconnect:false}
  if(event.type!=='session-start')return {agentId:APP,status:'ignored',applied:false}
  exact(event.payload,['input'],['input'])
  if(event.payload.input===null)return {agentId:APP,status:'needs-input',applied:false}
  // Planning previews never request a gateway or execute configuration effects.
  return {agentId:APP,status:'host-required',applied:false,requiredPort:HOST_CONTRACT,plan:planConfiguration(event.payload.input,{accountRef:context.accountRef,signal:context.signal})}
}
export function receiptOf(v,action) {exact(v,['action','revision','changed'],['action','revision','changed']);if(!['connect','disconnect','status'].includes(v.action)||action&&v.action!==action||!text(v.revision,128)||typeof v.changed!=='boolean'||v.action==='status'&&v.changed)fail('INVALID_RECEIPT');return copy(v)}
export async function* responseEvents(source,{signal}={}) {
  let iterator
  try {
    const resolved=await wait(source,signal);iterator=resolved?.[Symbol.asyncIterator]?.()??(Array.isArray(resolved)?resolved[Symbol.iterator]():null)
    if(!iterator)fail('INVALID_RECEIPT')
    const decoder=new TextDecoder('utf-8',{fatal:true});let pending='',terminal=null,count=0
    const packet=v=>{safe(v);if(v?.type==='error')fail('HOST_FAILED');exact(v,['type','action','revision','changed']);if(v.type!=='finish'||terminal)fail('INVALID_RECEIPT');const {type,...receipt}=v;terminal=receiptOf(receipt)}
    const line=s=>{let v;try{v=JSON.parse(s)}catch{fail('INVALID_RECEIPT')};packet(v)}
    for(;;){const step=await wait(iterator.next(),signal);if(step.done)break;if(++count>1024)fail('INVALID_RECEIPT');const chunk=step.value;if(typeof chunk==='string'||ArrayBuffer.isView(chunk)){pending+=typeof chunk==='string'?decoder.decode()+chunk:decoder.decode(chunk,{stream:true});if(pending.length>65536)fail('INVALID_RECEIPT');const lines=pending.split('\n');pending=lines.pop();for(const l of lines)if(l.trim())line(l)}else{pending+=decoder.decode();if(pending.trim())fail('INVALID_RECEIPT');packet(chunk)}}
    pending+=decoder.decode();if(pending.trim())line(pending);aborted(signal);if(!terminal)fail('INCOMPLETE_RECEIPT');yield {type:'finish',...terminal}
  }catch(e){const code=signal?.aborted?'CANCELLED':e?.code?.endsWith('_CANCELLED')?'CANCELLED':'HOST_FAILED';yield code==='CANCELLED'?{type:'cancelled',code}:{type:'error',error:{code,message:code}}}
  finally{try{Promise.resolve(iterator?.return?.()).catch(()=>{})}catch{}}
}
export const modelsOf=()=>[]
export const usageOf=()=>({state:'unknown',used:null,limit:null,remaining:null})

function configure(p,input,g,list){if(!list.length)fail('CATALOG_REQUIRED');const models=list.map(m=>({id:m.id,displayName:m.name??m.id,supportsTools:m.tools===true,supportsVision:m.images===true,supportsVideo:false,supportsReasoning:(m.efforts??[]).length>0,...optionalLimits(m,'contextWindow','maxOutputTokens')}));p.patches=[{target:TARGETS[0],format:'json',collection:'providers',identity:{id:'magpie'},operation:'upsert-owned',value:{id:'magpie',displayName:'OFM',kind:'chat',protocol:'openai-responses',headers:{'x-magpie-agent':'uebox'},models,...(g?{baseUrl:g.v1}:{})},preserveOtherEntries:true,preserveRoles:true}];p.privateBindings=[{target:TARGETS[0],name:'providers[id=magpie].apiKey',secret:'gatewayKey',prefix:'',mode:'native-secret-store-no-shell'}];p.selection='uebox-roles-remain-user-owned';p.library={instructions:{target:'@uebox-data/instructions.md',maxCharacters:4000,managedBlockOnly:true},mcp:{target:'@uebox-data/mcp.json',format:'claude',serverIdPattern:'^[a-zA-Z0-9_-]{1,32}$',preserveNativeTrustFields:true},skills:{target:'@uebox-data/skills',realDirectories:true,keepModifiedCopies:true},assignedResourcesOnly:true,requireSeparateAuthorization:true};}
