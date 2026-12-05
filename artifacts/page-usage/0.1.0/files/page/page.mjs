import { text, count, tokenCount, tokenText, costText, currenciesOf, sortRows } from './view.mjs'
const PACKAGE_ID = 'page-usage', PAGE_ID = 'usage'
const $ = id => document.getElementById(id), words = text(navigator.language || document.documentElement.lang)
const pending = new Map()
let port, sequence = 0, revision = 0, persistent = false, snapshot, generation = 0, refreshTimer, saveTimer, disposed = false, saveTail = Promise.resolve()
let preferences = { period: 'today', sort: 'tokens', currency: '', includeCache: true }
function rpc(method, input = {}) {
  if (!port || disposed) return Promise.reject(new Error('USAGE_DISCONNECTED'))
  const id = String(++sequence)
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => { pending.delete(id); reject(new Error('USAGE_TIMEOUT')) }, 15000)
    pending.set(id, { resolve, reject, timer })
    port.postMessage({ id, method, input })
  })
}
function element(tag, value, className) { const node = document.createElement(tag); if (value !== undefined) node.textContent = value; if (className) node.className = className; return node }
function totals() {
  const value = snapshot.totals, tokens = value.tokens
  const tiles = [
    [words.calls, count(value.calls, words), ''],
    [words.errors, count(value.errors, words), value.calls > 0 && value.errors != null ? `${words.errorRate}: ${new Intl.NumberFormat(undefined, { style: 'percent', maximumFractionDigits: 1 }).format(value.errors / value.calls)}` : ''],
    [words.tokens, tokenText(value, preferences.includeCache, words), `${words.input} ${count(tokens.input, words)} · ${words.output} ${count(tokens.output, words)} · ${words.cacheRead} ${count(tokens.cacheRead, words)} · ${words.cacheWrite} ${count(tokens.cacheWrite, words)}`],
    [words.cost, costText(value, words), '']
  ]
  $('totals').replaceChildren(...tiles.map(([name, value, detail]) => { const node = element('div', undefined, 'tile'); node.append(element('span', name), element('strong', value), element('small', detail)); return node }))
}
function render() {
  if (!snapshot) return
  const currencies = currenciesOf(snapshot), selected = preferences.currency
  $('currency').replaceChildren(element('option', words.all), ...currencies.map(currency => { const option = element('option', currency); option.value = currency; return option }))
  $('currency').firstChild.value = ''; $('currency').value = currencies.includes(selected) ? selected : ''
  $('currency').disabled = currencies.length < 2
  $('sort-note').textContent = preferences.sort === 'cost' && currencies.length > 1 && !currencies.includes(selected) ? words.costSort : ''
  const date = value => new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short', timeZone: snapshot.timeZone }).format(new Date(value))
  $('range').textContent = `${words.range}: ${date(snapshot.range.from)} – ${date(snapshot.range.to)} (${snapshot.timeZone}) · ${words.asOf}: ${date(snapshot.asOf)}`
  totals()
  const rows = sortRows(snapshot.models, preferences, currencies)
  $('empty').hidden = rows.length > 0; $('empty').textContent = words.empty; $('model-table').hidden = rows.length === 0
  $('models').replaceChildren(...rows.map(row => { const tr = element('tr'); tr.append(element('td', row.name), element('td', count(row.totals.calls, words)), element('td', count(row.totals.errors, words)), element('td', tokenText(row.totals, preferences.includeCache, words)), element('td', costText(row.totals, words))); return tr }))
}
function controls() { $('period').value = preferences.period; $('sort').value = preferences.sort; $('include-cache').checked = preferences.includeCache }
async function load() {
  const current = ++generation, period = preferences.period
  $('status').textContent = words.loading; $('refresh').disabled = true
  try {
    const result = await rpc('usage.query', { period })
    if (current !== generation || disposed) return
    snapshot = result; render(); $('status').textContent = `${words.updated}: ${new Date(result.asOf).toISOString()}`
  } catch { if (current === generation && !disposed) $('status').textContent = snapshot ? words.stale : words.failed }
  finally { if (current === generation && !disposed) $('refresh').disabled = false }
}
function save() {
  clearTimeout(saveTimer)
  if (!persistent) { $('preference-status').textContent = words.unsaved; return }
  saveTimer = setTimeout(() => {
    const desired = { ...preferences }
    saveTail = saveTail.then(async () => {
      if (disposed) return
      try { const result = await rpc('preferences.save', { expectedRevision: revision, preferences: desired }); revision = result.revision; $('preference-status').textContent = words.saved }
      catch { persistent = false; $('preference-status').textContent = words.conflict }
    })
  }, 400)
}
for (const [id, key] of [['title', 'title'], ['refresh', 'refresh'], ['period-label', 'range'], ['sort-label', 'sort'], ['currency-label', 'currency'], ['cache-label', 'cache'], ['models-label', 'models'], ['head-model', 'models'], ['head-calls', 'calls'], ['head-errors', 'errors'], ['head-tokens', 'tokens'], ['head-cost', 'cost']]) $(id).textContent = words[key]
for (const id of ['period', 'sort']) for (const option of $(id).options) option.textContent = words[option.value]
for (const id of ['period', 'sort', 'currency', 'include-cache']) $(id).addEventListener('change', () => {
  const changedPeriod = preferences.period !== $('period').value
  preferences = { period: $('period').value, sort: $('sort').value, currency: $('currency').value, includeCache: $('include-cache').checked }
  if (changedPeriod) { snapshot = undefined; $('totals').replaceChildren(); $('models').replaceChildren(); $('model-table').hidden = true; $('range').textContent = ''; $('empty').hidden = true; load() } else render()
  save()
})
$('refresh').addEventListener('click', load)
window.addEventListener('message', event => {
  if (event.source !== window.parent || event.data?.type !== 'ofm:page:connect' || event.ports.length !== 1 || port || disposed) return
  port = event.ports[0]
  port.onmessage = event => { const message = event.data, request = pending.get(message?.id); if (!request) return; pending.delete(message.id); clearTimeout(request.timer); message.error ? request.reject(new Error('USAGE_HOST_REJECTED')) : request.resolve(message.result) }
  port.start()
  ;(async () => {
    try { const result = await rpc('preferences.load'); preferences = result.preferences; revision = result.revision; persistent = result.persistent; controls() }
    catch { $('preference-status').textContent = words.unsaved }
    await load()
    if (!disposed) refreshTimer = setInterval(() => { if (!document.hidden) load() }, 60000)
  })()
})
document.addEventListener('visibilitychange', () => { if (!document.hidden && port && !disposed) load() })
window.addEventListener('pagehide', () => { disposed = true; generation++; clearInterval(refreshTimer); clearTimeout(saveTimer); for (const request of pending.values()) { clearTimeout(request.timer); request.reject(new Error('USAGE_CLOSED')) }; pending.clear(); port?.close() }, { once: true })
window.parent.postMessage({ type: 'ofm:page:ready', packageId: PACKAGE_ID, pageId: PAGE_ID }, '*')
