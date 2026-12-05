export const AGENT_ID = 'pig'
export const NAME = 'PiG'
export const ACTIVATION = 'new-session'
export const CREDENTIAL_NAME = 'providers.ofm.apiKey'
export const TARGETS = [
  { id: 'catalog', location: '~/.pig/agent/models.json', format: 'json' },
  { id: 'startup', location: '~/.pig/agent/settings.json', format: 'json' },
]
export const MANAGED = [
  { target: 'catalog', path: ['providers', 'ofm'] },
  { target: 'startup', path: ['defaultProvider'] },
  { target: 'startup', path: ['defaultModel'] },
]
function catalogEntry(model) {
  const efforts = model.efforts ?? []
  const entry = { id: model.id, name: model.name ?? model.id, input: model.images === true ? ['text', 'image'] : ['text'], reasoning: efforts.length > 0 }
  if (model.context > 0) entry.contextWindow = model.context
  if (model.output > 0) entry.maxTokens = model.context > 0 ? Math.min(model.context, model.output) : model.output
  if (efforts.length) entry.thinkingLevelMap = Object.fromEntries(['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'].map(level => {
    const effort = level === 'off' ? 'none' : level
    return [level, efforts.includes(effort) ? effort : null]
  }))
  return entry
}
export function makeChanges(model, catalog, baseUrl) {
  const provider = { name: 'OFM', ...(baseUrl ? { baseUrl } : {}), api: 'openai-responses', models: catalog.map(catalogEntry) }
  return [
    { target: 'catalog', op: 'set', path: ['providers', 'ofm'], value: provider },
    { target: 'startup', op: 'set', path: ['defaultProvider'], value: 'ofm' },
    { target: 'startup', op: 'set', path: ['defaultModel'], value: model.id },
  ]
}
