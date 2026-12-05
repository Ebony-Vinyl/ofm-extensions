// Retained/adapted pure MiniMax Design source logic. MIT notice in NOTICE.md.
import { mediaBootstrapConfigModels } from "./media.mjs"
const ENCRYPTED_V2_PREFIX = "v2enc:"
const LEGACY_ENCRYPTED_PREFIX = "encrypted:"
const PLACEHOLDER_KEY = "sk-hilo-placeholder"
const DEFAULT_VERSION_CODE = "4.0.18"

const MODALITIES = ["text", "image", "audio", "video", "pdf"]
const SUPPORTED_NPMS = new Set(["@ai-sdk/anthropic", "@ai-sdk/openai", "@ai-sdk/openai-compatible"])

const SITES = {
  "minimax-design": {
    id: "minimax-design",
    name: "MiniMax Design",
    region: "domestic",
    lang: "zh",
    cloud: "https://design.minimax.cn",
    defaultLlmBase: "https://hub.minimaxi.com/api/v1",
    officialSite: "https://design.minimax.cn/",
    allowedHosts: ["design.minimax.cn", "hub.minimaxi.com", "design.minimaxi.com"],
    configFiles: ["hub-config.json"],
  },
  "minimax-design-global": {
    id: "minimax-design-global",
    name: "MiniMax Design (Global)",
    region: "overseas",
    lang: "en",
    cloud: "https://design.minimax.io",
    defaultLlmBase: "https://hub.minimax.io/api/v1",
    officialSite: "https://design.minimax.io/",
    allowedHosts: ["design.minimax.io", "hub.minimax.io"],
    configFiles: ["hub-config-global.json", "hub-config.json"],
  },
}

// Snapshot of verified models from GET /api/v1/config (excluding @ai-sdk/google
// omega which returns 404 on /api/v1/models/*). Used before sign-in or when the
// remote catalog cannot be reached; provider.models() replaces it with live data.
const BOOTSTRAP = [
  {
    id: "MiniMax-M3.1-Flash",
    name: "MiniMax-M3.1-Flash",
    npm: "@ai-sdk/anthropic",
    attachment: true,
    reasoning: true,
    tool_call: true,
    temperature: true,
    inputs: ["text", "image", "video"],
    limit: { context: 1000000, input: 872000, output: 128000 },
    options: { thinking: { type: "adaptive" }, effort: "high" },
  },
  {
    id: "MiniMax-M3",
    name: "MiniMax-M3",
    npm: "@ai-sdk/anthropic",
    attachment: true,
    reasoning: true,
    tool_call: true,
    temperature: true,
    inputs: ["text", "image", "video"],
    limit: { context: 196608, input: 180000, output: 128000 },
  },
  {
    id: "MiniMax-M2.7",
    name: "MiniMax-M2.7",
    npm: "@ai-sdk/anthropic",
    attachment: true,
    reasoning: true,
    tool_call: true,
    temperature: true,
    inputs: ["text", "image"],
    limit: { context: 196608, input: 180000, output: 128000 },
  },
  {
    id: "alpha",
    name: "Gamma-Op 5.5",
    npm: "@ai-sdk/anthropic",
    attachment: true,
    reasoning: true,
    tool_call: true,
    temperature: true,
    inputs: ["text", "image", "pdf"],
    limit: { context: 400000, input: 280000, output: 128000 },
    options: { thinking: { type: "adaptive" }, effort: "medium" },
    variants: {
      low: { thinking: { type: "adaptive" }, effort: "low" },
      medium: { thinking: { type: "adaptive" }, effort: "medium" },
      high: { thinking: { type: "adaptive" }, effort: "high" },
    },
  },
  {
    id: "gamma_high",
    name: "Gamma",
    npm: "@ai-sdk/openai",
    attachment: true,
    reasoning: true,
    tool_call: true,
    temperature: true,
    inputs: ["text", "image"],
    limit: { context: 270000, input: 270000, output: 128000 },
    options: { store: false, reasoningEffort: "medium", reasoningSummary: "auto", include: ["reasoning.encrypted_content"] },
    variants: {
      low: { reasoningEffort: "low" },
      medium: { reasoningEffort: "medium" },
      high: { reasoningEffort: "high" },
    },
  },
  {
    id: "gamma-6-astra",
    name: "Gamma-Astra",
    npm: "@ai-sdk/openai",
    attachment: true,
    reasoning: true,
    tool_call: true,
    temperature: false,
    inputs: ["text", "image"],
    limit: { context: 270000, input: 270000, output: 128000 },
    options: { store: false, reasoningEffort: "medium", reasoningSummary: "auto", include: ["reasoning.encrypted_content"] },
    variants: {
      low: { reasoningEffort: "low" },
      medium: { reasoningEffort: "medium" },
      high: { reasoningEffort: "high" },
    },
  },
]

