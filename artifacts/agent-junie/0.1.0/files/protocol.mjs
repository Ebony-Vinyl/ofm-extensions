export const ID = "agent-junie"
export const VERSION = "0.1.0"
export const APP = "junie"
const PREFIX = "JUNIE"
export const ACTIVATION = "restart-application"
export const HOST_CONTRACT = "ofm-junie-configuration/1"
const EXTRA_INPUTS = ["eco"]
const MODEL_REQUIRED = true
const TARGETS = [{"path": "~/.junie/magpie/connection.json", "format": "json", "role": "managed-connection"}, {"path": "~/.junie/config.json", "format": "json", "role": "discovery"}, {"path": "~/.junie/settings.json", "format": "json", "role": "launch-preferences"}, {"path": "~/.junie/magpie/models", "format": "json", "role": "owned-hashed-profile-directory"}]
export const credentialBindings = [{"target": "configuration", "name": "apiKey", "secret": "gatewayKey", "prefix": ""}, {"target": "generated-model-profile", "name": "apiKey", "secret": "gatewayKey", "prefix": ""}]
export const descriptor = {"id": "junie", "name": "Junie CLI", "description": "Plan Junie CLI gateway configuration only; authorized native host application and restoration are required.", "tools": [], "hooks": [], "permissions": ["junie.configure"], "sessionEvents": true, "inputSchema": {"anyOf": [{"type": "null"}, {"type": "object", "properties": {"requestId": {"type": "string", "minLength": 1, "maxLength": 128}, "action": {"enum": ["connect", "disconnect", "status"]}, "model": {"type": "object", "properties": {"id": {"type": "string", "minLength": 1, "maxLength": 512}, "name": {"type": "string"}, "context": {}, "output": {}, "images": {}, "efforts": {"type": "array", "items": {"type": "string"}, "maxItems": 128}, "defaultEffort": {"type": "string"}, "tools": {"type": "boolean"}}, "required": ["id"], "additionalProperties": false}, "models": {"type": "array", "items": {"type": "object", "properties": {"id": {"type": "string", "minLength": 1, "maxLength": 512}, "name": {"type": "string"}, "context": {}, "output": {}, "images": {}, "efforts": {"type": "array", "items": {"type": "string"}, "maxItems": 128}, "defaultEffort": {"type": "string"}, "tools": {"type": "boolean"}}, "required": ["id"], "additionalProperties": false}, "maxItems": 4096}, "accountRef": {"type": "object", "properties": {"packageId": {"type": "string"}, "providerId": {"type": "string"}, "accountId": {"type": "string"}}, "required": ["packageId", "providerId", "accountId"], "additionalProperties": false}, "eco": {"enum": ["on", "off"]}}, "required": ["requestId", "action"], "additionalProperties": false}]}}
export const application = {"id": "junie", "name": "Junie CLI", "bin": "junie", "dir": "~/.junie", "config": "~/.junie/magpie/connection.json", "base": "baseUrl", "format": "json", "model": "id", "launch": {"binary": null, "args": [], "execute": false}}

