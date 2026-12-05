import { PACKAGE_ID, PROVIDER_ID, ORIGIN, descriptor, clone, record, fail, checkAbort, scoped, accountKey, credentialReference, prepareRequest, modelsFromCatalog, usageFromAllowance, responseEvents, errorOf, machineFingerprint } from './protocol.mjs'
import { abortable } from './stream.mjs'

const keyBinding = { target: 'header', name: 'api-key', secret: 'apiKey' }
const keyText = value => typeof value === 'string' && /^[\x21-\x7e]{1,65536}$/.test(value)
const deviceText = value => typeof value === 'string' && /^(?:[a-f0-9]{32}|[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12})$/i.test(value.trim()) && !/^[0f-]+$/i.test(value.trim()) && value.trim().toLowerCase() !== '03000200-0400-0500-0006-000700080009'
const pathFor = { chat: '/deepai_code/chat/completions', responses: '/deepai_code/responses', models: '/deepai_code/models', theos: '/deepai_code/theos', summary: '/get_usage_summary' }
const httpOptions = name => ({ maxRedirects: 0, trustedHttpFailure: { endpointId: 'deepaicode.' + name, classify: ({ status, diagnostic }) => ({ code: errorOf({ status, code: diagnostic?.error?.code ?? diagnostic?.detail?.code ?? diagnostic?.code }).code }) } })

