import { fail, object, text } from './guard.mjs'
export const PACKAGE_ID = 'page-feishu-sidebar', VERSION = '0.1.0'
export const PAGE = { id: 'feishu-sidebar', title: 'Feishu sidebar', entry: 'page/index.html', group: 'Utilities', order: 46, rpcMethods: ['link.create'], csp: { connectSrc: ["'none'"], scriptSrc: ["'self'"] } }
export function prepareRequest(_method, input) { object(input, ['address']); return { address: text(input.address, 2048) } }
export function buildLink(address) {
  text(address, 2048)
  const value = address.trim()
  // Reject ambiguous authority spellings before URL normalization. No auth or
  // navigation material is copied into a link another person may receive.
  if (!/^https?:\/\//i.test(value) || /[\s\\?#@]/.test(value) || /%(?:0[0-9a-f]|1[0-9a-f]|7f)/i.test(value)) fail('PAGE_INPUT_INVALID')
  let url
  try { url = new URL(value) } catch { fail('PAGE_INPUT_INVALID') }
  if (!url.hostname || !['http:', 'https:'].includes(url.protocol)) fail('PAGE_INPUT_INVALID')
  if (url.protocol === 'http:') {
    const authority = value.slice(value.indexOf('://') + 3).split('/')[0].toLowerCase()
    if (!/^(?:localhost|127\.0\.0\.1|\[::1\])(?::\d+)?$/.test(authority)) fail('PAGE_INPUT_INVALID')
  }
  const destination = url.href
  const link = new URL('https://applink.feishu.cn/client/web_url/open')
  link.searchParams.set('mode', 'appCenter'); link.searchParams.set('url', destination)
  return { address: destination, link: link.href }
}
