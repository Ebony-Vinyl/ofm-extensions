import * as protocol from './protocol.mjs'
import { createRpcHost } from './rpc.mjs'
export function createAgentConsoleHostServices(options = {}) { return createRpcHost(options, protocol) }