export const copy = value => structuredClone(value)
export function fail(suffix) { const code = suffix === 'CANCELLED' ? suffix : PREFIX + '_' + suffix; throw Object.assign(new Error(code), { code }) }
const owns = (value, key) => Object.hasOwn(value, key)
const isId = value => typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9._:@+-]{0,127}$/.test(value)
const text = (value, max = 512) => typeof value === 'string' && value.length > 0 && value.length <= max && value === value.trim() && !/[\u0000-\u001f\u007f]/.test(value)
function plain(value) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false
  const proto = Object.getPrototypeOf(value)
  return proto === null || Object.getPrototypeOf(proto) === null && Object.getOwnPropertyDescriptor(proto, 'constructor')?.value?.name === 'Object'
}
/** Reject accessors, custom prototypes and pollution keys before reading values. */
export function safeData(value, suffix = 'INPUT_INVALID') {
  let count = 0
  function visit(node, depth) {
    if (++count > 100000 || depth > 24) fail(suffix)
    if (node === null || ['string', 'boolean', 'undefined'].includes(typeof node)) return
    if (typeof node === 'number' && Number.isFinite(node)) return
    if (typeof node !== 'object' || !Array.isArray(node) && !plain(node)) fail(suffix)
    if (Object.getOwnPropertySymbols(node).length) fail(suffix)
    if (Array.isArray(node)) {
      const proto = Object.getPrototypeOf(node)
      if (!Array.isArray(proto) || Object.getOwnPropertyDescriptor(proto, 'constructor')?.value?.name !== 'Array') fail(suffix)
      const keys = Object.getOwnPropertyNames(node)
      if (keys.length !== node.length + 1 || keys.some(key => key !== 'length' && (!/^(0|[1-9][0-9]*)$/.test(key) || Number(key) >= node.length))) fail(suffix)
    }
    for (const key of Object.getOwnPropertyNames(node)) {
      if (Array.isArray(node) && key === 'length') continue
      const d = Object.getOwnPropertyDescriptor(node, key)
      if (['__proto__', 'constructor', 'prototype'].includes(key) || !owns(d, 'value')) fail(suffix)
      visit(d.value, depth + 1)
    }
  }
  visit(value, 0)
  return value
}
function exact(value, keys, suffix) {
  safeData(value, suffix)
  if (!plain(value) || Object.keys(value).some(key => !keys.includes(key))) fail(suffix)
}
export function validateConfig(value) { if (value === undefined) return; exact(value, [], 'CONFIG_INVALID') }
export function accountOf(input, context = {}) {
  const keys = ['packageId', 'providerId', 'accountId'], owner = context.accountRef
  exact(owner, keys, 'ACCOUNT_SCOPE')
  if (!keys.every(key => isId(owner[key]))) fail('ACCOUNT_SCOPE')
  if (input?.accountRef !== undefined) {
    exact(input.accountRef, keys, 'ACCOUNT_SCOPE')
    if (!keys.every(key => input.accountRef[key] === owner[key])) fail('ACCOUNT_SCOPE')
  }
  return copy(owner)
}
const safeIdentifier = value => !['__proto__','constructor','prototype'].includes(value)
const modelFields = ['tools','id', 'name', 'context', 'output', 'images', 'efforts', 'defaultEffort']
function checkModel(value) {
  exact(value, modelFields, 'INPUT_INVALID')
  if (!text(value.id) || !safeIdentifier(value.id) || value.name !== undefined && !text(value.name, 256)) fail('INPUT_INVALID')
  if (value.efforts !== undefined && (!Array.isArray(value.efforts) || value.efforts.length > 128 || value.efforts.some(e => !text(e, 32)))) fail('INPUT_INVALID')
  if (value.defaultEffort !== undefined && !text(value.defaultEffort, 32)) fail('INPUT_INVALID')
}
export function checkInput(value) {
  exact(value, ['requestId', 'action', 'model', 'models', ...EXTRA_INPUTS, 'accountRef'], 'INPUT_INVALID')
  if (!isId(value.requestId) || !['connect', 'disconnect', 'status'].includes(value.action)) fail('INPUT_INVALID')
  if (value.action === 'connect') {
    if (MODEL_REQUIRED || value.model !== undefined) checkModel(value.model)
    if (value.models !== undefined) {
      if (!Array.isArray(value.models) || value.models.length > 4096) fail('INPUT_INVALID')
      value.models.forEach(checkModel)
    }
  } else if (['model', 'models', ...EXTRA_INPUTS].some(key => owns(value, key))) fail('INPUT_INVALID')
  if (value.eco !== undefined && !['on','off'].includes(value.eco)) fail('INPUT_INVALID')
  return copy(value)
}
const capacity = value => Number.isSafeInteger(value) && value > 0 && value <= 4294967295 ? value : null
function facts(value) {
  const out = { id: value.id }
  if (value.name) out.name = value.name
  if (typeof value.tools === 'boolean') out.tools = value.tools
  if (capacity(value.context) !== null) out.context = value.context
  if (capacity(value.output) !== null) out.output = value.output
  if (typeof value.images === 'boolean') out.images = value.images
  if (value.efforts) out.efforts = [...new Set(value.efforts)]
  if (value.defaultEffort) out.defaultEffort = value.defaultEffort
  return out
}
function catalogOf(input, addSelected = false) {
  const entries = new Map()
  for (const row of input.models ?? []) if (!entries.has(row.id)) entries.set(row.id, facts(row))
  if (addSelected && input.model && !entries.has(input.model.id)) entries.set(input.model.id, facts(input.model))
  return [...entries.values()]
}
function snapshotOf(value = {}) {
  exact(value, ['base', 'store', 'seeded', 'selected'], 'SNAPSHOT_INVALID')
  // Native snapshots are public projections, never raw credential-bearing files.
  function noSecrets(node) {
    if (!node || typeof node !== 'object') return
    for (const [key, child] of Object.entries(node)) {
      if (/^(?:api[_-]?key|gatewayKey|token|secret|password)$/i.test(key)) fail('SNAPSHOT_INVALID')
      noSecrets(child)
    }
  }
  noSecrets(value)
  return copy(value)
}
export function gatewayOf(value) {
  exact(value, ['baseUrl', 'credentialRef'], 'GATEWAY_INVALID')
  if (!text(value.baseUrl, 2048) || /\s/.test(value.baseUrl) || !isId(value.credentialRef)) fail('GATEWAY_INVALID')
  let url; try { url = new URL(value.baseUrl) } catch { fail('GATEWAY_INVALID') }
  if (url.username || url.password || url.search || url.hash || !/^\/v1\/?$/.test(url.pathname)) fail('GATEWAY_INVALID')
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname))) fail('GATEWAY_INVALID')
  return { origin: url.origin, v1: url.origin + '/v1', credentialRef: value.credentialRef }
}
export function abortCheck(signal) { if (signal?.aborted) fail('CANCELLED') }
export async function interruptible(work, signal) {
  const pending = Promise.resolve(work); pending.catch(() => {})
  abortCheck(signal)
  if (!signal) return pending
  let listener
  try {
    return await Promise.race([pending, new Promise((_resolve, reject) => {
      listener = () => reject(Object.assign(new Error('CANCELLED'), { code: 'CANCELLED' }))
      signal.addEventListener('abort', listener, { once: true }); if (signal.aborted) listener()
    })])
  } finally { if (listener) signal.removeEventListener('abort', listener) }
}
export function configurationPlan(value, context = {}, gateway = null) {
  const input = checkInput(value); accountOf(input, context)
  const snapshot = snapshotOf(context.snapshot)
  const plan = {
    action: input.action, targetId: APP, targets: copy(TARGETS), activation: ACTIVATION,
    restorePolicy: 'restore-original-managed-values', preserveUnrelated: true,
    patches: [], launch: copy(application.launch), transaction: { idempotencyKey: input.requestId, compareRevision: true, privateJournal: true, conflictPolicy: 'refuse-managed-edits' },
  }
  if (input.action === 'connect') configure(plan, input, snapshot, gateway)
  else disconnected(plan, input, snapshot)
  return plan
}
export function prepareRequest(value, context = {}) {
  abortCheck(context.signal)
  const input = checkInput(value)
  accountOf(input, context)
  const gateway = input.action === 'connect' ? gatewayOf(context.gateway) : null
  return {
    requestId: input.requestId, transport: 'host', url: 'ofm-host://' + APP + '/configuration',
    method: input.action === 'status' ? 'GET' : 'PATCH', body: configurationPlan(input, context, gateway),
    responseProtocol: HOST_CONTRACT, credentialRef: gateway?.credentialRef ?? null,
  }
}
export async function onSessionEvent(event, context = {}) {
  abortCheck(context.signal); safeData(event, 'EVENT_INVALID')
  if (!plain(event) || !isId(event.sessionId) || !text(event.type, 64) || !owns(event, 'payload')) fail('EVENT_INVALID')
  accountOf(event, context)
  if (event.type === 'session-end') return { agentId: APP, status: 'observed', disconnect: false, applied: false }
  if (event.type !== 'session-start') return { agentId: APP, status: 'ignored', event: event.type, applied: false }
  if (!plain(event.payload) || !owns(event.payload, 'input')) fail('EVENT_INVALID')
  if (event.payload.input === null) return { agentId: APP, status: 'needs-input', applied: false }
  return { agentId: APP, status: 'host-required', applied: false, requiredPort: HOST_CONTRACT, plan: configurationPlan(event.payload.input, context) }
}
export function receiptOf(value, expectedAction) {
  exact(value, ['action', 'revision', 'changed'], 'RESPONSE_INVALID')
  if (!['connect', 'disconnect', 'status'].includes(value.action) || !isId(value.revision) || typeof value.changed !== 'boolean' || value.action === 'status' && value.changed || expectedAction !== undefined && value.action !== expectedAction) fail('RESPONSE_INVALID')
  return copy(value)
}
const publicSuffixes = new Set(['CATALOG_INVALID','RUNTIME_UNSUPPORTED','INPUT_INVALID', 'ACCOUNT_SCOPE', 'GATEWAY_INVALID', 'SNAPSHOT_INVALID', 'RESPONSE_INVALID', 'RESPONSE_INCOMPLETE', 'PERMISSION_DENIED', 'CONCURRENT_EDIT', 'RECOVERY_CONFLICT', 'NOT_INSTALLED', 'CLOSED', 'BUSY'])
export function publicError(error) {
  if (error?.code === 'CANCELLED') return 'CANCELLED'
  const suffix = typeof error?.code === 'string' && error.code.startsWith(PREFIX + '_') ? error.code.slice(PREFIX.length + 1) : ''
  return publicSuffixes.has(suffix) ? suffix : 'HOST_FAILED'
}
/** This is a bounded native receipt protocol, not an application token stream. */
export async function* responseEvents(source, { signal } = {}) {
  yield { type: 'start' }
  let iterator
  try {
    const resolved = await interruptible(source, signal)
    iterator = resolved?.[Symbol.asyncIterator]?.() ?? (typeof resolved !== 'string' ? resolved?.[Symbol.iterator]?.() : null)
    if (!iterator || typeof iterator.next !== 'function') fail('RESPONSE_INVALID')
    const decoder = new TextDecoder('utf-8', { fatal: true })
    let pending = '', terminal = null, chunks = 0
    function accept(packet) {
      safeData(packet, 'RESPONSE_INVALID')
      if (packet?.type === 'error') fail(publicError(packet))
      exact(packet, ['type', 'action', 'revision', 'changed'], 'RESPONSE_INVALID')
      if (packet.type !== 'finish' || terminal) fail('RESPONSE_INVALID')
      const { type: _type, ...value } = packet
      terminal = receiptOf(value)
    }
    function line(value) { let packet; try { packet = JSON.parse(value) } catch { fail('RESPONSE_INVALID') }; accept(packet) }
    for (;;) {
      const next = await interruptible(iterator.next(), signal)
      if (!next || typeof next.done !== 'boolean') fail('RESPONSE_INVALID')
      if (next.done) break
      if (++chunks > 1024) fail('RESPONSE_INVALID')
      if (typeof next.value === 'string' || ArrayBuffer.isView(next.value)) {
        pending += typeof next.value === 'string' ? decoder.decode() + next.value : decoder.decode(next.value, { stream: true })
        if (pending.length > 65536) fail('RESPONSE_INVALID')
        const rows = pending.split('\n'); pending = rows.pop()
        for (const row of rows) if (row.trim()) line(row)
      } else {
        if ((pending + decoder.decode()).trim()) fail('RESPONSE_INVALID')
        pending = ''; accept(next.value)
      }
    }
    pending += decoder.decode(); if (pending.trim()) line(pending)
    abortCheck(signal)
    if (!terminal) fail('RESPONSE_INCOMPLETE')
    yield { type: 'finish', ...terminal }
  } catch (error) {
    const suffix = signal?.aborted ? 'CANCELLED' : error?.name === 'TypeError' ? 'RESPONSE_INVALID' : publicError(error)
    const code = suffix === 'CANCELLED' ? suffix : PREFIX + '_' + suffix
    yield suffix === 'CANCELLED' ? { type: 'cancelled', code } : { type: 'error', error: { code, message: code } }
  } finally {
    if (iterator?.return) { try { Promise.resolve(iterator.return()).catch(() => {}) } catch {} }
  }
}
export const modelsOf = () => []
export const usageOf = () => ({ state: 'unknown', used: null, limit: null, remaining: null })


