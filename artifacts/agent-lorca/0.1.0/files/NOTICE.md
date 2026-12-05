# Source and independent implementation notice

Reference: `@magpie-community/agent-lorca@0.1.0`, declared MIT, `packages/lorca` at commit d065859462647722214164d5112279815d70d0c5. Upstream authors and contributors are acknowledged.

Independently designed OFM implementation. No upstream icon, parser, launcher, bridge or executable is shipped or imported. No network or GitHub access was used; no personal credentials were read. Compatibility namespace values identify application configuration fields, not a Magpie runtime dependency. No affiliation is implied.

Worker events report applied=false. A separately authorized native configuration driver is required for writes, private credential binding, safe ownership, ACLs, multi-target CAS and durable restore. Status is read-only; session end does not disconnect. Library hints grant no executable power. Production NOT_CONNECTED; native driver NOT_READY; real upstream NOT_RUN.

Upstream levels table is a normal object read via LEVELS[value], so inherited names such as toString can pass as values; an unknown Lorca level may invalidate all custom providers (23-27). OFM uses an explicit string whitelist.

Upstream can fall back to a fixed gateway/key and follows umask for new credentials. OFM requires an explicit scoped gateway and a host private-secret binding with restrictive ACLs. MCP sync needs separately authorized assigned resources; the worker does not execute servers.
