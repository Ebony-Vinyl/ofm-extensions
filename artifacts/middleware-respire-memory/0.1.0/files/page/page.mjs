const form = document.querySelector('#settings'), status = document.querySelector('#status'), pending = new Map()
let port, revision = 0, sequence = 0
const booleans = ['recall', 'capture', 'archive', 'readOnly', 'remember', 'allowRemote', 'showMemoryStatus'], numbers = ['requestTimeoutMs', 'maxBytes', 'limit', 'generationTimeoutMs'], strings = ['runtimeUrl', 'project', 'generationBaseUrl', 'generationModel']
function rpc(method, input = {}) {
  if (!port) return Promise.reject(new Error('Secure host connection unavailable.'))
  const id = String(++sequence)
  return new Promise((resolve, reject) => { const timer = setTimeout(() => { pending.delete(id); reject(new Error('Host request timed out.')) }, 30000); pending.set(id, { resolve, reject, timer }); port.postMessage({ id, method, input }) })
}
async function load() {
  const result = await rpc('settings.load'); revision = result.revision
  for (const key of strings.concat(numbers)) form.elements[key].value = result.options[key]
  for (const key of booleans) form.elements[key].checked = result.options[key]
  document.querySelector('#origins').textContent = 'Approved origins: ' + result.approvedOrigins.join(', ')
  document.querySelector('#receipts').textContent = result.receipts.map(row => `${new Date(row.at).toISOString()}: ${row.status}${row.records?.length ? ' (' + row.records.length + ' records)' : ''}`).join('\n')
  status.textContent = result.rebindRequired ? 'Saved endpoint needs a host rebind.' : `Connected to the host. Generation key ${result.keyConfigured ? 'is saved' : 'is not configured'}. Read-only ${result.options.readOnly ? 'is on' : 'is off'}.`
  for (const key of ['save', 'test', 'clear']) document.querySelector('#' + key).disabled = false
}
window.addEventListener('message', event => {
  if (event.source !== window.parent || event.data?.type !== 'ofm:page:connect' || event.ports.length !== 1 || port) return
  port = event.ports[0]; port.onmessage = event => { const value = event.data, request = pending.get(value?.id); if (!request) return; pending.delete(value.id); clearTimeout(request.timer); value.error ? request.reject(new Error('Host rejected the operation. Reload after a revision conflict.')) : request.resolve(value.result) }; port.start(); load().catch(error => { status.textContent = error.message })
})
form.addEventListener('submit', async event => {
  event.preventDefault()
  try {
    const options = {}; for (const key of strings) options[key] = form.elements[key].value.trim(); for (const key of booleans) options[key] = form.elements[key].checked; for (const key of numbers) options[key] = Number(form.elements[key].value)
    const result = await rpc('settings.save', { expectedRevision: revision, options, ...(form.elements.generationKey.value ? { generationKey: form.elements.generationKey.value } : {}), ...(form.elements.clearKey.checked ? { clearKey: true } : {}) }); revision = result.revision; form.elements.generationKey.value = ''; form.elements.clearKey.checked = false; status.textContent = result.rebindRequired ? 'Saved. Rebind the extension to use changed endpoints.' : 'Settings saved.'
  } catch { status.textContent = 'Could not save. Check approved origins, options and the current settings revision.' }
})
document.querySelector('#test').addEventListener('click', async () => { try { const result = await rpc('connection.test'); status.textContent = result.ok ? `Saved Runtime verified (${result.account}). Generation service has not been called.` : 'Runtime unavailable: ' + result.code } catch { status.textContent = 'Runtime test failed.' } })
document.querySelector('#clear').addEventListener('click', async () => { try { await rpc('cache.clear'); status.textContent = 'Recalled context cache cleared. Write receipts and update backups were retained.' } catch { status.textContent = 'Could not clear context cache.' } })
window.parent.postMessage({ type: 'ofm:page:ready', packageId: 'middleware-respire-memory', pageId: 'settings' }, '*')
