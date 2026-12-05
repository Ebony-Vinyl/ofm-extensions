// Bounded MIT reference tables and schema compatibility helpers; see NOTICE.
const THINK_OFF = new Set([
  "deepseek/deepseek-v4-pro", "deepseek/deepseek-v4-flash", "deepseek/deepseek-v4-flash-vision-exp",
  "deepseek/deepseek-v4.1-flash", "deepseek/deepseek-v4.1-flash-fast",
])
const OFF_EFFORTS = ["none", "low", "high", "max"]

const EFF5 = ["low", "medium", "high", "xhigh", "max"]
const GO_MODELS = [
  { id: "gpt-6-luna", name: "GPT-6 Luna", context: 1_050_000, images: true, efforts: EFF5 },
  { id: "gpt-5.6-luna", name: "GPT-5.6 Luna", context: 1_050_000, images: true, efforts: EFF5 },
  { id: "deepseek/deepseek-v4-pro", name: "DeepSeek V4 Pro", context: 1_000_000, efforts: ["high", "max"] },
  { id: "deepseek/deepseek-v4-flash", name: "DeepSeek V4 Flash", context: 1_000_000, efforts: ["high", "max"] },
  { id: "deepseek/deepseek-v4-flash-vision-exp", name: "DeepSeek V4 Flash Vision (exp)", context: 1_000_000, images: true, efforts: ["high", "max"] },
  { id: "deepseek/deepseek-v4-flash-fast", name: "DeepSeek V4 Flash Fast", context: 1_000_000, efforts: ["low", "high", "max"] },
  { id: "deepseek/deepseek-v4.1-flash", name: "DeepSeek V4.1 Flash", context: 1_000_000, images: true, efforts: ["low", "high", "max"] },
  { id: "deepseek/deepseek-v4.1-flash-fast", name: "DeepSeek V4.1 Flash Fast", context: 1_000_000, images: true, efforts: ["low", "high", "max"] },
  { id: "moonshotai/Kimi-K3", name: "Kimi K3", context: 1_000_000, images: true, efforts: ["low", "high", "max"] },
  { id: "moonshotai/Kimi-K2.7-Code", name: "Kimi K2.7 Code", context: 256_000, images: true },
  { id: "moonshotai/Kimi-K2.7-Code-Highspeed", name: "Kimi K2.7 Code HighSpeed", context: 262_000, images: true },
  { id: "moonshotai/Kimi-K2.6", name: "Kimi K2.6", context: 256_000, images: true },
  { id: "moonshotai/Kimi-K2.5", name: "Kimi K2.5", context: 256_000, images: true },
  { id: "z-ai/glm-5.3-flash", name: "GLM-5.3 Flash", context: 1_048_576, images: true, efforts: ["low", "high", "max"] },
  { id: "z-ai/glm-5.3-flashx", name: "GLM-5.3 FlashX", context: 1_000_000, images: true, efforts: ["low", "high", "max"] },
  { id: "zai-org/GLM-5.3", name: "GLM-5.3", context: 1_000_000, efforts: ["low", "high", "max"] },
  { id: "zai-org/GLM-5.2", name: "GLM-5.2", context: 1_000_000, efforts: ["high", "max"] },
  { id: "zai-org/GLM-5.2-Fast", name: "GLM-5.2 Fast", context: 1_000_000 },
  { id: "zai-org/GLM-5.1", name: "GLM-5.1", context: 200_000 },
  { id: "zai-org/GLM-5", name: "GLM-5", context: 200_000 },
  { id: "MiniMaxAI/MiniMax-M3", name: "MiniMax M3", context: 1_000_000, images: true, efforts: ["low", "medium", "high"] },
  { id: "MiniMaxAI/MiniMax-M2.7", name: "MiniMax M2.7", context: 200_000 },
  { id: "MiniMaxAI/MiniMax-M2.5", name: "MiniMax M2.5", context: 200_000 },
  { id: "xiaomi/mimo-v2.6-pro", name: "MiMo V2.6 Pro", context: 1_048_576, images: true },
  { id: "xiaomi/mimo-v2.6-flash", name: "MiMo V2.6 Flash", context: 1_048_576, images: true },
  { id: "xiaomi/mimo-v2.5-pro", name: "MiMo V2.5 Pro", context: 1_000_000 },
  { id: "xiaomi/mimo-v2.5", name: "MiMo V2.5", context: 1_000_000, images: true },
  { id: "Qwen/Qwen3.8-Omni-Flash", name: "Qwen 3.8 Omni Flash", context: 1_000_000, images: true, efforts: ["low", "medium", "xhigh"] },
  { id: "Qwen/Qwen3.8-Max-0902", name: "Qwen 3.8 Max 0902", context: 1_000_000, images: true, efforts: ["low", "medium", "xhigh"] },
  { id: "Qwen/Qwen3.8-Max", name: "Qwen 3.8 Max", context: 1_000_000, images: true, efforts: ["low", "medium", "xhigh"] },
  { id: "Qwen/Qwen3.8-27B", name: "Qwen 3.8 27B", context: 262_144, images: true, efforts: ["low", "medium", "xhigh"] },
  { id: "Qwen/Qwen3.8-Flash", name: "Qwen 3.8 Flash", context: 1_000_000, images: true, efforts: ["low", "medium", "xhigh"] },
  { id: "Qwen/Qwen3.7-Max", name: "Qwen 3.7 Max", context: 1_000_000 },
  { id: "Qwen/Qwen3.7-Plus", name: "Qwen 3.7 Plus", context: 1_000_000, images: true },
  { id: "Qwen/Qwen3.7-Flash", name: "Qwen 3.7 Flash", context: 1_000_000, images: true },
  { id: "Qwen/Qwen3.6-Max-Preview", name: "Qwen 3.6 Max Preview", context: 200_000 },
  { id: "Qwen/Qwen3.6-Plus", name: "Qwen 3.6 Plus", context: 200_000, images: true },
  { id: "meituan/LongCat-2.0", name: "LongCat 2.0", context: 1_048_576 },
  { id: "stepfun/Step-5-Preview", name: "Step 5 Preview", context: 1_000_000, images: true, efforts: ["low", "medium", "high"] },
  { id: "stepfun/Step-3.7-Flash", name: "Step 3.7 Flash", context: 256_000, images: true },
  { id: "stepfun/Step-3.5-Flash", name: "Step 3.5 Flash", context: 262_144 },
  { id: "tencent/hy3-paid", name: "Tencent Hy3", context: 262_144 },
  { id: "tencent/hy4-preview", name: "Tencent Hy4 Preview", context: 1_048_576, efforts: ["low", "medium", "high"] },
  { id: "google/gemini-3.6-flash", name: "Gemini 3.6 Flash", context: 1_000_000, images: true, efforts: ["low", "medium", "high"] },
  { id: "google/gemini-3.5-flash-lite", name: "Gemini 3.5 Flash Lite", context: 1_000_000, images: true, efforts: ["low", "medium", "high"] },
  { id: "nvidia/nemotron-3-ultra-550b-a55b", name: "Nemotron 3 Ultra", context: 1_000_000 },
  { id: "thinkingmachines/inkling", name: "Inkling", context: 256_000, images: true },
  { id: "thinkingmachines/inkling-small", name: "Inkling Small", context: 1_000_000, images: true },
  { id: "stealth/space-bunny-alpha", name: "Space Bunny Alpha", context: 1_000_000, images: true, efforts: ["low", "medium", "high"] },
  { id: "stealth/pixel-canary", name: "Pixel Canary", context: 262_144, images: true, efforts: ["low", "medium", "xhigh"] },
  { id: "poolside/laguna-s-2.1-free", name: "Laguna S 2.1", context: 256_000 },
  { id: "inclusionai/ling-3.0-flash-free", name: "Ling 3.0 Flash", context: 256_000 },
  { id: "inclusionai/ling-3.0-flash-sante:free", name: "Ling 3.0 Flash Sante", context: 262_144 },
  { id: "inclusionai/ling-3.1-flash:free", name: "Ling 3.1 Flash", context: 262_144, efforts: ["low", "medium", "high"] },
  { id: "meta/muse-spark-1.2-contributor", name: "Muse Spark 1.2 Contributor", context: 1_048_576, images: true, efforts: ["low", "medium", "high", "xhigh"] },
  { id: "meta/muse-spark-1.3-contributor", name: "Muse Spark 1.3 Contributor", context: 1_048_576, images: true, efforts: ["low", "medium", "high", "xhigh"] },
  { id: "xai/grok-4.5", name: "Grok 4.5", context: 500_000, images: true, efforts: ["low", "medium", "high"] },
]

