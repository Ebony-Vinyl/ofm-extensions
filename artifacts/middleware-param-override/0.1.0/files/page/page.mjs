const form = document.querySelector('#settings'), status = document.querySelector('#status'), pending = new Map()
let port, revision = 0, sequence = 0
function rpc(method, input = {}) {
  if (!port) return Promise.reject(new Error('Secure host connection unavailable.'))
  const id = String(++sequence)
  return new Promise((resolve, reject) => { const timer = setTimeout(() => { pending.delete(id); reject(new Error('Host request timed out.')) }, 30000); pending.set(id, { resolve, reject, timer }); port.postMessage({ id, method, input }) })
}
async function load() { const value = await rpc('settings.load'); revision = value.revision; form.elements.options.value = JSON.stringify(value.options, null, 2); for (const id of ['save', 'reload', 'preview']) document.querySelector('#' + id).disabled = false; status.textContent = 'Saved settings loaded. Changes apply to new requests.' }
window.addEventListener('message', event => {
  if (event.source !== window.parent || event.data?.type !== 'ofm:page:connect' || event.ports.length !== 1 || port) return
  port = event.ports[0]; port.onmessage = event => { const value = event.data, request = pending.get(value?.id); if (!request) return; pending.delete(value.id); clearTimeout(request.timer); value.error ? request.reject(new Error('Host rejected the operation. Check the JSON or reload after a revision conflict.')) : request.resolve(value.result) }; port.start()
  load().catch(error => { status.textContent = error.message })
})
form.addEventListener('submit', async event => { event.preventDefault(); try { const options = JSON.parse(form.elements.options.value); await rpc('settings.validate', { options }); const result = await rpc('settings.save', { expectedRevision: revision, options }); revision = result.revision; status.textContent = 'Saved. New requests use these rules.' } catch (error) { status.textContent = error.message } })
document.querySelector('#reload').addEventListener('click', () => load().catch(error => { status.textContent = error.message }))
document.querySelector('#preview').addEventListener('click', async () => { try { const value = await rpc('settings.preview', { body: JSON.parse(document.querySelector('#sample').value), protocol: 'chat' }); document.querySelector('#result').textContent = JSON.stringify(value, null, 2); status.textContent = 'Preview complete. No upstream request was sent.' } catch (error) { status.textContent = error.message } })
window.parent.postMessage({ type: 'ofm:page:ready', packageId: 'middleware-param-override', pageId: 'settings' }, '*')
