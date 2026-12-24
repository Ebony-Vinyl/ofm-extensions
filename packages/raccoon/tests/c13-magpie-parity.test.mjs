import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import { BAN_RISK_NOTICE, provider } from '../descriptors.mjs'
import { RaccoonError, prepareChat, unwrap } from '../protocol.mjs'
import { createRaccoonHostServices } from '../host.mjs'

const now = Date.parse('2026-12-24T00:00:00.000Z')
const jwt = claims => `e30.${Buffer.from(JSON.stringify(claims)).toString('base64url')}.signature`
const freeRef = { packageId: 'raccoon', providerId: 'raccoon', accountId: 'free-account' }
const paidRef = { packageId: 'raccoon', providerId: 'raccoon', accountId: 'paid-account' }

function memoryState() {
  let revision = 0, value = null
  const clone = item => item === null ? null : structuredClone(item)
  return {
    async read(key) { assert.equal(key, 'raccoon-v1'); return { revision, value: clone(value) } },
    async compareAndSwap(key, expected, next) { assert.equal(key, 'raccoon-v1'); if (expected !== revision) throw Object.assign(new Error('conflict'), { code: 'HOST_STATE_REVISION_CONFLICT' }); revision++; value = clone(next); return { revision, value: clone(value) } },
    withActionLease(_key, handler) { return handler({ signal: undefined }) },
  }
}
function makeHost({ authPorts = {}, requestJson } = {}) {
  const calls = [], state = memoryState()
  const services = createRaccoonHostServices({ clock: () => now, random: length => new Uint8Array(length).fill(1), hash: value => createHash('sha256').update(value).digest('hex'), state, authPorts })
  const context = (accountRef, extra = {}) => ({ packageId: 'raccoon', providerId: 'raccoon', artifactDigest: 'a'.repeat(64), accountRef, expectedRevision: 1, credentialRef: { id: 'credential-1', revision: 1 }, requestId: 'c13-request', signal: undefined, state,
    transport: { async requestJson(plan, options) { calls.push({ plan, options }); return requestJson ? requestJson(plan, accountRef) : { code: 0, data: {} } } }, ...extra })
  return { services, calls, context }
}

test('Raccoon declares the ban risk before the first sign-in (magpie raccoon 0.1.45)', () => {
  assert.equal(provider.extensions.banRisk, true)
  assert.match(BAN_RISK_NOTICE, /200109/)
  assert.match(BAN_RISK_NOTICE, /200114/)
  const manifest = JSON.parse(fs.readFileSync(new URL('../ofm-plugin.json', import.meta.url), 'utf8'))
  assert.match(manifest.description, /risk|风控|封禁/i)
  assert.equal(manifest.version, '0.1.1')
})

test('a 200114 refusal names Raccoon\'s own code and words, and is not a restriction (magpie raccoon 0.1.44)', () => {
  assert.throws(() => unwrap({ code: 200114, msg: '当前请求无权访问模型服务' }), error => error instanceof RaccoonError && error.code === 'RACCOON_MODEL_SERVICE_REFUSED' && error.status === 403 && error.message.includes('200114') && error.message.includes('当前请求无权访问模型服务'))
  // 200109 stays the account restriction it was
  assert.throws(() => unwrap({ code: 200109, msg: '检测到异常调用' }), { code: 'RACCOON_ACCOUNT_RESTRICTED' })
})

test('a model list refused with 200114 surfaces the vendor code and words through the host', async () => {
  const host = makeHost({ requestJson: () => ({ code: 200114, msg: '当前请求无权访问模型服务' }) })
  await assert.rejects(host.services.services.read.methods['models.list']({ accountRef: freeRef }, host.context(freeRef)), { code: 'RACCOON_MODEL_SERVICE_REFUSED' })
})

test('a tool whose parameters name no type goes out as an object schema (magpie raccoon 0.1.37)', () => {
  const credentialRef = { id: 'credential-1', revision: 1 }
  const input = { requestId: 'c13-request', kind: 'chat', accountRef: freeRef, modelId: 'sn-kimi-k3-1-pro', sessionId: 'c13-session', extensions: { ofmCredentialRef: credentialRef }, input: { messages: [{ role: 'user', content: 'hi' }], tools: [{ type: 'function', function: { name: 'list_agents', parameters: {} } }, { type: 'function', function: { name: 'typed', parameters: { type: 'string' } } }, { type: 'function', function: { name: 'no-parameters' } }, { type: 'function', function: { name: 'nested', parameters: { properties: { a: {} } } } }] } }
  const prepared = prepareChat(input, { accountRef: freeRef, signal: undefined })
  const tools = prepared.body.tools
  assert.deepEqual(tools[0].function.parameters, { type: 'object', properties: {} })
  assert.deepEqual(tools[1].function.parameters, { type: 'string' })
  assert.equal(Object.hasOwn(tools[2].function, 'parameters'), false)
  // the root gets its type and properties; nothing below the root is touched
  assert.deepEqual(tools[3].function.parameters, { type: 'object', properties: { a: {} } })
})

test('a refresh handing the same token back is not a renewal (magpie raccoon 0.1.41)', async () => {
  const token = jwt({ sid: '0xabc', exp: Math.floor(now / 1000) + 3600 })
  const bootstraps = []
  const host = makeHost({ authPorts: { async bootstrapJson(request) { bootstraps.push(request); return { code: 0, data: { access_token: token, refresh_token: token } } } } })
  const credential = { secrets: { accessToken: token, refreshToken: token, raccoonSource: 'browser', raccoonSubject: '2748' }, expiresAt: Math.floor(now / 1000) * 1000 + 3600000 }
  const result = await host.services.adapter.refresh({ accountRef: freeRef, credential })
  assert.equal(result, credential)
  assert.equal(bootstraps.length, 1)
  assert.equal(bootstraps[0].endpointId, 'raccoon.auth.refresh')
})

test('each account reads its own catalog, and paid/free spellings collapse once both are read (magpie raccoon 0.1.39/0.1.40)', async () => {
  const catalogs = {
    'free-account': { code: 0, data: { categories: [{ models: [{ name: 'sn-kimi-k3-1-pro' }] }] } },
    'paid-account': { code: 0, data: { categories: [{ models: [{ name: 'sn-kimi-k3-1-pro-p' }, { name: 'sn-qwen4-max-p' }] }] } },
  }
  const host = makeHost({ requestJson: (_plan, accountRef) => catalogs[accountRef.accountId] })
  const read = accountRef => host.services.services.read.methods['models.list']({ accountRef }, host.context(accountRef))
  // one kind alone keeps the vendor's ids exactly as listed
  const free = await read(freeRef)
  assert.deepEqual(free.map(m => m.id), ['sn-kimi-k3-1-pro'])
  const paidFirst = await read(paidRef)
  assert.deepEqual(paidFirst.map(m => m.id), ['sn-kimi-k3-1-pro', 'sn-qwen4-max'])
  // the free account's catalog is its own and was read with its own account key
  assert.equal(free[0].accountRef.accountId, 'free-account')
  assert.equal(paidFirst[0].accountRef.accountId, 'paid-account')
  assert.equal(paidFirst[0].extensions.raccoon.former, 'sn-kimi-k3-1-pro-p')
  assert.equal(paidFirst[1].extensions.raccoon.former, 'sn-qwen4-max-p')
  // once both kinds are known, the free account's cached list reads bare too
  const again = await read(freeRef)
  assert.deepEqual(again.map(m => m.id), ['sn-kimi-k3-1-pro'])
})