const CREDIT_TYPE_LABELS = {
  zh: {
    0: "充值积分",
    1: "会员积分",
    2: "赠送积分",
    3: "默认积分",
    4: "创作者积分",
    5: "活动积分",
    6: "登录积分",
    7: "转移积分",
  },
  en: {
    0: "Top-up Credits",
    1: "Membership Credits",
    2: "Bonus Credits",
    3: "Default Credits",
    4: "Creator Credits",
    5: "Activity Credits",
    6: "Login Credits",
    7: "Transfer Credits",
  },
}

// ---- small helpers -----------------------------------------------------------

const isRecord = (v) => Boolean(v && typeof v === "object" && !Array.isArray(v))
const trimStr = (v) => (typeof v === "string" && v.trim() ? v.trim() : undefined)
const idStr = (v) => {
  if (typeof v === "string") return v.trim() || undefined
  if (typeof v === "number" && Number.isFinite(v)) return String(v)
  return undefined
}
const posInt = (v) => {
  const n = Math.trunc(Number(v))
  return Number.isFinite(n) && n > 0 ? n : 0
}
const num = (v) => {
  if (typeof v === "number" && Number.isFinite(v)) return v
  if (typeof v === "string" && v.trim() && Number.isFinite(Number(v.trim()))) return Number(v.trim())
  return undefined
}

const msg = (lang, zh, en) => (lang === "zh" ? zh : en)

function normalizeVersionCode(raw) {
  const s = trimStr(raw)
  if (!s) return DEFAULT_VERSION_CODE
  const m = /^v?(\d+\.\d+\.\d+)(?:[-+].*)?$/.exec(s)
  return m ? m[1] : s
}


function decodeJwtClaims(token) {
  if (typeof token !== "string") return null
  const parts = token.split(".")
  if (parts.length < 2 || !parts[1]) return null
  try {
    const parsed = JSON.parse(Buffer.from(parts[1], "base64url").toString("utf8"))
    return isRecord(parsed) ? parsed : null
  } catch {
    return null
  }
}

function jwtOwnerId(token) {
  const claims = decodeJwtClaims(token)
  if (!claims) return undefined
  if (isRecord(claims.user)) {
    return idStr(claims.user.id) ?? idStr(claims.user.userID) ?? idStr(claims.user.uid)
  }
  return idStr(claims.sub) ?? idStr(claims.uid) ?? idStr(claims.user_id)
}

function isExpiredJwt(token, nowMs = Date.now()) {
  const claims = decodeJwtClaims(token)
  if (!claims || typeof claims.exp !== "number" || !Number.isFinite(claims.exp)) return false
  return claims.exp * 1000 <= nowMs
}

function parseDateIso(raw) {
  if (raw === null || raw === undefined || raw === "") return undefined
  if (typeof raw === "number" && Number.isFinite(raw) && raw > 0) {
    const ms = raw < 1e12 ? raw * 1000 : raw
    const d = new Date(ms)
    return Number.isNaN(d.getTime()) ? undefined : d.toISOString()
  }
  const s = trimStr(raw)
  if (!s || s === "0") return undefined
  if (/^\d{10,16}$/.test(s)) {
    const n = Number(s)
    const ms = n < 1e12 ? n * 1000 : n
    const d = new Date(ms)
    return Number.isNaN(d.getTime()) ? undefined : d.toISOString()
  }
  // MiniMax Design wallet dates often come as MM/DD/YYYY (e.g. "09/29/2027")
  const mdy = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(s)
  if (mdy) {
    const [, mm, dd, yyyy] = mdy
    const d = new Date(Date.UTC(Number(yyyy), Number(mm) - 1, Number(dd), 0, 0, 0))
    return Number.isNaN(d.getTime()) ? undefined : d.toISOString()
  }
  const parsed = Date.parse(s)
  return Number.isNaN(parsed) ? undefined : new Date(parsed).toISOString()
}

function formatCredits(n, lang = "zh") {
  const v = num(n)
  if (v === undefined) return String(n ?? 0)
  const formatted = Number.isInteger(v) ? String(v) : v.toFixed(2).replace(/0+$/, "").replace(/\.$/, "")
  return lang === "zh" ? `${formatted} 积分` : `${formatted} credits`
}


