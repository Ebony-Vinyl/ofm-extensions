export const upstream = { package: '@magpie-community/page-feishu-sidebar', version: '0.1.0', license: 'MIT' }
export const probe = { method: 'link.create', input: { address: 'http://127.0.0.1:3430' } }
export function ports() { return {} }
export function verify(assert, result) { assert.equal(new URL(result.link).hostname, 'applink.feishu.cn'); assert.equal(new URL(result.link).searchParams.get('mode'), 'appCenter'); assert.equal(new URL(result.link).searchParams.get('url'), 'http://127.0.0.1:3430/'); assert.equal(result.address, 'http://127.0.0.1:3430/') }
export function behaviorTests(test, assert, load, hostFor, rpc) {
  test('Feishu AppLink nests one normalized web address with no extra authority', async () => {
    const { buildLink } = await load('protocol.mjs')
    for (const address of ['https://example.test/ofm', 'http://localhost:3430', 'http://[::1]:3430']) {
      const result = buildLink(address), link = new URL(result.link)
      assert.equal(link.origin, 'https://applink.feishu.cn'); assert.equal(link.pathname, '/client/web_url/open'); assert.equal(link.searchParams.size, 2); assert.equal(link.searchParams.get('url'), new URL(address).href)
    }
  })
  test('link rejects sign-in material, query, fragments, remote HTTP and active schemes', async () => {
    const { buildLink } = await load('protocol.mjs')
    for (const address of ['http://example.test', 'https://user:pass@example.test', 'https://example.test?k=secret', 'https://example.test#secret', 'https://example.test?', 'javascript:alert(1)', '//example.test', 'https://a\\b', 'http://127.1', 'https://example.test/a b', 'https://example.test/%0a']) assert.throws(() => buildLink(address), /PAGE_INPUT_INVALID/)
  })
  test('the local generator neither persists nor invokes a host data reader', async () => {
    const host = await hostFor({ forbidden: { read() { assert.fail('must not read any Magpie/OFM data') } } })
    try { verify(assert, await rpc(host)); assert.equal((await load('protocol.mjs')).PAGE.rpcMethods.length, 1) }
    finally { await host.close() }
  })
}
