import { PACKAGE_ID, VERSION, PAGE } from './protocol.mjs'
import { object } from './guard.mjs'
export async function createPlugin(context) {
  if (context?.packageId !== PACKAGE_ID || context.version !== VERSION || context.contract !== 'ofm-native-mechanism/1') throw new Error('PAGE_FACTORY_SCOPE')
  if (context.config !== undefined) object(context.config, [])
  const required = () => { throw new Error('PAGE_TRUSTED_HOST_REQUIRED') }
  return { pages: { [PAGE.id]: Object.fromEntries(PAGE.rpcMethods.map(method => [method, required])) } }
}
