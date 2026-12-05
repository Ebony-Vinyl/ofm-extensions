export const PACKAGE_ID = 'page-dafeiyu'
export const VERSION = '0.1.0'
export const PAGE = {
  id: 'dafeiyu', title: 'DaFeiYu 使用指南', entry: 'page/index.html',
  rpcMethods: ['guide.read', 'preferences.load', 'preferences.save'],
  csp: { connectSrc: ["'none'"], scriptSrc: ["'self'"] }
}
export const DEFAULTS = { platform: 'windows', acknowledged: false }
export const fail = code => { throw new Error(code) }
export const record = value => value !== null && typeof value === 'object' && !Array.isArray(value)
export function keysOf(value, allowed) {
  if (!record(value) || Object.keys(value).some(key => !allowed.includes(key))) fail('DAFEIYU_INPUT_INVALID')
}
export function preferencesOf(value) {
  keysOf(value, ['platform', 'acknowledged'])
  const next = { ...DEFAULTS, ...value }
  if (!['windows', 'macos-arm64'].includes(next.platform) || typeof next.acknowledged !== 'boolean') fail('DAFEIYU_INPUT_INVALID')
  return next
}
export function prepareRequest(method, input = {}, context = {}) {
  if (context.owner !== true) fail('DAFEIYU_SCOPE_DENIED')
  if (record(input) && Object.hasOwn(input, 'accountRef')) {
    const ref = input.accountRef, expected = context.accountRef
    if (!record(ref) || !record(expected) || ['packageId', 'providerId', 'accountId'].some(key => ref[key] !== expected[key])) fail('DAFEIYU_ACCOUNT_SCOPE_DENIED')
  }
  if (!PAGE.rpcMethods.includes(method)) fail('DAFEIYU_METHOD_DENIED')
  if (method === 'preferences.save') {
    keysOf(input, ['expectedRevision', 'preferences'])
    if (!Number.isSafeInteger(input.expectedRevision) || input.expectedRevision < 0) fail('DAFEIYU_INPUT_INVALID')
    return { pageId: PAGE.id, method, input: { expectedRevision: input.expectedRevision, preferences: preferencesOf(input.preferences) } }
  }
  keysOf(input, [])
  return { pageId: PAGE.id, method, input: {} }
}
export function guideOf() {
  return {
    upstream: { package: 'magpie-dafeiyu', version: '0.1.5', license: 'MIT' },
    releaseUrl: 'https://github.com/wolfvoid/magpie-DaFeiYu/releases/tag/v0.1.5',
    autoInstall: false, ofmCompatibility: 'unverified', usage: { state: 'unknown', used: null },
    warnings: [
      '本包只是指南，不安装、下载或启动桌宠。',
      '独立桌宠面向 Magpie 本机接口；OFM 兼容性未核实，不提供凭据或连接配置。',
      'Windows 版本未签名；macOS 使用 ad-hoc 签名、未公证。请先核对发布来源，不要关闭系统安全防护。',
      '上游角色与动画来自 PC2005-cloud/dsh-pet，仅限非商用。本包不包含这些素材。'
    ],
    artworkSource: 'https://github.com/PC2005-cloud/dsh-pet'
  }
}

// Internal finite RPC envelope: buffer until a valid terminal event, so a failed
// operation never emits a successful result/finish. This is not an HTTP stream.
export async function* responseEvents(source, { signal } = {}) {
  let result, seen = false, terminal = false, errorCode
  for await (let event of source) {
    if (signal?.aborted) fail('CANCELLED')
    if (terminal) fail('DAFEIYU_RESPONSE_INVALID')
    try {
      if (ArrayBuffer.isView(event)) event = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(event))
      else if (typeof event === 'string') event = JSON.parse(event)
    } catch { fail('DAFEIYU_RESPONSE_INVALID') }
    if (!record(event)) fail('DAFEIYU_RESPONSE_INVALID')
    if (event.type === 'result') {
      if (seen || !record(event.value)) fail('DAFEIYU_RESPONSE_INVALID')
      result = event.value; seen = true
    } else if (event.type === 'error') {
      terminal = true
      errorCode = /^DAFEIYU_[A-Z_]+$/.test(event.code) || event.code === 'CANCELLED' ? event.code : 'DAFEIYU_READ_FAILED'
    } else if (event.type === 'finish' && seen) terminal = true
    else fail('DAFEIYU_RESPONSE_INVALID')
  }
  if (signal?.aborted) fail('CANCELLED')
  if (!terminal) fail('DAFEIYU_RESPONSE_INVALID')
  if (errorCode) { yield { type: 'error', code: errorCode }; return }
  yield { type: 'result', value: result }
  yield { type: 'finish' }
}
