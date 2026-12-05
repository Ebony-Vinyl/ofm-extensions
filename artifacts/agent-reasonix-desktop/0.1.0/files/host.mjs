import {
  ID, AGENT_ID, HOST_CONTRACT, PERMISSION, descriptor, copy, credentialBindings,
  prepareRequest, receiptOf, responseEvents, onSessionEvent, checkScope,
  abortCheck, waitFor, safeCode, errorCode, fail,
} from './protocol.mjs'

/**
 * Trusted port, not a filesystem implementation. authorize checks caller scope.
 * configuration.execute owns fixed-target discovery, private credential binding,
 * global writer locks, account ownership, requestId idempotency, before/after
 * revision checks and a durable recovery journal before atomic writes.
 * It must refuse unowned name collisions, edited managed values and final-file
 * symlinks; preserve unrelated content; restore original owned values only; and
 * never return settings, keys or parser diagnostics. Multi-file plans must be
 * recoverable as one transaction. Status is read-only. Cancellation prevents an
 * uncommitted write; committed writes retain recovery state, even after close.
 * Literal ~/ targets are resolved by the port, never by untrusted agent input.
 */
export function createReasonixDesktopHostServices(ports = {}) {
  if (typeof ports.authorize !== 'function') fail(errorCode('AUTHORIZATION_PORT_REQUIRED'))
  if (typeof ports.configuration?.execute !== 'function') fail(errorCode('CONFIGURATION_PORT_REQUIRED'))
  let closed = false, busy = false
  const active = new Set()
  const open = signal => { if (closed) fail(errorCode('CLOSED')); abortCheck(signal) }
  async function run(input, context = {}) {
    open(context.signal)
    const request = prepareRequest(input, context)
    const accountRef = checkScope(input.accountRef, context.accountRef)
    if (!accountRef) fail(errorCode('ACCOUNT_SCOPE'))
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
  return {
    adapter: {
      async invoke({ packageId, kind, id, method, input, signal, accountRef } = {}) {
        open(signal)
        if (packageId !== undefined && packageId !== ID || kind !== 'agents' || id !== AGENT_ID || !['describe', 'onEvent'].includes(method)) fail(errorCode('INVOCATION_SCOPE'))
        return method === 'describe' ? copy(descriptor) : onSessionEvent(input, { signal, accountRef })
      },
    },
    requestProfiles: {}, credentialBindings: copy(credentialBindings), providerDescriptor: null,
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