const PREMIUM = new Set([
  "claude-sonnet-5", "claude-sonnet-4-6", "claude-fable-5-1", "claude-fable-5",
  "claude-opus-5-5", "claude-opus-5", "claude-opus-4-8", "claude-opus-4-7",
  "claude-haiku-4-5-20251001", "gpt-5.6-terra", "gpt-6-astra", "gpt-6.1-sol",
  "gpt-6-sol", "gpt-5.5", "gpt-5.4", "gpt-5.3-codex", "gpt-5.4-mini",
  "google/gemini-3.5-flash", "google/gemini-3.1-flash-lite", "sakana/fugu-ultra",
  "meta/muse-spark-1.1",
])
const GO_BLOCKED = new Set([
  "meta/muse-spark-1.2", "meta/muse-spark-1.3", "xai/grok-4.6", "xai/grok-4.7",
  "xiaomi/mimo-v2.6-pro-ultraspeed", "google/gemini-3.7-flash", "google/gemini-3.8-flash",
  "gpt-5.6-sol", "claude-sonnet-5-5", "claude-haiku-5-5",
])
const PRO_BLOCKED = new Set([
  "claude-fable-5-1", "claude-fable-5", "claude-opus-5-5", "claude-opus-5",
  "claude-opus-4-8", "claude-opus-4-7", "claude-opus-4-6", "claude-opus-4-5-20251101",
  "gpt-6-astra", "gpt-6.1-sol", "sakana/fugu-ultra",
])
// by the plan's name (PLAN_NAMES): the old Pro and the new are let the same
const PLAN_MODELS = {
  Go: { premium: false, blocked: GO_BLOCKED },
  GOAT: { premium: false },
  Pro: { premium: true, blocked: PRO_BLOCKED },
  Provider: { premium: true, blocked: new Set(["gpt-6.1-sol"]) },
  Max: { premium: true },
  Ultra: { premium: true },
  "Teams Pro": { premium: true },
}

