const form = document.querySelector('#settings'), status = document.querySelector('#status'), pending = new Map()
let port, revision = 0, sequence = 0
function rpc(method, input = {}) {
  if (!port) return Promise.reject(new Error('Secure host connection unavailable.'))
  const id = String(++sequence)
  return new Promise((resolve, reject) => { const timer = setTimeout(() => { pending.delete(id); reject(new Error('Host request timed out.')) }, 30000); pending.set(id, { resolve, reject, timer }); port.postMessage({ id, method, input }) })
}
window.addEventListener('message', event => {
  if (event.source !== window.parent || event.data?.type !== 'ofm:page:connect' || event.ports.length !== 1 || port) return
  port = event.ports[0]; port.onmessage = event => { const value = event.data, request = pending.get(value?.id); if (!request) return; pending.delete(value.id); clearTimeout(request.timer); value.error ? request.reject(new Error('Host rejected the operation. Reload after a revision conflict.')) : request.resolve(value.result) }; port.start()
  rpc('settings.load').then(value => { revision = value.revision; for (const key of ['groupModels', 'standardOnly']) form.elements[key].checked = value.options[key]; document.querySelector('#save').disabled = false; status.textContent = 'Connected to the host. Options loaded.' }).catch(error => { status.textContent = error.message })
})
form.addEventListener('submit', async event => { event.preventDefault(); try { const result = await rpc('settings.save', { expectedRevision: revision, options: { groupModels: form.elements.groupModels.checked, standardOnly: form.elements.standardOnly.checked } }); revision = result.revision; status.textContent = 'Saved. Refresh the account model list to apply ordering.' } catch { status.textContent = 'Could not save. Reload the current settings revision before retrying.' } })
window.parent.postMessage({ type: 'ofm:page:ready', packageId: 'factory', pageId: 'settings' }, '*')
