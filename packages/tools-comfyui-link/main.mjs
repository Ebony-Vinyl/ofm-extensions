import { ID, VERSION, TOOLS, fail } from './protocol.mjs'
export { createComfyUILinkHostServices } from './host.mjs'

export async function createPlugin(context) {
  if (context?.contract !== 'ofm-native-mechanism/1' || context.packageId !== ID || context.version !== VERSION) fail('COMFYUI_FACTORY_SCOPE')
  const trustedHostRequired = () => fail('COMFYUI_TRUSTED_HOST_REQUIRED')
  return { tools: Object.fromEntries(TOOLS.map(tool => [tool.id, { call: trustedHostRequired }])) }
}