// refuses is whether the plan named refuses the model: never for a plan
// the table doesn't know, "No plan" and an unread one among them.
function refuses(plan, id) {
  const p = PLAN_MODELS[plan]
  if (!p) return false
  return (!p.premium && PREMIUM.has(id)) || !!p.blocked?.has(id)
}

const FREE = new Set([
  "stealth/space-bunny-alpha", "stealth/pixel-canary",
  "poolside/laguna-s-2.1-free", "inclusionai/ling-3.0-flash-free",
  "inclusionai/ling-3.0-flash-sante:free", "inclusionai/ling-3.1-flash:free",
  "MiniMaxAI/MiniMax-M3-Free", "minimax/minimax-m3-free",
  "minimax/minimax-m2.7-free", "meituan/LongCat-2.0:free", "tencent/Hy3",
])

const DEF_REF = /^#\/(?:\$defs|definitions)\/[^/]+$/
const SCHEMA_MAPS = ["properties", "patternProperties", "$defs", "definitions", "dependentSchemas"]
const SCHEMA_ONE = ["items", "additionalProperties", "contains", "propertyNames", "not", "if", "then", "else", "unevaluatedProperties", "unevaluatedItems", "contentSchema", "additionalItems"]
const SCHEMA_LISTS = ["anyOf", "oneOf", "allOf", "prefixItems"]

const isGoogle = (model) => /^google\/|(?:^|\/)gemini/i.test(String(model ?? ""))

function pointerTarget(root, ref) {
  if (ref !== "#" && !ref.startsWith("#/")) return undefined
  let cur = root
  for (let tok of ref.split("/").slice(1)) {
    try {
      tok = decodeURIComponent(tok)
    } catch {}
    tok = tok.replaceAll("~1", "/").replaceAll("~0", "~")
    if (cur === null || typeof cur !== "object" || !Object.hasOwn(cur, tok)) return undefined
    cur = cur[tok]
  }
  return cur
}

