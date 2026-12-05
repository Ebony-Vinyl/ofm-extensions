export const VERSION = '0.1.0'
export const API = 'https://api2.cursor.sh'
export const CLIENT_VERSION = '2026.09.23-86fc751'
export function fail(code) { throw Object.assign(new Error(code), { code }) }
const method = (id, label, kind, properties = {}, required = []) => ({ id, label, kind, resumable: false, expiresInMs: 600000, inputSchema: { type: 'object', properties, required, additionalProperties: false } })
export const descriptor = { id: 'cursor', name: 'Cursor', plans: ['Pro', 'Pro+', 'Ultra', 'Teams', 'Enterprise'], operationKinds: ['chat'], authMethods: [method('browser', 'Cursor browser sign-in', 'browser'), method('api-key', 'Cursor API key', 'api-key', { apiKey: { type: 'string' } }, ['apiKey']), method('selected-import', 'Import an explicitly selected Cursor sign-in', 'manual', { selection: { type: 'string' } }, ['selection']), method('token', 'Import a supplied Cursor access token', 'manual', { accessToken: { type: 'string' }, teamId: { type: 'integer' } }, ['accessToken'])], actions: [], evidence: { version: '0.2.51', source: 'npm:@magpie-community/opencode-cursor-auth@0.2.51', verifiedAt: null }, extensions: { protocol: 'Cursor Connect AgentService', credentialImport: 'explicit-selection-only' } }
export const jsonKey = value => JSON.stringify(value, (_key, item) => item && typeof item === 'object' && !Array.isArray(item) ? Object.fromEntries(Object.keys(item).sort().map(key => [key, item[key]])) : item)
const valuesOf = variant => Object.fromEntries((variant?.parameterValues ?? []).map(item => [String(item.id), String(item.value)]))
const tokens = value => { const match = /^(\d+(?:\.\d+)?)([km])$/i.exec(String(value)); const n = match ? Number(match[1]) * (match[2].toLowerCase() === 'm' ? 1000000 : 1000) : Number(value); return Number.isSafeInteger(n) && n > 0 ? n : null }
export function parseModels(picker, usable, catalog, accountRef, at) {
  const rows = [...(picker?.models ?? [])], served = new Set((usable?.models ?? []).flatMap(row => [row.modelId, row.displayModelId]).filter(Boolean)), seenNames = new Set(rows.map(row => row.name)), output = [], seen = new Set()
  for (const row of catalog?.models ?? []) if (!seenNames.has(row.name) && (served.has(row.name) || row.variants?.some(variant => served.has(variant.legacySlug)))) { rows.push(row); seenNames.add(row.name) }
  for (const row of rows) {
    if (!row?.name || row.isHidden || row.isChatOnly || row.onlySupportsCmdK || row.supportsAgent === false) continue
    const definitions = Object.fromEntries((row.parameterDefinitions ?? []).map(definition => [definition.id, (definition.parameterType?.enumParameter ?? definition.parameterType?.booleanParameter)?.values?.map(value => String(value.value)) ?? []]))
    let variants = row.variants ?? []
    const included = variants.filter(variant => !variant.legacySlug || served.has(variant.legacySlug))
    if (served.size && included.some(variant => variant.legacySlug)) variants = included
    const defaultVariant = variants.find(variant => variant.isDefaultNonMaxConfig) ?? variants.find(variant => variant.isDefaultMaxConfig) ?? variants[0]
    const contexts = definitions.context?.filter(value => !variants.length || !variants.some(variant => valuesOf(variant).context) || variants.some(variant => valuesOf(variant).context === value)) ?? []
    for (const size of contexts.length ? contexts : ['']) {
      const id = size ? `${row.name}@${size}` : row.name === 'default' ? 'auto' : row.name
      if (seen.has(id) || id.length > 256) continue; seen.add(id)
      const effortParameter = ['effort', 'reasoning_effort', 'reasoning'].find(key => definitions[key]?.length) ?? (definitions.thinking?.length ? 'thinking' : null)
      const scopedVariants = size ? variants.filter(variant => !valuesOf(variant).context || valuesOf(variant).context === size) : variants
      const scopedDefault = scopedVariants.find(variant => variant.isDefaultNonMaxConfig) ?? scopedVariants.find(variant => variant.isDefaultMaxConfig) ?? scopedVariants[0] ?? defaultVariant
      const model = { id, name: `${String(row.clientDisplayName ?? row.name).replace(/\u200b/g, '')}${size ? ` @ ${size}` : ''}`, providerId: 'cursor', accountRef: structuredClone(accountRef), upstreamId: scopedDefault?.legacySlug ?? row.name, wire: 'cursor-connect/1', operationKinds: ['chat'], contextWindow: tokens(size) ?? tokens(row.supportsNonMaxMode === false || scopedDefault?.isMaxMode ? row.contextTokenLimitForMaxMode ?? row.contextTokenLimit : row.contextTokenLimit), maxOutput: tokens(row.maxOutputTokens), inputModalities: ['text', 'image'], outputModalities: ['text'], tools: true, pricing: null, source: { version: VERSION, source: `${API}/aiserver.v1.AiService/AvailableModels`, verifiedAt: at }, extensions: { modelName: row.name, context: size, variants: structuredClone(scopedVariants), defaultVariant: structuredClone(scopedDefault ?? null), definitions, effortParameter, maxMode: row.supportsNonMaxMode === false, ...(row.contextTokenLimit ? { nonMaxContext: row.contextTokenLimit } : {}) } }
      output.push(model)
    }
  }
  const represented = new Set(rows.flatMap(row => [row.name, ...(row.legacySlugs ?? []), ...(row.variants ?? []).map(variant => variant.legacySlug)]))
  for (const row of usable?.models ?? []) {
    const id = row.modelId
    if (typeof id !== 'string' || !id || represented.has(id) || seen.has(id)) continue
    seen.add(id); output.push({ id, name: row.displayName ?? id, providerId: 'cursor', accountRef: structuredClone(accountRef), upstreamId: id, wire: 'cursor-connect/1', operationKinds: ['chat'], contextWindow: null, maxOutput: null, inputModalities: ['text', 'image'], outputModalities: ['text'], tools: true, pricing: null, source: { version: VERSION, source: `${API}/agent.v1.AgentService/GetUsableModels`, verifiedAt: at }, extensions: { modelName: id, usableOnly: true, maxMode: row.maxMode === true } })
  }
  if (!output.length) fail('CURSOR_EMPTY_MODEL_CATALOG')
  return output
}
export function selectModel(model, input) {
  const metadata = model.extensions, desired = { ...valuesOf(metadata.defaultVariant) }, variants = metadata.variants ?? [], effort = input.reasoning_effort === 'off' ? 'none' : input.reasoning_effort
  if (metadata.context) desired.context = metadata.context
  if (['priority', 'fast'].includes(input.service_tier) && !metadata.definitions?.fast?.length) fail('CURSOR_FAST_VARIANT_UNAVAILABLE')
  if (metadata.definitions?.fast?.length) desired.fast = ['priority', 'fast'].includes(input.service_tier) ? 'true' : 'false'
  if (effort && metadata.effortParameter) {
    const parameter = metadata.effortParameter, levels = metadata.definitions[parameter] ?? [], normalized = effort === 'xhigh' && levels.includes('extra-high') ? 'extra-high' : parameter === 'thinking' ? effort === 'none' ? 'false' : 'true' : effort
    if (!levels.includes(normalized)) fail('CURSOR_REASONING_EFFORT_UNAVAILABLE')
    desired[parameter] = normalized
  } else if (effort && !metadata.usableOnly) fail('CURSOR_REASONING_EFFORT_UNAVAILABLE')
  const matching = variants.find(variant => { const values = valuesOf(variant); return Object.keys(values).every(key => desired[key] === undefined || desired[key] === values[key]) })
  if (variants.length && !matching && (effort || input.service_tier)) fail('CURSOR_MODEL_VARIANT_UNAVAILABLE')
  const selected = matching ?? metadata.defaultVariant
  return { id: selected?.legacySlug ?? model.upstreamId, maxMode: metadata.maxMode === true || selected?.isMaxMode === true || tokens(metadata.context) > (metadata.nonMaxContext ?? Infinity), parameters: Object.entries({ ...desired, ...valuesOf(selected) }).map(([id, value]) => ({ id, value })) }
}
const finite = value => typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null
const date = value => { if (value === null || value === undefined) return null; const at = /^\d+$/.test(String(value)) ? Number(value) : Date.parse(value); return Number.isFinite(at) && at > 0 ? at : null }
export function usageSnapshot(accountRef, pages, at) {
  const windows = [], labels = [], usage = pages.usage ?? {}, plan = pages.plan ?? {}, data = usage.planUsage, resetsAt = date(usage.billingCycleEnd)
  const percent = (id, value) => { const measured = finite(value); windows.push({ id, state: measured === null ? 'unknown' : 'known', unit: 'percent', used: measured, limit: measured === null ? null : 100, remaining: measured === null ? null : Math.max(0, 100 - measured), resetsAt }) }
  if (data) { if (plan.isMerged === true) percent('included', data.totalPercentUsed); else { percent('cursor-models', data.autoPercentUsed); percent('other-models', data.apiPercentUsed) } }
  const budget = usage.spendLimitUsage ?? {}, hard = pages.hard
  let used = finite(Number(budget.individualUsed)), limit = finite(Number(budget.individualLimit))
  if (budget.limitType === 'team' && budget.individualLimit === undefined) { used = finite(Number(budget.pooledUsed)); limit = finite(Number(budget.pooledLimit)) }
  if (limit === null && hard?.noUsageBasedAllowed === false && finite(hard.hardLimit) !== null && hard.hardLimit < 2147483647) limit = hard.hardLimit * 100
  if (limit !== null && limit > 0) windows.push({ id: 'on-demand', state: used === null ? 'unknown' : 'known', unit: 'currency', currency: 'USD', used: used === null ? null : used / 100, limit: used === null ? null : limit / 100, remaining: used === null ? null : Math.max(0, limit - used) / 100, resetsAt })
  const enterprise = pages.enterprise
  if (!data && enterprise?.membershipType?.toLowerCase() === 'enterprise' && enterprise.individualUsage?.overall?.enabled === true) {
    const measured = enterprise.individualUsage.overall, used = finite(measured.used), limit = finite(measured.limit), known = used !== null && limit !== null
    windows.push({ id: 'enterprise', state: known ? 'known' : 'unknown', unit: 'currency', currency: 'USD', used: known ? used / 100 : null, limit: known ? limit / 100 : null, remaining: known ? Math.max(0, limit - used) / 100 : null, resetsAt: date(enterprise.billingCycleEnd) })
  }
  for (const [index, grant] of (pages.grants?.activeGrants ?? []).entries()) {
    const total = Number(grant.totalCents), remaining = Number(grant.remainingCents), expiry = date(grant.expiresAtMs)
    if (!Number.isFinite(total) || total <= 0 || !Number.isFinite(remaining) || remaining < 0 || expiry && expiry <= at) continue
    const id = `grant-${index}`; labels.push({ id, name: grant.campaignName ?? 'Free credit', clients: grant.allowedClientTypes ?? [], models: grant.allowedModelIds ?? [], modelTags: grant.allowedModelTags ?? [], selections: grant.allowedModelSelections ?? [] })
    windows.push({ id, state: 'known', unit: 'currency', currency: 'USD', used: Math.max(0, total - remaining) / 100, limit: total / 100, remaining: remaining / 100, resetsAt: expiry })
  }
  const known = windows.length > 0 && windows.every(window => window.state === 'known')
  return { accountRef: structuredClone(accountRef), fetchedAt: at, state: known ? 'known' : 'unknown', windows, plan: plan.planInfo?.planName ?? null, credits: null, calls: null, extensions: { grants: labels, includedPeriod: plan.planInfo?.includedUsagePeriod ?? null, merged: plan.isMerged ?? null, autoBucketModels: usage.autoBucketModels ?? [], unlimitedOnDemand: hard?.hardLimit >= 2147483647 && hard.noUsageBasedAllowed !== true } }
}
