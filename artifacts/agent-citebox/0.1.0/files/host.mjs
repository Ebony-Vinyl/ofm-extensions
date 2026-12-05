import { ID, AGENT_ID, HOST_CONTRACT, PERMISSION, credentialBindings, descriptor, checkInput, accountOf, prepareRequest, receiptOf, onSessionEvent, responseEvents, copy, abortCheck, waitFor, safeCode, fail } from './protocol.mjs'

/**
 * The trusted CiteBox port owns installation detection, home resolution and safe
 * atomic file access. apply() patches only the four named keys, privately binds
 * the gateway key and journals original values once, not once per model change.
 * Backups belong to the authorized AccountRef; a different owner must not restore
 * or overwrite them. Preserve personal model settings and the app's separate
 * reasoning preference. Disconnect restores previous managed values, not the
 * whole file. CAS/symlink/ACL checks and commit cancellation are native duties.
 * No restart or application-settings mutation is part of this contract.
 */
export function createCiteboxHostServices(ports = {}) {
  if (typeof ports.authorize !== 'function') fail('CITEBOX_AUTHORIZATION_PORT_REQUIRED')
  if (!['gateway', 'apply'].every(name => typeof ports.configuration?.[name] === 'function')) fail('CITEBOX_CONFIGURATION_PORT_REQUIRED')
  let disposed = false, transaction
  function available(signal) { if (disposed) fail('CITEBOX_CLOSED'); abortCheck(signal) }
  async function run(value, context = {}) {
    available(context.signal)
    const command = copy(checkInput(value)), owner = accountOf(command, context)
    if (transaction) fail('CITEBOX_BUSY')
    const operation = new AbortController(), relay = () => operation.abort()
    transaction = operation; context.signal?.addEventListener('abort', relay, { once: true })
    if (context.signal?.aborted) relay()
    const nativeContext = { accountRef: owner, signal: operation.signal }
    async function authorize() {
      available(operation.signal)
      const decision = await waitFor(ports.authorize({ packageId: ID, permission: PERMISSION, action: command.action, accountRef: copy(owner) }, nativeContext), operation.signal)
      if (decision !== true) fail('CITEBOX_PERMISSION_DENIED')
    }
    try {
      await authorize()
      let gateway
      if (command.action === 'connect') gateway = await waitFor(ports.configuration.gateway(nativeContext), operation.signal)
      const patch = prepareRequest(command, { ...nativeContext, gateway })
      await authorize(); available(operation.signal)
      const receipt = await waitFor(ports.configuration.apply(copy(patch), { ...nativeContext, packageId: ID, agentId: AGENT_ID, credentialBindings: command.action === 'connect' ? copy(credentialBindings) : [] }), operation.signal)
      available(operation.signal)
      return receiptOf(receipt, command.action)
    } catch (error) { fail(operation.signal.aborted ? 'CANCELLED' : safeCode(error)) }
    finally { context.signal?.removeEventListener('abort', relay); transaction = undefined }
  }
  const adapter = { async invoke(call = {}) {
    available(call.signal)
    if (call.kind !== 'agents' || call.id !== AGENT_ID || !['describe', 'onEvent'].includes(call.method)) fail('CITEBOX_INVOCATION_SCOPE')
    if (call.method === 'describe') return copy(descriptor)
    return onSessionEvent(call.input, { accountRef: call.accountRef, signal: call.signal })
  } }
  return {
    adapter, requestProfiles: {}, credentialBindings: copy(credentialBindings), providerDescriptor: null,
    services: { run, execute: (input, context = {}) => responseEvents(run(input, context).then(receipt => [{ type: 'finish', action: receipt.action, revision: receipt.revision }]), { signal: context.signal }) },
    integrationStatus: { contract: HOST_CONTRACT, production: 'NOT_CONNECTED', nativeConfiguration: 'NOT_READY', realUpstream: 'NOT_RUN', activation: 'next-operation', requiredPorts: ['authorize', 'configuration.gateway', 'configuration.apply'] },
    async close() { disposed = true; transaction?.abort() },
  }
}