const modelsDirectory='~/.junie/magpie/models'
export const profileId=id=>'magpie-'+sha256(id).slice(0,24)
function ecoMap(value) {
  if(value===undefined)return {}
  let result;try{result=JSON.parse(value)}catch{fail('SNAPSHOT_INVALID')}
  exactMap(result,'SNAPSHOT_INVALID')
  if(Object.values(result).some(v=>!['on','off'].includes(v)))fail('SNAPSHOT_INVALID')
  return result
}
function exactMap(value,suffix) {safeData(value,suffix);if(!plain(value))fail(suffix)}
function juniePolicy(plan) {
  plan.transaction.multiFile=true;plan.transaction.keepJournalOnConflict=true;plan.transaction.pruneOnlyRecordedUnedited=true
  plan.applicationMustBeClosed=true;plan.ecoAvailability='unavailable-for-custom-profiles-3893.6'
  plan.restorePolicy='restore-owned-launch-discovery-eco-and-unedited-generated-profiles'
  plan.transaction.rejectDanglingCustomSelectors=true
}
function configure(plan,input,snapshot,gateway) {
  juniePolicy(plan)
  if(!Array.isArray(input.models)||!input.models.length||new Set(input.models.map(m=>m.id)).size!==input.models.length||!input.models.some(m=>m.id===input.model.id))fail('CATALOG_INVALID')
  const base=snapshot.base??{};exact(base,['settings','config'],'SNAPSHOT_INVALID')
  const settings=base.settings??{},config=base.config??{}
  exactMap(settings,'SNAPSHOT_INVALID');exactMap(config,'SNAPSHOT_INVALID')
  const locations=config['model-locations']??[]
  if(!Array.isArray(locations)||locations.some(p=>!text(p,2048)))fail('SNAPSHOT_INVALID')
  const chosen='custom:'+profileId(input.model.id)
  const set={modelForLaunch:chosen,onboardingDefaultModelChosen:'true'}
  const selectors=input.models.map(row=>'custom:'+profileId(row.id))
  const seeded=snapshot.seeded??[]
  if(!Array.isArray(seeded)||seeded.some(id=>typeof id!=='string'||!/^custom:magpie-[a-f0-9]{24}$/.test(id)))fail('SNAPSHOT_INVALID')
  for(const field of ['ecoModePerModel','acpEcoModePerModel']) {
    const prefs=ecoMap(settings[field])
    for(const old of seeded)if(!selectors.includes(old))delete prefs[old]
    for(const id of selectors)if(input.eco!==undefined||!owns(prefs,id))prefs[id]=input.eco??'on'
    set[field]=JSON.stringify(prefs)
  }
  plan.profileFiles=input.models.map(row=>{
    const value={id:row.id,apiType:'OpenAICompletion',displayName:(row.name??row.id)+' · Magpie',providerName:'Magpie',...(gateway?{baseUrl:gateway.v1+'/chat/completions'}:{})}
    if(capacity(row.context)!==null)value.maxContextLength=row.context
    return {target:modelsDirectory+'/'+profileId(row.id)+'.json',format:'json',value,privateManagedKeys:['apiKey'],ownership:'recorded-generated-profile-only'}
  })
  plan.patches=[
    {target:application.config,format:'json',managedKeys:['id','baseUrl','apiType'],privateManagedKeys:['apiKey'],set:{id:input.model.id,apiType:'OpenAICompletion',...(gateway?{baseUrl:gateway.v1+'/chat/completions'}:{})}},
    {target:'~/.junie/config.json',format:'json',managedKeys:['model-locations'],set:{'model-locations':[...new Set([...locations,modelsDirectory])]}},
    {target:'~/.junie/settings.json',format:'json',managedKeys:Object.keys(set),set,remove:['providerForLaunch','mixForLaunch']},
  ]
  plan.ownership={selectors,pruneOnlyRecorded:true}
}
function disconnected(plan) {juniePolicy(plan)}

