import { ID, AGENT_ID, HOST_CONTRACT, PERMISSION, descriptor, credentialBindings, checkInput, snapshotOf, prepareRequest, onSessionEvent, responseEvents, receiptOf, copy, abortCheck, waitFor, safeCode, fail } from './protocol.mjs'

/**
 * Trusted host integration contract, not a built-in OFM filesystem capability.
 * snapshot() supplies only approved target IDs and secret-free JSON projections.
 * commit() must atomically CAS the revision and durably retain private backups,
 * bind gatewayKey privately to managed keyRefs, and preserve all redacted fields.
 * The host owns discovery, symlink/ACL checks, cross-process locking, credential
 * migration, recovery journal and cancellation of any pending commit. Never pass
 * an arbitrary caller-controlled implementation of these ports to this factory.
 */
export function createTianshuHarnessHostServices(ports = {}) {
  if (typeof ports.authorize !== 'function') fail('TIANSHU_AUTHORIZATION_PORT_REQUIRED')
  const configuration = ports.configuration
  if (!['snapshot', 'gateway', 'commit'].every(name => typeof configuration?.[name] === 'function')) fail('TIANSHU_CONFIGURATION_PORT_REQUIRED')
  let closed = false, busy = false
  const active = new Set()
  const open = signal => { if (closed) fail('TIANSHU_CLOSED'); abortCheck(signal) }
  const authorize = async (action, context) => {
    const allowed = await waitFor(ports.authorize({ packageId: ID, permission: PERMISSION, action, scope: context.scope ?? null }, { signal: context.signal }), context.signal)
    if (allowed !== true) fail('TIANSHU_PERMISSION_DENIED')
  }
  async function run(input, context = {}) {
    open(context.signal); checkInput(input)
    if (busy) fail('TIANSHU_BUSY')
    busy = true
    const controller = new AbortController(), abort = () => controller.abort()
    active.add(controller); context.signal?.addEventListener('abort', abort, { once: true })
    if (context.signal?.aborted) abort()
    const trusted = { ...context, signal: controller.signal }
    try {
      abortCheck(controller.signal)
      await authorize(input.action, trusted)
      const snapshot = snapshotOf(await waitFor(configuration.snapshot({ signal: controller.signal }), controller.signal))
      if (input.action === 'status') {
        await authorize(input.action, trusted); open(controller.signal)
        return { state: snapshot.targets.some(target => target.ledger !== null) ? 'connected' : 'disconnected', revision: snapshot.revision, targets: snapshot.targets.map(target => ({ id: target.id, status: target.ledger ? 'up_to_date' : 'idle' })) }
      }
      const gateway = input.action === 'connect' ? await waitFor(configuration.gateway({ signal: controller.signal }), controller.signal) : undefined
      const request = prepareRequest(input, { snapshot, gateway })
      await authorize(input.action, trusted); open(controller.signal)
      const result = receiptOf(await waitFor(configuration.commit(copy(request), { signal: controller.signal, credentialBindings: copy(credentialBindings) }), controller.signal))
      open(controller.signal)
      if (result.state !== (input.action === 'connect' ? 'connected' : 'disconnected') || result.targets.length !== request.body.targets.length || result.targets.some(row => !request.body.targets.some(target => target.id === row.id)) || result.targets.some(row => input.action === 'connect' ? !['synced', 'up_to_date'].includes(row.status) : !['restored', 'up_to_date'].includes(row.status))) fail('TIANSHU_RESPONSE_INVALID')
      return result
    } catch (error) {
      fail(controller.signal.aborted ? 'CANCELLED' : safeCode(error))
    } finally {
      context.signal?.removeEventListener('abort', abort); active.delete(controller); busy = false
    }
  }
  const adapter = {
    async invoke({ kind, id, method, input, signal } = {}) {
      open(signal)
      if (kind !== 'agents' || id !== AGENT_ID || !['describe', 'onEvent'].includes(method)) fail('TIANSHU_INVOCATION_SCOPE')
      return method === 'describe' ? copy(descriptor) : onSessionEvent(input, { signal })
    },
  }
  return {
    adapter, requestProfiles: {}, credentialBindings: copy(credentialBindings), providerDescriptor: null,
    services: { run, execute: (input, context = {}) => responseEvents(run(input, context), { signal: context.signal }) },
    integrationStatus: { contract: HOST_CONTRACT, production: 'NOT_CONNECTED', realUpstream: 'NOT_RUN', worker: 'PURE_PLANNING_ONLY', requiredPorts: ['authorize', 'configuration.snapshot', 'configuration.gateway', 'configuration.commit'] },
    async close() { closed = true; for (const controller of active) controller.abort() },
  }
}