export function createDeepAICodeHostServices({ deviceIdentity, randomId, configuration = {}, clock = () => Date.now() } = {}) {
  if (typeof deviceIdentity !== 'function') fail('DEEPAICODE_DEVICE_PORT_REQUIRED')
  if (typeof randomId !== 'function') fail('DEEPAICODE_RANDOM_PORT_REQUIRED')
  // These ports are registration-owned, never request/account-controlled. One real
  // machine is shared across all accounts; changing accounts must not change it.
  const raw = deviceIdentity()
  if (!deviceText(raw)) fail('DEEPAICODE_DEVICE_ID_INVALID')
  const fingerprint = machineFingerprint(raw), instance = randomId()
  if (typeof instance !== 'string' || !/^[a-f0-9]{32}$/.test(instance)) fail('DEEPAICODE_INSTANCE_INVALID')
  const laneVersion = configuration.laneVersion ?? '4'
  if (typeof laneVersion !== 'string' || !/^[1-9][0-9]{0,2}$/.test(laneVersion)) fail('DEEPAICODE_LANE_INVALID')
  const requestProfiles = Object.fromEntries(Object.entries(pathFor).map(([name, path]) => ['deepaicode.' + name, {
    providerId: PROVIDER_ID, origin: ORIGIN, path, method: ['chat', 'responses'].includes(name) ? 'POST' : 'GET',
    staticHeaders: { accept: ['chat', 'responses'].includes(name) ? 'text/event-stream' : 'application/json', 'content-type': 'application/json', 'user-agent': 'ofm-deepaicode/0.1.0', 'x-deepai-code-theos': laneVersion, 'x-deepai-code-instance': instance, 'x-deepai-code-machine': fingerprint },
    credentialBindings: [clone(keyBinding)],
  }]))
  let closed = false, sequence = 0
  const active = new Set(), quotaCache = new Map(), quotaFlights = new Map()
  const open = signal => { if (closed) fail('DEEPAICODE_HOST_CLOSED'); checkAbort(signal) }
  function lease(signal) {
    open(signal)
    const controller = new AbortController(), abort = () => controller.abort()
    signal?.addEventListener('abort', abort, { once: true }); if (signal?.aborted) abort(); active.add(controller)
    return { signal: controller.signal, release() { active.delete(controller); signal?.removeEventListener('abort', abort) } }
  }
  async function run(signal, fn) { const scope = lease(signal); try { const value = await abortable(Promise.resolve().then(() => fn(scope.signal)), scope.signal, 'DEEPAICODE_CANCELLED'); open(scope.signal); return value } finally { scope.release() } }
  const validAuth = context => {
    if (context?.packageId !== PACKAGE_ID || context.providerId !== PROVIDER_ID || !/^[A-Za-z0-9._:-]{1,128}$/.test(context.transactionId ?? '') || typeof context.nonce !== 'string' || context.nonce.length < 16 || context.method?.id !== 'api-key') fail('DEEPAICODE_AUTH_SCOPE')
  }
  const adapter = {
    async begin(context) {
      validAuth(context)
      return run(context.signal, async () => {
        const input = context.input
        if (!record(input) || Object.keys(input).some(key => key !== 'key') || !keyText(input.key)) fail('DEEPAICODE_AUTH_INPUT_INVALID')
        return { state: 'completed', credential: { secrets: { apiKey: input.key } } }
      })
    },
    async step(context) { validAuth(context); open(context.signal); fail('DEEPAICODE_AUTH_RESTART_REQUIRED') },
  }
  async function json(name, context) {
    open(context.signal)
    if (typeof context.transport?.requestJson !== 'function') fail('DEEPAICODE_JSON_PORT_REQUIRED')
    const profile = requestProfiles['deepaicode.' + name]
    try {
      return await context.transport.requestJson({ requestId: 'deepaicode-read-' + (++sequence), transport: 'http', url: profile.origin + profile.path, method: profile.method, credentialRef: credentialReference({}, context) }, { ...httpOptions(name), signal: context.signal, retry: { maxAttempts: 1 }, timeoutMs: 15000 })
    } catch (error) { checkAbort(context.signal); fail(errorOf(error).code) }
  }
  async function list(input, context) {
    scoped(input, context)
    return run(context.signal, async signal => modelsFromCatalog(await json('models', { ...context, signal }), context.accountRef))
  }
  async function usage(input, context) {
    scoped(input, context); open(context.signal)
    const ref = credentialReference({}, context), key = accountKey(context.accountRef) + ':' + ref.id + ':' + ref.revision
    const hit = quotaCache.get(key)
    if (hit && clock() - hit.at < 600000) return clone(hit.value)
    // No background polling: /theos can advance the vendor's daily check-in state.
    // Share same-account requests to avoid restarting that state machine repeatedly.
    let flight = quotaFlights.get(key)
    if (!flight) {
      flight = run(context.signal, async signal => {
        const current = { ...context, signal }
        const allowance = await json('theos', current)
        let summary
        try { summary = await json('summary', current) } catch (error) { checkAbort(signal); if (['DEEPAICODE_AUTH_REJECTED', 'DEEPAICODE_EMAIL_UNVERIFIED'].includes(error.code)) throw error; summary = {} }
        const value = usageFromAllowance(allowance, summary, context.accountRef, clock())
        quotaCache.set(key, { at: clock(), value }); if (quotaCache.size > 256) quotaCache.delete(quotaCache.keys().next().value)
        return value
      }).finally(() => { if (quotaFlights.get(key) === flight) quotaFlights.delete(key) })
      quotaFlights.set(key, flight)
    }
    const result = await abortable(flight, context.signal, 'DEEPAICODE_CANCELLED'); open(context.signal); return clone(result)
  }
  async function* execute(request, context) {
    let scope, stream, sequence = 0, pendingFinish
    const event = row => ({ ...row, requestId: request.requestId, sequence: sequence++ })
    try {
      scoped(request, context); scope = lease(context.signal)
      const plan = prepareRequest(request, { ...context, signal: scope.signal })
      if (typeof context.transport?.requestStream !== 'function') fail('DEEPAICODE_STREAM_PORT_REQUIRED')
      stream = await abortable(context.transport.requestStream(plan, { ...httpOptions(request.kind), signal: scope.signal, retry: { maxAttempts: 1 }, timeoutMs: request.timeoutMs ?? 600000 }), scope.signal, 'DEEPAICODE_CANCELLED')
      const completion = Promise.resolve(stream.completion).then(() => null, error => error)
      for await (const row of responseEvents(stream.body, { request, signal: scope.signal })) {
        if (row.type === 'finish') pendingFinish = row
        else yield event(row)
      }
      if (pendingFinish) {
        const error = await abortable(completion, scope.signal, 'DEEPAICODE_CANCELLED'); if (error) throw error
        checkAbort(scope.signal); yield event(pendingFinish)
      }
    } catch (error) {
      if (!sequence) yield event({ type: 'start', payload: { providerId: PROVIDER_ID } })
      if (context.signal?.aborted || scope?.signal.aborted || error.code === 'DEEPAICODE_CANCELLED') yield event({ type: 'cancelled', reason: 'DEEPAICODE_CANCELLED' })
      else yield event({ type: 'error', error: errorOf(error) })
    } finally { try { await stream?.cancel?.() } catch {} scope?.release() }
  }
  return {
    adapter, requestProfiles, credentialBindings: [clone(keyBinding)], providerDescriptor: clone(descriptor),
    services: { execute, read: { methods: { 'models.list': list, 'models.refresh': list, 'usage.read': usage } } },
    integrationStatus: { providerApi: 'ofm-provider-api/3', productionRegistration: 'NOT_RUN', realUpstream: 'NOT_RUN', credentials: 'host-vault-only; explicit key import', deviceIdentity: 'required deviceIdentity() host port; no account-derived or synthetic identity', laneVersion, instance: 'host randomId() once per registration', redirects: 'host transport rejects redirects; not followed by package' },
    async close() { if (closed) return; closed = true; for (const controller of active) controller.abort(); quotaCache.clear(); quotaFlights.clear() },
  }
}