function inferRegionFromConfig(cfg, lkgConfig, dataDir, configFile) {
  if (isRecord(lkgConfig?.provider)) {
    for (const p of Object.values(lkgConfig.provider)) {
      const base = trimStr(p?.options?.baseURL) || trimStr(p?.api)
      if (!base) continue
      if (/minimaxi\.com|minimax\.cn/i.test(base)) return "domestic"
      if (/minimax\.io/i.test(base)) return "overseas"
    }
  }
  const adUrl = trimStr(cfg?.tokens?.adAttribution?.url)
  if (adUrl) {
    if (/minimaxi\.com|minimax\.cn/i.test(adUrl)) return "domestic"
    if (/minimax\.io/i.test(adUrl)) return "overseas"
  }
  if (typeof configFile === "string" && /-global\.json$/i.test(configFile)) return "overseas"
  if (typeof dataDir === "string" && /\bGlobal$/i.test(dataDir)) return "overseas"
  return undefined
}


function isAllowedPlatformUrl(rawUrl, site) {
  try {
    const u = new URL(rawUrl)
    if (u.protocol !== "https:" || u.username || u.password || u.port || u.search || u.hash) return false
    return site.allowedHosts.includes(u.hostname)
  } catch {
    return false
  }
}

function normalizeLimit(raw) {
  const input = posInt(raw?.input)
  const rawContext = posInt(raw?.context)
  const context = Math.max(rawContext, input)
  const output = posInt(raw?.output)
  return {
    context,
    ...(input ? { input } : {}),
    output,
  }
}

function normalizeInputs(raw) {
  const list = Array.isArray(raw) ? raw.filter((k) => typeof k === "string" && MODALITIES.includes(k)) : []
  if (!list.includes("text")) list.unshift("text")
  return MODALITIES.filter((k) => list.includes(k))
}

function configEntryFromModel(site, m) {
  const inputs = normalizeInputs(m.inputs)
  const base = m.url || site.defaultLlmBase
  const npm = m.npm || "@ai-sdk/anthropic"
  const attachment = typeof m.attachment === "boolean" ? m.attachment : inputs.length > 1
  return {
    id: m.apiId || m.id,
    name: m.name || m.id,
    provider: { npm, api: base },
    reasoning: Boolean(m.reasoning),
    attachment,
    tool_call: m.tool_call !== false,
    temperature: m.temperature !== false,
    modalities: { input: inputs, output: ["text"] },
    limit: normalizeLimit(m.limit),
    cost: { input: 0, output: 0, cache_read: 0, cache_write: 0 },
    ...(isRecord(m.options) && Object.keys(m.options).length ? { options: m.options } : {}),
    ...(isRecord(m.variants) && Object.keys(m.variants).length ? { variants: m.variants } : {}),
  }
}

function internalModelFromSpec(site, providerID, m) {
  const inputs = normalizeInputs(m.inputs)
  const base = m.url || site.defaultLlmBase
  const npm = m.npm || "@ai-sdk/anthropic"
  const attachment = typeof m.attachment === "boolean" ? m.attachment : inputs.length > 1
  return {
    id: m.id,
    providerID,
    name: m.name || m.id,
    api: { id: m.apiId || m.id, url: base, npm },
    status: "active",
    headers: {},
    options: isRecord(m.options) ? m.options : {},
    cost: { input: 0, output: 0, cache: { read: 0, write: 0 } },
    limit: normalizeLimit(m.limit),
    capabilities: {
      temperature: m.temperature !== false,
      reasoning: Boolean(m.reasoning),
      attachment,
      toolcall: m.tool_call !== false,
      input: Object.fromEntries(MODALITIES.map((k) => [k, inputs.includes(k)])),
      output: { text: true, image: false, audio: false, video: false, pdf: false },
      interleaved: false,
    },
    release_date: "",
    variants: isRecord(m.variants) ? m.variants : {},
  }
}

function bootstrapConfigModels(site) {
  return {
    ...Object.fromEntries(BOOTSTRAP.map((m) => [m.id, configEntryFromModel(site, m)])),
    ...mediaBootstrapConfigModels(site),
  }
}

function parseRemoteConfig(site, body) {
  if (!isRecord(body) || !isRecord(body.provider)) return null
  const enabled = Array.isArray(body.enabled_providers) ? new Set(body.enabled_providers.map(String)) : null
  const specs = []
  const seen = new Set()

  for (const [upstreamId, prov] of Object.entries(body.provider)) {
    if (enabled && !enabled.has(upstreamId)) continue
    if (!isRecord(prov) || !isRecord(prov.models)) continue
    const npm = trimStr(prov.npm) || "@ai-sdk/anthropic"
    if (!SUPPORTED_NPMS.has(npm)) continue
    const rawBase = trimStr(prov.options?.baseURL) || trimStr(prov.api) || site.defaultLlmBase
    const url = isAllowedPlatformUrl(rawBase, site) ? rawBase.replace(/\/+$/, "") : site.defaultLlmBase

    for (const [modelKey, raw] of Object.entries(prov.models)) {
      if (!isRecord(raw)) continue
      const id = trimStr(modelKey)
      if (!id || seen.has(id)) continue
      seen.add(id)
      const apiId = trimStr(raw.id) || id
      const name = trimStr(raw.display_name) || trimStr(raw.name) || id
      const inputs = normalizeInputs(raw.modalities?.input)
      specs.push({
        id,
        apiId,
        name,
        npm,
        url,
        attachment: typeof raw.attachment === "boolean" ? raw.attachment : inputs.length > 1,
        reasoning: Boolean(raw.reasoning),
        tool_call: raw.tool_call !== false,
        temperature: raw.temperature !== false,
        inputs,
        limit: normalizeLimit(raw.limit),
        options: isRecord(raw.options) ? raw.options : {},
        variants: isRecord(raw.variants) ? raw.variants : {},
      })
    }
  }

  return specs
}


