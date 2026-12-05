import { ID, VERSION, TOOLS, fail } from './protocol.mjs'
export { createGoAnyAPIHostServices } from './host.mjs'
export async function createPlugin(context) {
  if (context?.contract !== 'ofm-native-mechanism/1' || context.packageId !== ID || context.version !== VERSION) fail('GOANYAPI_FACTORY_SCOPE')
  return { tools: Object.fromEntries(TOOLS.map(tool => [tool.id, { call() { fail('GOANYAPI_TRUSTED_HOST_REQUIRED') } }])) }
}
