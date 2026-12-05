import { ID, VERSION } from './protocol.mjs'
export async function createPlugin(context) {
  if (context?.contract !== 'ofm-native-mechanism/1' || context.packageId !== ID || context.version !== VERSION) throw new Error('MODEL_MAP_FACTORY_SCOPE')
  const required = () => { throw new Error('MODEL_MAP_TRUSTED_HOST_SERVICE_REQUIRED') }
  return { hooks: { redirect: { handle: required }, restore: { handle: required } }, pages: { settings: { 'settings.load': required, 'settings.save': required, 'settings.validate': required, 'settings.preview': required } } }
}
