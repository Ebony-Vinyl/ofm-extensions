import test from 'node:test'
import assert from 'node:assert/strict'
import { createHmac } from 'node:crypto'
import { createJoyCodeHostServices } from '../host.mjs'
import { createPlugin } from '../main.mjs'
import { normalizeFraming, endpoint, VERSION } from '../protocol.mjs'
const ref = { packageId: 'joycode', providerId: 'joycode', accountId: 'one' }
const secret = { secrets: { ptKey: 'fixture-ticket', loginType: 'PIN_JD_CLOUD', tenant: 'team', userId: 'upstream-user', orgFullName: 'Org' } }
const bytes = async function* (text) { const value = new TextEncoder().encode(text); for (let i = 0; i < value.length; i += 3) yield value.slice(i, i + 3) }
const textOf = async source => { const chunks = []; for await (const chunk of source) chunks.push(Buffer.from(chunk)); return Buffer.concat(chunks).toString('utf8') }

test('JoyCode private signer fixes account identity and signs every gateway request', async () => {
  const host = createJoyCodeHostServices({ clock: () => 42, configuration: { signKey: 'fixture-public-protocol-key' } })
  const draft = { url: endpoint('chat_completions'), method: 'POST', headers: {}, body: Buffer.from(JSON.stringify({ messages: [], userId: 'forged', tenant: 'forged' })) }
  const signed = host.signers['joycode-gateway'](draft, { credential: secret }), url = new URL(signed.url), body = JSON.parse(signed.body)
  assert.equal(signed.headers.ptkey, secret.secrets.ptKey); assert.equal(body.userId, 'upstream-user'); assert.equal(body.tenant, 'team'); assert.equal(body.language, 'UNKNOWN')
  assert.equal(url.searchParams.get('sign'), createHmac('sha256', 'fixture-public-protocol-key').update('joycode_ide&chat_completions&42').digest('hex'))
  assert.throws(() => host.signers['joycode-gateway']({ ...draft, url: endpoint('arbitrary') }, { credential: secret }), /SCOPE/)
  assert.throws(() => host.signers['joycode-gateway'](draft, { credential: { secrets: { ptKey: 'ticket' } } }), /AUTH_INPUT/)
  assert.equal(host.requestProfiles['joycode.responses_completions'].responseTransformId, 'joycode-framing')
  assert.deepEqual(host.requestProfiles['joycode.joycode_modelList'].queryValues, { functionId: 'joycode_modelList' })
})

test('JoyCode explicit tickets are verified before completing auth and private data stays private', async () => {
  const requests = [], host = createJoyCodeHostServices({ authPorts: { async bootstrapJson(plan, options) { requests.push({ plan, options }); return { code: 0, data: { userId: 'verified', tenant: 'verified-team', orgFullName: 'Org' } } } } })
  const method = { id: 'manual-ticket' }
  assert.equal((await host.adapter.begin({ method, input: {} })).state, 'waiting')
  const result = await host.adapter.step({ method, input: { ptKey: 'fixture-ticket', tenant: 'team' } })
  assert.equal(result.state, 'completed'); assert.equal(result.credential.secrets.userId, 'verified'); assert.equal(result.credential.secrets.tenant, 'verified-team')
  assert.equal(requests[0].plan.endpointId, 'joycode.joycode_userInfo'); assert.equal(requests[0].plan.body.ptKey, undefined)
  await assert.rejects(host.adapter.step({ method, input: { ptKey: 'bad\r\nheader' } }), /AUTH_INPUT/)
  assert.equal((await host.adapter.refresh({ credential: result.credential })).secrets.userId, 'verified')
})