// Independently implemented SHA-256 over UTF-8; no native cryptography import.
export function sha256(text) {
  const bytes=new TextEncoder().encode(text),size=Math.ceil((bytes.length+9)/64)*64
  const data=new Uint8Array(size);data.set(bytes);data[bytes.length]=128
  const view=new DataView(data.buffer),bits=bytes.length*8
  view.setUint32(size-8,Math.floor(bits/4294967296));view.setUint32(size-4,bits>>>0)
  const state=[0x6a09e667,0xbb67ae85,0x3c6ef372,0xa54ff53a,0x510e527f,0x9b05688c,0x1f83d9ab,0x5be0cd19]
  const constants=[0x428a2f98,0x71374491,0xb5c0fbcf,0xe9b5dba5,0x3956c25b,0x59f111f1,0x923f82a4,0xab1c5ed5,0xd807aa98,0x12835b01,0x243185be,0x550c7dc3,0x72be5d74,0x80deb1fe,0x9bdc06a7,0xc19bf174,0xe49b69c1,0xefbe4786,0x0fc19dc6,0x240ca1cc,0x2de92c6f,0x4a7484aa,0x5cb0a9dc,0x76f988da,0x983e5152,0xa831c66d,0xb00327c8,0xbf597fc7,0xc6e00bf3,0xd5a79147,0x06ca6351,0x14292967,0x27b70a85,0x2e1b2138,0x4d2c6dfc,0x53380d13,0x650a7354,0x766a0abb,0x81c2c92e,0x92722c85,0xa2bfe8a1,0xa81a664b,0xc24b8b70,0xc76c51a3,0xd192e819,0xd6990624,0xf40e3585,0x106aa070,0x19a4c116,0x1e376c08,0x2748774c,0x34b0bcb5,0x391c0cb3,0x4ed8aa4a,0x5b9cca4f,0x682e6ff3,0x748f82ee,0x78a5636f,0x84c87814,0x8cc70208,0x90befffa,0xa4506ceb,0xbef9a3f7,0xc67178f2]
  const rotate=(x,n)=>(x>>>n)|(x<<(32-n)),w=new Uint32Array(64)
  for(let offset=0;offset<size;offset+=64) {
    for(let i=0;i<16;i++)w[i]=view.getUint32(offset+4*i)
    for(let i=16;i<64;i++) {
      const x=w[i-15],y=w[i-2],s0=rotate(x,7)^rotate(x,18)^(x>>>3),s1=rotate(y,17)^rotate(y,19)^(y>>>10)
      w[i]=(w[i-16]+s0+w[i-7]+s1)>>>0
    }
    let [a,b,c,d,e,f,g,h]=state
    for(let i=0;i<64;i++) {
      const t1=(h+(rotate(e,6)^rotate(e,11)^rotate(e,25))+((e&f)^(~e&g))+constants[i]+w[i])>>>0
      const t2=((rotate(a,2)^rotate(a,13)^rotate(a,22))+((a&b)^(a&c)^(b&c)))>>>0
      h=g;g=f;f=e;e=(d+t1)>>>0;d=c;c=b;b=a;a=(t1+t2)>>>0
    }
    const next=[a,b,c,d,e,f,g,h];for(let i=0;i<8;i++)state[i]=(state[i]+next[i])>>>0
  }
  return state.map(x=>x.toString(16).padStart(8,'0')).join('')
}
