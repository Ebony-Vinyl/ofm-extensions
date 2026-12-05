export const AGENT_ID = 'reasonix-desktop'
export const NAME = 'Reasonix Desktop 1.x'
export const ACTIVATION = 'restart-required-new-conversation'
export const CREDENTIAL_NAME = 'OFM_REASONIX_DESKTOP_API_KEY'
export const TARGETS = [
  { id: 'config', location: '~/.reasonix/config.toml', format: 'toml' },
  { id: 'credentials', location: '~/.reasonix/.env', format: 'dotenv' },
]
export const MANAGED = [
  { target: 'config', path: ['providers'], match: { name: 'ofm-agent' } },
  { target: 'config', path: ['default_model'] },
  { target: 'config', path: ['desktop', 'provider_access'], member: 'ofm-agent' },
  { target: 'credentials', path: [CREDENTIAL_NAME] },
]
export function makeChanges(model, _catalog, baseUrl) {
  const entry = { name: 'ofm-agent', display_name: 'OFM', kind: 'openai', ...(baseUrl ? { base_url: baseUrl } : {}), models: [model.id], default: model.id, api_key_env: CREDENTIAL_NAME }
  if (model.context > 0) entry.context_window = model.context
  if (model.output > 0) entry.max_output_tokens = model.context > 0 ? Math.min(model.context, model.output) : model.output
  if (typeof model.images === 'boolean') entry.model_overrides = { [model.id]: { vision: model.images } }
  return [
    { target: 'config', op: 'upsert-named', path: ['providers'], key: 'name', name: 'ofm-agent', value: entry },
    { target: 'config', op: 'set', path: ['default_model'], value: 'ofm-agent/' + model.id },
    { target: 'config', op: 'append-if-present', path: ['desktop', 'provider_access'], value: 'ofm-agent' },
  ]
}
