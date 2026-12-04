import { G, PACKAGE_ID, VERSION, PAGE } from './protocol.mjs'
export async function createPlugin(context) {
  if (context?.packageId !== PACKAGE_ID || context.version !== VERSION || context.contract !== 'ofm-native-mechanism/1') G.fail('FACTORY_SCOPE')
  if (Object.hasOwn(context, 'config')) { try { G.keys(context.config, []) } catch { G.fail('CONFIG_INVALID') } }
  const required = () => G.fail('TRUSTED_HOST_REQUIRED')
  return { pages: { [PAGE.id]: Object.fromEntries(PAGE.rpcMethods.map(method => [method, required])) } }
}
