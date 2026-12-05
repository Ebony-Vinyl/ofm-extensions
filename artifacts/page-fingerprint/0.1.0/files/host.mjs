import { PAGE, prepareRequest, bankStatus, bankOf, numericReply, rankVector, runOf } from './protocol.mjs'
import { fail, result, text, portMethod, modelList, savedLibrary, commitLibrary, createJobs } from './guard.mjs'
import { createScopedHost } from './host-runtime.mjs'
export function createHostServices({ bank, modelCatalog, sampler, settings, timeoutMs = 180000 } = {}) {
  const jobs = createJobs()
  return createScopedHost({ page: PAGE, prepare: prepareRequest, timeoutMs, async dispatch(method, input, ctx) {
    if (method === 'bank.status') return bankStatus(await portMethod(bank, 'status')({ signal: ctx.signal }))
    if (method === 'bank.refresh') return bankStatus(await portMethod(bank, 'refresh')({ signal: ctx.signal }))
    if (method === 'models.list') return { models: modelList(await portMethod(modelCatalog, 'list')({ signal: ctx.signal })) }
    if (method === 'runs.cancel') return jobs.cancel(input.runId)
    if (method === 'history.list') {
      const saved = await savedLibrary(settings, 'runs', runOf, ctx.signal)
      return { revision: saved.revision, runs: saved.rows }
    }
    return jobs.run(input.runId, ctx, async job => {
      portMethod(settings, 'compareAndSwap')
      const saved = await savedLibrary(settings, 'runs', runOf, job.signal)
      if (saved.rows.some(row => row.runId === input.runId)) fail('PAGE_CONFLICT')
      const models = modelList(await portMethod(modelCatalog, 'list')({ signal: job.signal }))
      if (input.targets.some(id => !models.some(model => model.id === id))) fail('FINGERPRINT_MODEL_DENIED')
      const reference = bankOf(await portMethod(bank, 'read')({ signal: job.signal }))
      const sample = portMethod(sampler, 'sample'), results = []
      for (const modelId of input.targets) {
        const samples = [], vector = []
        let scorable = true
        for (const challenge of reference.challenges) {
          job.alive()
          const reply = result(await sample({ modelId, challenge: { ...challenge } }, { signal: job.signal }))
          job.alive()
          const responseText = text(reply.text, 65536, true, 'PAGE_RESULT_INVALID'), complete = reply.complete === true, routeMatches = reply.modelId === modelId
          samples.push({ challengeId: challenge.id, text: responseText, complete, routeMatches })
          try {
            if (!complete || !routeMatches) scorable = false
            vector.push(...numericReply(responseText, challenge.expectedCount))
          } catch { scorable = false }
        }
        results.push({ modelId, state: scorable ? 'scored' : 'unscorable', samples, ranking: scorable ? rankVector(vector, reference.references) : [] })
      }
      job.alive()
      const run = runOf({ runId: input.runId, bankVersion: reference.version, createdAt: Date.now(), identityProof: false, results })
      await commitLibrary(settings, saved.revision, { runs: [run, ...saved.rows].slice(0, 25) }, job)
      return run
    })
  } })
}
export const createFingerprintHostServices = createHostServices
