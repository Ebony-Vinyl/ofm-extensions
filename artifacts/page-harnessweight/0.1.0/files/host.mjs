import * as protocol from './protocol.mjs'
import { createRpcHost } from './rpc.mjs'
export function createHarnessWeightHostServices(options = {}) { return createRpcHost(options, protocol) }
