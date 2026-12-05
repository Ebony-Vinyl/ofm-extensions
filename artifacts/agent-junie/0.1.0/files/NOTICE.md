# Source notice

Reference: `@magpie-community/agent-junie@0.1.0`, license `MIT` as declared by its local package.json.
Repository: `magpie-community/plugins`, commit `d065859462647722214164d5112279815d70d0c5`, directory `packages/junie`.

Independently reimplemented MIT-licensed OFM code. Upstream is a local behavioral reference only, not a runtime dependency or translated source. No upstream icon, parser, launcher, bridge or executable is redistributed. No network/GitHub access or user credential reads were performed.

API3 AgentDescriptor contains only SDK fields; native application hints are separate pure data. Worker onEvent always reports applied:false. Only the explicitly authorized host configuration port may apply a plan and privately bind credentials. That port must enforce fixed targets, installation/version checks, ACL/symlink safety, ownership, idempotency, CAS, durable recovery and scoped restore. Session end never disconnects automatically.

Scope and reviewed limitations:

junie.agent.js:3-27 and seed.mjs:147-218: retains connection metadata outside discovery, complete native profiles, original wire IDs, deterministic SHA256 profile names, discovery locations, string launch settings and per-model ECO preferences. Host supplies a normalized complete visible catalog; no network discovery or seed CLI is shipped.
seed.mjs:149-164,193-211: empty, duplicate or missing-selected catalogs are rejected before effects. Pure-JS SHA256 is independently written and checked against public empty/abc vectors, not copied from upstream.
Upstream durability limitation, seed.mjs:212-217: profile/default/ECO/prune effects are individually committed, not one transaction. OFM emits a multi-target plan only. Native port must journal all effects, verify ownership and filenames, reject edited profiles, prune recorded obsolete profiles/ECO entries, preserve native edits and never restore dangling custom selectors (README.md:58-82).
README.md:84-101: saved ECO preferences do not enable native ECO for custom profiles in Junie 3893.6. Project/CLI overrides remain. JUNIE_HOME relocation, native discovery/credential binding and actual application behavior are NOT_RUN.

Production wiring: NOT_CONNECTED. Native configuration: NOT_READY. Real upstream/application acceptance: NOT_RUN. Fixture success is not real service acceptance. See source.json.
