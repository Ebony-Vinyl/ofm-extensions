import { ID, APP, HOST_CONTRACT, descriptor, credentialBindings, copy, checkInput, accountOf, prepareRequest, onSessionEvent, receiptOf, responseEvents, abortCheck, interruptible, publicError, fail } from './protocol.mjs'

/**
 * Native port requirements (not filesystem authority granted to this module):
 * snapshot() returns a public credential-free projection of the fixed target.
 * gateway() returns a scoped baseUrl and opaque credentialRef, never a key.
 * apply() checks installed application/version, ACLs, symlinks, caller ownership
 * and revision; preserves unrelated values, comments and private provider fields.
 * It binds gatewayKey privately at the declared app-specific destination, records
 * original values once, and commits all targets plus ownership metadata with a
 * durable private recoverable journal and idempotent requestId. Managed edits,
 * corrupt/missing prior records and reserved-name collisions must fail closed.
 * Status is read-only. Disconnect restores/removes only authorized owned values.
 * Aborting prevents uncommitted writes; committed changes retain a recovery record.
 * No executable launch, environment, application database or shell access is implemented.
 */
export function createOpenCodeReviewHostServices(ports = {}) {
  if (typeof ports.authorize !== 'function') fail('AUTHORIZATION_PORT_REQUIRED')
  if (!['snapshot', 'gateway', 'apply'].every(key => typeof ports.configuration?.[key] === 'function')) fail('CONFIGURATION_PORT_REQUIRED')
  let closed = false, active = null
  function available(signal) { if (closed) fail('CLOSED'); abortCheck(signal) }
  async function run(value, context = {}) {
    available(context.signal)
    const command = checkInput(value), owner = accountOf(command, context)
    if (active) fail('BUSY')
    const controller = new AbortController(), relay = () => controller.abort()
    active = controller
    context.signal?.addEventListener('abort', relay, { once: true }); if (context.signal?.aborted) relay()
    const nativeContext = () => ({ accountRef: copy(owner), signal: controller.signal, packageId: ID, agentId: APP })
    async function authorize() {
      available(controller.signal)
      const allowed = await interruptible(ports.authorize({ packageId: ID, permission: APP + '.configure', action: command.action, accountRef: copy(owner) }, nativeContext()), controller.signal)
      if (allowed !== true) fail('PERMISSION_DENIED')
    }
    try {
      await authorize()
      const snapshot = await interruptible(ports.configuration.snapshot(nativeContext()), controller.signal)
      const gateway = command.action === 'connect' ? await interruptible(ports.configuration.gateway(nativeContext()), controller.signal) : undefined
      const request = prepareRequest(command, { ...nativeContext(), snapshot, gateway })
      await authorize(); available(controller.signal)
      const result = await interruptible(ports.configuration.apply(copy(request), {
        ...nativeContext(), credentialBindings: command.action === 'connect' ? copy(credentialBindings) : [],
      }), controller.signal)
      available(controller.signal)
      return receiptOf(result, command.action)
    } catch (error) { fail(controller.signal.aborted ? 'CANCELLED' : publicError(error)) }
    finally { context.signal?.removeEventListener('abort', relay); active = null }
  }
  return {
    adapter: { async invoke(call = {}) {
      available(call.signal)
      if (call.packageId !== undefined && call.packageId !== ID || call.kind !== 'agents' || call.id !== APP || !['describe', 'onEvent'].includes(call.method)) fail('INVOCATION_SCOPE')
      return call.method === 'describe' ? copy(descriptor) : onSessionEvent(call.input, { accountRef: call.accountRef, signal: call.signal })
    } },
    requestProfiles: {}, credentialBindings: copy(credentialBindings), providerDescriptor: null,
    services: {
      run,
      execute: (value, context = {}) => responseEvents(run(value, context).then(result => [{ type: 'finish', ...result }]), { signal: context.signal }),
    },
    integrationStatus: { contract: HOST_CONTRACT, production: 'NOT_CONNECTED', nativeConfiguration: 'NOT_READY', realUpstream: 'NOT_RUN', worker: 'CONFIGURATION_PLANNING_ONLY', requiredPorts: ['authorize', 'configuration.snapshot', 'configuration.gateway', 'configuration.apply'] },
    async close() { closed = true; active?.abort() },
  }
}
