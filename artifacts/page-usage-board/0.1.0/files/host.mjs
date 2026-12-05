import * as protocol from './protocol.mjs'
import { createRpcHost } from './rpc.mjs'
export function createUsageBoardHostServices(options = {}) { return createRpcHost(options, protocol) }
