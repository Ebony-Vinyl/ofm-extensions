import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import crypto from 'node:crypto'
import { spawnSync } from 'node:child_process'
import { assertContract } from '../../../sdk/index.mjs'
const root = new URL('../', import.meta.url)
const identity = { contract: 'ofm-native-mechanism/1', packageId: 'tools-layerfs', version: '0.1.0' }
const modules = async () => ({ entry: await import('../main.mjs'), protocol: await import('../protocol.mjs'), host: await import('../host.mjs') })
const file = text => ({ bytes: new TextEncoder().encode(text), mode: 0o600 })
async function harness(options = {}) {
  const { host } = await modules()
  let state = {}, queue = Promise.resolve(), reads = 0, writes = 0, imports = 0
  const workspaces = new Map(), source = { 'a.txt': file('same'), 'b.txt': file('same'), '.env.local': file('secret'), 'docs/key.pem': file('secret') }
  const statePort = { async read() { reads++; return structuredClone(state) }, transaction(fn) { const task = queue.then(async () => { const draft = structuredClone(state), result = await fn(draft); state = draft; writes++; return result }); queue = task.catch(() => {}); return task } }
  const workspacePort = {
    async authorizeSource(value) { if (value !== '/approved/project') throw new Error('LAYERFS_SOURCE_DENIED') },
    async readSource() { imports++; return structuredClone(source) },
    async readWorkspace(p, b) { if (!workspaces.has(p + '/' + b)) throw new Error('LAYERFS_WORKSPACE_MISSING'); return structuredClone(workspaces.get(p + '/' + b)) },
    async materialize(p, b, files, context) { assert.deepEqual(context.scratch, ['.tmp', '.cache']); assert.equal(workspaces.has(p + '/' + b), false); workspaces.set(p + '/' + b, structuredClone(files)) },
    pathFor(p, b, inner = '') { return '/workspaces/' + p + '/' + encodeURIComponent(b) + (inner ? '/' + inner : '') },
    async run(p, b, command, context) { assert.ok(context.timeoutMs <= 55000); workspaces.get(p + '/' + b)['exec.txt'] = file(command); return { exitCode: 1, stdout: 'out', stderr: 'err' } },
  }
  const api = host.createLayerFSHostServices({ statePort, workspacePort, sha256: bytes => crypto.createHash('sha256').update(bytes).digest('hex'), ...options })
  return { api, call: (toolId, input = {}, context = {}) => api.services.tools.call({ toolId, input }, context), source, workspaces, state: () => state, counts: () => ({ reads, writes, imports }) }
}
test('manifest validates eight tools, nine files and semantic mutation flags', async () => {
  const { protocol } = await modules(), manifest = JSON.parse(fs.readFileSync(new URL('ofm-plugin.json', root)))
  assertContract('ManifestV3', manifest); assert.deepEqual(manifest.contributes.tools, protocol.TOOLS); assert.equal(protocol.TOOLS.length, 8)
  for (const tool of protocol.TOOLS) { assertContract('ToolDescriptor', tool); assert.equal(tool.idempotent, ['history', 'resolve', 'status'].includes(tool.id)) }
  assert.equal(JSON.parse(fs.readFileSync(new URL('ofm-build.json', root))).files.length, 9)
  const source = JSON.parse(fs.readFileSync(new URL('source.json', root))); assert.equal(source.taskId, 'X041'); assert.equal(source.acceptance.realUpstream, 'NOT_RUN')
})
test('factory is strict and registers fail-closed tools', async () => {
  const { entry } = await modules(), api = await entry.createPlugin(identity)
  assert.equal(Object.keys(api.tools).length, 8)
  for (const key of ['contract', 'packageId', 'version']) await assert.rejects(entry.createPlugin({ ...identity, [key]: 'wrong' }), /LAYERFS_FACTORY_SCOPE/)
  assert.throws(() => api.tools.provision.call(), /LAYERFS_TRUSTED_HOST_REQUIRED/)
})
test('empty status performs no writes or source scanning', async () => {
  const h = await harness(), status = await h.call('status')
  assert.equal(status.backend, 'sim'); assert.deepEqual(status.projects, []); assert.equal(status.logicalBytes, 0)
  assert.equal(h.counts().writes, 0); assert.equal(h.counts().imports, 0)
})
test('provision imports only safe files, deduplicates and reuses a stable workspace', async () => {
  const h = await harness(), first = await h.call('provision', { project: 'demo', source: '/approved/project' }, { agent: 'agent-one' })
  assert.equal(first.projectCreated, true); assert.equal(first.importSkipped, 2); assert.equal(first.files, 2)
  assert.deepEqual(first.skippedSecrets, ['.env.local', 'docs/key.pem'])
  assert.equal(Object.keys(h.state().blobs).length, 1); assert.equal(h.state().projects.demo.commits[first.commit].agent, 'agent-one')
  const again = await h.call('provision', { project: 'demo', source: '/approved/project' })
  assert.equal(again.reused, true); assert.equal(first.path, again.path); assert.equal(h.counts().imports, 1)
})
test('checkpoint reports added, modified, deleted and exact new bytes', async () => {
  const h = await harness(); await h.call('provision', { project: 'demo', source: '/approved/project' })
  const files = h.workspaces.get('demo/main'); files['a.txt'] = file('changed'); delete files['b.txt']; files['c.txt'] = file('changed'); files['.tmp/cache'] = file('excluded')
  const result = await h.call('checkpoint', { project: 'demo', message: 'edit' })
  assert.equal(result.added, 1); assert.equal(result.modified, 1); assert.equal(result.deleted, 1); assert.equal(result.newBytes, 7); assert.equal(result.savedBytes, 7)
  const history = await h.call('history', { project: 'demo', limit: 1 }); assert.equal(history.commits.length, 1); assert.equal(history.commits[0].message, 'edit')
})
test('fork copies no bytes; publish is fast-forward only unless forced', async () => {
  const h = await harness(); await h.call('provision', { project: 'demo', source: '/approved/project' })
  assert.equal((await h.call('fork', { project: 'demo', branch: 'feat/x' })).copiedBytes, 0)
  await h.call('provision', { project: 'demo', branch: 'feat/x', source: '/approved/project' })
  h.workspaces.get('demo/feat/x')['a.txt'] = file('feature'); await h.call('checkpoint', { project: 'demo', branch: 'feat/x' })
  h.workspaces.get('demo/main')['a.txt'] = file('main'); await h.call('checkpoint', { project: 'demo' })
  await assert.rejects(h.call('publish', { project: 'demo', branch: 'feat/x' }), /LAYERFS_PUBLISH_CONFLICT/)
  const result = await h.call('publish', { project: 'demo', branch: 'feat/x', force: true }); assert.equal(result.overwrote, true); assert.ok(result.previousMain)
  assert.equal((await h.call('provision', { project: 'demo', source: '/approved/project' })).stale, true)
})
test('fast-forward publish succeeds, repeat is reported and resolve reads head metadata', async () => {
  const h = await harness(); await h.call('provision', { project: 'demo', source: '/approved/project' }); await h.call('fork', { project: 'demo', branch: 'next' }); await h.call('provision', { project: 'demo', branch: 'next', source: '/approved/project' })
  await h.call('checkpoint', { project: 'demo', branch: 'next' }); assert.equal((await h.call('publish', { project: 'demo', branch: 'next' })).overwrote, false)
  assert.equal((await h.call('publish', { project: 'demo', branch: 'next' })).alreadyPublished, true)
  const resolved = await h.call('resolve', { project: 'demo', path: 'a.txt' }); assert.equal(resolved.size, 4); assert.match(resolved.sha, /^[a-f0-9]{64}$/)
})
test('reads do not create projects and nonexistent branches fail', async () => {
  const h = await harness(); await assert.rejects(h.call('history', { project: 'demo' }), /LAYERFS_PROJECT_UNKNOWN/); assert.equal(h.counts().writes, 0)
  await h.call('provision', { project: 'demo', source: '/approved/project' }); await assert.rejects(h.call('fork', { project: 'demo', branch: 'main' }), /LAYERFS_BRANCH_EXISTS/)
  assert.equal((await h.call('resolve', { project: 'demo', branch: 'main' })).provisioned, true)
})
test('unsafe names, paths and source authority are rejected before import', async () => {
  const h = await harness()
  for (const input of [{ project: '../x', source: '/approved/project' }, { project: 'demo' }, { project: 'demo', source: '/' }, { project: 'demo', source: '/approved/project', agent: 'spoof' }]) await assert.rejects(h.call('provision', input), /LAYERFS_/)
  for (const inner of ['../x', '/root', 'C:\\secret', '\\\\host\\x', 'a/../../x']) await assert.rejects(h.call('resolve', { project: 'demo', path: inner }), /LAYERFS_PATH_INVALID/)
  assert.equal(h.counts().imports, 0)
})
test('import bounds reject excessive files and malformed bytes without committing', async () => {
  const h = await harness(); h.source['bad.txt'] = { bytes: 'not-bytes', mode: 0o600 }
  await assert.rejects(h.call('provision', { project: 'demo', source: '/approved/project' }), /LAYERFS_TREE_INVALID/); assert.deepEqual(h.state(), {})
})
test('exec is disabled by default and opt-in runs then checkpoints failure changes', async () => {
  const disabled = await harness(); await assert.rejects(disabled.call('exec', { project: 'demo', command: 'x' }), /LAYERFS_EXEC_DISABLED/)
  const h = await harness({ configuration: { exec: true } }); await h.call('provision', { project: 'demo', source: '/approved/project' })
  const result = await h.call('exec', { project: 'demo', command: 'approved-command', timeoutMs: 55000 })
  assert.equal(result.exitCode, 1); assert.equal(result.changed, true); assert.ok(result.commit)
})
test('state survives host restart via the same durable ports and missing ports fail closed', async () => {
  const { host } = await modules(); await assert.rejects(host.createLayerFSHostServices().services.tools.call({ toolId: 'status', input: {} }), /LAYERFS_STATE_PORT_REQUIRED/)
  const h = await harness(); await h.call('provision', { project: 'demo', source: '/approved/project' }); const saved = structuredClone(h.state())
  const reopened = host.createLayerFSHostServices({ statePort: { read: async () => saved } }); assert.equal((await reopened.services.tools.call({ toolId: 'history', input: { project: 'demo' } })).commits.length, 1)
})
test('pre-cancelled operations never touch ports; close prevents reuse', async () => {
  const h = await harness(), controller = new AbortController(); controller.abort()
  await assert.rejects(h.call('status', {}, { signal: controller.signal }), /CANCELLED/); assert.equal(h.counts().reads, 0)
  await h.api.close(); await assert.rejects(h.call('status'), /LAYERFS_CLOSED/)
})
test('entry and actual read execute in restricted child VM without native imports', () => {
  const script = `import fs from 'node:fs';import assert from 'node:assert/strict';import {SourceTextModule,createContext} from 'node:vm';
const root=new URL(${JSON.stringify(root.href)}),cache=new Map(),context=createContext({URL,URLSearchParams,TextEncoder,TextDecoder,AbortController,structuredClone,setTimeout,clearTimeout},{codeGeneration:{strings:false,wasm:false}});
async function load(url){if(cache.has(url.href))return cache.get(url.href);const m=new SourceTextModule(fs.readFileSync(url,'utf8'),{context,identifier:url.href,importModuleDynamically(){throw new Error('DYNAMIC_IMPORT_DENIED')}});cache.set(url.href,m);await m.link(s=>{assert.ok(s.startsWith('./')||s.startsWith('../'),'HOST_IMPORT_DENIED');const u=new URL(s,url);assert.ok(u.href.startsWith(root.href));return load(u)});return m}
const m=await load(new URL('main.mjs',root));await m.evaluate();assert.equal(Object.keys((await m.namespace.createPlugin(${JSON.stringify(identity)})).tools).length,8);const api=m.namespace.createLayerFSHostServices({statePort:{read:async()=>({})}});assert.equal((await api.services.tools.call({toolId:'status',input:{}})).backend,'sim');await api.close();`
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'layerfs-vm-')), p = path.join(dir, 'vm-check.mjs'); fs.writeFileSync(p, script)
  try { const r = spawnSync(process.execPath, ['--experimental-vm-modules', p], { encoding: 'utf8', timeout: 15000, windowsHide: true }); assert.ifError(r.error); assert.equal(r.status, 0, r.stderr || r.stdout) } finally { fs.rmSync(dir, { recursive: true, force: true }) }
})
