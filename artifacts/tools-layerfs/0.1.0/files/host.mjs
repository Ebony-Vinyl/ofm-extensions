import { ID, VERSION, fail, record, planFor, innerPath, excludedPath, summarize } from './protocol.mjs'

export function createLayerFSHostServices({ configuration = {}, statePort, workspacePort = {}, sha256 } = {}) {
  let closed = false
  const active = new Set()
  const check = signal => { if (signal.aborted) throw signal.reason }
  const port = name => { if (typeof workspacePort[name] !== 'function') fail('LAYERFS_WORKSPACE_PORT_REQUIRED'); return workspacePort[name].bind(workspacePort) }
  async function treeManifest(state, files, signal, importing = false) {
    if (!record(files) || Object.keys(files).length > 20000 || typeof sha256 !== 'function') fail('LAYERFS_TREE_INVALID')
    const manifest = Object.create(null), skipped = []
    let bytes = 0, newBytes = 0
    for (const name of Object.keys(files).sort()) {
      const safe = innerPath(name)
      if (safe !== name || ['__proto__', 'constructor', 'prototype'].some(k => safe.split('/').includes(k))) fail('LAYERFS_TREE_INVALID')
      if (excludedPath(name)) { if (importing) skipped.push(name); continue }
      const f = files[name]
      if (!record(f) || Object.prototype.toString.call(f.bytes) !== '[object Uint8Array]' || !Number.isInteger(f.mode) || f.mode < 0 || f.mode > 0o777) fail('LAYERFS_TREE_INVALID')
      bytes += f.bytes.length
      if (bytes > 512 * 1024 * 1024) fail('LAYERFS_IMPORT_LIMIT')
      const hash = await sha256(f.bytes); check(signal)
      if (!/^[a-f0-9]{64}$/.test(hash)) fail('LAYERFS_HASH_INVALID')
      if (!Object.hasOwn(state.blobs, hash)) { state.blobs[hash] = Array.from(f.bytes); newBytes += f.bytes.length }
      manifest[name] = { sha: hash, size: f.bytes.length, mode: f.mode }
    }
    return { manifest, newBytes, skipped, logicalBytes: bytes }
  }
  function project(state, name) {
    if (!Object.hasOwn(state.projects ?? {}, name)) fail('LAYERFS_PROJECT_UNKNOWN')
    return state.projects[name]
  }
  function head(p, branch) {
    if (!Object.hasOwn(p.branches, branch)) fail('LAYERFS_BRANCH_UNKNOWN')
    return p.commits[p.branches[branch]]
  }
  function commit(state, p, branch, scan, message, agent) {
    const parent = Object.hasOwn(p.branches, branch) ? p.branches[branch] : null, prev = parent ? p.commits[parent].manifest : {}
    const delta = { added: 0, modified: 0, deleted: 0 }
    for (const [name, f] of Object.entries(scan.manifest)) {
      if (!Object.hasOwn(prev, name)) delta.added++
      else if (prev[name].sha !== f.sha || prev[name].mode !== f.mode) delta.modified++
    }
    for (const name of Object.keys(prev)) if (!Object.hasOwn(scan.manifest, name)) delta.deleted++
    const id = 'c' + (++state.sequence).toString(16).padStart(12, '0')
    const c = { id, parent, branch, message: message || 'Checkpoint', time: new Date().toISOString(), manifest: scan.manifest, files: Object.keys(scan.manifest).length, logicalBytes: scan.logicalBytes, newBytes: scan.newBytes, delta, agent }
    p.commits[id] = c; p.branches[branch] = id
    return c
  }
  const changed = (a, b) => Object.keys(a).length !== Object.keys(b).length || Object.keys(a).some(k => !Object.hasOwn(b, k) || a[k].sha !== b[k].sha || a[k].mode !== b[k].mode)
  async function call({ toolId, input }, context = {}) {
    if (closed) fail('LAYERFS_CLOSED')
    const plan = planFor(toolId, input)
    if (toolId === 'exec' && configuration.exec !== true) fail('LAYERFS_EXEC_DISABLED')
    const controller = new AbortController(), listeners = []
    for (const signal of [context.signal, context.abort]) if (signal) {
      const listener = () => controller.abort(Object.assign(new Error('CANCELLED'), { code: 'CANCELLED' }))
      signal.addEventListener('abort', listener, { once: true }); listeners.push([signal, listener]); if (signal.aborted) listener()
    }
    const signal = controller.signal
    const timer = setTimeout(() => controller.abort(Object.assign(new Error('LAYERFS_TIMEOUT'), { code: 'LAYERFS_TIMEOUT' })), 60000)
    active.add(controller)
    try {
      check(signal)
      const readOnly = ['status', 'history', 'resolve'].includes(toolId)
      if (typeof statePort?.[readOnly ? 'read' : 'transaction'] !== 'function') fail('LAYERFS_STATE_PORT_REQUIRED')
      const operation = async state => {
        check(signal)
        if (!record(state)) fail('LAYERFS_STATE_INVALID')
        if (readOnly) {
          if (toolId === 'status') return summarize(state)
          const p = project(state, plan.project), c = head(p, plan.branch)
          if (toolId === 'history') {
            const commits = []; let at = c
            while (at && commits.length < (plan.limit ?? 20)) { commits.push({ commit: at.id, message: at.message, time: at.time, files: at.files, logicalBytes: at.logicalBytes, newBytes: at.newBytes }); at = at.parent ? p.commits[at.parent] : null }
            return { project: plan.project, branch: plan.branch, commits }
          }
          const provisioned = Object.hasOwn(p.workspaces, plan.branch)
          return { project: plan.project, branch: plan.branch, commit: c.id, provisioned, path: provisioned ? await port('pathFor')(plan.project, plan.branch, plan.path ?? '') : null, ...(plan.path && Object.hasOwn(c.manifest, plan.path) ? { ...c.manifest[plan.path], inHead: true } : {}) }
        }
        state.projects ??= {}; state.blobs ??= {}; state.sequence ??= 0
        let p, created = false, importSkipped = []
        const agent = typeof context.agent === 'string' ? context.agent.trim().slice(0, 40) : ''
        if (toolId === 'provision') {
          await port('authorizeSource')(plan.source, { signal }); check(signal)
          if (!Object.hasOwn(state.projects, plan.project)) {
            if (plan.branch !== 'main') fail('LAYERFS_BRANCH_UNKNOWN')
            const files = await port('readSource')(plan.source, { signal }); check(signal)
            const scan = await treeManifest(state, files, signal, true)
            p = { branches: {}, commits: {}, workspaces: {}, layers: 0 }; state.projects[plan.project] = p
            commit(state, p, 'main', scan, 'Import ' + plan.source, agent); importSkipped = scan.skipped; created = true
          }
          p ??= project(state, plan.project)
          const c = head(p, plan.branch), binding = p.workspaces[plan.branch]
          if (!Object.hasOwn(p.workspaces, plan.branch)) {
            const files = Object.create(null)
            for (const [name, f] of Object.entries(c.manifest)) files[name] = { bytes: Uint8Array.from(state.blobs[f.sha]), mode: f.mode }
            await port('materialize')(plan.project, plan.branch, files, { signal, scratch: ['.tmp', '.cache'] }); check(signal)
            p.workspaces[plan.branch] = c.id
          }
          return { project: plan.project, branch: plan.branch, backend: 'sim', path: await port('pathFor')(plan.project, plan.branch), commit: binding ?? c.id, reused: binding !== undefined, stale: binding !== undefined && binding !== c.id, files: c.files, logicalBytes: c.logicalBytes, projectCreated: created, importSkipped: importSkipped.length, skippedSecrets: importSkipped }
        }
        p = project(state, plan.project)
        if (toolId === 'fork') {
          if (Object.hasOwn(p.branches, plan.branch)) fail('LAYERFS_BRANCH_EXISTS')
          const c = head(p, plan.from ?? 'main'); p.branches[plan.branch] = c.id
          return { project: plan.project, branch: plan.branch, from: plan.from ?? 'main', commit: c.id, copiedBytes: 0 }
        }
        const prev = head(p, plan.branch)
        if (toolId === 'publish') {
          if (plan.branch === 'main') fail('LAYERFS_PUBLISH_MAIN')
          const main = head(p, 'main')
          if (main.id === prev.id) return { project: plan.project, branch: plan.branch, commit: prev.id, layer: p.layers, alreadyPublished: true, overwrote: false }
          let at = prev, forward = false
          while (at) { if (at.id === main.id) { forward = true; break }; at = at.parent ? p.commits[at.parent] : null }
          if (!forward && plan.force !== true) fail('LAYERFS_PUBLISH_CONFLICT')
          p.branches.main = prev.id; p.layers++
          return { project: plan.project, branch: plan.branch, commit: prev.id, previousMain: main.id, layer: p.layers, overwrote: !forward }
        }
        if (!Object.hasOwn(p.workspaces, plan.branch)) fail('LAYERFS_WORKSPACE_MISSING')
        // Never checkpoint a stale materialization over a newer branch head.
        if (p.workspaces[plan.branch] !== prev.id) fail('LAYERFS_WORKSPACE_STALE')
        let execution
        if (toolId === 'exec') {
          execution = await port('run')(plan.project, plan.branch, plan.command, { signal, timeoutMs: plan.timeoutMs ?? 50000, scratch: ['.tmp', '.cache'] }); check(signal)
          if (!Number.isInteger(execution?.exitCode) || typeof execution.stdout !== 'string' || typeof execution.stderr !== 'string') fail('LAYERFS_EXEC_RESULT_INVALID')
        }
        const files = await port('readWorkspace')(plan.project, plan.branch, { signal }); check(signal)
        const scan = await treeManifest(state, files, signal)
        const didChange = changed(prev.manifest, scan.manifest)
        const c = toolId === 'exec' && !didChange ? null : commit(state, p, plan.branch, scan, plan.message || (execution ? 'exec: ' + plan.command.slice(0, 60) : ''), agent)
        if (c) p.workspaces[plan.branch] = c.id
        if (execution) return { project: plan.project, branch: plan.branch, exitCode: execution.exitCode, stdout: execution.stdout.slice(0, 8192), stderr: execution.stderr.slice(0, 8192), timedOut: execution.timedOut === true, changed: didChange, commit: c?.id ?? null }
        return { commit: c.id, parent: c.parent, branch: plan.branch, message: c.message, ...c.delta, files: c.files, logicalBytes: c.logicalBytes, newBytes: c.newBytes, savedBytes: c.logicalBytes - c.newBytes, storedBytes: summarize(state).storedBytes }
      }
      if (readOnly) { const state = await statePort.read({ signal }); check(signal); const result = await operation(state); check(signal); return result }
      return await statePort.transaction(async draft => { const result = await operation(draft); check(signal); return result }, { signal })
    } finally { clearTimeout(timer); active.delete(controller); for (const [signal, listener] of listeners) signal.removeEventListener('abort', listener) }
  }
  return { adapter: null, providerDescriptor: null, requestProfiles: {}, credentialBindings: [], services: { tools: { call } }, integrationStatus: { packageId: ID, version: VERSION, kind: 'tool', state: 'ready' }, async close() { closed = true; for (const controller of active) controller.abort(Object.assign(new Error('LAYERFS_CLOSED'), { code: 'LAYERFS_CLOSED' })); active.clear() } }
}
