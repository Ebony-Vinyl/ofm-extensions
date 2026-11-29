import { PACKAGE_ID, VERSION, record, fail, createReserveTools } from './protocol.mjs'

export async function createPlugin(context = {}) {
  if (!record(context) || context.contract !== 'ofm-native-mechanism/1' || context.packageId !== PACKAGE_ID || context.version !== VERSION) fail('RESERVE_FACTORY_IDENTITY')
  return createReserveTools(context.config === undefined ? {} : context.config)
}