function usageFromWallet(site, walletBody, nowMs = Date.now(), { renewed = false } = {}) {
  const wallets = Array.isArray(walletBody?.wallets) ? walletBody.wallets.filter(isRecord) : []
  if (!wallets.length) return null
  const primary = wallets.find((w) => w.source === 1) ?? wallets[0]
  const total = num(primary.total_credit)
  if (total === undefined) return null
  const plan = trimStr(primary.plan_name)
  const until = parseDateIso(primary.end_time)
  const labels = CREDIT_TYPE_LABELS[site.lang] ?? CREDIT_TYPE_LABELS.en
  const unit = site.lang === "zh" ? "积分" : "credits"

  const windows = [
    {
      name: site.lang === "zh" ? "积分" : "Credits",
      balance: total,
      unit,
    },
  ]
  const subs = Array.isArray(primary.sub_credits) ? primary.sub_credits.filter(isRecord) : []
  for (const sub of subs) {
    const amount = num(sub.credit)
    if (amount === undefined || amount <= 0) continue
    const typeId = Number(sub.credit_type)
    const name = labels[typeId] ?? (site.lang === "zh" ? `积分类型 ${typeId}` : `Credits #${typeId}`)
    const batches = new Map()
    const records = Array.isArray(sub.records) ? sub.records.filter(isRecord) : []
    for (const r of records) {
      const rCredit = num(r.credit)
      const rEnd = num(r.end_time)
      if (rCredit && rCredit > 0 && rEnd && rEnd > nowMs) {
        batches.set(rEnd, (batches.get(rEnd) ?? 0) + rCredit)
      }
    }
    let soonest = null
    for (const [endMs, batchAmount] of batches.entries()) {
      if (!soonest || endMs < soonest.endMs) soonest = { endMs, amount: batchAmount }
    }
    if (!soonest) {
      const subEnd = num(sub.end_time)
      if (subEnd && subEnd > nowMs) soonest = { endMs: subEnd, amount }
    }
    windows.push({
      name,
      display: formatCredits(amount, site.lang),
      aside: true,
      ...(soonest ? { runsOutAt: new Date(soonest.endMs).toISOString(), runsOut: soonest.amount } : {}),
    })
  }

  return {
    ...(plan ? { plan } : {}),
    ...(until ? { until } : {}),
    windows,
    ...(renewed ? { signIn: "renewed" } : {}),
  }
}

function usageFromBalance(site, balanceBody, { hasGroupId = false, renewed = false } = {}) {
  if (!isRecord(balanceBody)) return null
  const total = num(balanceBody.total_credit)
  const team = num(balanceBody.team_credit)
  const primary = hasGroupId && team !== undefined ? team : total
  if (primary === undefined) return null
  const unit = site.lang === "zh" ? "积分" : "credits"

  const windows = [
    {
      name: hasGroupId && team !== undefined ? (site.lang === "zh" ? "团队积分" : "Team Credits") : site.lang === "zh" ? "积分" : "Credits",
      balance: primary,
      unit,
    },
  ]
  if (hasGroupId && team !== undefined && total !== undefined && total !== team) {
    windows.push({
      name: site.lang === "zh" ? "总积分" : "Total Credits",
      display: formatCredits(total, site.lang),
      aside: true,
    })
  } else if (!hasGroupId && team !== undefined && team > 0 && team !== primary) {
    windows.push({
      name: site.lang === "zh" ? "团队积分" : "Team Credits",
      display: formatCredits(team, site.lang),
      aside: true,
    })
  }
  return {
    windows,
    ...(renewed ? { signIn: "renewed" } : {}),
  }
}


export { SITES, BOOTSTRAP, DEFAULT_VERSION_CODE, decodeJwtClaims, jwtOwnerId, isExpiredJwt, parseDateIso, inferRegionFromConfig, parseRemoteConfig, usageFromWallet, usageFromBalance, isAllowedPlatformUrl }
