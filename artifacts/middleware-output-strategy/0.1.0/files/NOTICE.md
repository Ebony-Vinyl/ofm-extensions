# Source notice

This independently written OFM API3 enhancement was informed by
`@magpie-community/middleware-output-strategy@0.2.3` (declared MIT in package.json),
`magpie-community/plugins`, commit `d065859462647722214164d5112279815d70d0c5`,
directory `packages/output-strategy`. The upstream files were only
read locally; no upstream runtime is imported or executed. Locally recomputed
source digests and the exact reviewed files are recorded in source.json. No
network, npm install, private credentials or browser data were used.

The OFM implementation is MIT licensed independently of the source reference.
It uses only relative static imports, pure JavaScript and explicitly injected
host services. Fixture delivery ports are not evidence of a live integration.
Production registration is NOT_CONNECTED; real upstream acceptance is NOT_RUN.

## Scope and deliberate differences

- Upstream apply.js:112-143 and catalog.js:269-318 define seven opt-in styles. OFM independently paraphrases the style instructions rather than copying third-party prompt assets; exact wording and downstream model behavior are not asserted.
- The selection page in upstream package.json:25-29 is not shipped: this nine-file middleware exposes API3 config JSON instead. SDK spec.mjs:139-142 requires a real page entry for a page contribution, so no placeholder page is declared.
- Responses instructions remain unchanged, with styles inserted as a developer input item (upstream apply.js:103-106,125-134). Gemini systemInstruction injection is not part of the reviewed upstream apply.js contract and is not invented.
