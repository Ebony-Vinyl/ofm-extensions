import { PAGE, prepareRequest, usageOf, recordsOf } from './protocol.mjs'
import { result, count, portMethod } from './guard.mjs'
import { createScopedHost } from './host-runtime.mjs'
export function createHostServices({ ampUsage, usageImporter, timeoutMs } = {}) {
  return createScopedHost({ page: PAGE, prepare: prepareRequest, timeoutMs, async dispatch(method, input, ctx) {
    const importer = method === 'usage.sync' ? portMethod(usageImporter, 'import') : null
    const raw = await portMethod(ampUsage, 'read')({ from: input.from, to: input.to }, { signal: ctx.signal })
    ctx.alive()
    const value = usageOf(raw, input)
    if (method === 'usage.query') return value
    const records = recordsOf(raw).filter(row => row.at >= input.from && row.at < input.to).map(row => ({ ...row, cost: null }))
    const receipt = result(await importer({ source: 'amp', records, duplicatePolicy: 'reject-revisions' }, { signal: ctx.signal }))
    return { accepted: count(receipt.accepted, false, 'PAGE_RESULT_INVALID'), duplicates: count(receipt.duplicates, false, 'PAGE_RESULT_INVALID'), rejected: count(receipt.rejected, false, 'PAGE_RESULT_INVALID') }
  } })
}
export const createAmpUsageHostServices = createHostServices
