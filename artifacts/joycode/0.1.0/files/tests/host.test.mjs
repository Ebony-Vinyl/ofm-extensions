import test from 'node:test'
import assert from 'node:assert/strict'
import { createHmac } from 'node:crypto'
import { createJoyCodeHostServices } from '../host.mjs'
import { createPlugin } from '../main.mjs'
import { normalizeFraming, endpoint } from '../protocol.mjs'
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
  const plugin = await createPlugin({ contract: 'ofm-native-mechanism/1', packageId: 'joycode' })
  assert.equal(typeof plugin.providers.joycode['request.prepare'], 'function')
})
