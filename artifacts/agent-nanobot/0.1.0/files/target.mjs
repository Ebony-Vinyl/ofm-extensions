export const AGENT_ID = 'nanobot'
export const NAME = 'Nanobot'
export const ACTIVATION = 'restart-required-new-session'
export const CREDENTIAL_NAME = 'providers.ofm.apiKey'
export const TARGETS = [{ id: 'config', location: '~/.nanobot/config.json', format: 'json' }]
export const MANAGED = [
  { target: 'config', path: ['providers', 'ofm'] },
  { target: 'config', path: ['modelPresets', 'ofm'] },
  { target: 'config', path: ['agents', 'defaults', 'modelPreset'] },
]
export function makeChanges(model, _catalog, baseUrl) {
  const provider = { ...(baseUrl ? { apiBase: baseUrl } : {}), api: { supportedApis: ['chat_completions'], preferredApi: 'chat_completions' } }
  const preset = { provider: 'ofm', model: model.id.startsWith('ofm/') ? 'ofm/' + model.id : model.id }
  if (model.context > 0) preset.contextWindowTokens = model.context
  if (model.output > 0) preset.maxTokens = model.context > 0 ? Math.min(model.context, model.output) : model.output
  return [
    { target: 'config', op: 'set', path: ['providers', 'ofm'], value: provider },
    { target: 'config', op: 'set', path: ['modelPresets', 'ofm'], value: preset },
    { target: 'config', op: 'set', path: ['agents', 'defaults', 'modelPreset'], value: 'ofm' },
  ]
}
