import { PACKAGE_ID, VERSION, createPowerContextHandlers } from './protocol.mjs'

const fail = code => { throw Object.assign(new Error(code), { code }) }

/** API 3 package entry. Network access is only through an explicit host port. */
export async function createPlugin(context = {}) {
  if (context.contract !== 'ofm-native-mechanism/1' || context.packageId !== PACKAGE_ID || context.version !== VERSION) {
    fail('POWERCONTEXT_FACTORY_IDENTITY_MISMATCH')
  }
  const handlers = createPowerContextHandlers({
    config: context.config ?? {},
    service: context.services?.powerContext,
    origin: context.origin,
  })
  return Object.freeze({ enhancements: Object.freeze(handlers) })
}
