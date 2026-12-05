import { ID, VERSION } from './protocol.mjs'
export async function createPlugin(context) {
  if (context?.contract !== 'ofm-native-mechanism/1' || context.packageId !== ID || context.version !== VERSION) throw new Error('RESPIRE_FACTORY_SCOPE')
  const required = () => { throw new Error('RESPIRE_TRUSTED_HOST_SERVICE_REQUIRED') }
  return { hooks: { recall: { handle: required }, archive: { handle: required } }, pages: { settings: { 'settings.load': required, 'settings.save': required, 'connection.test': required, 'cache.clear': required } } }
}
