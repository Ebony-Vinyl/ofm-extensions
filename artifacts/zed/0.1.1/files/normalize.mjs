// Retained pure Zed request normalizers from the frozen MIT source; see NOTICE.md.
import { breakToolRefLoops } from './ref-loops.mjs'
function systemBlocks(content) {
  if (typeof content === "string") return content ? [{ type: "text", text: content }] : []
  if (!Array.isArray(content)) return []
  return content.filter((b) => b && typeof b === "object" && !(b.type === "text" && !b.text))
}

function asBlocks(content) {
  if (Array.isArray(content)) return content
  if (typeof content === "string" && content) return [{ type: "text", text: content }]
  return []
}

function withoutSystemTurns(messages) {
  if (!messages.some((m) => m?.role === "system")) return messages
  const out = []
  let pending = [] // system text waiting for the user message after it
  for (const m of messages) {
    if (m?.role === "system") {
      const blocks = systemBlocks(m.content)
      if (!blocks.length) continue
      const prev = out.at(-1)
      if (prev?.role === "user" && !pending.length) prev.content = [...asBlocks(prev.content), ...blocks]
      else pending.push(...blocks)
      continue
    }
    if (pending.length) {
      if (m?.role === "user") {
        const c = asBlocks(m.content)
        let i = 0
        while (i < c.length && c[i]?.type === "tool_result") i++
        out.push({ ...m, content: [...c.slice(0, i), ...pending, ...c.slice(i)] })
        pending = []
        continue
      }
      out.push({ role: "user", content: pending })
      pending = []
    }
    out.push(m)
  }
  if (pending.length) {
    const prev = out.at(-1)
    if (prev?.role === "user") prev.content = [...asBlocks(prev.content), ...pending]
    else out.push({ role: "user", content: pending })
  }
  return out
}

// Zed's cloud parses a Google request with its own serde enums (zed
// crates/google_ai), which take fewer spellings than Google's API does:
// ThinkingLevel is UPPERCASE only (MINIMAL, LOW, MEDIUM, HIGH) and
// FunctionCallingMode lowercase only (auto, any, none).
//   - The tool-calling mode, as the AI SDK and magpie's Code Assist envelope
//     write it (AUTO, ANY, NONE), was answered 400 "failed to parse Google AI
//     request: unknown variant `AUTO`, expected one of `auto`, `any`, `none`",
//     so every turn that declared a tool failed (atticuskk, magpie#4657).
//     VALIDATED, which Zed has no variant for, is asked as auto.
//   - The thinking level, as the AI SDK and magpie's own translation write it
//     (high), was answered "unknown variant `high`, expected one of
//     `MINIMAL`, `LOW`, `MEDIUM`, `HIGH`" (#215). An empty one is left out.
// geminiEnums spells both as Zed takes them (ump45nose, #587).
const ZED_MODE = { AUTO: "auto", ANY: "any", NONE: "none", VALIDATED: "auto", MODE_UNSPECIFIED: "auto" }

function geminiEnums(req) {
  const tc = req.generationConfig?.thinkingConfig
  if (tc && typeof tc.thinkingLevel === "string") {
    if (tc.thinkingLevel) tc.thinkingLevel = tc.thinkingLevel.toUpperCase()
    else delete tc.thinkingLevel
  }
  const fc = req.toolConfig?.functionCallingConfig
  if (fc && typeof fc.mode === "string") fc.mode = ZED_MODE[fc.mode.toUpperCase()] ?? fc.mode.toLowerCase()
}

// providerRequest is the request as Zed takes it for its provider's API,
// and whether the caller asked for a stream (Zed always streams).
function providerRequest(wire, req, model) {
  switch (wire) {
    case "anthropic": {
      const stream = !!req.stream
      // Zed's cloud parses context_management into its own enum (zed
      // crates/anthropic), which has only compact_20260112, and edits is
      // required: any other edit (Claude Code's clear_thinking_20251015,
      // clear_tool_uses_20250919) is answered 400 "unknown variant …,
      // expected `compact_20260112`" (nllay, #636). Only compaction goes on,
      // and without one the field is left out.
      if ("context_management" in req) {
        const cm = req.context_management
        const edits = Array.isArray(cm?.edits) ? cm.edits.filter((e) => e?.type === "compact_20260112") : []
        if (edits.length) req.context_management = { ...cm, edits }
        else delete req.context_management
      }
      // Zed's cloud parses thinking.display into its own enum too, which has
      // only omitted and summarized: Claude Code's "updates" was answered 400
      // "unknown variant `updates`, expected `omitted` or `summarized`"
      // (gogoing1024, #708). "highlights" goes as summarized, the thinking
      // still shown; "updates" or any other is left out, as Claude Code
      // itself sends it again after Anthropic's API refuses one.
      const th = req.thinking
      if (th && typeof th === "object" && "display" in th && th.display !== "omitted" && th.display !== "summarized") {
        if (th.display === "highlights") th.display = "summarized"
        else delete th.display
      }
      // Zed's Anthropic request has no stream field: the cloud always streams
      delete req.stream
      // Zed's cloud refuses a tool result without is_error ("missing field
      // `is_error`"), which Anthropic's own API leaves out when it is false
      for (const m of req.messages ?? []) {
        for (const b of Array.isArray(m?.content) ? m.content : []) {
          if (b?.type === "tool_result" && !("is_error" in b)) b.is_error = false
        }
      }
      if (Array.isArray(req.messages)) req.messages = withoutSystemTurns(req.messages)
      // Zed's cloud takes a message's content as blocks only: a string, which
      // Anthropic's own API takes as one text block, is answered 400 "failed
      // to parse Anthropic request: invalid type: string, expected a
      // sequence" (magpie's model test sends "hi" so; Been on Discord)
      for (const m of Array.isArray(req.messages) ? req.messages : []) {
        if (typeof m?.content === "string") m.content = asBlocks(m.content)
      }
      return { req, stream }
    }
    case "responses": {
      const stream = !!req.stream
      req.stream = true
      return { req, stream }
    }
    case "chat": {
      const stream = !!req.stream
      req.stream = true
      // as Zed writes an xAI request
      if ("max_tokens" in req) {
        req.max_completion_tokens = req.max_tokens
        delete req.max_tokens
      }
      return { req, stream }
    }
    case "gemini": {
      delete req.session_id
      delete req.sessionId
      req.model = "models/" + model
      geminiEnums(req)
      // a tool schema whose $refs loop through required fields (Codex's request_environment_input) is answered 400
      // "ref loops are only supported if they include optional or nullable property values" by Google for the whole
      // request: such loops are broken (ref-loops.mjs, plugins#2183); a schema without one goes as it came
      return { req: breakToolRefLoops(req).body }
    }
  }
}

export { providerRequest }