test('JoyCode framing normalization is incremental and uses the standard host parser', async () => {
  const sse = 'data: event: content_block_delta\r\ndata: data: {"type":"content_block_delta","delta":{"type":"text_delta","text":"中文"}}\r\n\r\n'
  const normalized = await textOf(normalizeFraming(bytes(sse)))
  assert.equal(normalized, sse.replace('data: event:', 'event:').replace('data: data:', 'data:'))
  const standard = 'event: response.completed\ndata: {"type":"response.completed","response":{"status":"completed"}}\n\n'
  assert.equal(await textOf(normalizeFraming(bytes(standard))), standard)
  await assert.rejects(textOf(normalizeFraming(bytes('{"code":401,"message":"do not leak"}'))), /UPSTREAM_REJECTED/)
  await assert.rejects(textOf(normalizeFraming(bytes('data: too large\n'), { maximumLineBytes: 4 })), /TOO_LARGE/)
  const controller = new AbortController(); controller.abort()
  await assert.rejects(textOf(normalizeFraming(bytes(standard), { signal: controller.signal })), /CANCELLED/)
  // The host always passes the manifest version (src/plugin-platform/loader.mjs); a missing or wrong version is rejected.
  await assert.rejects(createPlugin({ contract: 'ofm-native-mechanism/1', packageId: 'joycode' }), { message: 'JOYCODE_FACTORY_SCOPE' })
  const plugin = await createPlugin({ contract: 'ofm-native-mechanism/1', packageId: 'joycode', version: VERSION })
  assert.equal(typeof plugin.providers.joycode['request.prepare'], 'function')
})

test('JoyCode signer sends the IDE caller headers and a failed model read keeps the account own last list', async () => {
  const host = createJoyCodeHostServices({ clock: () => 42, configuration: { signKey: 'fixture-public-protocol-key', ideVersion: '0.7.9' } })
  const draft = { url: endpoint('chat_completions'), method: 'POST', headers: {}, body: Buffer.from('{}') }
  const signed = host.signers['joycode-gateway'](draft, { credential: secret })
  assert.equal(signed.headers['x-joycode-caller'], 'IDE'); assert.equal(signed.headers['x-joycode-ide-version'], '0.7.9')
  const fallback = createJoyCodeHostServices({ clock: () => 42, configuration: { signKey: 'fixture' } })
  const signedDefault = fallback.signers['joycode-gateway'](draft, { credential: secret })
  assert.equal(signedDefault.headers['x-joycode-ide-version'], '0.7.0')
  const account = id => ({ packageId: 'joycode', providerId: 'joycode', accountId: id })
  const catalog = model => [{ chatApiModel: model, label: model, adapterType: 'openai', features: ['function_call'] }]
  let fail = false
  const context = (id, model) => ({
    accountRef: account(id), artifactDigest: 'a'.repeat(64), expectedRevision: 1, credentialRef: { id: 'credential-1', revision: 1 },
    signal: new AbortController().signal,
    transport: { async requestJson(plan) {
      if (fail) throw Object.assign(new Error('temporary outage'), { code: 'JOYCODE_UPSTREAM_REJECTED' })
      if (new URL(plan.url).searchParams.get('functionId') === 'joycode_modelList') return catalog(model)
      return { billingRates: [] }
    } },
  })
  const contextA = context('account-a', 'model-a'), contextB = context('account-b', 'model-b')
  const list = (ctx, method = 'models.list') => host.services.read.methods[method]({ accountRef: ctx.accountRef }, ctx)
  assert.deepEqual((await list(contextA)).map(row => row.upstreamId), ['model-a'])
  assert.deepEqual((await list(contextB)).map(row => row.upstreamId), ['model-b'])
  fail = true
  const keptA = await list(contextA, 'models.refresh')
  const keptB = await list(contextB, 'models.refresh')
  assert.deepEqual(keptA.map(row => row.upstreamId), ['model-a'])
  assert.deepEqual(keptA.map(row => row.accountRef.accountId), ['account-a'])
  assert.deepEqual(keptB.map(row => row.upstreamId), ['model-b'])
  assert.deepEqual(keptB.map(row => row.accountRef.accountId), ['account-b'])
  const contextC = context('account-c', 'model-c')
  await assert.rejects(list(contextC), { code: 'JOYCODE_UPSTREAM_REJECTED' })
  const rejected = { ...contextA, transport: { async requestJson() { throw Object.assign(new Error('expired'), { code: 'JOYCODE_AUTH_EXPIRED' }) } } }
  await assert.rejects(list(rejected), { code: 'JOYCODE_AUTH_EXPIRED' })
  const controller = new AbortController(); controller.abort()
  const cancelled = { ...contextA, signal: controller.signal, transport: { async requestJson() { throw Object.assign(new Error('cancelled'), { code: 'CANCELLED' }) } } }
  await assert.rejects(list(cancelled), { code: 'CANCELLED' })
})
