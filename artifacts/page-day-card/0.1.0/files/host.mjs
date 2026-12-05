import { PAGE, prepareRequest, cardOf } from './protocol.mjs'
import { fail, result, portMethod } from './guard.mjs'
import { createScopedHost } from './host-runtime.mjs'
export function createHostServices({ dayUsage, images, timeoutMs } = {}) {
  return createScopedHost({ page: PAGE, prepare: prepareRequest, timeoutMs, async dispatch(method, input, ctx) {
    if (method === 'card.read') return cardOf(await portMethod(dayUsage, 'read')({ from: input.from, to: input.date }, { signal: ctx.signal }), input)
    const receipt = result(await portMethod(images, 'export')({ action: input.action, mimeType: 'image/png', dataUrl: input.png, filename: 'ofm-day-card.png' }, { signal: ctx.signal }))
    if (receipt.completed !== true) fail('PAGE_RESULT_INVALID')
    return { completed: true }
  } })
}
export const createDayCardHostServices = createHostServices
