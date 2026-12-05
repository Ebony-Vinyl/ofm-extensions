# Source and independent implementation notice

Reference: `@magpie-community/agent-uebox@0.1.2`, declared MIT, `packages/uebox` at commit d065859462647722214164d5112279815d70d0c5. Upstream authors and contributors are acknowledged.

Independently designed OFM implementation. No upstream icon, parser, launcher, bridge or executable is shipped or imported. No network or GitHub access was used; no personal credentials were read. Compatibility namespace values identify application configuration fields, not a Magpie runtime dependency. No affiliation is implied.

Worker events report applied=false. A separately authorized native configuration driver is required for writes, private credential binding, safe ownership, ACLs, multi-target CAS and durable restore. Status is read-only; session end does not disconnect. Library hints grant no executable power. Production NOT_CONNECTED; native driver NOT_READY; real upstream NOT_RUN.

Upstream shellEcho interpolates the gateway key into a command executed by UEBox. OFM refuses shell credential transport entirely; native secret-store binding is mandatory and NOT_READY until a reviewed UEBox driver exists.

Upstream watchers lack an exported lifecycle close; managed MCP removal has no unchanged-value guard, and file-copy steps are not a multi-target transaction. OFM ships no watchers/bridge/copy engine. Reviewed native port must own array-identity merge, preserve roles and user MCP trust fields, cap instructions at 4000 characters, copy only assigned skills and retain edited copies. Library effects require separate authorization.
