import { mount, element, countText, dateText, metrics, table } from './view.mjs'
const $ = id => document.getElementById(id)
mount({ packageId: 'page-model-quota', pageId: 'model-quota', method: 'quota.query', render(value) {
  metrics($('metrics'), [['总剩余 Token 估算', countText(value.totalTokens), '不是厂商承诺额度'], ['已知池小计', countText(value.knownTokens), '未知池不按零计入总额'], ['覆盖状态', value.state], ['计入额度池', String(value.pools.length)]])
  table($('models'), ['模型（仅归并明确的容量后缀）', '剩余 Token 估算', '来源池'], value.models.map(row => [row.id, countText(row.estimatedTokens), row.poolIds.join(' / ')]))
  $('pools').replaceChildren(...value.pools.map(pool => {
    const card = element('article', undefined, 'card'); card.append(element('small', pool.providerId + ' / ' + pool.accountKey), element('h3', pool.label), element('strong', countText(pool.estimatedTokens) + ' tokens · 估算'), element('p', '剩余 ' + countText(pool.remainingPercent) + '% / ' + pool.confidence + ' / ' + pool.reason), element('small', '重置时间 ' + dateText(pool.resetsAt)))
    if (pool.state === 'unknown') card.append(element('p', '没有足够的受控历史，无法估算。', 'warning'))
    return card
  }))
  if (!value.pools.length) $('pools').append(element('p', '宿主未提供额度池。没有历史不等于没有额度。', 'muted'))
} })
