// Frozen Droid model registry and promotion rules retained from the MIT source; see NOTICE.md.
const API="https://api.factory.ai";
const ANTHROPIC = { npm: "@ai-sdk/anthropic", api: API + "/api/llm/a/v1" }
const RESPONSES = { npm: "@ai-sdk/openai", api: API + "/api/llm/o/v1" }
const CHAT = { npm: "@ai-sdk/openai-compatible", api: API + "/api/llm/o/v1" }
// Gemini's go to Factory's /api/llm/g/v1/generate, the model in the body
// (geminiBody); the AI SDK's Google package asks for :streamGenerateContent
// under models/, which send() takes there
const GEMINI = { npm: "@ai-sdk/google", api: API + "/api/llm/g/v1" }

const E5 = ["low", "medium", "high", "xhigh", "max"]
const E6 = ["none", "low", "medium", "high", "xhigh", "max"]
const E4 = ["low", "medium", "high", "xhigh"]

// The models droid's /model picker offers, less auto (droid picks it client
// side): id, name, the wire droid sends it on, the vendor it names in
// x-api-provider, context, output, reasoning efforts, images. Haiku 5.5 and
// Mistral Large 4 are droid 0.240.0's (models.test.mjs reads its registry);
// GPT-6 Astra Ultra Fast, new there too, stays out: droid offers it only
// after the user accepts Factory's high-cost terms for it
// (explicitOptInRequirement). Gemini's are droid 0.241.1's, as magpie's
// built-in has them (yetone/magpie#2080); Gemini 4 Argon is behind a
// feature flag of Factory's there, so an account it isn't on for may be
// refused it. The Fast Mode models are droid 0.240.0's (fastBody; testdata/
// droid-0.240.0-fast.txt), at their base model's limits and efforts as
// droid has them. Left out: Opus 4.6/4.7 Fast and GPT-5.4 Mini Fast (their
// base models aren't offered). droid 1.7.0's new models (testdata/
// droid-1.7.0-models.txt) are offered where droid 1.7.0 lists them for an
// account with no special access: Fable 5.2, Kimi K3.1 Pro, Nemotron 3.5
// Super, MiniMax M3.1 Flash, Inkling, Muse Spark 1.2, Beam 1.0, and GPT-6
// Sol, GPT-6 Luna, GPT-5.6 Sol and GLM-5.2 Fast (GLM-5.2 Fast at its own
// limits). Left out: GPT-6.1 Sol Ultra Fast (high-cost terms, as Astra's)
// and Muse Spark 1.3 (Responses on Google, a route the plugin has no wire
// for). droid has no endpoint that lists models: its registry is compiled
// in, and Factory's feature flags only switch entries of it on, so this
// list is brought up to each droid release's (testdata/droid-1.21.1-
// models.txt, whose picker models.test.mjs holds the list to). droid
// 1.14.0 to 1.21.1 add GPT-6.2 Astra and Sol with their Fast Modes, Gemini
// 4 Neon, and offer GPT-6.1 Terra and Muse Spark Open, each behind a
// feature flag of Factory's as Argon, Carbon and Hydrogen are: an account
// it isn't on for may be refused it (will930128 on X, #1297). Left out:
// GPT-6.2 Astra Ultra Fast (high-cost terms) and GPT-6.2 Sol Ultra Fast
// (the ultrafast service tier, which the plugin doesn't send).
const MODELS = [
  ["claude-fable-5.1", "Fable 5.1", ANTHROPIC, "anthropic", 867000, 128000, E5, true, 4],
  ["claude-fable-5", "Fable 5", ANTHROPIC, "anthropic", 867000, 128000, E5, true, 4],
  ["claude-opus-5-5", "Opus 5.5", ANTHROPIC, "anthropic", 872000, 128000, E5, true, 1.6],
  ["claude-opus-5", "Opus 5", ANTHROPIC, "anthropic", 867000, 128000, E5, true, 2],
  ["claude-opus-4-8", "Opus 4.8", ANTHROPIC, "anthropic", 867000, 128000, E5, true, 2],
  ["claude-sonnet-5-5", "Sonnet 5.5", ANTHROPIC, "anthropic", 872000, 128000, E5, true, 0.8],
  ["claude-sonnet-5", "Sonnet 5", ANTHROPIC, "anthropic", 872000, 128000, E5, true, 0.8],
  ["claude-sonnet-4-6", "Sonnet 4.6", ANTHROPIC, "anthropic", 931000, 64000, ["low", "medium", "high", "max"], true, 1.2],
  ["claude-haiku-5-5", "Haiku 5.5", ANTHROPIC, "anthropic", 872000, 128000, E5, true, 0.04],
  ["claude-haiku-4-5-20251001", "Haiku 4.5", ANTHROPIC, "anthropic", 0, 0, ["low", "medium", "high"], true, 0.4],
  ["gpt-6.1-sol", "GPT-6.1 Sol", RESPONSES, "openai", 1050000, 128000, E5, true, 0.8],
  ["gpt-6-sol", "GPT-6 Sol", RESPONSES, "openai", 1050000, 128000, E6, true, 0.8],
  ["gpt-6-astra", "GPT-6 Astra", RESPONSES, "openai", 1050000, 128000, E5, true, 4],
  ["gpt-6-luna", "GPT-6 Luna", RESPONSES, "openai", 1050000, 128000, E6, true, 0.04],
  ["gpt-5.6-sol", "GPT-5.6 Sol", RESPONSES, "openai", 1050000, 128000, E6, true, 2],
  ["gpt-5.6-terra", "GPT-5.6 Terra", RESPONSES, "openai", 1050000, 128000, E6, true, 0.8],
  ["gpt-5.6-luna", "GPT-5.6 Luna", RESPONSES, "openai", 1050000, 128000, E6, true, 0.08],
  ["gpt-5.5", "GPT-5.5", RESPONSES, "openai", 1050000, 128000, E4, true, 2],
  ["gpt-5.4", "GPT-5.4", RESPONSES, "openai", 1050000, 128000, E4, true, 1],
  ["gpt-5.3-codex", "GPT-5.3-Codex", RESPONSES, "openai", 400000, 128000, E4, true, 0.7],
  ["grok-4.7", "Grok 4.7", RESPONSES, "xai", 500000, 63356, E4, true, 0.8],
  ["grok-4.6", "Grok 4.6", RESPONSES, "xai", 200000, 63356, E4, true, 0.8],
  // reasoning is mandatory on GLM-5.3 and GLM-5.3-Flash (Fireworks turns
  // none away): low is their least. GLM-5.2, Kimi K3 and DeepSeek V4.1
  // Flash stop thinking at none, droid's "off" (yetone/magpie#899).
  ["glm-5.3", "GLM-5.3", CHAT, "fireworks", 1040000, 131072, ["low", "high", "max"], false, 0.56],
  ["glm-5.3-flash", "GLM-5.3-Flash", CHAT, "fireworks", 1048576, 131072, ["low", "high", "max"], true, 0.06],
  ["glm-5.2", "GLM-5.2", CHAT, "baseten", 1040000, 131072, ["none", "high", "max"], false, 0.56],
  ["kimi-k3.1-pro", "Kimi K3.1 Pro", CHAT, "fireworks", 1000000, 131072, ["low", "high", "max"], true, 0.8],
  ["kimi-k3", "Kimi K3", CHAT, "fireworks", 262144, 65536, ["none", "low", "high", "max"], true, 1.2],
  ["deepseek-v4.1-flash", "DeepSeek V4.1 Flash", CHAT, "fireworks", 1040000, 131072, ["none", "low", "high", "max"], true, 0.12],
  ["deepseek-v4.1-flash-1017", "DeepSeek V4.1 Flash 1017", CHAT, "fireworks", 1040000, 131072, ["none", "low", "high", "max"], true, 0.12],
  ["qwen3.8-max", "Qwen3.8 Max", CHAT, "fireworks", 262144, 131072, ["low", "medium", "xhigh"], false, 0.8],
  ["minimax-m3.1-flash", "MiniMax M3.1 Flash", CHAT, "fireworks", 1000000, 131072, E5, true, 0.06],
  ["minimax-m3", "MiniMax M3", CHAT, "fireworks", 512000, 64000, ["high"], true, 0.12],
  ["minimax-m2.7", "MiniMax M2.7", ANTHROPIC, "fireworks", 196600, 64000, ["high"], false, 0.12],
  ["mistral-large-4", "Mistral Large 4", CHAT, "mistral", 524288, 64000, ["high"], true, 0.544],
  ["mistral-medium-3.5", "Mistral Medium 3.5", CHAT, "mistral", 256000, 64000, ["high"], true, 0.6],
  ["nemotron-3.5-super", "Nemotron 3.5 Super", CHAT, "baseten", 1000000, 65536, ["high"], true, 0.08],
  ["nemotron-3-ultra", "Nemotron 3 Ultra", CHAT, "baseten", 202000, 65536, ["high"], false, 0.24],
  ["inkling", "Inkling", CHAT, "fireworks", 1040000, 32768, ["minimal", "low", "medium", "high", "xhigh", "max"], true, 0.4],
  ["muse-spark-1.2", "Muse Spark 1.2", CHAT, "fireworks", 1040000, 131072, E4, false, 0.5],
  ["beam-1.0", "Beam 1.0", CHAT, "baseten", 1048576, 32768, E5, false, 0.52],
  ["gemini-4-argon", "Gemini 4 Argon", GEMINI, "google", 1000000, 65536, ["low", "medium", "high"], true, 1.6],
  ["gemini-3.1-pro-preview", "Gemini 3.1 Pro", GEMINI, "google", 1000000, 65536, ["low", "medium", "high"], true, 0.8],
  ["gemini-3.8-flash", "Gemini 3.8 Flash", GEMINI, "google", 1000000, 65536, ["low", "medium", "high"], true, 0.6],
  ["gemini-3.7-flash", "Gemini 3.7 Flash", GEMINI, "google", 1000000, 65536, ["low", "medium", "high"], true, 0.6],
  ["gemini-3.6-flash", "Gemini 3.6 Flash", GEMINI, "google", 1000000, 65536, ["low", "medium", "high"], true, 0.6],
  ["gemini-3.5-flash", "Gemini 3.5 Flash", GEMINI, "google", 1000000, 65536, ["minimal", "low", "medium", "high"], true, 0.6],
  ["gemini-3-flash-preview", "Gemini 3 Flash", GEMINI, "google", 1000000, 65536, ["minimal", "low", "medium", "high"], true, 0.2],
  // after the rest, as the Fast Mode models are: first, it would push
  // GLM-5.3-Flash out of magpie's first 24 (#119)
  ["claude-fable-5.2", "Fable 5.2", ANTHROPIC, "anthropic", 867000, 128000, E5, true, 3.2],
  // Droid 1.7.1 adds Carbon behind Factory's Gemini4Carbon feature flag.
  ["gemini-4-carbon", "Gemini 4 Carbon", GEMINI, "google", 1000000, 65536, ["low", "medium", "high"], true, 1.6],
  // Droid 1.10.0 adds Hydrogen, the head of the Flash line, behind Factory's
  // Gemini4Hydrogen feature flag (#1073).
  ["gemini-4-hydrogen", "Gemini 4 Hydrogen", GEMINI, "google", 1000000, 65536, E4, true, 0.6],
  // droid 1.14.0 to 1.21.1's, after the rest for the same reason
  ["gpt-6.2-astra", "GPT-6.2 Astra", RESPONSES, "openai", 1050000, 128000, E5, true, 3.2],
  ["gpt-6.2-sol", "GPT-6.2 Sol", RESPONSES, "openai", 1050000, 128000, E5, true, 0.8],
  ["gpt-6.1-terra", "GPT-6.1 Terra", RESPONSES, "openai", 1050000, 128000, E6, true, 0.4],
  ["gemini-4-neon", "Gemini 4 Neon", GEMINI, "google", 1048576, 65536, E4, true, 1.2],
  ["muse-spark-open", "Muse Spark Open", CHAT, "baseten", 1040000, 131072, E5, true, 0.5],
  // droid 1.39.0's (testdata/droid-1.39.0-models.json), before the Fast Mode
  // models so magpie's first 24 stay as they were.
  ["claude-opus-5-6", "Opus 5.6", ANTHROPIC, "anthropic", 872000, 128000, E5, true, 1.6],
  ["claude-sonnet-5-6", "Sonnet 5.6", ANTHROPIC, "anthropic", 872000, 128000, E5, true, 0.8],
  ["deepseek-v4.1-flash-1214", "DeepSeek V4.1 Flash 1214", CHAT, "baseten", 1040000, 131072, ["none", "low", "high", "max"], true, 0.1],
  // The Fast Mode models come last: magpie shows a provider with no models
  // picked only the first 24 of its list, and placed beside their base
  // models in 0.1.27 they pushed GPT-5.3-Codex, Grok 4.7, Grok 4.6, GLM-5.3
  // and GLM-5.3-Flash out of it (#119, psylch). A Fast Mode model costs more credits, so it is the one
  // to pick; asking its base model for fast reaches it all the same
  // (fastBody).
  ["claude-opus-5-5-fast", "Opus 5.5 Fast Mode", ANTHROPIC, "anthropic", 872000, 128000, E5, true, 3.2],
  ["claude-opus-5-fast", "Opus 5 Fast Mode", ANTHROPIC, "anthropic", 867000, 128000, E5, true, 4],
  ["claude-opus-4-8-fast", "Opus 4.8 Fast Mode", ANTHROPIC, "anthropic", 867000, 128000, E5, true, 4],
  ["gpt-5.5-fast", "GPT-5.5 Fast Mode", RESPONSES, "openai", 1050000, 128000, E4, true, 5],
  ["gpt-5.4-fast", "GPT-5.4 Fast Mode", RESPONSES, "openai", 1050000, 128000, E4, true, 2],
  ["gpt-5.3-codex-fast", "GPT-5.3-Codex Fast Mode", RESPONSES, "openai", 400000, 128000, E4, true, 1.4],
  ["gpt-6-sol-fast", "GPT-6 Sol Fast Mode", RESPONSES, "openai", 1050000, 128000, E6, true, 1.6],
  ["gpt-6-luna-fast", "GPT-6 Luna Fast Mode", RESPONSES, "openai", 1050000, 128000, E6, true, 0.08],
  ["gpt-5.6-sol-fast", "GPT-5.6 Sol Fast Mode", RESPONSES, "openai", 1050000, 128000, E6, true, 4],
  ["glm-5.2-fast", "GLM-5.2 Fast", CHAT, "baseten", 524288, 131072, ["none", "high", "max"], false, 0.84],
  ["gpt-6.2-astra-fast", "GPT-6.2 Astra Fast Mode", RESPONSES, "openai", 1050000, 128000, E5, true, 6.4],
  ["gpt-6.2-sol-fast", "GPT-6.2 Sol Fast Mode", RESPONSES, "openai", 1050000, 128000, E5, true, 1.6],
].map(([id, name, wire, upstream, context, output, efforts, images, rate]) => ({ id, name, wire, upstream, context, output, efforts, images, rate }))

