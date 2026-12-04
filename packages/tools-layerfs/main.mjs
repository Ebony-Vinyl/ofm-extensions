import { ID, VERSION, TOOLS, fail } from './protocol.mjs'
export { createLayerFSHostServices } from './host.mjs'
export async function createPlugin(context) {
  if (context?.contract !== 'ofm-native-mechanism/1' || context.packageId !== ID || context.version !== VERSION) fail('LAYERFS_FACTORY_SCOPE')
  return { tools: Object.fromEntries(TOOLS.map(tool => [tool.id, { call() { fail('LAYERFS_TRUSTED_HOST_REQUIRED') } }])) }
}
