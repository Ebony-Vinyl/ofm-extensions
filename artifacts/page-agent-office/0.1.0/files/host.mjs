import { PAGE, prepareRequest, activityOf } from './protocol.mjs'
import { fail, portMethod } from './guard.mjs'
import { createScopedHost } from './host-runtime.mjs'
export function createHostServices({ activity, allowText = false, timeoutMs } = {}) {
  if (typeof allowText !== 'boolean') fail('PAGE_INPUT_INVALID')
  return createScopedHost({ page: PAGE, prepare: prepareRequest, timeoutMs, async dispatch(_method, input, ctx) {
    const query = { ...input, includeText: input.includeText && allowText }
    return activityOf(await portMethod(activity, 'read')(query, { signal: ctx.signal }), input, allowText)
  } })
}
export const createAgentOfficeHostServices = createHostServices
