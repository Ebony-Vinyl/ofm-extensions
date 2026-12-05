import { ID, AGENT_ID, HOST_CONTRACT, PERMISSION, descriptor, credentialBindings, checkInput, accountOf, prepareRequest, receiptOf, responseEvents, onSessionEvent, abortCheck, waitFor, copy, safeCode, fail } from './protocol.mjs'

/**
 * Native configuration port: discover a compatible Wisp Science installation,
 * resolve only the fixed home-relative target, enforce symlink/ACL/CAS checks,
 * atomically patch the four managed keys and bind apiKey privately. Journal the
 * original values once across model switches, associate backups with AccountRef
 * and refuse cross-owner recovery. Restore per key, retaining all other user
 * settings; never write conversation effort choices. Cancel must stop commit.
 * Detection must not create folders. This adapter does not restart the app.
 */
export function createWispScienceHostServices(ports = {}) {
  if (typeof ports.authorize !== 'function') fail('WISP_SCIENCE_AUTHORIZATION_PORT_REQUIRED')
  if (!['gateway', 'apply'].every(key => typeof ports.configuration?.[key] === 'function')) fail('WISP_SCIENCE_CONFIGURATION_PORT_REQUIRED')
  let closed = false, running = null
  const ready = signal => { if (closed) fail('WISP_SCIENCE_CLOSED'); abortCheck(signal) }
  async function run(input, context = {}) {
    ready(context.signal)
    const command = copy(checkInput(input)), owner = accountOf(command, context)
    if (running) fail('WISP_SCIENCE_BUSY')
    const task = new AbortController(), abort = () => task.abort()
    running = task; context.signal?.addEventListener('abort', abort, { once: true })
    if (context.signal?.aborted) abort()
    const native = { accountRef: owner, signal: task.signal }
    const permit = async () => {
      ready(task.signal)
      if (await waitFor(ports.authorize({ packageId: ID, permission: PERMISSION, action: command.action, accountRef: copy(owner) }, native), task.signal) !== true) fail('WISP_SCIENCE_PERMISSION_DENIED')
    }
    try {
      await permit()
      const gateway = command.action === 'connect' ? await waitFor(ports.configuration.gateway(native), task.signal) : undefined
      const patch = prepareRequest(command, { ...native, gateway })
      await permit(); ready(task.signal)
      const result = await waitFor(ports.configuration.apply(copy(patch), { ...native, packageId: ID, agentId: AGENT_ID, credentialBindings: command.action === 'connect' ? copy(credentialBindings) : [] }), task.signal)
      ready(task.signal)
      return receiptOf(result, command.action)
    } catch (error) { fail(task.signal.aborted ? 'CANCELLED' : safeCode(error)) }
    finally { context.signal?.removeEventListener('abort', abort); running = null }
  }
  return {
    adapter: { async invoke(call = {}) {
      ready(call.signal)
      if (call.kind !== 'agents' || call.id !== AGENT_ID || !['describe', 'onEvent'].includes(call.method)) fail('WISP_SCIENCE_INVOCATION_SCOPE')
      return call.method === 'describe' ? copy(descriptor) : onSessionEvent(call.input, { accountRef: call.accountRef, signal: call.signal })
    } },
    requestProfiles: {}, credentialBindings: copy(credentialBindings), providerDescriptor: null,
    services: { run, execute: (input, context = {}) => responseEvents(run(input, context).then(({ action, revision }) => [{ type: 'finish', action, revision }]), { signal: context.signal }) },
    integrationStatus: { contract: HOST_CONTRACT, production: 'NOT_CONNECTED', nativeConfiguration: 'NOT_READY', realUpstream: 'NOT_RUN', activation: 'restart', requiredPorts: ['authorize', 'configuration.gateway', 'configuration.apply'] },
    async close() { closed = true; running?.abort() },
  }
}
