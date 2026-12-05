# Source and independent implementation notice

Reference: `@magpie-community/agent-pine@0.1.0`, declared MIT, `packages/pine` at commit d065859462647722214164d5112279815d70d0c5. Upstream authors and contributors are acknowledged.

Independently designed OFM implementation. No upstream icon, parser, launcher, bridge or executable is shipped or imported. No network or GitHub access was used; no personal credentials were read. Compatibility namespace values identify application configuration fields, not a Magpie runtime dependency. No affiliation is implied.

Worker events report applied=false. A separately authorized native configuration driver is required for writes, private credential binding, safe ownership, ACLs, multi-target CAS and durable restore. Status is read-only; session end does not disconnect. Library hints grant no executable power. Production NOT_CONNECTED; native driver NOT_READY; real upstream NOT_RUN.

Keeps Responses API, strict-mode compatibility, once-prefixed defaults.model, verbatim catalog IDs and allowed thinking map. Only default ~/.pine is targeted. Two-file application and skills materialization require native authorization, ownership and atomic recovery; per-agent overrides stay untouched.
