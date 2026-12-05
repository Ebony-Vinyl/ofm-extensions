import { text, count, tokenCount, tokenText, costText, currenciesOf, sortRows } from './view.mjs'
const PACKAGE_ID = 'page-usage-tree', PAGE_ID = 'usage-tree'
const $ = id => document.getElementById(id), words = text(navigator.language || document.documentElement.lang)
const pending = new Map()
let port, sequence = 0, revision = 0, persistent = false, snapshot, generation = 0, refreshTimer, saveTimer, disposed = false, saveTail = Promise.resolve()
let preferences = { period: 'today', sort: 'tokens', currency: '', includeCache: true }
const expanded = new Set()
const collapsed = new Set()
let expandAll = false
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
function metrics(value) {
  return `${words.calls}: ${count(value.calls, words)} · ${words.errors}: ${count(value.errors, words)} · ${words.tokens}: ${tokenText(value, preferences.includeCache, words)} · ${words.cost}: ${costText(value, words)}`
}
function detail(name, value, key) {
  const node = element('details'), summary = element('summary', name)
  node.open = expandAll && !collapsed.has(key) || expanded.has(key)
  node.addEventListener('toggle', () => { if (node.open) { expanded.add(key); collapsed.delete(key) } else { expanded.delete(key); collapsed.add(key) } })
  node.append(summary, element('span', metrics(value), 'metrics'))
  return node
}
function modelTable(models, currencies) {
  const wrapper = element('div', undefined, 'table-scroll'), table = element('table'), head = element('thead'), header = element('tr'), body = element('tbody')
  for (const name of ['models', 'calls', 'errors', 'tokens', 'cost']) { const th = element('th', words[name]); th.scope = 'col'; header.append(th) }
  head.append(header)
  for (const row of sortRows(models, preferences, currencies)) {
    const tr = element('tr'), tokenCell = element('td', tokenText(row.totals, preferences.includeCache, words)), tokens = row.totals.tokens
    tokenCell.append(element('small', `${words.input}: ${count(tokens.input, words)} · ${words.output}: ${count(tokens.output, words)} · ${words.cacheRead}: ${count(tokens.cacheRead, words)} · ${words.cacheWrite}: ${count(tokens.cacheWrite, words)}`, 'muted'))
    tr.append(element('td', row.name), element('td', count(row.totals.calls, words)), element('td', count(row.totals.errors, words)), tokenCell, element('td', costText(row.totals, words))); body.append(tr)
  }
  table.append(head, body); wrapper.append(table); return wrapper
}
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
  const providers = sortRows(snapshot.providers, preferences, currencies)
  $('empty').hidden = providers.length > 0; $('empty').textContent = words.empty
  $('tree').replaceChildren(...providers.map(provider => {
    const group = detail(provider.name, provider.totals, provider.providerId)
    for (const account of sortRows(provider.accounts, preferences, currencies)) {
      const key = JSON.stringify([provider.providerId, account.accountRef]), branch = detail(account.label, account.totals, key)
      if (account.modelsIncomplete && account.models.length) branch.append(element('p', words.incomplete, 'muted'))
      if (account.models.length) branch.append(modelTable(account.models, currencies))
      else branch.append(element('p', account.modelsIncomplete ? words.incomplete : words.empty, 'muted'))
      group.append(branch)
    }
    return group
  }))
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
for (const [id, key] of [['title', 'title'], ['refresh', 'refresh'], ['period-label', 'range'], ['sort-label', 'sort'], ['currency-label', 'currency'], ['cache-label', 'cache'], ['expand-all', 'expand'], ['collapse-all', 'collapse']]) $(id).textContent = words[key]
$('models-label').textContent = `${words.provider} → ${words.account} → ${words.models}`
for (const id of ['period', 'sort']) for (const option of $(id).options) option.textContent = words[option.value]
for (const id of ['period', 'sort', 'currency', 'include-cache']) $(id).addEventListener('change', () => {
  const changedPeriod = preferences.period !== $('period').value
  preferences = { period: $('period').value, sort: $('sort').value, currency: $('currency').value, includeCache: $('include-cache').checked }
  if (changedPeriod) { snapshot = undefined; $('totals').replaceChildren(); $('tree').replaceChildren(); $('range').textContent = ''; $('empty').hidden = true; load() } else render()
  save()
})
$('refresh').addEventListener('click', load)
$('expand-all').addEventListener('click', () => { expandAll = true; collapsed.clear(); render() })
$('collapse-all').addEventListener('click', () => { expandAll = false; expanded.clear(); collapsed.clear(); render() })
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
