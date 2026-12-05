export const ID = 'tools-layerfs'
export const VERSION = '0.1.0'
export const fail = code => { throw Object.assign(new Error(code), { code }) }
export const record = value => value !== null && typeof value === 'object' && !Array.isArray(value)
const string = { type: 'string', minLength: 1 }
const project = { ...string, maxLength: 63 }, branch = { ...string, maxLength: 100 }
const projectBranch = { project, branch }
function descriptor(id, description, properties, required = []) {
  return { id, name: id, description, inputSchema: { type: 'object', properties, required, additionalProperties: false }, outputSchema: { type: 'object' }, permissions: ['storage'], accountRequired: false, idempotent: ['history', 'resolve', 'status'].includes(id), source: { version: VERSION, source: '@magpie-community/tools-layerfs 0.10.3 behavior; independent OFM implementation', verifiedAt: null } }
}
export const TOOLS = [
  descriptor('provision', 'Import an explicitly authorized source once; provision or reuse a stable branch workspace, preserving stale work.', { ...projectBranch, source: string }, ['project', 'source']),
  descriptor('checkpoint', 'Save a deduplicated checkpoint with file deltas and byte accounting.', { ...projectBranch, message: { type: 'string', maxLength: 4000 } }, ['project']),
  descriptor('fork', 'Create a new branch pointer without copying file bytes.', { ...projectBranch, from: branch }, ['project', 'branch']),
  descriptor('publish', 'Fast-forward main to a branch head; force explicitly permits replacing newer main work.', { ...projectBranch, force: { type: 'boolean' } }, ['project', 'branch']),
  descriptor('exec', 'Opt-in host-authorized workspace command; checkpoint changes even after a nonzero exit. No automatic retry.', { ...projectBranch, command: { ...string, maxLength: 20000 }, message: { type: 'string', maxLength: 4000 }, timeoutMs: { type: 'integer', minimum: 100, maximum: 55000 } }, ['project', 'command']),
  descriptor('history', 'Read newest-first branch checkpoint summaries without mutating state.', { ...projectBranch, limit: { type: 'integer', minimum: 1, maximum: 200 } }, ['project']),
  descriptor('resolve', 'Resolve a branch workspace or safe relative file to a stable host path and head metadata.', { ...projectBranch, path: { type: 'string', maxLength: 4000 } }, ['project']),
  descriptor('status', 'Read backend, projects, branches and deduplicated storage accounting.', {}),
]
export function innerPath(value) {
  if (typeof value !== 'string' || /[\u0000-\u001f\u007f:]/.test(value)) fail('LAYERFS_PATH_INVALID')
  const normalized = value.replace(/\\/g, '/').replace(/^\.\//, '')
  if (!normalized || normalized.startsWith('/') || normalized.split('/').some(part => !part || part === '..' || part === '.')) fail('LAYERFS_PATH_INVALID')
  return normalized
}
export function planFor(id, input) {
  const tool = TOOLS.find(tool => tool.id === id)
  if (!tool) fail('LAYERFS_TOOL_UNKNOWN')
  if (!record(input) || Object.keys(input).some(k => !Object.hasOwn(tool.inputSchema.properties, k)) || tool.inputSchema.required.some(k => input[k] === undefined)) fail('LAYERFS_INPUT_INVALID')
  for (const [key, value] of Object.entries(input)) {
    const schema = tool.inputSchema.properties[key]
    if (schema.type === 'string' && (typeof value !== 'string' || schema.minLength && !value.trim() || value.length > (schema.maxLength ?? 4000)) || schema.type === 'boolean' && typeof value !== 'boolean' || schema.type === 'integer' && (!Number.isInteger(value) || value < schema.minimum || value > schema.maximum)) fail('LAYERFS_INPUT_INVALID')
  }
  if (input.project !== undefined && !/^[a-z0-9](?:[a-z0-9_.-]{0,61}[a-z0-9])?$/.test(input.project)) fail('LAYERFS_PROJECT_INVALID')
  for (const key of ['branch', 'from']) if (input[key] !== undefined && input[key].split('/').some(s => !s || ['.', '..', '__proto__', 'constructor', 'prototype'].includes(s) || !/^[A-Za-z0-9_.-]+$/.test(s))) fail('LAYERFS_BRANCH_INVALID')
  if (['__proto__', 'constructor', 'prototype'].includes(input.project)) fail('LAYERFS_PROJECT_INVALID')
  return { ...input, ...(input.project ? { branch: input.branch ?? 'main' } : {}), ...(input.path ? { path: innerPath(input.path) } : {}) }
}
export function excludedPath(path) {
  return path.split('/').some(s => ['.git', '.ssh', '.aws', '.gnupg', '.netrc', '.layerfs.json', '.tmp', '.cache'].includes(s.toLowerCase()) || /^\.env/i.test(s) || /^(id_rsa|id_ed25519|id_ecdsa|id_dsa)(\..*)?$/i.test(s) || /\.(pem|key)$/i.test(s))
}
export function summarize(state) {
  const projects = Object.entries(state.projects ?? {}).map(([name, p]) => ({ name, branches: Object.keys(p.branches).sort(), commits: Object.keys(p.commits).length }))
  const commits = Object.values(state.projects ?? {}).flatMap(p => Object.values(p.commits))
  const logicalBytes = commits.reduce((n, c) => n + c.logicalBytes, 0)
  const storedBytes = Object.values(state.blobs ?? {}).reduce((n, b) => n + b.length, 0) + commits.reduce((n, c) => n + new TextEncoder().encode(JSON.stringify(c)).length, 0)
  return { backend: 'sim', projects, workspaces: Object.values(state.projects ?? {}).reduce((n, p) => n + Object.keys(p.workspaces).length, 0), logicalBytes, storedBytes, savedBytes: Math.max(0, logicalBytes - storedBytes), dedupRatio: storedBytes ? Number((logicalBytes / storedBytes).toFixed(2)) : 1 }
}
