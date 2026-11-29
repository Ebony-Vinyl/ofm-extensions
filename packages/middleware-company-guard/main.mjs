import { PACKAGE_ID, VERSION, createRuntime, fail } from './protocol.mjs'
export async function createPlugin(context = {}) {
 if (!context || context.contract !== 'ofm-native-mechanism/1' || context.packageId !== PACKAGE_ID || context.version !== VERSION) fail('FACTORY_IDENTITY')
 return Object.freeze({ enhancements: createRuntime(context.config ?? {}).enhancements })
}
