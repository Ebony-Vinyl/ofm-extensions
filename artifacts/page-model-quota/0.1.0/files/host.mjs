import * as protocol from './protocol.mjs'
import { createRpcHost } from './rpc.mjs'
export function createModelQuotaHostServices(options = {}) { return createRpcHost(options, protocol) }
