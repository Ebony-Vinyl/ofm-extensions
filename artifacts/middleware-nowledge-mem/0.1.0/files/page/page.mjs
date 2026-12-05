const form = document.querySelector('#settings'), status = document.querySelector('#status'), pending = new Map()
let port, revision = 0, nextId = 0
const booleans = ['recall', 'contextBundle', 'capture', 'captureTools', 'recallRemote', 'captureRemote'], numbers = ['maxMemories', 'maxBytes', 'requestTimeoutMs', 'recallBackoffMs']
function rpc(method, input = {}) {
  if (!port) return Promise.reject(new Error('The secure host connection is unavailable.'))
  const id = String(++nextId)
  return new Promise((resolve, reject) => { const timer = setTimeout(() => { pending.delete(id); reject(new Error('The host request timed out.')) }, 30000); pending.set(id, { resolve, reject, timer }); port.postMessage({ id, method, input }) })
}
async function load() {
  const result = await rpc('settings.load'); revision = result.revision
  for (const [key, value] of Object.entries(result.options)) if (form.elements[key]) { if (booleans.includes(key)) form.elements[key].checked = value; else form.elements[key].value = Array.isArray(value) ? value.join(', ') : value }
  status.textContent = result.rebindRequired ? 'Settings saved; OFM must rebind this extension before connection.' : `Connected to the host. API key ${result.keyConfigured ? 'is saved' : 'is not configured'}. Recall and saving can be enabled separately.`
  document.querySelector('#save').disabled = false; document.querySelector('#test').disabled = false
}
window.addEventListener('message', event => {
  if (event.source !== window.parent || event.data?.type !== 'ofm:page:connect' || event.ports.length !== 1 || port) return
  port = event.ports[0]; port.onmessage = event => { const value = event.data, request = pending.get(value?.id); if (!request) return; pending.delete(value.id); clearTimeout(request.timer); value.error ? request.reject(new Error('The host rejected the operation.')) : request.resolve(value.result) }; port.start(); load().catch(error => { status.textContent = error.message })
})
form.addEventListener('submit', async event => {
  event.preventDefault(); const options = {}
  for (const field of ['serverUrl', 'spaceId', 'agentId', 'hostAgentId', 'captureFilter']) options[field] = form.elements[field].value
  for (const field of booleans) options[field] = form.elements[field].checked
  for (const field of numbers) options[field] = Number(form.elements[field].value)
  options.skipAgents = form.elements.skipAgents.value.split(',').map(value => value.trim()).filter(Boolean)
  const input = { expectedRevision: revision, options, ...(form.elements.apiKey.value ? { apiKey: form.elements.apiKey.value } : {}), ...(form.elements.clearKey.checked ? { clearKey: true } : {}) }
  try { const result = await rpc('settings.save', input); revision = result.revision; form.elements.apiKey.value = ''; form.elements.clearKey.checked = false; status.textContent = result.rebindRequired ? 'Saved. OFM must rebind the extension to the new endpoint.' : 'Settings saved.' } catch (error) { status.textContent = error.message }
})
document.querySelector('#test').addEventListener('click', async () => { try { const result = await rpc('connection.test'); status.textContent = result.ok ? `Connection verified in ${result.durationMs} ms.` : `Connection failed: ${result.code}` } catch (error) { status.textContent = error.message } })
window.parent.postMessage({ type: 'ofm:page:ready', packageId: 'middleware-nowledge-mem', pageId: 'settings' }, '*')
