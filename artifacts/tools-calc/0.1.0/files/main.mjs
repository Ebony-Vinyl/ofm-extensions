import { PACKAGE_ID, VERSION, TOOLS, accountScope, executeTool, prepareRequest, executeRequest, unknownUsage } from './protocol.mjs'
import { calcError } from './arithmetic.mjs'
import { createCalcHostServices } from './host.mjs'
export async function createPlugin(context) {
  if (!['ofm-native-mechanism/1', 'ofm-provider-api/3'].includes(context?.contract) || context.packageId !== PACKAGE_ID || context.version !== VERSION) calcError('CALC_FACTORY_SCOPE')
  const models = (input, call) => { accountScope(input, call); return [] }
  return {
    providers: { calc: { 'models.list': models, 'models.refresh': models, 'usage.read': unknownUsage, 'request.prepare': prepareRequest, 'request.execute': executeRequest } },
    tools: Object.fromEntries(TOOLS.map(tool => [tool.id, { async call(envelope, call = {}) { accountScope(envelope, call, false); return executeTool(tool.id, envelope?.input, call) } }])),
  }
}
export function createCalcProviderRegistration({ artifactDigest, ...ports } = {}) {
  if (typeof artifactDigest !== 'string' || !/^[a-f0-9]{64}$/.test(artifactDigest)) calcError('CALC_ARTIFACT_BINDING_REQUIRED')
  return { packageId: PACKAGE_ID, providerId: 'calc', artifactDigest, ...createCalcHostServices(ports) }
}
