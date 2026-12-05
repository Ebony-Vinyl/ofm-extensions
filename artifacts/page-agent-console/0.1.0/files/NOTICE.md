# Source and operation notice

Upstream reference: @magpie-community/page-agent-console 1.3.9; upstream license MIT. Repository magpie-community/plugins, commit d065859462647722214164d5112279815d70d0c5, packages/agent-console. Read directly from the supplied local snapshot; no network or upstream execution. Reviewed files and local source hashes are in source.json.

All code and visual design here are independently authored OFM code under the accompanying MIT LICENSE. No upstream code, dependency, icon, bundle or third-party data is copied or redistributed. Source-informed independent implementation, not a clean-room assertion.

Owner-only Agent session catalogue, structured timeline, explicit send and cancel through a reviewed host port; no CLI launcher or automatic approval.

## Private host contract

createAgentConsoleHostServices({agentConsole,timeoutMs?}) provides services.pages.rpc({pageId,method,input},{owner:true,signal?}). Sandbox methods fail closed. Empty configuration only; no network, secrets, storage, helper or global DOM permission. Fields are allowlisted; malformed data is not cast to zero.

query -> asOf/agents/projects/session summaries; read(sessionId) -> session with events(id,kind,text,state); start(agentId,projectId,modelId,permissionMode:ask) -> session; send(sessionId,clientMessageId,text) -> matching ids and queued|accepted; cancel(sessionId) -> matching sessionId/state. Identifiers are opaque grants, not paths.

Missing ports fail closed. Stable prefixed safe errors; dispatched mutations with unconfirmed outcomes are OUTCOME_UNKNOWN, never automatically retried. Explicit CONFLICT/NOT_FOUND/TARGET_DENIED may be reported by the port. Calls have abort/timeout/cleanup; the application owns the injected port.

## Deliberate boundaries

- No PTY, files/git/preview proxy, image attachments, private history import or daemon.

- Finite snapshots only, not WebSocket push. Permission cards are read-only; the host must enforce approvals, project authorization, idempotency and persistent process lifecycle.

- Package-only task: no SDK, production factory registry, default bundle or market entry changes. Real browser visual/product lifecycle acceptance NOT_RUN.

Fixtures are synthetic. Real upstream NOT_RUN; production wiring NOT_CONNECTED; real browser visual and product lifecycle acceptance NOT_RUN.
