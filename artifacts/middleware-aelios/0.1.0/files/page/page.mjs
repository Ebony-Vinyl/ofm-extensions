const form = document.querySelector('#settings'), status = document.querySelector('#status'), pending = new Map()
let port, revision = 0, sequence = 0
const booleans = ['recall', 'record', 'allowRemote'], numbers = ['requestTimeoutMs', 'recallBackoffMs', 'maxBytes']
function rpc(method, input = {}) {
  if (!port) return Promise.reject(new Error('Secure host connection unavailable.'))
  const id = String(++sequence)
  return new Promise((resolve, reject) => { const timer = setTimeout(() => { pending.delete(id); reject(new Error('Host request timed out.')) }, 30000); pending.set(id, { resolve, reject, timer }); port.postMessage({ id, method, input }) })
}
async function load() {
  const result = await rpc('settings.load'); revision = result.revision
  for (const [key, value] of Object.entries(result.options)) if (form.elements[key]) { if (booleans.includes(key)) form.elements[key].checked = value; else form.elements[key].value = key === 'routes' ? JSON.stringify(value, null, 2) : Array.isArray(value) ? value.join(', ') : value }
  document.querySelector('#origins').textContent = result.approvedOrigins.length ? 'Approved origins: ' + result.approvedOrigins.join(', ') : 'Approve your server origin in OFM before configuring a connection.'
  status.textContent = result.rebindRequired ? 'Saved endpoint needs a host rebind.' : `Connected to the host. API key ${result.keyConfigured ? 'is saved' : 'is not configured'}.`
  document.querySelector('#save').disabled = false; document.querySelector('#test').disabled = false
}
window.addEventListener('message', event => {
  if (event.source !== window.parent || event.data?.type !== 'ofm:page:connect' || event.ports.length !== 1 || port) return
  port = event.ports[0]; port.onmessage = event => { const value = event.data, request = pending.get(value?.id); if (!request) return; pending.delete(value.id); clearTimeout(request.timer); value.error ? request.reject(new Error('Host rejected the operation. Reload settings after a revision conflict.')) : request.resolve(value.result) }; port.start(); load().catch(error => { status.textContent = error.message })
})
form.addEventListener('submit', async event => {
  event.preventDefault()
  try {
    const options = {}; for (const key of ['serverUrl', 'identity']) options[key] = form.elements[key].value.trim()
    for (const key of booleans) options[key] = form.elements[key].checked
    for (const key of numbers) options[key] = Number(form.elements[key].value)
    options.agents = form.elements.agents.value.split(',').map(value => value.trim()).filter(Boolean); options.routes = JSON.parse(form.elements.routes.value || '[]')
    const result = await rpc('settings.save', { expectedRevision: revision, options, ...(form.elements.apiKey.value ? { apiKey: form.elements.apiKey.value } : {}), ...(form.elements.clearKey.checked ? { clearKey: true } : {}) }); revision = result.revision; form.elements.apiKey.value = ''; form.elements.clearKey.checked = false; status.textContent = result.rebindRequired ? 'Saved. Rebind the extension to use the new endpoint.' : 'Settings saved.'
  } catch { status.textContent = 'Could not save. Check routing JSON, approved origin and current revision; reload before retrying.' }
})
document.querySelector('#test').addEventListener('click', async () => { try { const result = await rpc('connection.test'); status.textContent = result.ok ? 'Saved connection verified; matching list loaded. No conversation was sent.' : 'Connection unavailable: ' + result.code; document.querySelector('#identities').textContent = result.ok ? result.identities.map(row => `${row.name} (${row.slug}): ${row.mainModels.join(', ')}`).join('\n') : '' } catch { status.textContent = 'Connection test failed.' } })
window.parent.postMessage({ type: 'ofm:page:ready', packageId: 'middleware-aelios', pageId: 'settings' }, '*')
