import * as protocol from './protocol.mjs'
import { createRpcHost } from './rpc.mjs'
export function createFreeTokensHostServices(options = {}) { return createRpcHost(options, protocol) }
