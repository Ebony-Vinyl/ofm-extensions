import {
  ID, AGENT_ID, HOST_CONTRACT, PERMISSION, descriptor, credentialBindings,
  prepareRequest, onSessionEvent, responseEvents, receiptOf, copy, checkScope,
  abortCheck, waitFor, safeCode, fail, errorCode,
} from './protocol.mjs'

/**
 * Trusted native port contract; not a built-in filesystem capability.
 * authorize() must check the current caller's package/permission/account scope.
 * configuration.execute() owns discovery of the fixed application target,
 * symlink/ACL checks, locks, atomic writes, revision comparison, requestId
 * idempotency and a durable private recovery journal scoped by package/account.
 * Bind gatewayKey privately using credentialRef and credentialBindings; never
 * return config contents or credentials. Preserve unrelated settings and YAML
 * comments. Aider restore must recover original managed values; Type4Me restore
 * removes only its managed keys. Cancellation must prevent an uncommitted write;
 * if a write already committed, retain its recoverable journal. Status is read-only.
 */
export function createType4MeHostServices(ports = {}) {
  if (typeof ports.authorize !== 'function') fail(errorCode('AUTHORIZATION_PORT_REQUIRED'))
  if (typeof ports.configuration?.execute !== 'function') fail(errorCode('CONFIGURATION_PORT_REQUIRED'))
  let closed = false, busy = false
  const active = new Set()
  const open = signal => { if (closed) fail(errorCode('CLOSED')); abortCheck(signal) }
  async function run(input, context = {}) {
    open(context.signal)
    const request = prepareRequest(input, context)
    const accountRef = checkScope(input.accountRef, context.accountRef)
    if (busy) fail(errorCode('BUSY'))
    busy = true
    const controller = new AbortController(), abort = () => controller.abort()
    active.add(controller)
    context.signal?.addEventListener('abort', abort, { once: true })
    if (context.signal?.aborted) abort()
    try {
      abortCheck(controller.signal)
      const allowed = await waitFor(ports.authorize({
        packageId: ID, permission: PERMISSION, action: request.body.action, accountRef: copy(accountRef),
      }, { signal: controller.signal }), controller.signal)
      if (allowed !== true) fail(errorCode('PERMISSION_DENIED'))
      open(controller.signal)
      const result = await waitFor(ports.configuration.execute(copy(request), {
        signal: controller.signal, accountRef: copy(accountRef), credentialBindings: copy(credentialBindings),
      }), controller.signal)
      open(controller.signal)
      const receipt = receiptOf(result)
      if (receipt.action !== request.body.action) fail(errorCode('RESPONSE_INVALID'))
      return receipt
    } catch (error) {
      fail(controller.signal.aborted ? 'CANCELLED' : safeCode(error))
    } finally {
      context.signal?.removeEventListener('abort', abort)
      active.delete(controller); busy = false
    }
  }
  const adapter = {
    async invoke({ packageId, kind, id, method, input, signal, accountRef } = {}) {
      open(signal)
      if (packageId !== undefined && packageId !== ID || kind !== 'agents' || id !== AGENT_ID || !['describe', 'onEvent'].includes(method)) fail(errorCode('INVOCATION_SCOPE'))
      return method === 'describe' ? copy(descriptor) : onSessionEvent(input, { signal, accountRef })
    },
  }
  return {
    adapter, requestProfiles: {}, credentialBindings: copy(credentialBindings), providerDescriptor: null,
    services: {
      run,
      execute(input, context = {}) {
        const source = { async *[Symbol.asyncIterator]() {
          yield { type: 'receipt', receipt: await run(input, context) }
          yield { type: 'finish' }
        } }
        return responseEvents(source, { signal: context.signal })
      },
    },
    integrationStatus: {
      contract: HOST_CONTRACT, production: 'NOT_CONNECTED', realUpstream: 'NOT_RUN',
      worker: 'CONFIGURATION_PLANNING_ONLY', requiredPorts: ['authorize', 'configuration.execute'],
    },
    async close() { closed = true; for (const controller of active) controller.abort() },
  }
}
