import { PACKAGE_ID, VERSION, createReviewRulesHandlers, fail } from './protocol.mjs'

export async function createPlugin(context) {
  if (context?.contract !== 'ofm-native-mechanism/1' || context.packageId !== PACKAGE_ID || context.version !== VERSION) fail('REVIEW_RULES_FACTORY_IDENTITY')
  return Object.freeze({ enhancements: createReviewRulesHandlers(context.config ?? {}, context.services?.reviewRulesEvaluator) })
}
