import { createRpcClient, platformOf, usageText } from './view.mjs'
const $ = id => document.getElementById(id), client = createRpcClient()
let revision = 0, disposed = false
function platform() {
  $('platform-note').textContent = platformOf($('platform').value)
  $('install-note').textContent = $('platform').value === 'windows'
    ? '解压后运行 BlueDaFeiYu.exe；安装脚本仅由你自行审查后运行。'
    : '解压后将 App 拖入「应用程序」；首次打开前核对来源与签名。'
}
async function initialize() {
  try {
    const guide = await client.rpc('guide.read')
    if (disposed) return
    $('release-url').value = guide.releaseUrl
    $('usage').textContent = usageText(guide.usage)
    $('warnings').replaceChildren(...guide.warnings.map(value => { const li = document.createElement('li'); li.textContent = value; return li }))
    const saved = await client.rpc('preferences.load')
    if (disposed) return
    revision = saved.revision; $('platform').value = saved.preferences.platform; $('acknowledged').checked = saved.preferences.acknowledged
    platform(); $('platform').disabled = false; $('acknowledged').disabled = false; $('save').disabled = false
    $('status').textContent = '指南已载入 · 不会连接外部网站或本机桌宠。'
  } catch { if (!disposed) $('status').textContent = '宿主数据不可用；静态安全说明仍可阅读。偏好未保存。' }
}
$('platform').addEventListener('change', platform)
$('release-url').addEventListener('click', () => $('release-url').select())
$('save').addEventListener('click', async () => {
  $('save').disabled = true
  const preferences = { platform: $('platform').value, acknowledged: $('acknowledged').checked }
  try {
    const saved = await client.rpc('preferences.save', { expectedRevision: revision, preferences })
    if (disposed) return
    revision = saved.revision; $('save-status').textContent = '阅读偏好已保存。'
  } catch { if (!disposed) $('save-status').textContent = '保存失败或版本冲突，请重新打开页面后重试。' }
  finally { if (!disposed) $('save').disabled = false }
})
window.addEventListener('message', event => {
  if (event.source !== window.parent || event.data?.type !== 'ofm:page:connect' || event.ports.length !== 1 || disposed) return
  if (client.connect(event.ports[0])) initialize()
})
window.addEventListener('pagehide', () => { disposed = true; client.close() }, { once: true })
window.parent.postMessage({ type: 'ofm:page:ready', packageId: 'page-dafeiyu', pageId: 'dafeiyu' }, '*')
