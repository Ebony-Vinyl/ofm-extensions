# Source notice

Reference: `@magpie-community/agent-rhino9-ai@0.3.2`, license `MIT` as declared by its local package.json.
Repository: `magpie-community/plugins`, commit `d065859462647722214164d5112279815d70d0c5`, directory `packages/rhino9-ai`.

Independently reimplemented MIT-licensed OFM code. Upstream is a local behavioral reference only, not a runtime dependency or translated source. No upstream icon, parser, launcher, bridge or executable is redistributed. No network/GitHub access or user credential reads were performed.

API3 AgentDescriptor contains only SDK fields; native application hints are separate pure data. Worker onEvent always reports applied:false. Only the explicitly authorized host configuration port may apply a plan and privately bind credentials. That port must enforce fixed targets, installation/version checks, ACL/symlink safety, ownership, idempotency, CAS, durable recovery and scoped restore. Session end never disconnects automatically.

Scope and reviewed limitations:

rhino9-ai.agent.js:1-17 and README.md:9-29,45-52: retains dedicated settings target, original model/group IDs and Messages origin for the next panel turn. Requires Windows x64/Rhino 9/separately installed Magpie-Rhino panel; no installer, geometry engine, MCP listener or tool execution is included.
Upstream validation defect, rhino9-ai.agent.js:13-16: truthiness permits malformed/non-string models, URLs and keys. OFM validates text/scoped references and local HTTP endpoints (README.md:45), never accepting raw keys.
README.md:23-25,43-52: in-flight requests keep previously sent credentials; panel preferences and YOLO policy are unmanaged. Companion local MCP safety and Rhino version compatibility require separate native acceptance, not package fixture results.

Production wiring: NOT_CONNECTED. Native configuration: NOT_READY. Real upstream/application acceptance: NOT_RUN. Fixture success is not real service acceptance. See source.json.
