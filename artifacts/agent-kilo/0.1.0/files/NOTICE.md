# Source notice

Reference: `@magpie-community/agent-kilo@0.1.0`, license `MIT` as declared by its local package.json.
Repository: `magpie-community/plugins`, commit `d065859462647722214164d5112279815d70d0c5`, directory `packages/kilo`.

Independently reimplemented MIT-licensed OFM code. Upstream is a local behavioral reference only, not a runtime dependency or translated source. No upstream icon, parser, launcher, bridge or executable is redistributed. No network/GitHub access or user credential reads were performed.

API3 AgentDescriptor contains only SDK fields; native application hints are separate pure data. Worker onEvent always reports applied:false. Only the explicitly authorized host configuration port may apply a plan and privately bind credentials. That port must enforce fixed targets, installation/version checks, ACL/symlink safety, ownership, idempotency, CAS, durable recovery and scoped restore. Session end never disconnects automatically.

Scope and reviewed limitations:

kilo.agent.js:7-30,40-66: retains kilo binary, JSONC target, magpie/ selection, OpenAI-compatible provider subtree, image metadata and ordered effort variants. Library/MCP paths are not written or executed.
Upstream capability defect, kilo.agent.js:43,48: tool_call is always true and missing output becomes 0. OFM only declares explicitly supplied tools capabilities and omits unknown output; known output is capped at known context.
kilo.agent.js:41,50-55 assigns catalog/effort identifiers into normal objects. OFM refuses pollution identifiers and uses Map/Object.fromEntries while preserving literal toString IDs; selected routes absent from the catalog are included.
README.md:42-54: global configuration is a default, project .kilo may win. Native port must preserve JSONC comments/unrelated settings, bind provider.magpie.options.apiKey privately and restore model/provider together. Restart required.

Production wiring: NOT_CONNECTED. Native configuration: NOT_READY. Real upstream/application acceptance: NOT_RUN. Fixture success is not real service acceptance. See source.json.
