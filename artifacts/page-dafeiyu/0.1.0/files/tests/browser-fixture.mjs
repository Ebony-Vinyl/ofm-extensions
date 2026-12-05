import fs from 'node:fs'
import path from 'node:path'
import http from 'node:http'
import { fileURLToPath } from 'node:url'
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const manifest = JSON.parse(fs.readFileSync(path.join(root, 'ofm-plugin.json'), 'utf8'))
const allowed = new Set(manifest.files)
const bridge = `import * as module from '/host.mjs'
let saved={revision:0,value:null}
const host=Object.values(module).find(value=>typeof value==='function')({settings:{
  async read(){return structuredClone(saved)},
  async compareAndSwap(expected,value){if(expected!==saved.revision)throw new Error('CONFLICT');saved={revision:expected+1,value:structuredClone(value)};return {revision:saved.revision}}
}})
window.addEventListener('message',event=>{
  const frame=document.querySelector('iframe');if(event.source!==frame.contentWindow||event.data?.type!=='ofm:page:ready')return
  const pair=new MessageChannel();pair.port1.onmessage=async event=>{const {id,method,input}=event.data;try{const result=await host.services.pages.rpc({pageId:'${manifest.contributes.pages[0].id}',method,input},{owner:true});pair.port1.postMessage({id,result})}catch{pair.port1.postMessage({id,error:{code:'HOST_REJECTED'}})}}
  pair.port1.start();frame.contentWindow.postMessage({type:'ofm:page:connect'},'*',[pair.port2])
})
`
const types = { '.html': 'text/html; charset=utf-8', '.css': 'text/css', '.mjs': 'text/javascript' }
const server = http.createServer((req, res) => {
  res.setHeader('Access-Control-Allow-Origin', '*')
  const pathname = new URL(req.url, 'http://127.0.0.1').pathname
  if (pathname === '/') {
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
    res.end('<!doctype html><html><head><title>OFM package browser fixture</title><script type=module src=/fixture-bridge.mjs></script><link rel=stylesheet href=/fixture.css></head><body><iframe title=PackagePage sandbox=allow-scripts src=/page/index.html></iframe></body></html>'); return
  }
  if (pathname === '/fixture.css') { res.writeHead(200, { 'content-type': 'text/css' }); res.end('html,body{margin:0;width:100%;height:100%;overflow:hidden}iframe{display:block;border:0;width:100%;height:100%}'); return }
  if (pathname === '/fixture-bridge.mjs') { res.writeHead(200, { 'content-type': 'text/javascript' }); res.end(bridge); return }
  const relative = pathname.slice(1)
  if (!allowed.has(relative)) { res.writeHead(404); res.end(); return }
  const headers = { 'content-type': types[path.extname(relative)] ?? 'text/plain', 'cache-control': 'no-store' }
  if (relative.startsWith('page/')) headers['content-security-policy'] = `default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self'; connect-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'`
  res.writeHead(200, headers); res.end(fs.readFileSync(path.join(root, relative)))
})
server.listen(0, '127.0.0.1', () => console.log(`BROWSER_FIXTURE ${manifest.id} http://127.0.0.1:${server.address().port}/`))
// Explicitly bounded test fixture, not an installed service or daemon.
setTimeout(() => { server.close(); server.closeAllConnections() }, 600000)
