# Source notice

This independently written OFM API3 enhancement was informed by
`@magpie-community/middleware-fovea@0.2.5` (declared MIT in package.json),
`magpie-community/plugins`, commit `d065859462647722214164d5112279815d70d0c5`,
directory `packages/fovea`. The upstream files were only
read locally; no upstream runtime is imported or executed. Locally recomputed
source digests and the exact reviewed files are recorded in source.json. No
network, npm install, private credentials or browser data were used.

The OFM implementation is MIT licensed independently of the source reference.
It uses only relative static imports, pure JavaScript and explicitly injected
host services. Fixture delivery ports are not evidence of a live integration.
Production registration is NOT_CONNECTED; real upstream acceptance is NOT_RUN.

## Scope and deliberate differences

- The token window is an estimate from recursive string/node size divided by four, not a provider tokenizer (upstream fovea.middleware.js:127-143,638-651). Thresholds are character estimates; no guaranteed token saving is claimed.
- State markers exempt only assistant/model-owned text and release the raw task, matching upstream fovea.middleware.js:177-215. Saccade auto uses lexical overlap and ignores harness-only reminders; it is a heuristic, not a semantic classifier.
- Replies are never transformed (upstream fovea.middleware.js:47-59). The upstream evidence page and benchmark runner are not shipped; only the SDK spec.mjs:131-134 messages hook is contributed.
- Invalid/unknown config and unsafe JSON fail explicitly instead of upstream silent fallback/catch (upstream fovea.middleware.js:66-125,654-666). Regular expressions are trusted administrator inputs; length limits cannot eliminate catastrophic backtracking.