// Model makers, not API hosts: e.g. GLM and Kimi both use Fireworks.
const MODEL_FAMILIES = [
  "claude-fable-", "claude-opus-", "claude-sonnet-", "claude-haiku-",
  "gpt-", "gemini-", "grok-", "glm-", "kimi-", "deepseek-", "qwen",
  "minimax-", "mistral-", "nemotron-", "muse-", "inkling", "beam-",
]
const MODEL_ORDER = "group_models_by_company"
function groupedModels(models) {
  const family = (id) => {
    const index = MODEL_FAMILIES.findIndex((prefix) => id.startsWith(prefix))
    return index < 0 ? MODEL_FAMILIES.length : index
  }
  const base = (id) => id.replace(/-fast$/, "")
  return Object.fromEntries(Object.entries(models).sort(([a], [b]) => {
    const group = family(a) - family(b)
    if (group) return group
    const aa = base(a), bb = base(b)
    if (aa === bb) return Number(a.endsWith("-fast")) - Number(b.endsWith("-fast"))
    return bb.localeCompare(aa, "en", { numeric: true })
  }))
}

const byId = new Map(MODELS.map((m) => [m.id, m]))

// A Fast Mode model is its base model served faster for more credits.
// droid sends the Fast Mode id itself as the model; on Anthropic's wire with
// speed "fast" and the fast-mode beta (anthropicFastMode), on OpenAI's with
// service_tier "priority" (its apiRequest). FAST_OF is a base model's Fast
// Mode id.
const FAST_BETA = "fast-mode-2026-02-01"
const FAST_OF = new Map(MODELS.filter((m) => m.id.endsWith("-fast")).map((m) => [m.id.slice(0, -"-fast".length), m.id]))
const PROMOTIONS = [
  { id: "gpt-5.6-sol", discount: 0.2, from: "2026-08-22T00:00:00Z", to: "2026-11-22T00:00:00Z" },
  { id: "gpt-5.6-sol-fast", discount: 0.2, from: "2026-08-22T00:00:00Z", to: "2026-11-22T00:00:00Z" },
  { id: "mistral-large-4", discount: 0.5, from: "2026-10-06T00:00:00Z", to: "2026-10-20T00:00:00Z" },
  { id: "gemini-4-argon", discount: 0.5, from: "2026-10-13T16:00:00Z", to: "2026-12-01T08:00:00Z" },
  { id: "gemini-4-carbon", discount: 0.5, from: "2026-11-10T16:00:00Z", to: "2026-12-01T08:00:00Z" },
  { id: "gemini-3.8-flash", discount: 0.5, from: "2026-08-17T21:10:19Z", to: "2027-01-01T08:00:00Z" },
  { id: "gemini-3.7-flash", discount: 0.5, from: "2026-08-17T21:10:19Z", to: "2027-01-01T08:00:00Z" },
]

// rateOf is a model's price as magpie keeps it: rate, the token multiplier a
// request costs now, and rateWas, the multiplier before a promotion running
// now (0: none). droid reads it the same way (ib(cost, now)): the first
// promotion that has started and not ended takes its discount off the
// multiplier.
function rateOf(m, now = Date.now()) {
  const p = PROMOTIONS.find((p) => p.id === m.id && now >= Date.parse(p.from) && now < Date.parse(p.to))
  if (!p) return { rate: m.rate, rateWas: 0 }
  return { rate: Number((m.rate * (1 - p.discount)).toFixed(4)), rateWas: m.rate }
}
export { MODELS, byId, ANTHROPIC, RESPONSES, CHAT, GEMINI, FAST_BETA, FAST_OF, rateOf, groupedModels }
