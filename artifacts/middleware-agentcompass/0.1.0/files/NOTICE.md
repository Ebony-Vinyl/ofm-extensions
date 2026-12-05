# Source notice

This independently written OFM API3 enhancement was informed by
`@magpie-community/gateway-agentcompass@0.2.1` (declared MIT in package.json),
`magpie-community/plugins`, commit `d065859462647722214164d5112279815d70d0c5`,
directory `packages/agentcompass`. The upstream files were only
read locally; no upstream runtime is imported or executed. Locally recomputed
source digests and the exact reviewed files are recorded in source.json. No
network, npm install, private credentials or browser data were used.

The OFM implementation is MIT licensed independently of the source reference.
It uses only relative static imports, pure JavaScript and explicitly injected
host services. Fixture delivery ports are not evidence of a live integration.
Production registration is NOT_CONNECTED; real upstream acceptance is NOT_RUN.

## Scope and deliberate differences

- SDK spec.mjs:171-175 has no routing strategy, provider-refinement or account-allocation contribution; spec.mjs:131-134 has no onProvider/onAccount event. Upstream src/middleware.js:731-956 provider/account/pool strategies and /v1/systemone server are not installed or emulated.
- Local selection uses explicitly configured four-axis scores, price, latency and quota availability; it does not copy the upstream benchmark catalog, full standard-deviation/economy optimizer, quota files or classifier. Upstream src/candidate-ranking.js:17-29,59-129 uses a substantially richer net-score model. Configured numeric metadata is administrator supplied, not independently verified provider evidence.
- As upstream src/profiler-core.js:4-7 and src/middleware.js:7-12 require, no text-based task classifier is fabricated: absent structured axis_demand means no reroute. Nonvirtual models stay fixed unless explicitly opted in. Partial simplified profiles are a local interface, not upstream classifier-schema parity.
- OFM sets a bare configured model id plus protocol effort fields; it does not invent gateway colon suffix parsing (upstream src/middleware.js:166-218). Current product-models.mjs:79 only resolves a changed model within the already selected provider, not global cross-provider routing.
- Continuity is bounded session/account-local memory, not upstream warm-cache/token-watermark/economic hold logic. A failed response invalidates affinity; cleanup/session-end/close release state. No live quota polling, external classification, signed approval or persistent continuity port is exposed by loader.mjs:60-62,93,134.
