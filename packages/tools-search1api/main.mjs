import { ID, PROVIDER, VERSION } from './protocol.mjs'
export async function createPlugin(context) {
  if (context?.contract !== 'ofm-native-mechanism/1' || context.packageId !== ID || context.version !== VERSION) throw new Error('SEARCH1API_FACTORY_SCOPE')
  const required = () => { throw new Error('SEARCH1API_TRUSTED_HOST_SERVICE_REQUIRED') }
  return { providers: { [PROVIDER]: { describe: required } }, tools: Object.fromEntries(['search', 'news', 'ask', 'crawl', 'sitemap', 'trending', 'send_feedback'].map(id => [id, { call: required }])) }
}
