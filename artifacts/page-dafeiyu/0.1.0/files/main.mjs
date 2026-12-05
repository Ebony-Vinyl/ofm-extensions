import { PACKAGE_ID, VERSION, PAGE } from './protocol.mjs'
export async function createPlugin(context) {
  if (context?.packageId !== PACKAGE_ID || context.version !== VERSION || context.contract !== 'ofm-native-mechanism/1') throw new Error('DAFEIYU_FACTORY_SCOPE')
  const required = () => { throw new Error('DAFEIYU_TRUSTED_HOST_REQUIRED') }
  return { pages: { [PAGE.id]: Object.fromEntries(PAGE.rpcMethods.map(method => [method, required])) } }
}
