# Source and independent implementation notice

Reference: `@magpie-community/agent-meowcode@0.1.0`, declared MIT, `packages/meowcode` at commit d065859462647722214164d5112279815d70d0c5. Upstream authors and contributors are acknowledged.

Independently designed OFM implementation. No upstream icon, parser, launcher, bridge or executable is shipped or imported. No network or GitHub access was used; no personal credentials were read. Compatibility namespace values identify application configuration fields, not a Magpie runtime dependency. No affiliation is implied.

Worker events report applied=false. A separately authorized native configuration driver is required for writes, private credential binding, safe ownership, ACLs, multi-target CAS and durable restore. Status is read-only; session end does not disconnect. Library hints grant no executable power. Production NOT_CONNECTED; native driver NOT_READY; real upstream NOT_RUN.

Needs MeowCode >=1.3.0 and restart. Its overlay rejects non-loopback gateways. OFM never touches the DPAPI settings store, privately binds header tokens and includes a selected model missing from the catalog.
