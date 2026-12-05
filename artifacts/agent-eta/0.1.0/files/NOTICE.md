# Source notice

Reference: `@magpie-community/agent-eta@0.1.0`, license `MIT` as declared by its local package.json.
Repository: `magpie-community/plugins`, commit `d065859462647722214164d5112279815d70d0c5`, directory `packages/eta`.

Independently reimplemented MIT-licensed OFM code. Upstream is a local behavioral reference only, not a runtime dependency or translated source. No upstream icon, parser, launcher, bridge or executable is redistributed. No network/GitHub access or user credential reads were performed.

API3 AgentDescriptor contains only SDK fields; native application hints are separate pure data. Worker onEvent always reports applied:false. Only the explicitly authorized host configuration port may apply a plan and privately bind credentials. That port must enforce fixed targets, installation/version checks, ACL/symlink safety, ownership, idempotency, CAS, durable recovery and scoped restore. Session end never disconnects automatically.

Scope and reviewed limitations:

eta.agent.js:2-28 and README.md:9,23-46: retains stable ~/.config/eta/magpie.json version:1, same-machine HTTP origin and application-owned model selection. Eta >=0.1.164 fetches the visible /v1/models catalog; restart required. No remote Bots/WSL/direct fallback or execution is provided.
README.md:30-36: preserve integration values/unrelated fields and existing empty object to avoid reactivating stale XDG configuration. Upstream key-based ownership (README.md:32) cannot detect edits retaining the key; OFM requires private journal/CAS and refuses changed managed values.
eta.agent.js:18-24 validates concrete keys in-worker; OFM never receives one and declares only an apiKey private binding. Parsed clean loopback URLs produce an origin-only plan, not a /v1 base.

Production wiring: NOT_CONNECTED. Native configuration: NOT_READY. Real upstream/application acceptance: NOT_RUN. Fixture success is not real service acceptance. See source.json.
