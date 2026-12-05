import vm from 'node:vm'
import fs from 'node:fs'
import path from 'node:path'
import assert from 'node:assert/strict'
import { fileURLToPath } from 'node:url'
import { allVectors, expectedPage } from './fixtures.mjs'
const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..')
const sandbox=vm.createContext({setTimeout,clearTimeout,TextEncoder,TextDecoder,AbortController,URL,URLSearchParams,structuredClone,console:Object.freeze({log(){},warn(){},error(){}})},{codeGeneration:{strings:false,wasm:false}})
const cache=new Map()
function moduleFor(name){
  assert.ok(!name.startsWith('../')&&!path.isAbsolute(name))
  if(!cache.has(name))cache.set(name,new vm.SourceTextModule(fs.readFileSync(path.join(root,name),'utf8'),{context:sandbox,identifier:name,importModuleDynamically(){throw new Error('DYNAMIC_IMPORT_DENIED')}}))
  return cache.get(name)
}
const entry=moduleFor('main.mjs')
await entry.link((specifier,ref)=>{assert.ok(specifier.startsWith('./'));return moduleFor(path.posix.join(path.posix.dirname(ref.identifier),specifier))})
await entry.evaluate()
for(const name of ['Buffer','process','fetch','crypto','setInterval','atob','btoa'])assert.equal(vm.runInContext(`typeof ${name}`,sandbox),'undefined')
const plugin=await entry.namespace.createPlugin({packageId:'tools-websearch',version:'0.1.0',contract:'ofm-native-mechanism/1'})
const protocol=cache.get('protocol.mjs').namespace
function wire(data,headers={},status=200){const bytes=new TextEncoder().encode(typeof data==='string'?data:JSON.stringify(data));return {status,headers:{'content-type':'application/json',...headers},body:(async function*(){for(let i=0;i<bytes.length;i++)yield bytes.slice(i,i+1)})(),async cancel(){}}}
for(const vector of allVectors){
  const accountRef={packageId:'tools-websearch',providerId:vector.id,accountId:'vm-account'},context={accountRef,requestId:'vm-request',credentialRef:{id:'private-ref',revision:1},signal:new AbortController().signal}
  let calls=0
  context.transport={
    async requestJson(){calls++;return structuredClone(vector.reply)},
    async requestStream(plan){
      calls++
      if(plan.method==='DELETE')return wire('',{},204)
      if(plan.body.method==='initialize')return wire({jsonrpc:'2.0',id:plan.body.id,result:{protocolVersion:'2025-11-25'}},{'mcp-session-id':'vm-private-session'})
      if(plan.body.method==='notifications/initialized')return wire('',{},202)
      if(plan.body.method==='tools/list')return wire({jsonrpc:'2.0',id:plan.body.id,result:{tools:[{name:'web_search_prime',inputSchema:{properties:{search_query:{type:'string'}}}}]}})
      return wire({jsonrpc:'2.0',id:plan.body.id,result:vector.reply})
    },
  }
  const request={requestId:'vm-request',kind:'tool',accountRef,input:{toolId:'websearch',input:{query:'search fixture',count:3}}}
  const prepared=plugin.providers[vector.id]['request.prepare'](request,context)
  assert.equal(new URL(prepared.url).origin,new URL(vector.url).origin)
  const result=await plugin.tools.websearch.call({input:request.input.input},context)
  assert.equal(result.results[0].text,expectedPage.text)
  const events=[];for await(const e of plugin.providers[vector.id]['request.execute'](request,context))events.push(e)
  assert.deepEqual(events.map(e=>e.type),['start','tool-result','finish']);assert.ok(calls>=2)
}
assert.equal((await protocol.readWire(wire({text:'说明 😀'}))).text,'说明 😀')
await assert.rejects(protocol.readWire(wire('')),{code:'WEBSEARCH_RESPONSE_EMPTY'})
const controller=new AbortController();controller.abort()
await assert.rejects(protocol.readWire(wire({ok:true}),{signal:controller.signal}),{code:'CANCELLED'})
const failed=[];async function* failures(){yield {type:'error',code:'WEBSEARCH_RESPONSE_INVALID'}}
for await(const e of protocol.responseEvents(failures(),{requestId:'vm-failure'}))failed.push(e.type)
assert.deepEqual(failed,['start','error'])
console.log('WEBSEARCH_VM_PASS')