function googleSchema(schema) {
  if (schema === null || typeof schema !== "object" || !JSON.stringify(schema).includes('"$ref"')) return schema
  const root = schema
  const walk = (s, open, depth) => {
    if (Array.isArray(s)) return s.map((v) => walk(v, open, depth))
    if (s === null || typeof s !== "object") return s
    let out = s
    if (typeof s.$ref === "string" && !(DEF_REF.test(s.$ref) && pointerTarget(root, s.$ref) !== undefined)) {
      const t = pointerTarget(root, s.$ref)
      if (t !== null && typeof t === "object" && !Array.isArray(t)) {
        const { $ref, ...notes } = s
        if (open.includes($ref) || depth >= 32) return typeof t.type === "string" ? { ...notes, type: t.type } : notes
        return walk({ ...t, ...notes }, [...open, $ref], depth + 1)
      }
    }
    out = { ...s }
    for (const k of SCHEMA_MAPS)
      if (out[k] && typeof out[k] === "object" && !Array.isArray(out[k]))
        out[k] = Object.fromEntries(Object.entries(out[k]).map(([n, v]) => [n, walk(v, open, depth)]))
    for (const k of SCHEMA_ONE) if (out[k] && typeof out[k] === "object") out[k] = walk(out[k], open, depth)
    for (const k of SCHEMA_LISTS) if (Array.isArray(out[k])) out[k] = out[k].map((v) => walk(v, open, depth))
    return out
  }
  return walk(schema, [], 0)
}

// noSurrogatePatterns is a tool's parameters with each pattern that names
// a UTF-16 surrogate left out. Command Code turns the whole request away
// for one: 400 "Invalid schema for function "mcp__rea__close_binary": a
// surrogate-range regex is not a valid regex" (Roing, #1604), REA's
// path guard ^[^\uD800-\uDFFF]*$, which WorkBuddy AI's DeepSeek refuses
// too (#1080). A regex that matches code points has no surrogates to name,
// so there is nothing to spell it as instead; the guard only narrows what
// a call may hold, and the tool's server still checks it. Only a pattern
// where a schema has one is looked at (a property named pattern, Grep's,
// is a property), every other keyword and pattern goes as it came, and
// the schema is copied where it changes, so the caller's is untouched.
const SURROGATE = /\\\\|\\u(?:[dD][89a-fA-F][0-9a-fA-F]{2}|\{0*[dD][89a-fA-F][0-9a-fA-F]{2}\})|\\x\{0*[dD][89a-fA-F][0-9a-fA-F]{2}\}|[\uD800-\uDFFF]/gu
const MAYBE_SURROGATE = /\\[ux]|[\uD800-\uDFFF]/u
const namesSurrogate = (p) => MAYBE_SURROGATE.test(p) && [...p.matchAll(SURROGATE)].some((m) => m[0] !== "\\\\")

const SCHEMA_KIND = new Map([...SCHEMA_MAPS.map((k) => [k, "map"]), ...SCHEMA_ONE.map((k) => [k, "one"]), ...SCHEMA_LISTS.map((k) => [k, "list"])])

function noSurrogatePatterns(schema) {
  const each = (s) => {
    let out = s
    for (let i = 0; i < s.length; i++) {
      const v = walk(s[i])
      if (v !== s[i]) (out === s ? (out = [...s]) : out)[i] = v
    }
    return out
  }
  const walk = (s) => {
    if (s === null || typeof s !== "object") return s
    if (Array.isArray(s)) return each(s)
    let out = s
    for (const k in s) {
      const v = s[k]
      if (k === "pattern") {
        if (typeof v === "string" && namesSurrogate(v)) {
          if (out === s) out = { ...s }
          delete out.pattern
        }
        continue
      }
      const kind = SCHEMA_KIND.get(k)
      if (!kind || v === null || typeof v !== "object") continue
      let next = v
      if (kind === "list") next = Array.isArray(v) ? each(v) : v
      else if (kind === "one") next = walk(v)
      else if (!Array.isArray(v))
        for (const n in v) {
          const w = walk(v[n])
          if (w !== v[n]) (next === v ? (next = { ...v }) : next)[n] = w
        }
      if (next !== v) (out === s ? (out = { ...s }) : out)[k] = next
    }
    return out
  }
  return walk(schema)
}


export { THINK_OFF, GO_MODELS, FREE, refuses, googleSchema, noSurrogatePatterns };
