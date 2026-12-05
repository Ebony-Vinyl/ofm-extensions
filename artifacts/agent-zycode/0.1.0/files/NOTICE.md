# Source and independent implementation notice

Reference: `@magpie-community/agent-zycode@0.1.0`, declared MIT, `packages/zycode` at commit d065859462647722214164d5112279815d70d0c5. Upstream authors and contributors are acknowledged.

Independently designed OFM implementation. No upstream icon, parser, launcher, bridge or executable is shipped or imported. No network or GitHub access was used; no personal credentials were read. Compatibility namespace values identify application configuration fields, not a Magpie runtime dependency. No affiliation is implied.

Worker events report applied=false. A separately authorized native configuration driver is required for writes, private credential binding, safe ownership, ACLs, multi-target CAS and durable restore. Status is read-only; session end does not disconnect. Library hints grant no executable power. Production NOT_CONNECTED; native driver NOT_READY; real upstream NOT_RUN.

Upstream edits env and TOML via a polling bridge with separate writes and process-exit cleanup; partial failure can split those states. OFM ships no bridge/parser: a reviewed TOML native port must preserve comments, reject ambiguous tables and commit both fixed targets with a durable recovery journal. PI_HOME overrides are not followed (README.md:56).
