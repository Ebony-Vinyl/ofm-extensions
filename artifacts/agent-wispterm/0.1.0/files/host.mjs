import { ID, AGENT_ID, HOST_CONTRACT, PERMISSION, descriptor, credentialBindings, copy, fail, checkInput, accountOf, abortCheck, waitFor, prepareRequest, receiptOf, responseEvents, onSessionEvent, safeCode } from './protocol.mjs'

/**
 * Trusted native port only. apply() must discover the real WispTerm installation
 * without creating detection folders, resolve the fixed home-relative target,
 * reject symlinks/unsafe ACLs, atomically patch only managed keys and privately
 * bind apiKey. It must retain original per-key backups across reconnect/model
 * changes, isolate backup ownership by AccountRef, CAS concurrent edits and
 * restore originals on disconnect while retaining all unrelated terminal options.
 * Cancellation must stop a pending commit, not merely stop waiting for it.
 */
export function createWisptermHostServices(ports = {}) {
  if (typeof ports.authorize !== 'function') fail('WISPTERM_AUTHORIZATION_PORT_REQUIRED')
  const configuration = ports.configuration
  if (typeof configuration?.gateway !== 'function' || typeof configuration?.apply !== 'function') fail('WISPTERM_CONFIGURATION_PORT_REQUIRED')
  let closed = false, active = null
  const open = signal => { if (closed) fail('WISPTERM_CLOSED'); abortCheck(signal) }
  async function run(value, context = {}) {
    open(context.signal)
    const input = copy(checkInput(value)), accountRef = accountOf(input, context)
    if (active) fail('WISPTERM_BUSY')
    const controller = new AbortController(), cancel = () => controller.abort()
    active = controller; context.signal?.addEventListener('abort', cancel, { once: true })
    if (context.signal?.aborted) cancel()
    const options = { accountRef, signal: controller.signal }
    const allowed = async () => {
      open(controller.signal)
      if (await waitFor(ports.authorize({ packageId: ID, permission: PERMISSION, action: input.action, accountRef: copy(accountRef) }, options), controller.signal) !== true) fail('WISPTERM_PERMISSION_DENIED')
    }
    try {
      await allowed()
      const gateway = input.action === 'connect' ? await waitFor(configuration.gateway(options), controller.signal) : undefined
      const request = prepareRequest(input, { ...options, gateway })
      await allowed(); open(controller.signal)
      const raw = await waitFor(configuration.apply(copy(request), { ...options, packageId: ID, agentId: AGENT_ID, credentialBindings: input.action === 'connect' ? copy(credentialBindings) : [] }), controller.signal)
      open(controller.signal)
      return receiptOf(raw, input.action)
    } catch (error) { fail(controller.signal.aborted ? 'CANCELLED' : safeCode(error)) }
    finally { context.signal?.removeEventListener('abort', cancel); active = null }
  }
  return {
    adapter: { async invoke({ kind, id, method, input, accountRef, signal } = {}) {
      open(signal)
      if (kind !== 'agents' || id !== AGENT_ID || !['describe', 'onEvent'].includes(method)) fail('WISPTERM_INVOCATION_SCOPE')
      return method === 'describe' ? copy(descriptor) : onSessionEvent(input, { accountRef, signal })
    } },
    requestProfiles: {}, credentialBindings: copy(credentialBindings), providerDescriptor: null,
    services: { run, execute: (input, context = {}) => responseEvents(run(input, context).then(({ action, revision }) => [{ type: 'finish', action, revision }]), { signal: context.signal }) },
    integrationStatus: { contract: HOST_CONTRACT, production: 'NOT_CONNECTED', realUpstream: 'NOT_RUN', nativeConfiguration: 'NOT_READY', requiredPorts: ['authorize', 'configuration.gateway', 'configuration.apply'], activation: 'restart-and-new-session' },
    async close() { closed = true; active?.abort() },
  }
}
