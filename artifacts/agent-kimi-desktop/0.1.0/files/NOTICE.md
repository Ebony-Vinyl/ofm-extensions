# Source notice

Reference: `@magpie-community/agent-kimi-desktop@0.1.7`, license `MIT` as declared by its local package.json.
Repository: `magpie-community/plugins`, commit `d065859462647722214164d5112279815d70d0c5`, directory `packages/kimi-desktop`.

Independently reimplemented MIT-licensed OFM code. Upstream is a local behavioral reference only, not a runtime dependency or translated source. No upstream icon, parser, launcher, bridge or executable is redistributed. No network/GitHub access or user credential reads were performed.

API3 AgentDescriptor contains only SDK fields; native application hints are separate pure data. Worker onEvent always reports applied:false. Only the explicitly authorized host configuration port may apply a plan and privately bind credentials. That port must enforce fixed targets, installation/version checks, ACL/symlink safety, ownership, idempotency, CAS, durable recovery and scoped restore. Session end never disconnects automatically.

Scope and reviewed limitations:

kimi-desktop.agent.js:2-24: preserves Work-only opt-in connection, enabled/model/gateway.url and private gateway.key. Login, Chat, cloud Claw, application resources and billing stay outside scope.
README.md:15-61: plans primary/secondary preferences and catalog-validated options, not live routing. Secondary requires explicit kimi-code-v2 runtime. Authenticated role tokens/MACs, tool/history translation, idle RPCs, plugin provenance, retirement grace, reload acknowledgements and restart recovery require a reviewed native Work port; no upstream bridge code is included.
README.md:59-69: current upstream does not add native model definitions or secondary_model pools; historical snapshots carry restoration obligations only. OFM does not recreate that obsolete pool approach. Native port must retain any historical restore obligations and enforce requested messages/count_tokens budgets before generation.
Upstream capability defect, catalog.mjs:70-71: runtime invents 131072 context and potentially 8192 output fallbacks. OFM treats unknown capacities as unknown. runtime-family.mjs:6-12 infers legacy without evidence; OFM returns unknown and refuses explicit secondary activation.
adapter.mjs:150-157,174-203: numeric-loopback gateway and platform/userData/daimon-storage discovery need native validation. This package reads no process metadata or local credentials; native discovery/proxy/RPC/settings UI/live inference remain NOT_READY/NOT_RUN. Saving a plan is not working Kimi inference.

Production wiring: NOT_CONNECTED. Native configuration: NOT_READY. Real upstream/application acceptance: NOT_RUN. Fixture success is not real service acceptance. See source.json.
