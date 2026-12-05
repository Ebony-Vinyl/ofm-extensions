# Source notice

Reference: `@magpie-community/agent-minimax-design@0.1.0`, license `MIT` as declared by its local package.json.
Repository: `magpie-community/plugins`, commit `d065859462647722214164d5112279815d70d0c5`, directory `packages/minimax-design`.

Independently reimplemented MIT-licensed OFM code. Upstream is a local behavioral reference only, not a runtime dependency or translated source. No upstream icon, parser, launcher, bridge or executable is redistributed. No network/GitHub access or user credential reads were performed.

API3 AgentDescriptor contains only SDK fields; native application hints are separate pure data. Worker onEvent always reports applied:false. Only the explicitly authorized host configuration port may apply a plan and privately bind credentials. That port must enforce fixed targets, installation/version checks, ACL/symlink safety, ownership, idempotency, CAS, durable recovery and scoped restore. Session end never disconnects automatically.

Scope and reviewed limitations:

minimax-design.agent.js:17-25,43-60 and COMPATIBILITY.md:3-13: Windows-only switch with fixed APPDATA/LOCALAPPDATA hints and one whole config.customModels.user-custom-magpie object. Selection stays in Design; disconnect restores/removes the entire owned object, preserving siblings.
Upstream validation defect, minimax-design.agent.js:28-39: any truthy context/output, including negative values, is accepted and effort levels can repeat. OFM uses positive safe capacities, caps output at context, deduplicates IDs/levels and never invents limits.
README.md:25-31: close Design before applying and restart; a running app may overwrite edits. Native port must validate Windows application, preserve other JSON and privately bind apiKey. macOS path/version support is not asserted.

Production wiring: NOT_CONNECTED. Native configuration: NOT_READY. Real upstream/application acceptance: NOT_RUN. Fixture success is not real service acceptance. See source.json.
