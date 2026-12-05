import { fail, object, result, text, count, list, identifier, checkTree } from './guard.mjs'
export const PACKAGE_ID = 'page-fingerprint', VERSION = '0.1.0'
export const PAGE = { id: 'fingerprint', title: 'Model fingerprint', entry: 'page/index.html', group: 'Observability', order: 45, rpcMethods: ['models.list', 'bank.status', 'bank.refresh', 'runs.start', 'runs.cancel', 'history.list'], csp: { connectSrc: ["'none'"], scriptSrc: ["'self'"] } }
export function prepareRequest(method, input) {
  if (method === 'runs.start') {
    object(input, ['runId', 'targets', 'confirmed'])
    const targets = list(input.targets, 24, 'PAGE_INPUT_INVALID').map(value => text(value, 256))
    if (!targets.length || new Set(targets).size !== targets.length || input.confirmed !== true) fail('PAGE_INPUT_INVALID')
    return { runId: identifier(input.runId), targets }
  }
  if (method === 'runs.cancel') { object(input, ['runId']); return { runId: identifier(input.runId) } }
  if (method === 'bank.refresh') { object(input, ['confirmed']); if (input.confirmed !== true) fail('PAGE_INPUT_INVALID'); return {} }
  object(input, []); return {}
}
export function bankStatus(raw) {
  result(raw)
  if (typeof raw.available !== 'boolean') fail('PAGE_RESULT_INVALID')
  return { available: raw.available, version: raw.available ? text(raw.version, 128, false, 'PAGE_RESULT_INVALID') : null, identityProof: false }
}
export function bankOf(raw) {
  result(raw)
  const version = text(raw.version, 128, false, 'PAGE_RESULT_INVALID'), ids = new Set()
  const challenges = list(raw.challenges, 3).map(row => {
    result(row); const id = identifier(row.id, 'PAGE_RESULT_INVALID')
    if (ids.has(id)) fail('PAGE_RESULT_INVALID'); ids.add(id)
    const expectedCount = count(row.expectedCount, false, 'PAGE_RESULT_INVALID')
    if (!expectedCount || expectedCount > 1000) fail('PAGE_RESULT_INVALID')
    return { id, prompt: text(row.prompt, 10000, false, 'PAGE_RESULT_INVALID'), expectedCount }
  })
  if (challenges.length !== 3) fail('PAGE_RESULT_INVALID')
  const dimension = challenges.reduce((sum, row) => sum + row.expectedCount, 0), models = new Set()
  const references = list(raw.references, 1000).map(row => {
    result(row); const modelId = text(row.modelId, 256, false, 'PAGE_RESULT_INVALID')
    if (models.has(modelId)) fail('PAGE_RESULT_INVALID'); models.add(modelId)
    const vector = vectorOf(row.vector, dimension, 'PAGE_RESULT_INVALID')
    return { modelId, vector }
  })
  if (!references.length) fail('PAGE_RESULT_INVALID')
  return { version, challenges, references }
}
function vectorOf(value, dimension, code) {
  list(value, 3000, code)
  if (value.length !== dimension || value.some(number => typeof number !== 'number' || !Number.isFinite(number) || Math.abs(number) > 1e12)) fail(code)
  return [...value]
}
export function numericReply(value, dimension) {
  text(value, 65536, false, 'FINGERPRINT_UNSCORABLE')
  let parsed
  try { parsed = JSON.parse(value) } catch { fail('FINGERPRINT_UNSCORABLE') }
  return vectorOf(parsed, dimension, 'FINGERPRINT_UNSCORABLE')
}
// Independent normalized L1 metric, not lmfpd-sdk's distribution statistic.
// Distances are investigation evidence, never probability or identity proof.
export function rankVector(sample, references) {
  return references.map(row => {
    vectorOf(row.vector, sample.length, 'PAGE_RESULT_INVALID')
    const distance = sample.reduce((sum, value, index) => sum + Math.abs(value - row.vector[index]) / (1 + Math.abs(row.vector[index])), 0) / sample.length
    if (!Number.isFinite(distance)) fail('PAGE_RESULT_INVALID')
    return { modelId: row.modelId, distance }
  }).sort((a, b) => a.distance - b.distance || a.modelId.localeCompare(b.modelId)).slice(0, 10)
}
export function runOf(raw) {
  checkTree(raw, 'PAGE_RESULT_INVALID'); object(raw, ['runId', 'bankVersion', 'createdAt', 'identityProof', 'results'], undefined, 'PAGE_RESULT_INVALID')
  const runId = identifier(raw.runId, 'PAGE_RESULT_INVALID'), bankVersion = text(raw.bankVersion, 128, false, 'PAGE_RESULT_INVALID'), createdAt = count(raw.createdAt, false, 'PAGE_RESULT_INVALID')
  if (raw.identityProof !== false) fail('PAGE_RESULT_INVALID')
  const results = list(raw.results, 24).map(row => {
    object(row, ['modelId', 'state', 'samples', 'ranking'], undefined, 'PAGE_RESULT_INVALID')
    if (!['scored', 'unscorable'].includes(row.state)) fail('PAGE_RESULT_INVALID')
    const samples = list(row.samples, 3).map(sample => {
      object(sample, ['challengeId', 'text', 'complete', 'routeMatches'], undefined, 'PAGE_RESULT_INVALID')
      if (typeof sample.complete !== 'boolean' || typeof sample.routeMatches !== 'boolean') fail('PAGE_RESULT_INVALID')
      return { challengeId: identifier(sample.challengeId, 'PAGE_RESULT_INVALID'), text: text(sample.text, 65536, true, 'PAGE_RESULT_INVALID'), complete: sample.complete, routeMatches: sample.routeMatches }
    })
    const ranking = list(row.ranking, 10).map(rank => {
      object(rank, ['modelId', 'distance'], undefined, 'PAGE_RESULT_INVALID')
      if (typeof rank.distance !== 'number' || !Number.isFinite(rank.distance) || rank.distance < 0) fail('PAGE_RESULT_INVALID')
      return { modelId: text(rank.modelId, 256, false, 'PAGE_RESULT_INVALID'), distance: rank.distance }
    })
    return { modelId: text(row.modelId, 256, false, 'PAGE_RESULT_INVALID'), state: row.state, samples, ranking }
  })
  return { runId, bankVersion, createdAt, identityProof: false, results }
}
