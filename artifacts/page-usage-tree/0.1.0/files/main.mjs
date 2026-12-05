import { PACKAGE_ID, VERSION } from './protocol.mjs'
export async function createPlugin(context) {
  if (context?.contract !== 'ofm-native-mechanism/1' || context.packageId !== PACKAGE_ID || context.version !== VERSION) throw new Error('USAGE_FACTORY_SCOPE')
  const required = () => { throw new Error('USAGE_TRUSTED_HOST_SERVICE_REQUIRED') }
  return { pages: { 'usage-tree': { 'usage.query': required, 'preferences.load': required, 'preferences.save': required } } }
}
