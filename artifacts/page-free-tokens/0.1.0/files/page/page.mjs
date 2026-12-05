import { mount, element, dateText } from './view.mjs'
const $ = id => document.getElementById(id)
const labels = { ready: '已配置可用', setup: '需要安装或登录', none: '暂无对应插件', unknown: '本机状态未知' }
mount({ packageId: 'page-free-tokens', pageId: 'free-tokens', method: 'deals.query', render(value) {
  $('source').textContent = '数据源：' + value.source.name + ' · ' + value.source.url + ' · ' + value.source.state + ' · 读取于 ' + dateText(value.source.fetchedAt)
  $('offers').replaceChildren(...Object.entries(labels).map(([key, label]) => {
    const section = element('section', undefined, 'tier'), rows = value.deals.filter(row => row.availability === key)
    section.append(element('h2', label + ' / ' + rows.length))
    for (const deal of rows) {
      const card = element('article', undefined, 'card'); card.append(element('small', deal.provider + ' / ' + deal.kind), element('h3', deal.title), element('p', deal.detail), element('p', '截止时间：' + dateText(deal.expiresAt)))
      const instruction = deal.action === 'install' ? '在 OFM 扩展市场查找并审查此包：' + deal.packageId : deal.action === 'login' ? '在 OFM 账号设置登录此包的账号：' + deal.packageId : deal.action === 'use' ? '本机已配置不等于仍有免费额度，请核对厂商条件。' : deal.action === 'unknown' ? '无法确认本机安装或登录状态，请先刷新宿主目录。' : '暂无匹配包；只提供来源信息，不执行安装或领取。'
      card.append(element('p', instruction, 'instruction'))
      if (deal.url) card.append(element('code', deal.url, 'source-link'))
      section.append(card)
    }
    if (!rows.length) section.append(element('p', value.source.state === 'unavailable' ? '数据源暂不可用。' : '本档暂无记录。', 'muted'))
    return section
  }))
} })
