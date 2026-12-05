# Source notice

This independently written OFM API3 enhancement was informed by
`@magpie-community/middleware-company-guard@0.4.8` (declared MIT in package.json),
`magpie-community/plugins`, commit `d065859462647722214164d5112279815d70d0c5`,
directory `packages/company-guard`. The upstream files were only
read locally; no upstream runtime is imported or executed. Locally recomputed
source digests and the exact reviewed files are recorded in source.json. No
network, npm install, private credentials or browser data were used.

The OFM implementation is MIT licensed independently of the source reference.
It uses only relative static imports, pure JavaScript and explicitly injected
host services. Fixture delivery ports are not evidence of a live integration.
Production registration is NOT_CONNECTED; real upstream acceptance is NOT_RUN.

## Scope and deliberate differences

- Upstream src/company-guard.js:85-95 generates keyed HMAC aliases; OFM instead keeps opaque ordinal labels in bounded account/session-local memory. Labels are not cryptographic or compatible with NERO tokens, and must not be treated as authenticated proofs. No upstream cryptographic implementation is copied.
- Recognition is intentionally bounded to configured names/aliases and conservative legal-name suffixes. The complete task-alias inference and generic-role heuristics in upstream src/policy.js:90-214 are not reproduced; rule-based matching can miss names and is not a complete DLP boundary.
- Signed grants, local receipt pages, authorization stores and prepared-result MAC handoffs (upstream src/company-guard.js:22-57,263-309) need an authenticated local approval/storage bridge. SDK spec.mjs:131-134 and loader.mjs:93,134 expose no such port. OFM never treats request text or client metadata as authorization; legacy proof fields are rejected.
- Native streamed text restoration preserves ExecuteEvent identity. A finish with a partial label fails RESTORATION_INCOMPLETE rather than adding text to a finish event; SDK spec.mjs:216-224 and product-models.mjs:95-99 bind type/requestId/sequence. Full wire events are available through an explicit events array, not automatic wire interception.
- Signed thinking that would require masking is refused, not rewritten. Images/opaque media/identifiers are preserved and may contain unrecognized names. Session-end and close remove aliases; cleanup removes request carries but deliberately retains session aliases.
