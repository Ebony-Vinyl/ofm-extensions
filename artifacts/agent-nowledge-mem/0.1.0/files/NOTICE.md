# Source notice

Reference: `@magpie-community/agent-nowledge-mem@0.1.1`, license `MIT` as declared by its local package.json.
Repository: `magpie-community/plugins`, commit `d065859462647722214164d5112279815d70d0c5`, directory `packages/nowledge-mem-agent`.

Independently reimplemented MIT-licensed OFM code. Upstream is a local behavioral reference only, not a runtime dependency or translated source. No upstream icon, parser, launcher, bridge or executable is redistributed. No network/GitHub access or user credential reads were performed.

API3 AgentDescriptor contains only SDK fields; native application hints are separate pure data. Worker onEvent always reports applied:false. Only the explicitly authorized host configuration port may apply a plan and privately bind credentials. That port must enforce fixed targets, installation/version checks, ACL/symlink safety, ownership, idempotency, CAS, durable recovery and scoped restore. Session end never disconnects automatically.

Scope and reviewed limitations:

Input-source defect: supplied wave2/upstream/agent-nowledge-mem/package.json:2,29-33 is @magpie-community/gateway-nowledge-mem, not this agent. Correct offline same-commit source: cached packages/nowledge-mem-agent/package.json:2-10,42. README.md:7 distinguishes these packages. The supplied hooks are not repackaged.
nowledge-mem.agent.js:6-21 and lib/selection.mjs:13-24: preserves detection/selection metadata, native magpie:nowledge-agent identity, unchanged wire IDs and Default/AI Now/Background assignments. Other purposes remain untouched. No polling bridge or backend client is shipped.
README.md:62-86 and lib/sync.mjs:25-137: trusted port must validate private REST schema, reserve provider ID, journal effects, verify readback, retain edited/referenced providers and unresolved recovery records, and restore original Remote mode. Backend credentials remain entirely in that port.
Upstream limitation, README.md:66: masked has_api_key cannot detect credential replacement and no conditional-write API exists. Local CAS/journaling cannot make remote writes atomic; a remote race remains. lib/selection.mjs:17-23 defaults unknown max_tokens to 8192; OFM omits unknown capacity. Windows desktop-only detection remains unverified (README.md:86).

Production wiring: NOT_CONNECTED. Native configuration: NOT_READY. Real upstream/application acceptance: NOT_RUN. Fixture success is not real service acceptance. See source.json.
