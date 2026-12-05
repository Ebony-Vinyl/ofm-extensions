import { $, mount } from './client.mjs'
let disposed = false, generation = 0
$('generate').addEventListener('click', async () => {
  const current = ++generation; $('link').value = ''; $('generate').disabled = true
  try {
    const value = await client.rpc('link.create', { address: $('address').value })
    if (!disposed && current === generation) { $('link').value = value.link; $('status').textContent = '链接已生成。选择文本并复制到你自己的飞书会话；地址不会被保存或请求。'; $('link').focus(); $('link').select() }
  } catch { if (!disposed && current === generation) $('status').textContent = '地址无效或宿主不可用。请使用不带凭据、查询参数和片段的 HTTPS 地址；本机可用 HTTP。' }
  finally { if (!disposed && current === generation) $('generate').disabled = false }
})
const client = mount('page-feishu-sidebar', 'feishu-sidebar', () => { $('generate').disabled = false; $('status').textContent = '安全通道已连接。生成只做本地字符串变换，不访问目的地址。' })
window.addEventListener('pagehide', () => { disposed = true; generation++; $('address').value = ''; $('link').value = '' }, { once: true })
