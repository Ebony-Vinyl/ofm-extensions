import { PAGE, prepareRequest, buildLink } from './protocol.mjs'
import { createScopedHost } from './host-runtime.mjs'
export function createHostServices({ timeoutMs } = {}) {
  return createScopedHost({ page: PAGE, prepare: prepareRequest, timeoutMs, dispatch(_method, input) { return buildLink(input.address) } })
}
export const createFeishuSidebarHostServices = createHostServices
