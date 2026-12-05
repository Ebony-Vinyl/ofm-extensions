import * as protocol from './protocol.mjs'
import { createRpcHost } from './rpc.mjs'
export function createWindowWarmupHostServices(options = {}) { return createRpcHost(options, protocol) }
